///|
let help : String =
  #|moonjls physical-budget MAXVAL SCALE OFFSET EPSILON
  #|moonjls plan-raster-scans REQUEST.json
  #|moonjls encode WIDTH HEIGHT BITS NEAR INPUT OUTPUT [raw-le|raw-be] [CHUNK] [--pt N] [--maxval N] [preset flags]
  #|moonjls encode-planar WIDTH HEIGHT BITS COMPONENTS NEAR INPUT OUTPUT [raw-le|raw-be] [CHUNK] [--dnl] [--ilv 0|1|2] [--comp-ids LIST] [--scan-order LIST] [--scan-near LIST] [--scan-pt LIST] [--pt N] [--maxval N] [preset flags] [--mapping-selectors LIST] [--scan-table SCAN,TID,FILE]... [--scan-wide-table SCAN,TID,WT,FILE]... [--table-stream FILE]
  #|moonjls encode-scans CONFIG.json OUTPUT [CHUNK]
  #|moonjls encode-pgm NEAR INPUT OUTPUT [CHUNK] [--pt N] [preset flags]
  #|moonjls encode-pgms NEAR OUTPUT [--ilv 0|1|2] [--sampling HxV,...] [--chunk N] [--pt N] [preset flags] IN1 [IN2 ...]
  #|moonjls encode-ppm NEAR INPUT OUTPUT [CHUNK] [--ilv 0|1|2] [--pt N] [preset flags]
  #|moonjls decode INPUT OUTPUT [raw-le|raw-be|raw32-le|raw32-be|mapped-bytes|pgm|ppm] [CHUNK] [--table-stream FILE]
  #|moonjls decode-pgms [--chunk N] [--table-stream FILE] INPUT OUT1 [OUT2 ...]
  #|moonjls inspect INPUT [CHUNK] [--json] [--table-stream FILE]
  #|moonjls verify INPUT [CHUNK] [--json] [--table-stream FILE]
  #|moonjls inspect-tables INPUT [CHUNK]
  #|moonjls extract-table INPUT TID OUTPUT [CHUNK]
  #|moonjls encode-tables OUTPUT [--table TID,WT,FILE]... [--preset MAXVAL,T1,T2,T3,RESET]
  #|
  #|Use - for stdin or stdout. Files are created without overwriting.
  #|Raw samples use one byte for P<=8, two bytes for P>8 (default raw-le).
  #|With encode-planar, --mapping-selectors follows SOS component order. Mapped inputs are coded indices.
  #|Encoder option --restart N sets MCUs per restart interval, from 0 (disabled) through 4294967295.
  #|Repeat --scan-table SCAN,TID,FILE for Wt=1 definitions before a zero-based scan. FILE is raw table bytes.
  #|Use --scan-wide-table for entries containing WT bytes each.
  #|Use --table-stream FILE to supply C.4 mapping definitions for a C.3 image.
  #|Use --dnl on encode-planar to declare the input height after the first scan.
  #|For ILV=1/2 stdin or FIFO, --input-policy spool stages the declared RAW bytes before encoding.
  #|Spool options: --max-input-bytes N, --max-staging-bytes N, --staging-directory DIR, --input-timeout-ms N.
  #|Use --allow-height-redefinition on decode, decode-pgms, inspect or verify to honor a differing DNL after a positive SOF height.
  #|mapped-bytes uses delivered row order. Multi-byte entries keep table order. Scalar rows use uint32le.
  #|raw32-le and raw32-be decode each exact sample into four bytes in delivered row order.
  #|PGM/PPM use header MAXVAL. P6 ILV=0 converts the full image. ILV=1 and ILV=2 stream rows.
  #|PGM sampling factors follow input component order. Frame size is the largest input width and height.
  #|CHUNK sets the byte buffer size (1–1048576, default 65536).
  #|Image commands accept --max-width N and --max-height N (each default 65535).
  #|Inspect and verify each read through EOI and reject trailing bytes.

///|
async fn log_line(message : String) -> Unit {
  @stdio.stderr.text.write("\{message}\n"[:])
}

///|
async fn[T] with_reader(
  path : String,
  action : async (&@io.BinaryReader) -> T,
) -> T {
  if path == "-" {
    action(@stdio.stdin)
  } else {
    let file = @fs.open(path[:], mode=ReadOnly)
    defer file.close()
    action(file)
  }
}

///|
async fn[T] with_writer(
  path : String,
  action : async (&@io.BinaryWriter) -> T,
) -> T {
  if path == "-" {
    action(@stdio.stdout)
  } else {
    let file = @fs.open(path[:], mode=WriteOnly, create_mode=CreateNew)
    defer file.close()
    action(file)
  }
}

///|
fn describe(frame : @jls.Frame, preset : @jls.Preset) -> String {
  "width=\{frame.width} height=\{frame.height} bits=\{frame.bits} maxval=\{preset.maxval} near=\{frame.near} t1=\{preset.t1} t2=\{preset.t2} t3=\{preset.t3} reset=\{preset.reset}"
}

///|
fn parse_int_list(arg : String) -> Array[Int32] raise {
  let parts : Array[Int32] = []
  let mut cur = StringBuilder()
  let len = arg.length()
  for i in 0..<len {
    let ch = arg.code_unit_at(i)
    if ch == 44 {
      guard !cur.is_empty() else { raise Usage("empty entry in integer list") }
      parts.push(@string.parse_int(cur.to_string()[:]))
      cur = StringBuilder()
    } else {
      cur.write_char(ch.unsafe_to_char())
    }
  }
  guard !cur.is_empty() else { raise Usage("empty entry in integer list") }
  parts.push(@string.parse_int(cur.to_string()[:]))
  parts
}

///|
fn parse_scan_table(arg : String, wide : Bool) -> (Int32, Int32, Int32, String) raise {
  let fields = if wide { 3 } else { 2 }
  let commas : Array[Int32] = []
  for i in 0..<arg.length() {
    if arg.code_unit_at(i) == 44 {
      commas.push(i)
      if commas.length() == fields {
        break
      }
    }
  }
  guard commas.length() == fields && commas[fields - 1] + 1 < arg.length() else {
    raise Usage("expected SCAN,TID,FILE or SCAN,TID,WT,FILE")
  }
  let scan = @string.parse_int(arg[:commas[0]])
  let tid = @string.parse_int(arg[commas[0] + 1:commas[1]])
  let width = if wide { @string.parse_int(arg[commas[1] + 1:commas[2]]) } else { 1 }
  let file = arg[commas[fields - 1] + 1:].to_owned()
  guard file != "-" else { raise Usage("mapping table requires a file path") }
  (scan, tid, width, file)
}

///|
async fn load_scan_mappings(
  count : Int32,
  ilv : Int32,
  selectors : Array[Int32]?,
  tables : Array[(Int32, Int32, Int32, String)],
) -> Array[@jls.ScanMappingTables] {
  if selectors is None && tables.is_empty() {
    return []
  }
  let scans = if ilv == 0 { count } else { 1 }
  let selections = selectors.unwrap_or(Array::make(count, 0))
  guard selections.length() == count else {
    raise @jls.InvalidArgument("mapping selector count must match the components")
  }
  let mappings : Array[@jls.ScanMappingTables] = Array::makei(scans, i => {
    definitions: [],
    selectors: if ilv == 0 { [selections[i]] } else { selections },
  })
  let mut budget = @jls.Limits::default().max_metadata_bytes
  for spec in tables {
    let (scan, tid, width, file) = spec
    guard scan >= 0 && scan < scans else {
      raise @jls.InvalidArgument("mapping definition scan out of range")
    }
    let (definition, cost) = load_mapping_definition(tid, width, file, budget)
    budget -= cost
    mappings[scan].definitions.push(definition)
  }
  mappings
}

///|
fn parse_sampling(arg : String) -> Array[(Int32, Int32)] raise {
  let factors : Array[(Int32, Int32)] = []
  guard arg.length() % 4 == 3 else { raise Usage("expected --sampling HxV,...") }
  for i in 0..<((arg.length() + 1) / 4) {
    let pos = i * 4
    let h = arg.code_unit_at(pos).to_int() - 48
    let v = arg.code_unit_at(pos + 2).to_int() - 48
    guard arg.code_unit_at(pos + 1) == 120 &&
      (pos == 0 || arg.code_unit_at(pos - 1) == 44) &&
      h >= 1 && h <= 4 && v >= 1 && v <= 4 else {
      raise Usage("sampling factors must be 1..4 in HxV,... form")
    }
    factors.push((h, v))
  }
  factors
}

///|
async fn read_table_stream(source : Source) -> @jls.TableContext {
  let loader = @jls.TableLoader::new()
  while true {
    let has_input = source.fill()
    let bytes = if has_input { Bytes::from_array(source.buffer[:source.length]) } else { b"" }
    source.position = source.length
    match loader.step(bytes, 0, bytes.length(), !has_input).status {
      NeedInput => ()
      Done => return loader.context().unwrap()
      Failed(error) => raise error
      _ => raise Input("unexpected table stream status")
    }
  }
  raise Input("unreachable table stream state")
}

