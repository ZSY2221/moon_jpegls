///|
/// Read one raw component row at a time from an already opened regular file.
/// The file view uses independent position-based I/O through the MoonBit runtime.
struct PositionalRawReader {
  file : @fs.File
  size : Int64
  mtime : @fs.Timestamp
  buffer : FixedArray[Byte]
  chunk : Int32
  wide : Bool
  big : Bool
  mut byte_count : Int64
  mut high_water : Int32
}

///|
async fn PositionalRawReader::new(
  file : @fs.File,
  total_samples : Int64,
  row_width : Int32,
  chunk : Int32,
  wide : Bool,
  big : Bool,
) -> PositionalRawReader {
  let storage = if wide { 2 } else { 1 }
  let expected = total_samples * storage.to_int64()
  let size = file.size()
  if size < expected {
    guard !wide || size % 2L == 0L else { raise Input("incomplete 16-bit sample") }
    raise Input("truncated raw planes")
  }
  if size > expected {
    guard !wide || size != expected + 1L else { raise Input("incomplete 16-bit sample") }
    raise Input("extra samples after raw planes")
  }
  {
    file,
    size,
    mtime: file.mtime(),
    buffer: FixedArray::make(row_width * storage, b'\x00'),
    chunk,
    wide,
    big,
    byte_count: 0L,
    high_water: 0,
  }
}

///|
async fn PositionalRawReader::samples_at(
  self : PositionalRawReader,
  sample_offset : Int64,
  target : FixedArray[Int32],
  count : Int32,
  start~ : Int32 = 0,
  stride~ : Int32 = 1,
) -> Unit {
  let storage = if self.wide { 2 } else { 1 }
  let view = self.file.at(sample_offset * storage.to_int64())
  let buffer = self.buffer
  let needed = count * storage
  let mut filled = 0
  while filled < needed {
    let stop = filled + self.chunk.min(needed - filled)
    let read = view.read_into(buffer.mut_view(start=filled, end=stop))
    if read == 0 {
      guard !self.wide || filled % 2 == 0 else { raise Input("incomplete 16-bit sample") }
      raise Input("truncated raw planes")
    }
    filled += read
    self.byte_count += read.to_int64()
    self.high_water = self.high_water.max(read)
  }
  if !self.wide {
    for x in 0..<count {
      target[start + x * stride] = buffer[x].to_int()
    }
  } else {
    let high = if self.big { 0 } else { 1 }
    let low = 1 - high
    for x in 0..<count {
      let at = x * 2
      target[start + x * stride] = (buffer[at + high].to_int() << 8) |
        buffer[at + low].to_int()
    }
  }
}

///|
async fn PositionalRawReader::finish(self : PositionalRawReader) -> Unit {
  guard self.byte_count == self.size && self.file.size() == self.size &&
    self.file.mtime() == self.mtime else {
    raise Input("raw planes changed while encoding")
  }
}

///|
async fn with_planar_input(
  path : String,
  positional : async (@fs.File) -> Unit,
  sequential : async (&@io.BinaryReader) -> Unit,
) -> Unit {
  if path == "-" {
    sequential(@stdio.stdin)
  } else {
    let file = @fs.open(path[:], mode=ReadOnly)
    defer file.close()
    if file.kind() is Regular {
      positional(file)
    } else {
      sequential(file)
    }
  }
}

///|
async fn encode_positioned_planar(
  encoder : @jls.Encoder,
  file : @fs.File,
  output : String,
  order : Array[Int32],
  ilv : Int32,
  near : Int32,
  pt : Int32,
  big : Bool,
  chunk : Int32,
) -> Unit {
  let frame = encoder.frame_info()
  let { width, height, bits, .. } = frame
  let row_width = width.to_int64()
  let plane_samples = row_width * height.to_int64()
  let components = order.length()
  let offsets = order.map(cid => {
    frame.find_component(cid).unwrap().to_int64() * plane_samples
  })
  let source = PositionalRawReader::new(file, frame.total_samples(), width, chunk, bits > 8, big)
  with_writer(output, writer => {
    let staging = FixedArray::make(if ilv == 1 { width } else { width * components }, 0)
    let out_buf = FixedArray::make(chunk, b'\x00')
    let mut written = 0L
    let mut out_peak = 0
    for y in 0..<height {
      let row_offset = y.to_int64() * row_width
      if ilv == 1 {
        for offset in offsets {
          source.samples_at(offset + row_offset, staging, width)
          let (bytes, peak) = encode_input(encoder, writer, staging, out_buf, false)
          written += bytes
          out_peak = out_peak.max(peak)
        }
      } else {
        for slot in 0..<components {
          source.samples_at(offsets[slot] + row_offset, staging, width, start=slot, stride=components)
        }
        let (bytes, peak) = encode_input(encoder, writer, staging, out_buf, false)
        written += bytes
        out_peak = out_peak.max(peak)
      }
    }
    source.finish()
    let (bytes, peak) = encode_input(encoder, writer, [], out_buf, true)
    written += bytes
    out_peak = out_peak.max(peak)
    let raw_bytes = source.buffer.length().to_int64()
    let staged_bytes = staging.length().to_int64() * 4L
    let conversion_bytes = raw_bytes + staged_bytes
    log_line(
      "encoded width=\{width} height=\{height} bits=\{bits} maxval=\{encoder.preset().maxval} near=\{near} pt=\{pt} ilv=\{ilv} components=\{components} scans=1 input_bytes=\{source.byte_count} output_bytes=\{written} core_payload_bytes=\{encoder.workspace_bytes()} host_conversion_buffer_bytes=\{conversion_bytes} host_planar_buffer_bytes=0 host_reorder_staging_bytes=\{staged_bytes} host_raw_read_buffer_bytes=\{raw_bytes} input_high_water=\{source.high_water} output_high_water=\{out_peak} input_mode=positional_regular",
    )
  })
}
