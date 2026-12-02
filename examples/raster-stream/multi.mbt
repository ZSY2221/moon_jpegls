///|
fn parse_component_ids(text : String) -> Array[Int] raise {
  let ids : Array[Int] = []
  for field in text.split(",") {
    let id = @string.parse_int(field)
    guard id >= 0 && id <= 255 && !ids.contains(id) && ids.length() < 4 else {
      raise InvalidExchange("expected two to four unique byte component IDs")
    }
    ids.push(id)
  }
  guard ids.length() >= 2 else {
    raise InvalidExchange("expected two to four component IDs")
  }
  ids
}

///|
async fn emit_scan(
  decoder : @jls.Decoder,
  expected : @raster.RasterSpec,
  ids : Array[Int],
  index : Int,
) -> Unit {
  guard decoder.frame_info() is Some(frame) && decoder.current_scan() is Some(scan) else {
    raise InvalidExchange("missing multicomponent frame or scan")
  }
  guard frame.width == expected.width && frame.height == expected.height &&
    frame.bits == expected.bits && frame.components.length() == ids.length() else {
    raise InvalidExchange("actual SOF55 disagrees with exchange geometry")
  }
  for slot in 0..<ids.length() {
    let component = frame.components[slot]
    guard component.id == ids[slot] && component.h_sampling == 1 && component.v_sampling == 1 else {
      raise InvalidExchange("actual SOF55 component identity or sampling disagrees with exchange")
    }
  }
  let preset = scan.preset
  guard scan.point_transform == 0 && preset.maxval == expected.maxval &&
    decoder.scan_restart_interval(index).unwrap_or(0L) == 0L else {
    raise InvalidExchange("multicomponent exchange requires Pt=0, common MAXVAL and no DRI")
  }
  let selections = StringBuilder()
  for slot in 0..<scan.component_ids.length() {
    guard decoder.scan_mapping_selector(index, slot) == 0 else {
      raise InvalidExchange("multicomponent exchange forbids sample mapping")
    }
    if slot != 0 { selections.write_char(',') }
    selections.write_string(scan.component_ids[slot].to_string())
  }
  @stdio.stdout.text.write(
    "S{\"componentIds\":[\{selections.to_string()}],\"interleave\":\{scan.interleave},\"near\":\{scan.near},\"pointTransform\":0,\"preset\":{\"maxval\":\{preset.maxval},\"t1\":\{preset.t1},\"t2\":\{preset.t2},\"t3\":\{preset.t3},\"reset\":\{preset.reset}}}\n"[:],
  )
}

///|
async fn decode_multi(
  path : String,
  expected : @raster.RasterSpec,
  ids : Array[Int],
  limits : @jls.Limits,
  chunk : Int,
) -> Unit {
  let indexes = FixedArray::make(256, -1)
  for slot in 0..<ids.length() { indexes[ids[slot]] = slot }
  let rows = FixedArray::make(ids.length(), 0)
  let row_bytes = FixedArray::make(4 + expected.width * 2, b'\x00')
  row_bytes[0] = b'R'
  let mut scan_index = -1
  let decoder = decode_rows(path, limits, chunk, decoder => {
    let active_scan = decoder.current_scan_index()
    if active_scan != scan_index {
      guard active_scan == scan_index + 1 else { raise InvalidExchange("unexpected scan index") }
      emit_scan(decoder, expected, ids, active_scan)
      scan_index = active_scan
    }
    let id = decoder.current_component_id()
    guard 0 <= id && id <= 255 && indexes[id] >= 0 else {
      raise InvalidExchange("unknown decoded component")
    }
    let slot = indexes[id]
    let y = decoder.current_row()
    guard y == rows[slot] && y < expected.height && decoder.row().length() == expected.width else {
      raise InvalidExchange("decoded component row order or geometry disagrees with exchange")
    }
    row_bytes[1] = id.to_byte()
    row_bytes[2] = (y & 255).to_byte()
    row_bytes[3] = (y >> 8).to_byte()
    put_samples(decoder.row(), row_bytes, 4, expected.maxval)
    @stdio.stdout.write(Bytes::from_array(row_bytes[:])[:])
    rows[slot] += 1
  })
  guard decoder.scans().length() == scan_index + 1 && rows.all(count => count == expected.height) else {
    raise InvalidExchange("decoded scan or component count disagrees with exchange")
  }
}
