///|
suberror ExchangeError {
  InvalidExchange(String)
}

///|
fn number(value : String) -> Int raise {
  @string.parse_int(value[:])
}

///|
fn spec(
  width : String,
  height : String,
  bits : String,
  maxval : String,
  near : String,
) -> @raster.RasterSpec raise {
  let result : @raster.RasterSpec = {
    width: number(width),
    height: number(height),
    bits: number(bits),
    maxval: number(maxval),
    near: number(near),
  }
  guard result.width >= 1 && result.width <= 65_535 &&
    result.height >= 1 && result.height <= 65_535 &&
    result.bits >= 2 && result.bits <= 16 &&
    result.maxval >= 1 && result.maxval < (1 << result.bits) &&
    result.near >= 0 && result.near <= 255 && result.near <= result.maxval / 2 else {
    raise InvalidExchange("invalid integer raster profile")
  }
  result
}

///|
fn caps(
  spec : @raster.RasterSpec,
  max_pixels : String,
  max_metadata : String,
) -> @jls.Limits raise {
  let pixels = spec.width.to_int64() * spec.height.to_int64()
  let pixel_limit = number(max_pixels)
  let metadata_limit = number(max_metadata)
  guard pixels <= pixel_limit.to_int64() && metadata_limit >= 0 else {
    raise @jls.ResourceLimit("exchange pixel or metadata limit")
  }
  {
    max_width: spec.width,
    max_height: spec.height,
    max_pixels: pixels.to_int(),
    max_metadata_bytes: metadata_limit,
  }
}

///|
fn chunk_size(value : String) -> Int raise {
  let length = number(value)
  guard length >= 1 && length <= 1_048_576 else {
    raise InvalidExchange("chunk must contain 1..1048576 bytes")
  }
  length
}

///|
async fn budget(
  maxval : String,
  scale : String,
  offset : String,
  epsilon : String,
  observed : String?,
) -> Unit {
  let plan = @raster.Budget::new(number(maxval), scale, offset, epsilon)
  let bound = plan.physical_error(plan.near)
  @stdio.stdout.text.write("\{plan.near}\n\{bound}\n"[:])
  if observed is Some(value) {
    let error = plan.physical_error(number(value))
    @stdio.stdout.text.write("\{error}\n"[:])
  }
}

///|
async fn encode(
  path : String,
  expected : @raster.RasterSpec,
  limits : @jls.Limits,
  chunk : Int,
) -> Unit {
  let frame : @jls.Frame = {
    width: expected.width,
    height: expected.height,
    bits: expected.bits,
    near: expected.near,
  }
  let preset = { ..@jls.Preset::defaults(), maxval: expected.maxval }
  let encoder = @jls.Encoder::new(frame, limits, preset~)
  let file = @fs.open(path[:], mode=ReadOnly)
  defer file.close()
  let row = FixedArray::make(expected.width, 0)
  let output = FixedArray::make(chunk, b'\x00')
  let mut position = row.length()
  let mut loaded = 0
  while true {
    if position == row.length() && loaded < expected.height {
      let input = file.read_exactly(row.length() * 2)
      for x in 0..<row.length() {
        row[x] = input[2 * x].to_int() | (input[2 * x + 1].to_int() << 8)
      }
      position = 0
      loaded += 1
      if loaded == expected.height && file.read_into(FixedArray::make(1, b'\x00').mut_view()) != 0 {
        raise InvalidExchange("trailing bytes in canonical source")
      }
    }
    let step = encoder.step(
      row, position, row.length() - position, output, loaded == expected.height,
    )
    position += step.consumed
    if step.produced > 0 {
      let part = Bytes::from_array(output[:step.produced])
      @stdio.stdout.write(part[:])
    }
    match step.status {
      Done => {
        guard loaded == expected.height && position == row.length() else {
          raise InvalidExchange("encoder completed before the final sample")
        }
        return
      }
      Failed(error) => raise error
      _ => ()
    }
  }
}

///|
fn check_row(
  decoder : @jls.Decoder,
  spec : @raster.RasterSpec,
  row_index : Int,
) -> Unit raise {
  guard decoder.frame_info() is Some(info) && decoder.frame() is Some(frame) &&
    decoder.preset() is Some(preset) && decoder.current_scan() is Some(scan) else {
    raise InvalidExchange("missing decoded frame or scan metadata")
  }
  guard info.components.length() == 1 && scan.interleave == 0 &&
    scan.point_transform == 0 && decoder.current_row_mapping_selector() == 0 else {
    raise InvalidExchange("exchange requires one unmapped Pt=0 component")
  }
  guard frame.width == spec.width && frame.height == spec.height &&
    frame.bits == spec.bits && frame.near == spec.near &&
    preset.maxval == spec.maxval else {
    raise InvalidExchange("JPEG-LS frame disagrees with exchange metadata")
  }
  guard decoder.current_row() == row_index && row_index < spec.height &&
    decoder.row().length() == spec.width else {
    raise InvalidExchange("JPEG-LS row order or sample count disagrees with geometry")
  }
}

