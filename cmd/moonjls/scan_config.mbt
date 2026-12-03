///|
priv struct RawScanPlane {
  path : String
  big_endian : Bool
}

///|
fn config_object(
  json : Json,
  allowed : Array[String],
  label : String,
) -> Map[String, Json] raise CommandError {
  guard json is Object(fields) else { raise Usage("\{label} must be an object") }
  for key, _ in fields {
    guard allowed.contains(key) else { raise Usage("unknown \{label} field \{key}") }
  }
  fields
}

///|
fn[T : @json.FromJson] config_required(
  fields : Map[String, Json],
  key : String,
) -> T raise {
  guard fields.get(key) is Some(value) else { raise Usage("missing config field \{key}") }
  @json.from_json(value) catch { _ => raise Usage("invalid config field \{key}") }
}

///|
fn[T : @json.FromJson] config_default(
  fields : Map[String, Json],
  key : String,
  fallback : T,
) -> T raise {
  if fields.contains(key) { config_required(fields, key) } else { fallback }
}

///|
fn config_path(path : String) -> String raise CommandError {
  guard !path.is_empty() && path != "-" && !path.contains("\u0000") else {
    raise Usage("component, mapping and table input paths must name files")
  }
  path
}

///|
async fn load_mapping_definition(
  tid : Int32,
  width : Int32,
  file : String,
  budget : Int32,
) -> (@jls.MappingTableSpec, Int32) {
  guard tid > 0 && tid <= 255 && width >= 1 && width <= 255 else {
    raise @jls.InvalidArgument("mapping table ID or entry width out of range")
  }
  let capacity = 65530 / width * width
  let entries : Array[Byte] = []
  with_reader(file, reader => {
    let source = Source::new(reader, 4096)
    while true {
      let byte = source.next()
      if byte < 0 { break }
      let count = entries.length() + 1
      guard count <= 65536 * width else {
        raise @jls.InvalidArgument("mapping table has more than 65536 entries")
      }
      guard count + 7 * ((count + capacity - 1) / capacity) <= budget else {
        raise @jls.ResourceLimit("metadata segment budget")
      }
      entries.push(byte.to_byte())
    }
  })
  let count = entries.length()
  guard count > 0 && count % width == 0 else {
    raise @jls.InvalidArgument("mapping table requires complete entries")
  }
  ({ id: tid, entry_bytes: width, entries: Bytes::from_array(entries[:]) },
   count + 7 * ((count + capacity - 1) / capacity))
}

///|
fn config_preset(fields : Map[String, Json]) -> @jls.Preset raise {
  guard fields.get("preset") is Some(value) else { return @jls.Preset::defaults() }
  let preset = config_object(value, ["maxval", "t1", "t2", "t3", "reset"], "preset")
  {
    maxval: config_default(preset, "maxval", 0),
    t1: config_default(preset, "t1", 0),
    t2: config_default(preset, "t2", 0),
    t3: config_default(preset, "t3", 0),
    reset: config_default(preset, "reset", 0),
  }
}

///|
async fn config_mappings(
  fields : Map[String, Json],
  budget : Int32,
) -> (@jls.ScanMappingTables, Int32) {
  guard fields.get("mappings") is Some(raw) else {
    return ({ definitions: [], selectors: [] }, budget)
  }
  let mappings = config_object(raw, ["definitions", "selectors"], "mapping")
  let definitions : Array[@jls.MappingTableSpec] = []
  let raw_defs : Array[Json] = config_default(mappings, "definitions", [])
  let mut remaining = budget
  for item in raw_defs {
    let table = config_object(item, ["id", "entryBytes", "path"], "mapping definition")
    let (spec, cost) = load_mapping_definition(
      config_required(table, "id"), config_default(table, "entryBytes", 1),
      config_path(config_required(table, "path")), remaining,
    )
    definitions.push(spec)
    remaining -= cost
  }
  ({ definitions, selectors: config_default(mappings, "selectors", []) }, remaining)
}

///|
async fn read_bounded_config(
  reader : &@io.BinaryReader,
  limit : Int32,
  over_limit : String,
) -> Json {
  let bytes : Array[Byte] = []
  let source = Source::new(reader, 4096)
  while true {
    let value = source.next()
    if value < 0 { break }
    guard bytes.length() < limit else { raise Usage(over_limit) }
    bytes.push(value.to_byte())
  }
  let json = @utf8.decode(Bytes::from_array(bytes[:])[:])
  @json.parse(json[:], reject_duplicate_keys=true, max_nesting_depth=16)
}