///|
fn extract_image_options(
  args : ArrayView[String],
  start : Int32,
  allow_table~ : Bool = false,
  decoding~ : Bool = false,
) -> (Array[String], @jls.Limits, String?, Bool) raise {
  let positional : Array[String] = []
  let mut path : String? = None
  let mut width_set = false
  let mut height_set = false
  let mut limits = @jls.Limits::default()
  let mut allow_height_redefinition = false
  for index = 0; index < args.length(); {
    let flag = args[index]
    if index >= start {
      match flag {
        "--max-width" | "--max-height" => {
          guard index + 1 < args.length() else { raise Usage("missing \{flag} value") }
          let dimension = @string.parse_int(args[index + 1][:]) catch {
            _ => raise Usage("\{flag} must be a positive signed 32-bit integer")
          }
          guard dimension > 0 else {
            raise Usage("\{flag} must be a positive signed 32-bit integer")
          }
          if flag == "--max-width" {
            guard !width_set else { raise Usage("duplicate --max-width") }
            width_set = true
            limits = { ..limits, max_width: dimension }
          } else {
            guard !height_set else { raise Usage("duplicate --max-height") }
            height_set = true
            limits = { ..limits, max_height: dimension }
          }
          continue index + 2
        }
        "--allow-height-redefinition" if decoding => {
          guard !allow_height_redefinition else { raise Usage("duplicate --allow-height-redefinition") }
          allow_height_redefinition = true
          continue index + 1
        }
        "--table-stream" if allow_table => {
          guard path is None && index + 1 < args.length() else {
            raise Usage("duplicate --table-stream or missing file path")
          }
          path = Some(args[index + 1])
          continue index + 2
        }
        _ => ()
      }
    }
    positional.push(flag)
    continue index + 1
  }
  (positional, limits, path, allow_height_redefinition)
}

///|
async fn read_external_tables(path : String?, chunk : Int32) -> @jls.TableContext? {
  guard path is Some(path) else { return None }
  guard path != "-" else { raise Usage("--table-stream requires a file path") }
  let file = @fs.open(path[:], mode=ReadOnly)
  defer file.close()
  Some(read_table_stream(Source::new(file, chunk)))
}

///|
fn table_context_json(context : @jls.TableContext) -> String {
  let tables = StringBuilder()
  tables.write_char('[')
  let ids = context.table_ids()
  for i in 0..<ids.length() {
    if i > 0 {
      tables.write_char(',')
    }
    let table = context.table_info(ids[i]).unwrap()
    tables.write_string("{\"id\":\{table.id},\"entryBytes\":\{table.entry_bytes},\"entryCount\":\{table.entry_count}}")
  }
  tables.write_char(']')
  let preset = context.raw_preset().map(preset_json).unwrap_or("null")
  "{\"format\":\"jpeg-ls-table-specification\",\"retainedTableBytes\":\{context.retained_table_bytes()},\"rawPreset\":\{preset},\"tables\":\{tables.to_string()}}\n"
}

///|
async fn encode_table_file(args : ArrayView[String], output : String) -> Unit {
  let tables : Array[(Int32, Int32, Int32, String)] = []
  let mut preset : @jls.Preset? = None
  for index = 2; index < args.length(); index = index + 2 {
    guard index + 1 < args.length() else { raise Usage("missing table flag value") }
    let value = args[index + 1]
    match args[index] {
      "--table" => tables.push(parse_scan_table("0,\{value}", true))
      "--preset" => {
        guard preset is None else { raise Usage("duplicate table preset") }
        let fields = parse_int_list(value)
        guard fields.length() == 5 else { raise Usage("preset needs MAXVAL,T1,T2,T3,RESET") }
        preset = Some({ maxval: fields[0], t1: fields[1], t2: fields[2], t3: fields[3], reset: fields[4] })
      }
      _ => raise Usage("expected --table or --preset for encode-tables")
    }
  }
  let scopes = load_scan_mappings(1, 0, None, tables)
  let definitions = if scopes.is_empty() { [] } else { scopes[0].definitions }
  let encoded = @jls.encode_tables(definitions, preset~)
  with_writer(output, sink => sink.write(encoded[:]))
}

///|
async fn encode_input(
  encoder : @jls.Encoder,
  sink : &@io.BinaryWriter,
  input : FixedArray[Int32],
  output : FixedArray[Byte],
  eof : Bool,
  start~ : Int32 = 0,
  count? : Int32,
) -> (Int64, Int32) {
  let end = start + count.unwrap_or(input.length() - start)
  let mut pos = start
  let mut written = 0L
  let mut peak = 0
  while true {
    let step = encoder.step(input, pos, end - pos, output, eof)
    pos += step.consumed
    if step.produced > 0 {
      let bytes = Bytes::from_array(output[:step.produced])
      sink.write(bytes[:])
      written += step.produced.to_int64()
      peak = peak.max(step.produced)
    }
    match step.status {
      Done | NeedInput => {
        guard pos == end else { raise Input("encoder left staged samples unconsumed") }
        if step.status is NeedInput && eof {
          raise @jls.Truncated
        }
        break
      }
      Failed(err) => raise err
      NeedOutput | RowReady => ()
    }
  }
  (written, peak)
}

///|
async fn encode_with_encoder(
  encoder : @jls.Encoder,
  source : Source,
  sink : &@io.BinaryWriter,
  bits : Int32,
  big : Bool,
  chunk : Int32,
  near~ : Int32 = 0,
  pt~ : Int32 = 0,
  source_maxval~ : Int32 = 65535,
) -> Unit {
  let info = encoder.frame_info()
  let first_preset = encoder.preset()
  let storage = if bits <= 8 { 1 } else { 2 }
  let samples = FixedArray::make(
    if chunk >= storage {
      chunk / storage
    } else {
      1
    },
    0,
  )
  let output = FixedArray::make(chunk, b'\x00')
  let mut position = 0
  let mut length = 0
  let mut eof = false
  let mut bytes = 0L
  let mut high_water = 0
  while true {
    if position == length && !eof {
      length = source.pnm_samples(samples, storage == 2, big, source_maxval)
      position = 0
      eof = length < samples.length()
    }
    let step = encoder.step(samples, position, length - position, output, eof)
    position += step.consumed
    if step.produced > 0 {
      let written = Bytes::from_array(output[:step.produced])
      sink.write(written[:])
      bytes += step.produced.to_int64()
      if step.produced > high_water {
        high_water = step.produced
      }
    }
    match step.status {
      Done => break
      Failed(error) => raise error
      NeedInput | NeedOutput | RowReady => ()
    }
  }
  let frame : @jls.Frame = {
    width: info.width,
    height: info.height,
    bits: info.bits,
    near,
  }
  log_line(
    "encoded \{describe(frame, first_preset)} components=\{info.components.length()} scans=\{encoder.scan_count()} input_bytes=\{source.byte_count} output_bytes=\{bytes} core_payload_bytes=\{encoder.workspace_bytes()} host_conversion_buffer_bytes=0 input_high_water=\{source.high_water} output_high_water=\{high_water} pt=\{pt}",
  )
}

///|
async fn encode_stream(
  source : Source,
  sink : &@io.BinaryWriter,
  frame : @jls.Frame,
  big : Bool,
  chunk : Int32,
  preset : @jls.Preset,
  pt : Int32,
  limits : @jls.Limits,
  source_maxval~ : Int32 = 65535,
  restart_interval~ : Int64 = 0L,
) -> Unit {
  let encoder = @jls.Encoder::new(frame, limits, preset~, point_transform=pt, restart_interval~)
  encode_with_encoder(encoder, source, sink, frame.bits, big, chunk, near=frame.near, pt~, source_maxval~)
}