///|
async fn decode_rows(
  path : String,
  limits : @jls.Limits,
  chunk : Int,
  consume : async (@jls.Decoder) -> Unit,
  file_opened? : (Bool) -> Unit,
) -> @jls.Decoder {
  let decoder = @jls.Decoder::new(limits)
  let file = @fs.open(path[:], mode=ReadOnly)
  defer file.close()
  if file_opened is Some(on_open) {
    on_open(file.kind() is Regular)
  }
  let read_buffer = FixedArray::make(chunk, b'\x00')
  let mut input = b""
  let mut position = 0
  let mut refill = true
  let mut eof = false
  while true {
    if position == input.length() && refill && !eof {
      let count = file.read_into(read_buffer.mut_view())
      eof = count == 0
      input = Bytes::from_array(read_buffer[:count])
      position = 0
    }
    let step = decoder.step(input, position, input.length() - position, eof)
    position += step.consumed
    guard decoder.deferred_height_stage() is None &&
      decoder.deferred_scan_peak_bytes() == 0 else {
      raise InvalidExchange("streaming raster exchange requires a known SOF55 height")
    }
    refill = step.status is NeedInput
    match step.status {
      RowReady => consume(decoder)
      Done => {
        guard position == input.length() && file.read_into(FixedArray::make(1, b'\x00').mut_view()) == 0 else {
          raise InvalidExchange("trailing bytes after EOI")
        }
        return decoder
      }
      Failed(error) => raise error
      NeedInput if !eof => ()
      NeedInput => raise @jls.Truncated
      NeedOutput => raise InvalidExchange("unexpected decoder output status")
    }
  } nobreak {
    raise InvalidExchange("decoder stopped before EOI")
  }
}

///|
fn put_samples(
  row : FixedArray[Int],
  row_bytes : FixedArray[Byte],
  offset : Int,
  maxval : Int,
) -> Unit raise {
  for x in 0..<row.length() {
    let sample = row[x]
    guard sample >= 0 && sample <= maxval else {
      raise InvalidExchange("reconstructed sample exceeds MAXVAL")
    }
    row_bytes[offset + 2 * x] = (sample & 255).to_byte()
    row_bytes[offset + 2 * x + 1] = (sample >> 8).to_byte()
  }
}

///|
async fn decode(
  path : String,
  expected : @raster.RasterSpec,
  limits : @jls.Limits,
  chunk : Int,
) -> Unit {
  let row_bytes = FixedArray::make(expected.width * 2, b'\x00')
  let mut rows = 0
  let _ = decode_rows(path, limits, chunk, decoder => {
    check_row(decoder, expected, rows)
    put_samples(decoder.row(), row_bytes, 0, expected.maxval)
    @stdio.stdout.write(Bytes::from_array(row_bytes[:])[:])
    rows += 1
  })
  guard rows == expected.height else {
    raise InvalidExchange("reconstructed raster sample count mismatch")
  }
}

///|
async fn dispatch(args : ArrayView[String]) -> Unit {
  match args {
    ["budget", maxval, scale, offset, epsilon] =>
      budget(maxval, scale, offset, epsilon, None)
    ["budget", maxval, scale, offset, epsilon, observed] =>
      budget(maxval, scale, offset, epsilon, Some(observed))
    ["decode-multi", path, w, h, p, m, ids, chunk, pixels, metadata] => {
      let expected = spec(w, h, p, m, "0")
      let component_ids = parse_component_ids(ids)
      let limit = caps(expected, pixels, metadata)
      let samples = limit.max_pixels.to_int64() * component_ids.length().to_int64()
      guard samples <= number(pixels).to_int64() else {
        raise @jls.ResourceLimit("multicomponent pixel limit")
      }
      decode_multi(path, expected, component_ids, { ..limit, max_pixels: samples.to_int() }, chunk_size(chunk))
    }
    ["encode" | "decode" as operation, path, w, h, p, m, n, chunk, pixels, metadata] => {
      let expected = spec(w, h, p, m, n)
      let limits = caps(expected, pixels, metadata)
      let size = chunk_size(chunk)
      if operation == "encode" {
        encode(path, expected, limits, size)
      } else {
        decode(path, expected, limits, size)
      }
    }
    _ => raise InvalidExchange("use exchange.py or multiplane.py to drive the Native consumer")
  }
}

///|
async fn main {
  dispatch(@env.args()[1:]) catch {
    error => {
      let message = match error {
        InvalidExchange(message) | @raster.InvalidBudget(message) => message
        @raster.InvalidDecimal(field) => "invalid decimal: \{field}"
        @jls.InvalidData(message) | @jls.InvalidArgument(message) |
        @jls.ResourceLimit(message) | @jls.UnsupportedFeature(message) =>
          "\{error.to_string()}: \{message}"
        _ => error.to_string()
      }
      @stdio.stderr.text.write("\{message}\n"[:])
      @env.exit(1)
    }
  }
}