///|
async fn read_scan_config(path : String) -> Json {
  with_reader(path, reader => read_bounded_config(reader, 1048576, "scan config exceeds 1 MiB"))
}

///|
priv struct ScanIoStats {
  input_bytes : Int64
  output_bytes : Int64
  row_bytes : Int64
  input_peak : Int32
  output_peak : Int32
}

///|
async fn encode_config_scan(
  frame : @jls.FrameInfo,
  scan : @jls.MultiScanSpec,
  planes : Array[RawScanPlane],
  encoder : @jls.Encoder,
  writer : &@io.BinaryWriter,
  output : FixedArray[Byte],
  chunk : Int32,
  batch : @io.BufferedWriter[&@io.BinaryWriter]?,
) -> ScanIoStats {
  let indices = scan.component_ids.map(id => frame.find_component(id).unwrap())
  let wide = frame.bits > 8
  let sample_bytes = if wide { 2L } else { 1L }
  let files : Array[@fs.File] = []
  defer { for file in files { file.close() } }
  let readers : Array[Source] = []
  let rows : Array[FixedArray[Int32]] = []
  let heights : Array[Int32] = []
  for index in indices {
    let plane = planes[index]
    let width = frame.component_width(index)
    let height = frame.component_height(index)
    let file = @fs.open(plane.path[:], mode=ReadOnly)
    files.push(file)
    guard file.kind() is Regular else { raise Input("scan plane must be a regular file") }
    guard file.size() == width.to_int64() * height.to_int64() * sample_bytes else {
      raise Input("raw plane \{plane.path} length differs from \{width}x\{height} samples")
    }
    readers.push(Source::new(file, chunk))
    rows.push(FixedArray::make(width, 0))
    heights.push(height)
  }
  let mut output_bytes = 0L
  let mut output_peak = 0
  let mut input_since_flush = 0L
  let encode_row : async (FixedArray[Int32]) -> Unit = samples => {
    let (written, peak) = encode_input(encoder, writer, samples, output, false)
    if batch is Some(buffered) {
      input_since_flush += samples.length().to_int64() * sample_bytes
      // Deliver the first output promptly and retain progress for very small
      // compressed rows, which may take many input chunks to fill the sink.
      if (output_bytes == 0L && written > 0L) ||
        input_since_flush >= buffered.capacity().to_int64() {
        buffered.flush()
        input_since_flush = 0L
      }
    }
    output_bytes += written
    output_peak = output_peak.max(peak)
  }
  let packed = if scan.interleave == 2 {
    FixedArray::make(rows[0].length() * rows.length(), 0)
  } else { [] }
  if scan.interleave == 2 {
    for _ in 0..<heights[0] {
      for slot in 0..<rows.length() {
        let row = rows[slot]
        guard readers[slot].samples(row, wide, planes[indices[slot]].big_endian) == row.length() else {
          raise Input("truncated scan plane")
        }
        for x in 0..<row.length() { packed[x * rows.length() + slot] = row[x] }
      }
      encode_row(packed)
    }
  } else {
    let grouped = scan.interleave == 1
    let groups = if grouped { (frame.height - 1) / frame.max_v_sampling() + 1 } else { heights[0] }
    for group in 0..<groups {
      for slot in 0..<rows.length() {
        let v = if grouped { frame.components[indices[slot]].v_sampling } else { 1 }
        let first = group * v
        let row = rows[slot]
        for _ in first..<(first + v).min(heights[slot]) {
          guard readers[slot].samples(row, wide, planes[indices[slot]].big_endian) == row.length() else {
            raise Input("truncated scan plane")
          }
          encode_row(row)
        }
      }
    }
  }
  let mut input_bytes = 0L
  let mut input_peak = 0
  let mut row_bytes = packed.length().to_int64() * 4L
  for slot in 0..<readers.length() {
    let reader = readers[slot]
    guard !reader.fill() else { raise Input("extra bytes after scan plane") }
    input_bytes += reader.byte_count
    input_peak = input_peak.max(reader.high_water)
    row_bytes += rows[slot].length().to_int64() * 4L
  }
  { input_bytes, output_bytes, row_bytes, input_peak, output_peak }
}