///|
async fn encode_ppm_stream(
  source : Source,
  sink : &@io.BinaryWriter,
  frame : @jls.FrameInfo,
  maxval : Int32,
  near : Int32,
  chunk : Int32,
  ilv : Int32,
  pt : Int32,
  preset : @jls.Preset,
  restart_interval : Int64,
  limits : @jls.Limits,
) -> Unit {
  let scan_preset = if pt != 0 || maxval == frame.maxval() {
    preset
  } else {
    { ..preset, maxval, }
  }
  let scans : Array[@jls.MultiScanSpec] = if ilv == 0 {
    let list : Array[@jls.MultiScanSpec] = []
    for comp in frame.components {
      list.push({
        component_ids: [comp.id],
        interleave: 0,
        near,
        point_transform: pt,
        preset: scan_preset,
      })
    }
    list
  } else {
    [
      {
        component_ids: [1, 2, 3],
        interleave: ilv,
        near,
        point_transform: pt,
        preset: scan_preset,
      },
    ]
  }
  let encoder = @jls.Encoder::new_scans(
    frame,
    scans,
    limits,
    restart_intervals=Array::make(scans.length(), restart_interval),
  )
  let wide = maxval > 255
  let row_buf = FixedArray::make(frame.width * 3, 0)
  let output = FixedArray::make(chunk, b'\x00')
  let mut bytes = 0L
  let mut high_water = 0
  let mut conv_bytes = 0L
  if ilv != 0 {
    let ilv_row = if ilv == 1 {
      FixedArray::make(frame.width * 3, 0)
    } else {
      row_buf
    }
    conv_bytes = row_buf.length().to_int64() * (if ilv == 1 { 8L } else { 4L })
    for y in 0..<frame.height {
      let got = source.pnm_samples(row_buf, wide, true, maxval)
      guard got == row_buf.length() else { raise Input("truncated PPM raster") }
      if ilv == 1 {
        let g_off = frame.width
        let b_off = frame.width * 2
        for x in 0..<frame.width {
          let idx = x * 3
          ilv_row[x] = row_buf[idx]
          ilv_row[g_off + x] = row_buf[idx + 1]
          ilv_row[b_off + x] = row_buf[idx + 2]
        }
      }
      let is_last = y == frame.height - 1
      if is_last {
        let extra = FixedArray::make(1, 0)
        guard source.samples(extra, wide, true) == 0 && !source.fill() else {
          raise Input("extra bytes after PPM raster")
        }
      }
      let mut at = 0
      while at < ilv_row.length() || is_last {
        let step = encoder.step(
          ilv_row,
          at,
          ilv_row.length() - at,
          output,
          is_last,
        )
        at += step.consumed
        if step.produced > 0 {
          let written = Bytes::from_array(output[:step.produced])
          sink.write(written[:])
          bytes += step.produced.to_int64()
          if step.produced > high_water {
            high_water = step.produced
          }
        }
        match step.status {
          Done => break
          Failed(error) => raise error
          NeedInput if !is_last && at == ilv_row.length() => break
          NeedInput if is_last => raise @jls.Truncated
          NeedInput | NeedOutput | RowReady => ()
        }
      }
    }
  } else {
    let total = @jls.checked_total_samples(frame.width, frame.height, 3)
    guard total <= 2_147_483_647L else {
      raise @jls.ResourceLimit("PPM conversion buffer exceeds array index limit")
    }
    let plane_len = frame.width * frame.height
    let planar = FixedArray::make(total.to_int(), 0)
    for y in 0..<frame.height {
      let got = source.pnm_samples(row_buf, wide, true, maxval)
      guard got == row_buf.length() else { raise Input("truncated PPM raster") }
      let row_off = y * frame.width
      for x in 0..<frame.width {
        let idx = x * 3
        planar[row_off + x] = row_buf[idx]
        planar[plane_len + row_off + x] = row_buf[idx + 1]
        planar[2 * plane_len + row_off + x] = row_buf[idx + 2]
      }
    }
    let extra = FixedArray::make(1, 0)
    let extra_read = source.samples(extra, wide, true)
    guard extra_read == 0 && !source.fill() else {
      raise Input("extra bytes after PPM raster")
    }
    conv_bytes = total * 4L + row_buf.length().to_int64() * 4L
    let mut at = 0
    while true {
      let step = encoder.step(
        planar,
        at,
        planar.length() - at,
        output,
        true,
      )
      at += step.consumed
      if step.produced > 0 {
        let written = Bytes::from_array(output[:step.produced])
        sink.write(written[:])
        bytes += step.produced.to_int64()
        if step.produced > high_water {
          high_water = step.produced
        }
      }
      match step.status {
        Done => break
        Failed(error) => raise error
        NeedInput => raise @jls.Truncated
        NeedOutput | RowReady => ()
      }
    }
  }
  log_line(
    "encoded-ppm width=\{frame.width} height=\{frame.height} bits=\{frame.bits} maxval=\{encoder.preset().maxval} near=\{near} pt=\{pt} ilv=\{ilv} components=3 scans=\{encoder.scan_count()} input_bytes=\{source.byte_count} output_bytes=\{bytes} core_payload_bytes=\{encoder.workspace_bytes()} host_conversion_buffer_bytes=\{conv_bytes} input_high_water=\{source.high_water} output_high_water=\{high_water}",
  )
}

///|
async fn buffer_row(
  sink : &@io.BinaryWriter,
  row : FixedArray[Int32],
  buffer : FixedArray[Byte],
  filled : Int32,
  stride : Int32,
  format : Format,
) -> (Int32, Int32, Int32) {
  let big = match format {
    RawLittle | Raw32Little | RawMapped => false
    RawBig | Raw32Big | Pgm | Ppm => true
  }
  let cap = buffer.length()
  let mut out_len = filled
  let mut position = 0
  let mut high_water = 0
  let row_len = row.length()
  while position < row_len {
    let available = row_len - position
    let per_space = (cap - out_len) / stride
    let count = if available < per_space { available } else { per_space }
    let end = position + count
    if stride == 4 {
      while position < end {
        let sample = row[position]
        for offset in 0..<4 {
          let shift = (if big { 3 - offset } else { offset }) * 8
          buffer[out_len + offset] = ((sample >> shift) & 255).to_byte()
        }
        out_len += 4
        position += 1
      }
    } else if stride == 2 {
      if big {
        while position < end {
          let sample = row[position]
          buffer[out_len] = (sample >> 8).to_byte()
          buffer[out_len + 1] = (sample & 255).to_byte()
          out_len += 2
          position += 1
        }
      } else {
        while position < end {
          let sample = row[position]
          buffer[out_len] = (sample & 255).to_byte()
          buffer[out_len + 1] = (sample >> 8).to_byte()
          out_len += 2
          position += 1
        }
      }
    } else {
      while position < end {
        buffer[out_len] = row[position].to_byte()
        out_len += 1
        position += 1
      }
    }
    if cap - out_len < stride {
      let written = Bytes::from_array(buffer[:out_len])
      sink.write(written[:])
      if out_len > high_water {
        high_water = out_len
      }
      out_len = 0
    }
  }
  // RowReady is a delivery boundary. A producer can withhold more input or
  // EOI until it receives this row, so do not retain a partial output block
  // while the decoder waits for another input byte or the host checks EOF.
  if out_len > 0 {
    let written = Bytes::from_array(buffer[:out_len])
    sink.write(written[:])
    if out_len > high_water {
      high_water = out_len
    }
    out_len = 0
  }
  (row_len * stride, out_len, high_water)
}

///|
fn reconstruction_maxval(coded_maxval : Int32, pt : Int32, mapping_selector : Int32) -> Int32 {
  if mapping_selector != 0 { 255 } else { (coded_maxval << pt).min(65535) }
}

///|
fn validate_reconstruction(row : FixedArray[Int32], maxval : Int32, pt : Int32) -> Unit raise {
  if pt != 0 {
    for sample in row {
      guard sample <= maxval else {
        raise @jls.UnsupportedFeature("point transform reconstruction exceeds output sample range")
      }
    }
  }
}

///|
fn preset_json(p : @jls.Preset) -> String {
  "{\"maxval\":\{p.maxval},\"t1\":\{p.t1},\"t2\":\{p.t2},\"t3\":\{p.t3},\"reset\":\{p.reset}}"
}

///|
fn structure_json(
  decoder : @jls.Decoder,
  st : @jls.StreamStructure,
  frame : @jls.Frame,
  preset : @jls.Preset,
  rows : Int32,
  consumed : Int64,
  workspace : Int32,
  input_peak : Int32,
  first_row_at : Int64,
) -> String {
  let comps = StringBuilder()
  comps.write_char('[')
  for i in 0..<st.frame.components.length() {
    if i > 0 {
      comps.write_char(',')
    }
    let c = st.frame.components[i]
    let cw = st.frame.component_width(i)
    let ch = st.frame.component_height(i)
    comps.write_string(
      "{\"id\":\{c.id},\"h\":\{c.h_sampling},\"v\":\{c.v_sampling},\"width\":\{cw},\"height\":\{ch}}",
    )
  }
  comps.write_char(']')

  let scans = StringBuilder()
  scans.write_char('[')
  for i in 0..<st.scans.length() {
    if i > 0 {
      scans.write_char(',')
    }
    let s = st.scans[i]
    let comp_done = if s.completed { "true" } else { "false" }
    let cids = StringBuilder()
    cids.write_char('[')
    for ci in 0..<s.component_ids.length() {
      if ci > 0 {
        cids.write_char(',')
      }
      cids.write_string("\{s.component_ids[ci]}")
    }
    cids.write_char(']')
    let cidxs = StringBuilder()
    cidxs.write_char('[')
    for ci in 0..<s.component_indices.length() {
      if ci > 0 {
        cidxs.write_char(',')
      }
      cidxs.write_string("\{s.component_indices[ci]}")
    }
    cidxs.write_char(']')
    let selectors = Array::makei(s.component_ids.length(), slot => decoder.scan_mapping_selector(i, slot))
    let mapping = if selectors.any(tid => tid != 0) {
      let values = StringBuilder()
      values.write_string(",\"mappingSelectors\":[")
      for slot in 0..<selectors.length() {
        if slot > 0 { values.write_char(',') }
        values.write_string("\{selectors[slot]}")
      }
      values.write_string("],\"mappingEntryBytes\":[")
      for slot in 0..<selectors.length() {
        if slot > 0 { values.write_char(',') }
        values.write_string("\{decoder.scan_mapping_entry_bytes(i, slot)}")
      }
      values.write_char(']')
      values.to_string()
    } else {
      ""
    }
    let ri = decoder.scan_restart_interval(i).unwrap_or(0L)
    let restart = if ri == 0L { "" } else {
      ",\"restartInterval\":\{ri},\"restartCount\":\{decoder.scan_restart_count(i)}"
    }
    scans.write_string(
      "{\"scanIndex\":\{s.scan_index},\"componentIndex\":\{s.component_index},\"componentId\":\{s.component_id},\"componentIndices\":\{cidxs.to_string()},\"componentIds\":\{cids.to_string()},\"near\":\{s.near},\"interleave\":\{s.interleave},\"pointTransform\":\{s.point_transform}\{mapping}\{restart},\"preset\":\{preset_json(s.preset)},\"headerOffset\":\{s.header_offset},\"entropyOffset\":\{s.entropy_offset},\"endOffset\":\{s.end_offset},\"rows\":\{s.rows_decoded},\"completed\":\{comp_done}}",
    )
  }
  scans.write_char(']')

  let markers = StringBuilder()
  markers.write_char('[')
  for i in 0..<st.markers.length() {
    if i > 0 {
      markers.write_char(',')
    }
    let m = st.markers[i]
    markers.write_string(
      "{\"code\":\{m.code},\"offset\":\{m.offset},\"length\":\{m.length},\"scanIndex\":\{m.scan_index},\"detail\":\{m.detail}}",
    )
  }
  markers.write_char(']')

  let first_near = if st.scans.length() > 0 { st.scans[0].near } else { frame.near }
  let first_preset = if st.scans.length() > 0 { st.scans[0].preset } else { preset }
  let ilv = if st.scans.length() > 0 { st.scans[0].interleave } else { 0 }
  let pt = if st.scans.length() > 0 { st.scans[0].point_transform } else { 0 }
  let deferred_bytes = decoder.deferred_scan_peak_bytes()
  let deferred_payload = if deferred_bytes > 0 {
    "\"deferredScanPeakBytes\":\{deferred_bytes},"
  } else {
    ""
  }
  "{\"width\":\{st.frame.width},\"height\":\{st.frame.height},\"bits\":\{st.frame.bits}," +
  "\"maxval\":\{first_preset.maxval},\"near\":\{first_near},\"rows\":\{rows}," +
  "\"samples\":\{st.frame.total_samples()}," +
  "\"componentCount\":\{st.frame.components.length()},\"components\":\{comps.to_string()}," +
  "\"scanCount\":\{st.scans.length()},\"interleave\":\{ilv},\"pointTransform\":\{pt}," +
  "\"soiOffset\":\{st.soi_offset},\"sofOffset\":\{st.sof_offset},\"sofLength\":\{st.sof_length},\"eoiOffset\":\{st.eoi_offset}," +
  "\"scans\":\{scans.to_string()},\"markers\":\{markers.to_string()}," +
  "\"preset\":\{preset_json(first_preset)}," +
  "\"inputBytes\":\{consumed},\"corePayloadBytes\":\{workspace}," +
  deferred_payload +
  "\"inputPeakBytes\":\{input_peak},\"firstRowInputConsumed\":\{first_row_at}}\n"
}

