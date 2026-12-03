///|
priv struct BitWriter {
  pending : FixedArray[Byte]
  mut start : Int32
  mut end : Int32
  mut word : Int32
  mut free : Int32
}

///|
fn BitWriter::with_capacity(capacity : Int32) -> BitWriter {
  {
    pending: FixedArray::make(capacity, b'\x00'),
    start: 0,
    end: 0,
    word: 0,
    free: 8,
  }
}

///|
fn BitWriter::byte(self : BitWriter, value : Int32) -> Unit {
  self.pending[self.end] = value.to_byte()
  self.end += 1
}

///|
fn BitWriter::word16(self : BitWriter, value : Int32) -> Unit {
  self.byte(value >> 8)
  self.byte(value & 255)
}

///|
fn BitWriter::bits(self : BitWriter, value : Int32, count : Int32) -> Unit {
  let free = self.free
  if count < free {
    if count > 0 {
      self.free = free - count
      self.word = self.word | ((value & ((1 << count) - 1)) << self.free)
    }
    return
  }
  let mut left = count - free
  let mut byte = self.word | ((value >> left) & ((1 << free) - 1))
  let mut end = self.end
  while true {
    self.pending[end] = byte.to_byte()
    end += 1
    let width = if byte == 255 { 7 } else { 8 }
    if left < width {
      self.end = end
      self.free = width - left
      self.word = (value & ((1 << left) - 1)) << self.free
      break
    }
    left -= width
    byte = (value >> left) & ((1 << width) - 1)
  }
}

///|
fn BitWriter::symbol(
  self : BitWriter,
  mapped : Int32,
  k : Int32,
  limit : Int32,
  qbpp : Int32,
) -> Unit {
  let unary = mapped >> k
  let escape = limit - qbpp - 1
  let escaped = unary >= escape
  let zeros = if escaped { escape } else { unary }
  let payload_width = if escaped { qbpp } else { k }
  let payload = if escaped { mapped - 1 } else { mapped }
  if zeros >= 0 && payload_width.reinterpret_as_uint() < 31U {
    let marker = 1 << payload_width
    let suffix = marker | (payload & (marker - 1))
    let suffix_width = payload_width + 1
    // Include the leading zeros only when every shift fits in a signed word.
    if zeros <= 31 - suffix_width {
      self.bits(suffix, zeros + suffix_width)
    } else {
      self.bits(0, zeros)
      self.bits(suffix, suffix_width)
    }
  } else {
    self.bits(0, zeros)
    self.bits(1, 1)
    self.bits(payload, payload_width)
  }
}

///|
fn extended_dimension_size(frame : FrameInfo, defer_height~ : Bool = false) -> Int32 {
  let largest = if defer_height { frame.width } else { max(frame.width, frame.height) }
  if largest <= 0xFFFF { 0 } else if largest <= 0xFF_FFFF { 3 } else { 4 }
}

///|
fn BitWriter::lse4(
  self : BitWriter, frame : FrameInfo, size : Int32, defer_height~ : Bool = false,
) -> Unit {
  self.word16(0xFFF8)
  self.word16(4 + 2 * size)
  self.byte(4)
  self.byte(size)
  for i in 0..<size {
    self.byte(if defer_height { 0 } else { frame.height >> (8 * (size - 1 - i)) })
  }
  for i in 0..<size {
    self.byte(frame.width >> (8 * (size - 1 - i)))
  }
}

///|
fn BitWriter::frame_header(
  self : BitWriter, frame : FrameInfo, defer_height~ : Bool = false,
) -> Unit {
  self.word16(0xFFD8)
  self.word16(0xFFF7)
  let count = frame.components.length()
  self.word16(8 + 3 * count)
  self.byte(frame.bits)
  let extended = extended_dimension_size(frame, defer_height~) > 0
  self.word16(if extended || defer_height { 0 } else { frame.height })
  self.word16(if extended { 0 } else { frame.width })
  self.byte(count)
  for comp in frame.components {
    self.byte(comp.id)
    self.byte((comp.h_sampling << 4) | comp.v_sampling)
    self.byte(0)
  }
}

///|
fn BitWriter::lse1(self : BitWriter, preset : Preset) -> Unit {
  self.word16(0xFFF8)
  self.word16(13)
  self.byte(1)
  self.word16(preset.maxval)
  self.word16(preset.t1)
  self.word16(preset.t2)
  self.word16(preset.t3)
  self.word16(preset.reset)
}

///|
fn restart_interval_byte_width(value : Int64) -> Int32 {
  if value <= 65535L { 2 } else if value <= 16777215L { 3 } else { 4 }
}

///|
fn BitWriter::dri(self : BitWriter, interval : Int64) -> Unit {
  let count = restart_interval_byte_width(interval)
  self.word16(0xFFDD)
  self.word16(2 + count)
  for i in 0..<count {
    self.byte((interval >> (8 * (count - i - 1))).to_int() & 255)
  }
}

///|
let mapping_payload_limit : Int32 = 65530