///|
async fn encode_scans_config(
  path : String,
  output_path : String,
  chunk : Int32,
  limits : @jls.Limits,
) -> Unit {
  let config = config_object(read_scan_config(path),
    ["schema", "width", "height", "bits", "components", "scans", "deferHeight", "tableStream"],
    "scan config",
  )
  let schema : String = config_required(config, "schema")
  guard schema == "moonjls.encode-scans/1" else { raise Usage("unsupported scan config schema") }
  let components : Array[@jls.ComponentSpec] = []
  let planes : Array[RawScanPlane] = []
  let component_items : Array[Json] = config_required(config, "components")
  guard component_items.length() >= 1 && component_items.length() <= 255 else {
    raise @jls.InvalidArgument("component count must be in 1..255")
  }
  for item in component_items {
    let fields = config_object(item, ["id", "hSampling", "vSampling", "path", "format"], "component")
    components.push({
      id: config_required(fields, "id"),
      h_sampling: config_default(fields, "hSampling", 1),
      v_sampling: config_default(fields, "vSampling", 1),
    })
    let format : String = config_default(fields, "format", "raw-le")
    guard format == "raw-le" || format == "raw-be" else {
      raise Usage("component format must be raw-le or raw-be")
    }
    planes.push({ path: config_path(config_required(fields, "path")), big_endian: format == "raw-be" })
  }
  let frame : @jls.FrameInfo = {
    width: config_required(config, "width"),
    height: config_required(config, "height"),
    bits: config_required(config, "bits"),
    components,
  }
  let scans : Array[@jls.MultiScanSpec] = []
  let restarts : Array[Int64] = []
  let mappings : Array[@jls.ScanMappingTables] = []
  let scan_items : Array[Json] = config_required(config, "scans")
  guard scan_items.length() >= 1 && scan_items.length() <= components.length() else {
    raise @jls.InvalidArgument("scan count must be between one and the component count")
  }
  let mut metadata_left = limits.max_metadata_bytes
  for item in scan_items {
    let fields = config_object(item, ["componentIds", "interleave", "near", "pointTransform",
      "preset", "restartInterval", "mappings"], "scan")
    scans.push({
      component_ids: config_required(fields, "componentIds"),
      interleave: config_required(fields, "interleave"),
      near: config_default(fields, "near", 0),
      point_transform: config_default(fields, "pointTransform", 0),
      preset: config_preset(fields),
    })
    let interval : UInt32 = config_default(fields, "restartInterval", 0U)
    restarts.push(interval.to_int64())
    let (mapping, remaining) = config_mappings(fields, metadata_left)
    mappings.push(mapping)
    metadata_left = remaining
  }
  let external_tables = if config.contains("tableStream") {
    let path = config_path(config_required(config, "tableStream"))
    let file = @fs.open(path[:], mode=ReadOnly)
    defer file.close()
    Some(read_table_stream(Source::new(file, chunk)))
  } else { None }
  let encoder = @jls.Encoder::new_scans(
    frame, scans, limits, mapping_tables=mappings, restart_intervals=restarts,
    external_tables~, defer_height=config_default(config, "deferHeight", false),
  )
  with_writer(output_path, writer => {
    let output = FixedArray::make(chunk, b'\x00')
    let batch = if chunk >= 1024 {
      Some(@io.BufferedWriter(writer, size=chunk.min(65536)))
    } else {
      None
    }
    let sink : &@io.BinaryWriter = match batch {
      Some(buffered) => buffered as &@io.BinaryWriter
      None => writer
    }
    let mut input_bytes = 0L
    let mut output_bytes = 0L
    let mut row_bytes = 0L
    let mut input_peak = 0
    let mut output_peak = 0
    for scan in scans {
      let stats = encode_config_scan(frame, scan, planes, encoder, sink, output, chunk, batch)
      input_bytes += stats.input_bytes
      output_bytes += stats.output_bytes
      row_bytes = row_bytes.max(stats.row_bytes)
      input_peak = input_peak.max(stats.input_peak)
      output_peak = output_peak.max(stats.output_peak)
    }
    let (written, peak) = encode_input(encoder, sink, [], output, true)
    output_bytes += written
    output_peak = output_peak.max(peak)
    let output_buffer_bytes = match batch {
      Some(buffered) => {
        buffered.flush()
        buffered.capacity()
      }
      None => 0
    }
    log_line(
      "encoded-scans width=\{frame.width} height=\{frame.height} bits=\{frame.bits} components=\{components.length()} scans=\{scans.length()} input_bytes=\{input_bytes} output_bytes=\{output_bytes} core_payload_bytes=\{encoder.workspace_bytes()} host_row_buffer_bytes=\{row_bytes} input_high_water=\{input_peak} output_high_water=\{output_peak} host_output_buffer_bytes=\{output_buffer_bytes}",
    )
  })
}