///|
async fn decode_stream(
  source : Source,
  sink : &@io.BinaryWriter?,
  format : Format,
  chunk : Int32,
  operation : String,
  limits : @jls.Limits,
  json~ : Bool = false,
  external_tables~ : @jls.TableContext? = None,
  allow_height_redefinition~ : Bool = false,
) -> Unit {
  let mapped_bytes = format is RawMapped
  let decoder = @jls.Decoder::new(
    limits, opaque_mapping=mapped_bytes || sink is None,
    external_tables~, allow_height_redefinition~,
  )
  let raw32 = format is Raw32Little || format is Raw32Big || mapped_bytes
  let output = FixedArray::make(chunk.max(if raw32 { 4 } else { 2 }), b'\x00')
  let mut out_len = 0
  let mut rows = 0
  let mut bytes = 0L
  let mut consumed = 0L
  let mut first_row_at = 0L
  let mut high_water = 0
  let mut conv_bytes = 0L
  let mut ppm_planes : FixedArray[Int32] = []
  let mut ppm_maxval = 0
  let mut ppm_width = 0
  let mut ppm_height = 0
  let mut input = b""
  let mut position = 0
  let mut eof = false
  let mut can_refill = true
  while true {
    // A row event may leave enough entropy state inside the decoder to emit
    // another row without reading from the source. Refill only after the
    // decoder explicitly reports NeedInput.
    if position == input.length() && !eof && can_refill {
      eof = !source.fill()
      input = Bytes::from_array(source.buffer[:source.length])
      source.position = source.length
      position = 0
    }
    let step = decoder.step(input, position, input.length() - position, eof)
    position += step.consumed
    consumed += step.consumed.to_int64()
    can_refill = step.status is NeedInput
    match step.status {
      RowReady => {
        guard decoder.frame() is Some(frame) else {
          raise Input("missing frame")
        }
        guard decoder.frame_info() is Some(frame_info) else {
          raise Input("missing frame info")
        }
        guard decoder.preset() is Some(preset) else {
          raise Input("missing scan parameters")
        }
        if rows == 0 {
          first_row_at = consumed
        }
        if sink is Some(sink) && decoder.current_row_mapping_entry_bytes() > 1 {
          if out_len > 0 {
            let pending = Bytes::from_array(output[:out_len])
            sink.write(pending[:])
            high_water = high_water.max(out_len)
            out_len = 0
          }
          let row = decoder.opaque_row()
          for offset = 0; offset < row.length(); offset = offset + chunk {
            let end = (offset + chunk).min(row.length())
            let piece = Bytes::from_array(row[offset:end])
            sink.write(piece[:])
            high_water = high_water.max(piece.length())
          }
          bytes += row.length().to_int64()
        } else if sink is Some(sink) {
          let pt = decoder.current_scan().map(scan => scan.point_transform).unwrap_or(0)
          let output_maxval = reconstruction_maxval(preset.maxval, pt, decoder.current_row_mapping_selector())
          let row = decoder.row()
          let sample_bytes = if raw32 {
            4
          } else {
            let destination_maxval = if format is Pgm || format is Ppm {
              output_maxval
            } else if frame.bits > 8 {
              65535
            } else {
              255
            }
            validate_reconstruction(row, destination_maxval, pt)
            if destination_maxval > 255 { 2 } else { 1 }
          }
          let comp_count = frame_info.components.length()
          if rows == 0 {
            if format is Pgm {
              guard comp_count == 1 else {
                raise Input("PGM P5 output requires a single component; use decode-pgms or ppm")
              }
              let header = @utf8.encode(
                "P5\n\{frame.width} \{frame.height}\n\{output_maxval}\n"[:],
              )
              sink.write(header[:])
              bytes += header.length().to_int64()
            } else if format is Ppm {
              guard comp_count == 3 else {
                raise Input("PPM P6 output requires 3 components")
              }
              for ci in 0..<comp_count {
                guard frame_info.component_width(ci) == frame.width &&
                  frame_info.component_height(ci) == frame.height else {
                  raise Input("PPM requires equal-size components. Use decode-pgms for sampled components")
                }
              }
              let total = @jls.checked_total_samples(frame.width, frame.height, 3)
              guard total <= 2_147_483_647L else {
                raise @jls.ResourceLimit("PPM conversion buffer exceeds array index limit")
              }
              ppm_planes = FixedArray::make(total.to_int(), 0)
              conv_bytes = total * 4L
              ppm_width = frame.width
              ppm_height = frame.height
            }
          }
          if format is Ppm {
            if output_maxval > ppm_maxval {
              ppm_maxval = output_maxval
            }
            let row_idx = decoder.current_row()
            let ci = decoder.current_component_index()
            let base = ci * ppm_width * ppm_height +
              row_idx * ppm_width
            for x in 0..<ppm_width {
              ppm_planes[base + x] = row[x]
            }
          } else {
            let (count, next_len, peak) = buffer_row(
              sink,
              row,
              output,
              out_len,
              sample_bytes,
              format,
            )
            out_len = next_len
            bytes += count.to_int64()
            if peak > high_water {
              high_water = peak
            }
          }
        }
        rows += 1
      }
      Done => {
        guard position == input.length() && !source.fill() else {
          raise Input("trailing bytes after EOI")
        }
        if sink is Some(sink) {
          if format is Ppm {
            let maxv = if ppm_maxval > 0 { ppm_maxval } else { 255 }
            let header = @utf8.encode(
              "P6\n\{ppm_width} \{ppm_height}\n\{maxv}\n"[:],
            )
            sink.write(header[:])
            bytes += header.length().to_int64()
            let stride = if maxv > 255 { 2 } else { 1 }
            let plane_len = ppm_width * ppm_height
            let inter_row = FixedArray::make(ppm_width * 3, 0)
            conv_bytes += inter_row.length().to_int64() * 4L
            for y in 0..<ppm_height {
              let row_off = y * ppm_width
              for x in 0..<ppm_width {
                let idx = x * 3
                inter_row[idx] = ppm_planes[row_off + x]
                inter_row[idx + 1] = ppm_planes[plane_len + row_off + x]
                inter_row[idx + 2] = ppm_planes[2 * plane_len + row_off + x]
              }
              let (count, next_len, peak) = buffer_row(
                sink, inter_row, output, out_len, stride, Ppm,
              )
              out_len = next_len
              bytes += count.to_int64()
              if peak > high_water {
                high_water = peak
              }
            }
          }
          if out_len > 0 {
            let written = Bytes::from_array(output[:out_len])
            sink.write(written[:])
            if out_len > high_water {
              high_water = out_len
            }
            out_len = 0
          }
        }
        break
      }
      Failed(error) => raise error
      NeedInput => ()
      NeedOutput => raise Input("unexpected decoder status")
    }
  }
  guard decoder.frame() is Some(frame) else { raise Input("missing frame") }
  guard decoder.frame_info() is Some(frame_info) else { raise Input("missing frame info") }
  guard decoder.preset() is Some(preset) else { raise Input("missing scan parameters") }
  guard decoder.structure() is Some(st) else { raise Input("missing stream structure") }
  let workspace = decoder.workspace_bytes()
  if json {
    let report = structure_json(
      decoder, st, frame, preset, rows, consumed, workspace, source.high_water, first_row_at,
    )
    @stdio.stdout.text.write(report[:])
  } else {
    let sample_storage = if mapped_bytes {
      " output_layout=delivery-order-mapped-bytes"
    } else if raw32 {
      " output_sample_bytes=4"
    } else {
      ""
    }
    log_line(
      "\{operation} \{describe(frame, preset)} components=\{frame_info.components.length()} scans=\{st.scans.length()} rows=\{rows} input_bytes=\{consumed} output_bytes=\{bytes} first_row_at=\{first_row_at} core_payload_bytes=\{workspace} host_conversion_buffer_bytes=\{conv_bytes} input_high_water=\{source.high_water} output_high_water=\{high_water}\{sample_storage}",
    )
  }
}