///|
fn BitWriter::mapping_header(
  self : BitWriter,
  kind : Int32,
  id : Int32,
  entry_bytes : Int32,
  count : Int32,
) -> Unit {
  self.word16(0xFFF8)
  self.word16(5 + count)
  self.byte(kind)
  self.byte(id)
  self.byte(entry_bytes)
}

///|
fn BitWriter::scan_header(
  self : BitWriter,
  component_ids : Array[Int32],
  selectors : Array[Int32],
  near : Int32,
  interleave : Int32,
  point_transform : Int32,
) -> Unit {
  let count = component_ids.length()
  self.word16(0xFFDA)
  self.word16(6 + 2 * count)
  self.byte(count)
  for slot in 0..<count {
    self.byte(component_ids[slot])
    self.byte(if selectors.is_empty() { 0 } else { selectors[slot] })
  }
  self.byte(near)
  self.byte(interleave)
  self.byte(point_transform)
}

///|
fn BitWriter::finish_scan(self : BitWriter) -> Unit {
  if self.free != 8 {
    // A byte with the stuffed high bit may be required even with no payload.
    self.bits(0, self.free)
  }
  self.word = 0
  self.free = 8
}

///|
fn BitWriter::finish_frame(self : BitWriter) -> Unit {
  self.word16(0xFFD9)
}

///|
fn BitWriter::dnl(self : BitWriter, height : Int32) -> Unit {
  self.word16(0xFFDC)
  if height <= 65535 {
    self.word16(4)
  } else if height <= 0xFFFFFF {
    self.word16(5)
    self.byte((height >> 16) & 255)
  } else {
    self.word16(6)
    self.word16(height >> 16)
  }
  self.word16(height & 65535)
}

///|
fn BitWriter::finish(self : BitWriter) -> Unit {
  self.finish_scan()
  self.finish_frame()
}

///|
fn BitWriter::drain(
  self : BitWriter,
  output : FixedArray[Byte],
  offset : Int32,
) -> Int32 {
  let count = min(self.end - self.start, output.length() - offset)
  for index in 0..<count {
    output[offset + index] = self.pending[self.start + index]
  }
  self.start += count
  if self.start == self.end {
    self.start = 0
    self.end = 0
  }
  count
}

///|
priv struct BitReader {
  mut word : Int32
  mut left : Int32
  mut stuffed : Bool
}

///|
fn BitReader::new() -> BitReader {
  { word: 0, left: 0, stuffed: false, }
}

///|
fn BitReader::reset(self : BitReader) -> Unit {
  self.word = 0
  self.left = 0
  self.stuffed = false
}

///|
fn BitReader::byte(self : BitReader, byte : Int32) -> Int32 {
  if self.stuffed && byte >= 128 {
    return if byte >= 0xD0 && byte <= 0xD7 { 1 } else { 2 }
  }
  self.word = byte
  self.left = if self.stuffed { 7 } else { 8 }
  self.stuffed = byte == 255
  0
}

///|
fn BitReader::take(self : BitReader, count : Int32) -> Int32 {
  self.left -= count
  (self.word >> self.left) & ((1 << count) - 1)
}

///|
priv struct GolombReader {
  mut zeros : Int32
  mut escape : Int32
  mut k : Int32
  mut qbpp : Int32
  mut unary : Bool
  mut left : Int32
  mut value : Int32
}

///|
fn GolombReader::new() -> GolombReader {
  { zeros: 0, escape: 0, k: 0, qbpp: 0, unary: false, left: 0, value: 0, }
}

///|
fn GolombReader::reset(self : GolombReader) -> Unit {
  self.zeros = 0
  self.escape = 0
  self.k = 0
  self.qbpp = 0
  self.unary = false
  self.left = 0
  self.value = 0
}

///|
fn GolombReader::start(
  self : GolombReader,
  k : Int32,
  limit : Int32,
  qbpp : Int32,
) -> Unit {
  self.zeros = 0
  self.escape = limit - qbpp - 1
  self.k = k
  self.qbpp = qbpp
  self.unary = true
  self.left = 0
  self.value = 0
}

///|
fn GolombReader::read(
  self : GolombReader,
  bits : BitReader,
) -> Int32 {
  if self.unary {
    let available = bits.left
    if available == 0 {
      return -1
    }
    // Align only the available low bits, discarding any already read bits.
    let pending = bits.word.reinterpret_as_uint() << (32 - available)
    let zeros = min(available, pending.clz())
    let allowed = max(0, self.escape - self.zeros)
    if zeros > allowed {
      // Consume precisely through the first zero beyond the unary limit.
      bits.left -= allowed + 1
      self.zeros += allowed + 1
      return -2
    }
    self.zeros += zeros
    if zeros == available {
      bits.left = 0
      return -1
    }
    bits.left -= zeros + 1
    self.unary = false
    self.left = if self.zeros == self.escape { self.qbpp } else { self.k }
  }
  let count = min(self.left, bits.left)
  self.value = (self.value << count) | bits.take(count)
  self.left -= count
  if self.left > 0 {
    -1
  } else if self.zeros == self.escape {
    self.value + 1
  } else {
    (self.zeros << self.k) | self.value
  }
}
