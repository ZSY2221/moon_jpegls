///|
/// Supply component rows from bounded positioned reads of an open regular file.
struct PositionalRawReader {
  file : @fs.File
  size : Int64
  mtime : @fs.Timestamp
  buffer : FixedArray[Byte]
  chunk : Int32
  width : Int32
  height : Int32
  row_bytes : Int32
  window_rows : Int32
  wide : Bool
  big : Bool
  mut byte_count : Int64
  mut high_water : Int32
  mut read_calls : Int64
}

///|
async fn PositionalRawReader::new(
  file : @fs.File,
  frame : @jls.FrameInfo,
  chunk : Int32,
  big : Bool,
) -> PositionalRawReader {
  let wide = frame.bits > 8
  let storage = if wide { 2 } else { 1 }
  let expected = frame.total_samples() * storage.to_int64()
  let size = file.size()
  if size < expected {
    guard !wide || size % 2L == 0L else { raise Input("incomplete 16-bit sample") }
    raise Input("truncated raw planes")
  }
  if size > expected {
    guard !wide || size != expected + 1L else { raise Input("incomplete 16-bit sample") }
    raise Input("extra samples after raw planes")
  }
  let row_bytes = frame.width * storage
  // Each plane gets a private window when a request can cover multiple rows.
  // Small chunks and wide rows share the existing one-row scratch instead.
  let window_rows = (chunk.min(16384) / row_bytes).max(1)
  let slots = if window_rows == 1 { 1 } else { frame.components.length() }
  {
    file,
    size,
    mtime: file.mtime(),
    buffer: FixedArray::make(row_bytes * window_rows * slots, b'\x00'),
    chunk,
    width: frame.width,
    height: frame.height,
    row_bytes,
    window_rows,
    wide,
    big,
    byte_count: 0L,
    high_water: 0,
    read_calls: 0L,
  }
}

///|
async fn PositionalRawReader::refill(
  self : PositionalRawReader,
  plane_start : Int64,
  row : Int32,
  buffer_start : Int32,
) -> Unit {
  let view = self.file.at(plane_start + row.to_int64() * self.row_bytes.to_int64())
  let needed = self.window_rows.min(self.height - row) * self.row_bytes
  let mut filled = 0
  while filled < needed {
    let start = buffer_start + filled
    let stop = start + self.chunk.min(needed - filled)
    self.read_calls += 1L
    let read = view.read_into(self.buffer.mut_view(start~, end=stop))
    if read == 0 {
      guard !self.wide || filled % 2 == 0 else { raise Input("incomplete 16-bit sample") }
      raise Input("truncated raw planes")
    }
    filled += read
    self.byte_count += read.to_int64()
    self.high_water = self.high_water.max(read)
  }
}

///|
async fn PositionalRawReader::samples_at(
  self : PositionalRawReader,
  plane_start : Int64,
  row : Int32,
  plane : Int32,
  target : FixedArray[Int32],
  start~ : Int32 = 0,
  stride~ : Int32 = 1,
) -> Unit {
  let row_in_window = row % self.window_rows
  let slot = if self.window_rows == 1 { 0 } else { plane }
  let buffer_start = slot * self.window_rows * self.row_bytes
  if row_in_window == 0 {
    self.refill(plane_start, row, buffer_start)
  }
  let row_start = buffer_start + row_in_window * self.row_bytes
  let buffer = self.buffer
  if !self.wide {
    for x in 0..<self.width {
      target[start + x * stride] = buffer[row_start + x].to_int()
    }
  } else {
    let high = if self.big { 0 } else { 1 }
    let low = 1 - high
    for x in 0..<self.width {
      let at = row_start + x * 2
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
  spool? : PlanarSpoolStats,
) -> String {
  let started = if spool is Some(_) { @async.now() } else { 0L }
  let frame = encoder.frame_info()
  let { width, height, bits, .. } = frame
  let source = PositionalRawReader::new(file, frame, chunk, big)
  let plane_bytes = source.row_bytes.to_int64() * height.to_int64()
  let components = order.length()
  let offsets = order.map(cid => {
    frame.find_component(cid).unwrap().to_int64() * plane_bytes
  })
  with_writer(output, writer => {
    let staging = FixedArray::make(if ilv == 1 { width } else { width * components }, 0)
    let out_buf = FixedArray::make(chunk, b'\x00')
    let batch = if source.window_rows > 1 && chunk >= 1024 {
      Some(@io.BufferedWriter(writer, size=chunk.min(65536)))
    } else {
      None
    }
    let sink : &@io.BinaryWriter = match batch {
      Some(buffered) => buffered as &@io.BinaryWriter
      None => writer
    }
    let mut written = 0L
    let mut out_peak = 0
    for y in 0..<height {
      if ilv == 1 {
        for slot in 0..<components {
          source.samples_at(offsets[slot], y, slot, staging)
          let (bytes, peak) = encode_input(encoder, sink, staging, out_buf, false)
          written += bytes
          out_peak = out_peak.max(peak)
        }
      } else {
        for slot in 0..<components {
          source.samples_at(offsets[slot], y, slot, staging, start=slot, stride=components)
        }
        let (bytes, peak) = encode_input(encoder, sink, staging, out_buf, false)
        written += bytes
        out_peak = out_peak.max(peak)
      }
      // Publish the first image row promptly, then await the sink at each
      // input window boundary even when the coded rows are very small.
      if batch is Some(buffered) &&
        (y == 0 || (y + 1) % source.window_rows == 0) {
        buffered.flush()
      }
    }
    source.finish()
    let (bytes, peak) = encode_input(encoder, sink, [], out_buf, true)
    written += bytes
    out_peak = out_peak.max(peak)
    let output_buffer_bytes = match batch {
      Some(buffered) => {
        buffered.flush()
        buffered.capacity()
      }
      None => 0
    }
    let raw_bytes = source.buffer.length().to_int64()
    let staged_bytes = staging.length().to_int64() * 4L
    let conversion_bytes = raw_bytes + staged_bytes
    let (input_mode, spool_fields) = match spool {
      None => ("positional_regular", "")
      Some(stats) => {
        let encoded_ms = (@async.now() - started).max(0L)
        ("spooled_planar", " spool_disk_bytes=\{stats.bytes} spool_read_calls=\{stats.read_calls} spool_high_water=\{stats.high_water} spool_payload_peak_bytes=\{stats.payload_peak} spool_ms=\{stats.elapsed_ms} encode_ms=\{encoded_ms}")
      }
    }
    "encoded width=\{width} height=\{height} bits=\{bits} maxval=\{encoder.preset().maxval} near=\{near} pt=\{pt} ilv=\{ilv} components=\{components} scans=1 input_bytes=\{source.byte_count} output_bytes=\{written} core_payload_bytes=\{encoder.workspace_bytes()} host_conversion_buffer_bytes=\{conversion_bytes} host_planar_buffer_bytes=0 host_reorder_staging_bytes=\{staged_bytes} host_raw_read_buffer_bytes=\{raw_bytes} input_high_water=\{source.high_water} output_high_water=\{out_peak} input_mode=\{input_mode} host_raw_window_rows=\{source.window_rows} input_read_calls=\{source.read_calls} host_output_buffer_bytes=\{output_buffer_bytes}\{spool_fields}"
  })
}