///|
fn parse_chunk(args : ArrayView[String], index : Int32) -> Int32 raise {
  if index >= args.length() {
    return 65536
  }
  let chunk = @string.parse_int(args[index][:])
  guard chunk >= 1 && chunk <= 1048576 else {
    raise Usage("CHUNK must be in 1..1048576")
  }
  chunk
}

///|
fn parse_restart_interval(value : String) -> Int64 raise {
  let interval = @string.parse_int64(value[:]) catch {
    _ => raise Usage("--restart must be an integer in 0..4294967295")
  }
  guard interval >= 0L && interval <= 4294967295L else {
    raise Usage("--restart must be an integer in 0..4294967295")
  }
  interval
}

///|
fn parse_encode_options(
  args : ArrayView[String],
  start : Int32,
  pgm : Bool,
  allow_ilv~ : Bool = false,
) -> (Format, Int32, Int32, Int32, @jls.Preset, Int64) raise {
  let mut index = start
  let mut format = RawLittle
  if !pgm && index < args.length() && !args[index].has_prefix("--") {
    format = parse_format(args[index])
    index += 1
    guard !(format is Pgm) else { raise Usage("use encode-pgm for P5 input") }
  }
  let mut chunk = 65536
  if index < args.length() && !args[index].has_prefix("--") {
    chunk = parse_chunk(args, index)
    index += 1
  }
  let mut ilv = 0
  let mut pt = 0
  let mut restart_interval = 0L
  let mut preset = @jls.Preset::defaults()
  let mut seen = 0
  while index < args.length() {
    guard index + 1 < args.length() else { raise Usage("missing preset flag value") }
    let flag = args[index]
    if flag == "--restart" {
      guard (seen & 128) == 0 else { raise Usage("duplicate --restart flag") }
      seen = seen | 128
      restart_interval = parse_restart_interval(args[index + 1])
      index += 2
      continue
    }
    let value = @string.parse_int(args[index + 1][:])
    if allow_ilv && flag == "--ilv" {
      guard (seen & 32) == 0 else { raise Usage("duplicate --ilv flag") }
      guard value >= 0 && value <= 2 else { raise Usage("--ilv must be 0, 1 or 2") }
      seen = seen | 32
      ilv = value
      index += 2
      continue
    }
    if flag == "--pt" {
      guard (seen & 64) == 0 else { raise Usage("duplicate --pt flag") }
      guard value >= 0 && value <= 15 else { raise Usage("--pt must be in 0..15") }
      seen = seen | 64
      pt = value
      index += 2
      continue
    }
    guard value >= 0 && value <= 65535 else {
      raise @jls.InvalidArgument("preset flag is outside 0..65535")
    }
    let (bit, next) = match flag {
      "--maxval" if !pgm && value > 0 => (1, { ..preset, maxval: value })
      "--t1" => (2, { ..preset, t1: value })
      "--t2" => (4, { ..preset, t2: value })
      "--t3" => (8, { ..preset, t3: value })
      "--reset" => (16, { ..preset, reset: value })
      _ => raise Usage("invalid preset flag or MAXVAL")
    }
    guard (seen & bit) == 0 else { raise Usage("duplicate preset flag") }
    seen = seen | bit
    preset = next
    index += 2
  }
  (format, chunk, ilv, pt, preset, restart_interval)
}

///|
async fn dispatch(args : ArrayView[String]) -> Unit {
  match args {
    ["encode", width, height, bits, near, input, output, ..] => {
      let frame : @jls.Frame = {
        width: @string.parse_int(width[:]),
        height: @string.parse_int(height[:]),
        bits: @string.parse_int(bits[:]),
        near: @string.parse_int(near[:]),
      }
      let (options, limits, _, _) = extract_image_options(args, 7)
      let (format, chunk, _, pt, preset, restart_interval) = parse_encode_options(options[:], 7, false)
      guard !(format is Ppm) else { raise Usage("use encode-ppm for P6 input") }
      with_reader(input, reader => {
        with_writer(output, writer => {
          encode_stream(
            Source::new(reader, chunk),
            writer,
            frame,
            format is RawBig,
            chunk,
            preset,
            pt,
            limits,
            restart_interval~,
          )
        })
      })
    }
    ["encode-scans", config, output, ..] => {
      let (positional, limits, _, _) = extract_image_options(args, 3)
      guard positional.length() <= 4 else { raise Usage(help) }
      encode_scans_config(config, output, parse_chunk(positional[:], 3), limits)
    }
    ["plan-raster-scans", request] => plan_raster_exchange(request)
    ["encode-planar", w_s, h_s, b_s, c_s, n_s, input, output, ..] => {
      let (options, limits, table_path, _) = extract_image_options(args, 8, allow_table=true)
      let args = options[:]
      let width = @string.parse_int(w_s[:])
      let height = @string.parse_int(h_s[:])
      let bits = @string.parse_int(b_s[:])
      let comp_count = @string.parse_int(c_s[:])
      guard comp_count >= 1 && comp_count <= 255 else {
        raise @jls.InvalidArgument("component count must be in 1..255")
      }
      let default_near = @string.parse_int(n_s[:])
      let mut index = 8
      let mut format = RawLittle
      if index < args.length() && !args[index].has_prefix("--") {
        format = parse_format(args[index])
        index += 1
        guard format is RawLittle || format is RawBig else {
          raise Usage("encode-planar requires raw-le or raw-be")
        }
      }
      let mut chunk = 65536
      if index < args.length() && !args[index].has_prefix("--") {
        chunk = parse_chunk(args, index)
        index += 1
      }
      let mut ilv = 0
      let mut preset = @jls.Preset::defaults()
      let mut comp_ids : Array[Int32]? = None
      let mut scan_order : Array[Int32]? = None
      let mut scan_near : Array[Int32]? = None
      let mut scan_pt : Array[Int32]? = None
      let mut mapping_selectors : Array[Int32]? = None
      let mapping_definitions : Array[(Int32, Int32, Int32, String)] = []
      let mut default_pt = 0
      let mut restart_interval = 0L
      let mut seen = 0
      let mut defer_height = false
      let mut use_spool = false
      let mut spool_input_limit : Int64? = None
      let mut spool_staging_limit : Int64? = None
      let mut spool_directory : String? = None
      let mut spool_timeout : Int32? = None
      while index < args.length() {
        let flag = args[index]
        if flag == "--dnl" {
          guard !defer_height else { raise Usage("duplicate --dnl flag") }
          defer_height = true
          index += 1
          continue
        }
        guard index + 1 < args.length() else { raise Usage("missing flag value") }
        let raw_val = args[index + 1]
        match flag {
          "--input-policy" => {
            guard !use_spool && raw_val == "spool" else {
              raise Usage("--input-policy must be specified once as spool")
            }
            use_spool = true
          }
          "--max-input-bytes" => {
            guard spool_input_limit is None else { raise Usage("duplicate --max-input-bytes") }
            spool_input_limit = Some(parse_spool_bytes(raw_val))
          }
          "--max-staging-bytes" => {
            guard spool_staging_limit is None else { raise Usage("duplicate --max-staging-bytes") }
            spool_staging_limit = Some(parse_spool_bytes(raw_val))
          }
          "--staging-directory" => {
            guard spool_directory is None && !raw_val.is_empty() else {
              raise Usage("--staging-directory must be specified once with a nonempty path")
            }
            spool_directory = Some(raw_val)
          }
          "--input-timeout-ms" => {
            guard spool_timeout is None else { raise Usage("duplicate --input-timeout-ms") }
            let timeout = @string.parse_int(raw_val[:])
            guard timeout > 0 else { raise Usage("--input-timeout-ms must be positive") }
            spool_timeout = Some(timeout)
          }
          "--comp-ids" => comp_ids = Some(parse_int_list(raw_val))
          "--scan-order" => scan_order = Some(parse_int_list(raw_val))
          "--scan-near" => scan_near = Some(parse_int_list(raw_val))
          "--mapping-selectors" => {
            guard mapping_selectors is None else { raise Usage("duplicate --mapping-selectors") }
            mapping_selectors = Some(parse_int_list(raw_val))
          }
          "--scan-table" => mapping_definitions.push(parse_scan_table(raw_val, false))
          "--scan-wide-table" => mapping_definitions.push(parse_scan_table(raw_val, true))
          "--restart" => {
            guard (seen & 128) == 0 else { raise Usage("duplicate --restart flag") }
            seen = seen | 128
            restart_interval = parse_restart_interval(raw_val)
          }
          "--scan-pt" => {
            guard scan_pt is None else { raise Usage("duplicate --scan-pt flag") }
            scan_pt = Some(parse_int_list(raw_val))
          }
          "--pt" => {
            guard (seen & 64) == 0 else { raise Usage("duplicate --pt flag") }
            seen = seen | 64
            default_pt = @string.parse_int(raw_val[:])
            guard default_pt >= 0 && default_pt <= 15 else { raise Usage("--pt must be in 0..15") }
          }
          "--ilv" => {
            ilv = @string.parse_int(raw_val[:])
            guard ilv >= 0 && ilv <= 2 else { raise Usage("--ilv must be 0, 1 or 2") }
          }
          _ => {
            let value = @string.parse_int(raw_val[:])
            guard value >= 0 && value <= 65535 else {
              raise @jls.InvalidArgument("preset flag is outside 0..65535")
            }
            let (bit, next) = match flag {
              "--maxval" if value > 0 => (1, { ..preset, maxval: value })
              "--t1" => (2, { ..preset, t1: value })
              "--t2" => (4, { ..preset, t2: value })
              "--t3" => (8, { ..preset, t3: value })
              "--reset" => (16, { ..preset, reset: value })
              _ => raise Usage("invalid option for encode-planar")
            }
            guard (seen & bit) == 0 else { raise Usage("duplicate preset flag") }
            seen = seen | bit
            preset = next
          }
        }
        index += 2
      }
      if use_spool {
        guard ilv == 1 || ilv == 2 else { raise Usage("planar spool requires ILV=1 or ILV=2") }
      } else {
        guard spool_input_limit is None && spool_staging_limit is None &&
          spool_directory is None && spool_timeout is None else {
          raise Usage("spool options require --input-policy spool")
        }
      }
      let ids = match comp_ids {
        Some(list) => list
        None => Array::makei(comp_count, i => i + 1)
      }
      guard ids.length() == comp_count else {
        raise @jls.InvalidArgument("component IDs count mismatch")
      }
      let order = match scan_order {
        Some(list) => list
        None => ids
      }
      guard order.length() == comp_count else {
        raise @jls.InvalidArgument("scan order count mismatch")
      }
      let nears = match scan_near {
        Some(list) => list
        None => Array::make(comp_count, default_near)
      }
      if ilv == 0 {
        guard nears.length() == comp_count else {
          raise @jls.InvalidArgument("scan NEAR count mismatch")
        }
      } else {
        guard nears.length() == 1 || nears.length() == comp_count else {
          raise @jls.InvalidArgument("interleaved scan requires one shared NEAR")
        }
        for value in nears {
          guard value == nears[0] else {
            raise @jls.InvalidArgument("interleaved scan requires one shared NEAR")
          }
        }
      }
      let transforms = match scan_pt {
        Some(list) => list
        None => Array::make(comp_count, default_pt)
      }
      if ilv == 0 {
        guard transforms.length() == comp_count else {
          raise @jls.InvalidArgument("scan Pt count mismatch")
        }
      } else {
        guard transforms.length() == 1 || transforms.length() == comp_count else {
          raise @jls.InvalidArgument("interleaved scan requires one shared Pt")
        }
        for value in transforms {
          guard value == transforms[0] else {
            raise @jls.InvalidArgument("interleaved scan requires one shared Pt")
          }
        }
      }
      let components : Array[@jls.ComponentSpec] = []
      for id in ids {
        components.push({ id, h_sampling: 1, v_sampling: 1 })
      }
      let frame_info : @jls.FrameInfo = { width, height, bits, components }
      let mapping_tables = load_scan_mappings(comp_count, ilv, mapping_selectors, mapping_definitions)
      let external_tables = read_external_tables(table_path, chunk)
      if ilv == 0 {
        let scans : Array[@jls.MultiScanSpec] = []
        for i in 0..<comp_count {
          scans.push({
            component_ids: [order[i]],
            interleave: 0,
            near: nears[i],
            point_transform: transforms[i],
            preset,
          })
        }
        let encoder = @jls.Encoder::new_scans(
          frame_info,
          scans,
          limits,
          mapping_tables~,
          external_tables~,
          restart_intervals=Array::make(scans.length(), restart_interval),
          defer_height~,
        )
        with_reader(input, reader => {
          with_writer(output, writer => {
            encode_with_encoder(
              encoder,
              Source::new(reader, chunk),
              writer,
              bits,
              format is RawBig,
              chunk,
              near=nears[0],
              pt=transforms[0],
            )
          })
        })
      } else {
        let scans : Array[@jls.MultiScanSpec] = [
          {
            component_ids: order,
            interleave: ilv,
            near: nears[0],
            point_transform: transforms[0],
            preset,
          },
        ]
        let encoder = @jls.Encoder::new_scans(
          frame_info,
          scans,
          limits,
          mapping_tables~,
          external_tables~,
          restart_intervals=[restart_interval],
          defer_height~,
        )
        let big = format is RawBig
        if use_spool {
          let settings : PlanarSpoolOptions = {
            directory: spool_directory,
            input_limit: spool_input_limit.unwrap_or(536_870_912L),
            staging_limit: spool_staging_limit.unwrap_or(536_870_912L),
            input_timeout: spool_timeout.unwrap_or(300_000),
          }
          let report = with_planar_spool(input, frame_info, settings, chunk, (file, stats) => {
            encode_positioned_planar(encoder, file, output, order, ilv, nears[0], transforms[0], big, chunk, spool=stats)
          })
          log_line(report)
          return
        }
        with_planar_input(input, file => {
          log_line(encode_positioned_planar(encoder, file, output, order, ilv, nears[0], transforms[0], big, chunk))
        }, reader => {
          let total = frame_info.total_samples()
          guard total <= 2_147_483_647L else {
            raise @jls.ResourceLimit("planar conversion buffer exceeds array index limit")
          }
          let planar = FixedArray::make(total.to_int(), 0)
          let src = Source::new(reader, chunk)
          let wide = bits > 8
          let got = src.samples(planar, wide, big)
          guard got == planar.length() else { raise Input("truncated raw planes") }
          guard src.samples(FixedArray::make(1, 0), wide, big) == 0 && !src.fill() else {
            raise Input("extra samples after raw planes")
          }
          let plane_len = width * height
          let component_offsets = order.map(cid => {
            frame_info.find_component(cid).unwrap() * plane_len
          })
          with_writer(output, writer => {
            let out_buf = FixedArray::make(chunk, b'\x00')
            // Convert a small frame in a single block. For large ILV=2 frames
            // retain at most one pixel-interleaved row of scratch.
            let block_rows = if total <= 65536L { height } else { 1 }
            let staging = if block_rows > 1 || ilv == 2 {
              FixedArray::make(width * comp_count * block_rows, 0)
            } else {
              []
            }
            let mut out_bytes = 0L
            let mut high_water = 0
            if staging.length() == 0 {
              // Each ILV=1 component row is contiguous in the source planes.
              for y in 0..<height {
                for slot in 0..<component_offsets.length() {
                  let (bytes, peak) = encode_input(
                    encoder, writer, planar, out_buf,
                    y == height - 1 && slot == component_offsets.length() - 1,
                    start=component_offsets[slot] + y * width, count=width,
                  )
                  out_bytes += bytes
                  high_water = high_water.max(peak)
                }
              }
            } else {
              let mut y = 0
              while y < height {
                let rows = block_rows.min(height - y)
                let row_samples = width * comp_count
                for row in 0..<rows {
                  for slot in 0..<component_offsets.length() {
                    let src = component_offsets[slot] + (y + row) * width
                    let dst = row * row_samples
                    if ilv == 1 {
                      for x in 0..<width {
                        staging[dst + slot * width + x] = planar[src + x]
                      }
                    } else {
                      for x in 0..<width {
                        staging[dst + x * comp_count + slot] = planar[src + x]
                      }
                    }
                  }
                }
                y += rows
                let (bytes, peak) = encode_input(
                  encoder, writer, staging, out_buf, y == height,
                  count=rows * row_samples,
                )
                out_bytes += bytes
                high_water = high_water.max(peak)
              }
            }
            let planar_bytes = total * 4L
            let staging_bytes = staging.length().to_int64() * 4L
            let conv_bytes = planar_bytes + staging_bytes
            log_line(
              "encoded width=\{width} height=\{height} bits=\{bits} maxval=\{encoder.preset().maxval} near=\{nears[0]} pt=\{transforms[0]} ilv=\{ilv} components=\{comp_count} scans=1 input_bytes=\{src.byte_count} output_bytes=\{out_bytes} core_payload_bytes=\{encoder.workspace_bytes()} host_conversion_buffer_bytes=\{conv_bytes} host_planar_buffer_bytes=\{planar_bytes} host_reorder_staging_bytes=\{staging_bytes} input_high_water=\{src.high_water} output_high_water=\{high_water}",
            )
          })
        })
      }
    }
    ["encode-pgm", near, input, output, ..] => {
      let near = @string.parse_int(near[:])
      let (options, limits, _, _) = extract_image_options(args, 4)
      let (_, chunk, _, pt, preset, restart_interval) = parse_encode_options(options[:], 4, true)
      with_reader(input, reader => {
        let source = Source::new(reader, chunk)
        let (frame, maxval) = read_pgm(source, near)
        let preset = if pt != 0 || maxval == frame.maxval() { preset } else { { ..preset, maxval, } }
        with_writer(output, writer => {
          encode_stream(source, writer, frame, true, chunk, preset, pt, limits, source_maxval=maxval, restart_interval~)
        })
      })
    }
    ["encode-ppm", near_s, input, output, ..] => {
      let near = @string.parse_int(near_s[:])
      let (options, limits, _, _) = extract_image_options(args, 4)
      let (_, chunk, ilv, pt, preset, restart_interval) = parse_encode_options(
        options[:],
        4,
        true,
        allow_ilv=true,
      )
      with_reader(input, reader => {
        let source = Source::new(reader, chunk)
        let (frame_info, maxval) = read_ppm(source, near)
        with_writer(output, writer => {
          encode_ppm_stream(
            source,
            writer,
            frame_info,
            maxval,
            near,
            chunk,
            ilv,
            pt,
            preset,
            restart_interval,
            limits,
          )
        })
      })
    }
    ["encode-pgms", near_s, output, ..] => {
      let (options, limits, _, _) = extract_image_options(args, 3)
      let args = options[:]
      let near = @string.parse_int(near_s[:])
      let mut index = 3
      let mut chunk = 65536
      let mut ilv = 0
      let mut pt = 0
      let mut restart_interval = 0L
      let mut preset = @jls.Preset::defaults()
      let mut sampling : Array[(Int32, Int32)]? = None
      let mut seen = 0
      let inputs : Array[String] = []
      while index < args.length() {
        let token = args[index]
        if token.has_prefix("--") {
          guard index + 1 < args.length() else { raise Usage("missing flag value") }
          if token == "--sampling" {
            guard sampling is None else { raise Usage("duplicate --sampling") }
            sampling = Some(parse_sampling(args[index + 1]))
            index += 2
            continue
          }
          if token == "--restart" {
            guard (seen & 128) == 0 else { raise Usage("duplicate --restart flag") }
            seen = seen | 128
            restart_interval = parse_restart_interval(args[index + 1])
            index += 2
            continue
          }
          let value = @string.parse_int(args[index + 1][:])
          match token {
            "--chunk" => {
              guard value >= 1 && value <= 1048576 else {
                raise Usage("CHUNK must be in 1..1048576")
              }
              chunk = value
            }
            "--ilv" => {
              guard value >= 0 && value <= 2 else { raise Usage("--ilv must be 0, 1 or 2") }
              ilv = value
            }
            "--pt" => {
              guard (seen & 64) == 0 else { raise Usage("duplicate --pt flag") }
              guard value >= 0 && value <= 15 else { raise Usage("--pt must be in 0..15") }
              seen = seen | 64
              pt = value
            }
            "--t1" => {
              guard (seen & 2) == 0 else { raise Usage("duplicate preset flag") }
              seen = seen | 2
              preset = { ..preset, t1: value }
            }
            "--t2" => {
              guard (seen & 4) == 0 else { raise Usage("duplicate preset flag") }
              seen = seen | 4
              preset = { ..preset, t2: value }
            }
            "--t3" => {
              guard (seen & 8) == 0 else { raise Usage("duplicate preset flag") }
              seen = seen | 8
              preset = { ..preset, t3: value }
            }
            "--reset" => {
              guard (seen & 16) == 0 else { raise Usage("duplicate preset flag") }
              seen = seen | 16
              preset = { ..preset, reset: value }
            }
            _ => raise Usage("invalid option for encode-pgms")
          }
          index += 2
        } else {
          inputs.push(token)
          index += 1
        }
      }
      guard inputs.length() >= 1 && inputs.length() <= 255 else {
        raise Usage("encode-pgms requires 1..255 input PGM files")
      }
      guard ilv == 0 || (inputs.length() >= 2 && inputs.length() <= 4) else {
        raise Usage("interleaved encoding requires 2..4 input PGM files")
      }
      let factors = match sampling {
        Some(values) => values
        None => Array::make(inputs.length(), (1, 1))
      }
      guard factors.length() == inputs.length() else {
        raise Usage("--sampling factor count must match the number of input PGMs")
      }
      let sources : Array[(String, @jls.Frame, Int32)] = []
      let components : Array[@jls.ComponentSpec] = []
      let mut width = 0
      let mut height = 0
      let mut max_bits = 2
      for i in 0..<inputs.length() {
        let path = inputs[i]
        let file = @fs.open(path[:], mode=ReadOnly)
        let (f, mv) = {
          defer file.close()
          let s = Source::new(file, 4096)
          read_pgm(s, near)
        }
        guard f.width > 0 && f.height > 0 else {
          raise Input("component PGM dimensions must be positive")
        }
        guard f.width <= limits.max_width && f.height <= limits.max_height else {
          raise @jls.ResourceLimit("component PGM dimensions exceed limits")
        }
        width = width.max(f.width)
        height = height.max(f.height)
        if f.bits > max_bits {
          max_bits = f.bits
        }
        sources.push((path, f, mv))
        let (h, v) = factors[i]
        components.push({ id: i + 1, h_sampling: h, v_sampling: v })
      }
      let frame_info : @jls.FrameInfo = { width, height, bits: max_bits, components }
      for i in 0..<sources.length() {
        let (path, f, _) = sources[i]
        let cw = frame_info.component_width(i)
        let ch = frame_info.component_height(i)
        guard f.width == cw && f.height == ch else {
          raise Input("component PGM \{path} is \{f.width}x\{f.height}, expected \{cw}x\{ch} from H/V")
        }
      }
      if ilv == 0 {
        let scans : Array[@jls.MultiScanSpec] = []
        for i in 0..<sources.length() {
          let (_, _, mv) = sources[i]
          let scan_preset = if pt != 0 || mv == frame_info.maxval() {
            preset
          } else {
            { ..preset, maxval: mv }
          }
          scans.push({
            component_ids: [i + 1],
            interleave: 0,
            near,
            point_transform: pt,
            preset: scan_preset,
          })
        }
        let encoder = @jls.Encoder::new_scans(
          frame_info,
          scans,
          limits,
          restart_intervals=Array::make(scans.length(), restart_interval),
        )
        with_writer(output, writer => {
          let out_buf = FixedArray::make(chunk, b'\x00')
          let mut total_out = 0L
          let mut total_in = 0L
          let mut in_peak = 0
          let mut out_peak = 0
          for i in 0..<sources.length() {
            let (path, geometry, mv) = sources[i]
            let wide = mv > 255
            let row = FixedArray::make(geometry.width, 0)
            let file = @fs.open(path[:], mode=ReadOnly)
            defer file.close()
            let src = Source::new(file, chunk)
            let _ = read_pgm(src, near)
            for _ in 0..<geometry.height {
              guard src.pnm_samples(row, wide, true, mv) == row.length() else {
                raise Input("truncated component PGM")
              }
              let (written, peak) = encode_input(
                encoder, writer, row, out_buf, false,
              )
              total_out += written
              out_peak = out_peak.max(peak)
            }
            guard !src.fill() else { raise Input("extra samples in component PGM") }
            total_in += src.byte_count
            if src.high_water > in_peak {
              in_peak = src.high_water
            }
          }
          let (written, peak) = encode_input(encoder, writer, [], out_buf, true)
          total_out += written
          out_peak = out_peak.max(peak)
          log_line(
            "encoded-pgms width=\{width} height=\{height} bits=\{max_bits} near=\{near} pt=\{pt} ilv=0 components=\{sources.length()} scans=\{sources.length()} input_bytes=\{total_in} output_bytes=\{total_out} core_payload_bytes=\{encoder.workspace_bytes()} host_conversion_buffer_bytes=0 host_row_buffer_bytes=\{width.to_int64() * 4L} input_high_water=\{in_peak} output_high_water=\{out_peak}",
          )
        })
      } else {
        let first_mv = sources[0].2
        if ilv == 2 || sampling is Some(_) {
          for source in sources {
            guard source.2 == first_mv else {
              raise Input("interleaved PGM inputs require the same MAXVAL")
            }
          }
        }
        let scan_preset = if pt != 0 || first_mv == frame_info.maxval() {
          preset
        } else {
          { ..preset, maxval: first_mv }
        }
        let ids : Array[Int32] = Array::makei(sources.length(), i => i + 1)
        let encoder = @jls.Encoder::new_scans(
          frame_info,
          [
            {
              component_ids: ids,
              interleave: ilv,
              near,
              point_transform: pt,
              preset: scan_preset,
            },
          ],
          limits,
          restart_intervals=[restart_interval],
        )
        with_writer(output, writer => {
          let files : Array[@fs.File?] = Array::make(sources.length(), None)
          let srcs : Array[Source] = []
          let row_bufs : Array[FixedArray[Int32]] = []
          let wides : Array[Bool] = []
          defer {
            for i in 0..<files.length() {
              if files[i] is Some(f) {
                f.close()
                files[i] = None
              }
            }
          }
          for i in 0..<sources.length() {
            let (path, geometry, mv) = sources[i]
            let f = @fs.open(path[:], mode=ReadOnly)
            files[i] = Some(f)
            let s = Source::new(f, chunk)
            let _ = read_pgm(s, near)
            srcs.push(s)
            row_bufs.push(FixedArray::make(geometry.width, 0))
            wides.push(mv > 255)
          }
          let out_buf = FixedArray::make(chunk, b'\x00')
          let mut total_out = 0L
          let mut out_peak = 0
          let packed = if ilv == 2 {
            FixedArray::make(sources[0].1.width * sources.length(), 0)
          } else {
            []
          }
          if ilv == 1 {
            let max_v = frame_info.max_v_sampling()
            let groups = (height + max_v - 1) / max_v
            for mcu in 0..<groups {
              for ci in 0..<sources.length() {
                let row = row_bufs[ci]
                let v = components[ci].v_sampling
                let first = mcu * v
                let last = (first + v).min(sources[ci].1.height)
                for _ in first..<last {
                  guard srcs[ci].pnm_samples(row, wides[ci], true, sources[ci].2) == row.length() else {
                    raise Input("truncated component PGM")
                  }
                  let (written, peak) = encode_input(
                    encoder, writer, row, out_buf, false,
                  )
                  total_out += written
                  out_peak = out_peak.max(peak)
                }
              }
            }
          } else {
            let geometry = sources[0].1
            for _ in 0..<geometry.height {
              for ci in 0..<sources.length() {
                let row = row_bufs[ci]
                guard srcs[ci].pnm_samples(row, wides[ci], true, sources[ci].2) == row.length() else {
                  raise Input("truncated component PGM")
                }
              }
              for x in 0..<geometry.width {
                for ci in 0..<sources.length() {
                  packed[x * sources.length() + ci] = row_bufs[ci][x]
                }
              }
              let (written, peak) = encode_input(
                encoder, writer, packed, out_buf, false,
              )
              total_out += written
              out_peak = out_peak.max(peak)
            }
          }
          for s in srcs {
            guard !s.fill() else { raise Input("extra samples in component PGM") }
          }
          let (written, peak) = encode_input(encoder, writer, [], out_buf, true)
          total_out += written
          out_peak = out_peak.max(peak)
          let mut total_in = 0L
          let mut in_peak = 0
          for s in srcs {
            total_in += s.byte_count
            if s.high_water > in_peak {
              in_peak = s.high_water
            }
          }
          let conv_bytes = packed.length().to_int64() * 4L
          let mut row_bytes = 0L
          for row in row_bufs {
            row_bytes += row.length().to_int64() * 4L
          }
          log_line(
            "encoded-pgms width=\{width} height=\{height} bits=\{max_bits} near=\{near} pt=\{pt} ilv=\{ilv} components=\{sources.length()} scans=1 input_bytes=\{total_in} output_bytes=\{total_out} core_payload_bytes=\{encoder.workspace_bytes()} host_conversion_buffer_bytes=\{conv_bytes} host_row_buffer_bytes=\{row_bytes} input_high_water=\{in_peak} output_high_water=\{out_peak}",
          )
        })
      }
    }
    ["decode", input, output, ..] => {
      let (positional, limits, table_path, allow_height_redefinition) = extract_image_options(args, 3, allow_table=true, decoding=true)
      guard positional.length() <= 5 else { raise Usage(help) }
      let format = if positional.length() > 3 {
        parse_decode_format(positional[3])
      } else {
        RawLittle
      }
      let chunk = parse_chunk(positional[:], 4)
      let external_tables = read_external_tables(table_path, chunk)
      with_reader(input, reader => {
        with_writer(output, writer => {
          decode_stream(
            Source::new(reader, chunk),
            Some(writer),
            format,
            chunk,
            "decoded",
            limits,
            external_tables~,
            allow_height_redefinition~,
          )
        })
      })
    }
    ["decode-pgms", ..] => {
      let (options, limits, table_path, allow_height_redefinition) = extract_image_options(args, 1, allow_table=true, decoding=true)
      let args = options[:]
      let mut index = 1
      let mut chunk = 65536
      let positional : Array[String] = []
      while index < args.length() {
        let token = args[index]
        if token == "--chunk" {
          guard index + 1 < args.length() else { raise Usage("missing --chunk value") }
          chunk = parse_chunk(args, index + 1)
          index += 2
        } else {
          positional.push(token)
          index += 1
        }
      }
      guard positional.length() >= 2 else {
        raise Usage("decode-pgms requires INPUT and OUT1 [OUT2 ...]")
      }
      let input_path = positional[0]
      let external_tables = read_external_tables(table_path, chunk)
      let out_paths : Array[String] = []
      for i in 1..<positional.length() {
        out_paths.push(positional[i])
      }
      with_reader(input_path, reader => {
        let source = Source::new(reader, chunk)
        let decoder = @jls.Decoder::new(limits, external_tables~, allow_height_redefinition~)
        let out_buf = FixedArray::make(if chunk < 2 { 2 } else { chunk }, b'\x00')
        let writers : Array[@fs.File?] = Array::make(out_paths.length(), None)
        defer {
          for i in 0..<writers.length() {
            if writers[i] is Some(f) {
              f.close()
              writers[i] = None
            }
          }
        }
        let wrote_hdr = Array::make(out_paths.length(), false)
        let mut input = b""
        let mut pos = 0
        let mut eof = false
        let mut can_refill = true
        let mut total_in = 0L
        let mut total_out = 0L
        let mut rows = 0
        let mut first_row_at = 0L
        let mut high_water = 0
        while true {
          if pos == input.length() && !eof && can_refill {
            eof = !source.fill()
            input = Bytes::from_array(source.buffer[:source.length])
            source.position = source.length
            pos = 0
          }
          let step = decoder.step(input, pos, input.length() - pos, eof)
          pos += step.consumed
          total_in += step.consumed.to_int64()
          can_refill = step.status is NeedInput
          match step.status {
            RowReady => {
              guard decoder.frame_info() is Some(info) else {
                raise Input("missing frame info")
              }
              guard decoder.preset() is Some(preset) else {
                raise Input("missing scan preset")
              }
              guard info.components.length() == out_paths.length() else {
                raise Input("output PGM count must match component count")
              }
              if rows == 0 {
                first_row_at = total_in
              }
              let pt = decoder.current_scan().map(scan => scan.point_transform).unwrap_or(0)
              let output_maxval = reconstruction_maxval(preset.maxval, pt, decoder.current_row_mapping_selector())
              let row = decoder.row()
              validate_reconstruction(row, output_maxval, pt)
              let ci = decoder.current_component_index()
              let cw = info.component_width(ci)
              let ch = info.component_height(ci)
              let w = match writers[ci] {
                Some(file) => file
                None => {
                  let f = @fs.open(
                    out_paths[ci][:],
                    mode=WriteOnly,
                    create_mode=CreateNew,
                  )
                  writers[ci] = Some(f)
                  f
                }
              }
              if !wrote_hdr[ci] {
                wrote_hdr[ci] = true
                let hdr = @utf8.encode(
                  "P5\n\{cw} \{ch}\n\{output_maxval}\n"[:],
                )
                w.write(hdr[:])
                total_out += hdr.length().to_int64()
              }
              let (cnt, _, peak) = buffer_row(
                w,
                row,
                out_buf,
                0,
                if output_maxval > 255 { 2 } else { 1 },
                Pgm,
              )
              total_out += cnt.to_int64()
              if peak > high_water {
                high_water = peak
              }
              rows += 1
            }
            Done => {
              guard pos == input.length() && !source.fill() else {
                raise Input("trailing bytes after EOI")
              }
              break
            }
            Failed(err) => raise err
            NeedInput => ()
            NeedOutput => raise Input("unexpected decoder status")
          }
        }
        guard decoder.frame() is Some(frame) else { raise Input("missing frame") }
        guard decoder.preset() is Some(preset) else { raise Input("missing preset") }
        guard decoder.structure() is Some(st) else { raise Input("missing structure") }
        log_line(
          "decoded-pgms \{describe(frame, preset)} components=\{st.frame.components.length()} scans=\{st.scans.length()} rows=\{rows} input_bytes=\{total_in} output_bytes=\{total_out} first_row_at=\{first_row_at} core_payload_bytes=\{decoder.workspace_bytes()} host_conversion_buffer_bytes=0 input_high_water=\{source.high_water} output_high_water=\{high_water}",
        )
      })
    }
    ["inspect-tables", input, ..] if args.length() <= 3 => {
      let chunk = if args.length() == 3 { parse_chunk(args, 2) } else { 65536 }
      with_reader(input, reader => {
        let context = read_table_stream(Source::new(reader, chunk))
        @stdio.stdout.text.write(table_context_json(context)[:])
      })
    }
    ["extract-table", input, tid, output, ..] if args.length() <= 5 => {
      let id = @string.parse_int(tid[:])
      let chunk = if args.length() == 5 { parse_chunk(args, 4) } else { 65536 }
      with_reader(input, reader => {
        let context = read_table_stream(Source::new(reader, chunk))
        guard context.table(id) is Some(table) else { raise Input("mapping table ID was not installed") }
        with_writer(output, sink => sink.write(table.entries[:]))
      })
    }
    ["encode-tables", output, ..] => encode_table_file(args, output)
    ["inspect" | "verify" as operation, input, ..] => {
      let (args, limits, table_path, allow_height_redefinition) = extract_image_options(args, 2, allow_table=true, decoding=true)
      let json = args.length() > 2 && args[args.length() - 1] == "--json"
      guard args.length() <= 3 || json else { raise Usage(help) }
      let positional = if json { args[:args.length() - 1] } else { args[:] }
      guard positional.length() <= 3 else { raise Usage(help) }
      let chunk = parse_chunk(positional, 2)
      let external_tables = read_external_tables(table_path, chunk)
      with_reader(input, reader => {
        decode_stream(
          Source::new(reader, chunk),
          None,
          RawLittle,
          chunk,
          operation,
          limits,
          json~,
          external_tables~,
          allow_height_redefinition~,
        )
      })
    }
    ["physical-budget", maxval, scale, offset, epsilon] => {
      let maximum = @string.parse_int(maxval[:])
      let plan = @raster.Budget::new(maximum, scale, offset, epsilon) catch {
        @raster.InvalidDecimal(field) => raise Input("invalid decimal \{field}")
        @raster.InvalidBudget(message) => raise Input(message)
      }
      let error = plan.physical_error(plan.near)
      let result = "{\"maxval\":\{maximum},\"near\":\{plan.near},\"physicalErrorBound\":\"\{error}\"}"
      @stdio.stdout.text.write("\{result}\n"[:])
    }
    ["--help"] | ["-h"] => @stdio.stdout.text.write("\{help}\n"[:])
    _ => raise Usage(help)
  }
}

///|
async fn main {
  let args = @env.args()
  dispatch(args[1:]) catch {
    error => {
      let category = error.to_string()
      match error {
        Input(message) | Usage(message) | @jls.InvalidData(message) |
        @jls.InvalidArgument(message) | @jls.UnsupportedFeature(message) |
        @jls.ResourceLimit(message) => log_line("\{category}: \{message}")
        _ => log_line(category)
      }
      @env.exit(1)
    }
  }
}
