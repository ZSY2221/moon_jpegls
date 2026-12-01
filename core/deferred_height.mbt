///|
let deferred_scan_limit : Int32 = 32 * 1024 * 1024

///|
let deferred_block_size : Int32 = 4096

///|
priv struct HeightMarker {
  code : Int32
  offset : Int64
  bytes : FixedArray[Byte]
  mut size : Int32
  mut index : Int32
}

///|
fn HeightMarker::new(code : Int32, offset : Int64) -> HeightMarker {
  { code, offset, bytes: FixedArray::make(10, b'\x00'), size: 0, index: -2 }
}

///|
fn HeightMarker::accept(self : HeightMarker, byte : Int32) -> Bool raise CodecError {
  if self.index == -2 {
    self.size = byte << 8
  } else if self.index == -1 {
    self.size = self.size + byte - 2
    if self.code == 0xDC {
      guard self.size >= 2 && self.size <= 4 else {
        raise InvalidData("DNL length must be 4 through 6")
      }
    } else {
      guard self.size == 6 || self.size == 8 || self.size == 10 else {
        raise InvalidData("late LSE4 length")
      }
    }
  } else {
    self.bytes[self.index] = byte.to_byte()
  }
  self.index += 1
  self.index == self.size && self.size > 0
}

///|
fn read_height_unsigned(
  bytes : FixedArray[Byte],
  start : Int32,
  size : Int32,
) -> Int64 {
  let mut value = 0L
  for i in start..<(start + size) {
    value = (value << 8) | bytes[i].to_int().to_int64()
  }
  value
}

///|
fn HeightMarker::number_of_lines(self : HeightMarker, width : Int32) -> Int64 raise CodecError {
  let height = if self.code == 0xDC {
    read_height_unsigned(self.bytes, 0, self.size)
  } else {
    let length = self.bytes[1].to_int()
    guard self.bytes[0] == b'\x04' && length >= 2 && length <= 4 &&
      self.size == 2 + 2 * length else {
      raise InvalidData("deferred height requires DNL or an immediate LSE4")
    }
    let supplied_width = read_height_unsigned(self.bytes, 2 + length, length)
    guard supplied_width == width.to_int64() else {
      raise InvalidData("late LSE4 cannot change the width")
    }
    read_height_unsigned(self.bytes, 2, length)
  }
  guard height > 0L else { raise InvalidData("deferred line count is zero") }
  height
}

///|
priv struct DeferredScan {
  frame : Frame
  params : Parameters
  info : ScanInfo
  limit : Int32
  blocks : Array[Bytes]
  staging : FixedArray[Byte]
  mut staged : Int32
  mut bytes : Int32
  mut marker : HeightMarker?
  mut prefix_length : Int32
  mut prefix_offset : Int64
  mut rejected_marker : Int32
  mut replay_block : Int32
  mut replay_offset : Int32
  mut replay : Bool
  mut ordinary_end : Bool
}

///|
fn DeferredScan::new(frame : Frame, params : Parameters, info : ScanInfo) -> DeferredScan {
  {
    frame,
    params,
    info,
    limit: deferred_scan_limit,
    blocks: [],
    staging: FixedArray::make(deferred_block_size, b'\x00'),
    staged: 0,
    bytes: 0,
    marker: None,
    prefix_length: 0,
    prefix_offset: -1L,
    rejected_marker: 0,
    replay_block: 0,
    replay_offset: 0,
    replay: false,
    ordinary_end: false,
  }
}

///|
fn DeferredScan::flush(self : DeferredScan) -> Unit {
  if self.staged > 0 {
    self.blocks.push(Bytes::from_array(self.staging[:self.staged]))
    self.staged = 0
  }
}

///|
fn DeferredScan::accept(
  self : DeferredScan,
  byte : Int32,
  offset : Int64,
) -> HeightMarker? raise CodecError {
  guard self.bytes < self.limit else {
    raise ResourceLimit("deferred first scan replay buffer")
  }
  self.staging[self.staged] = byte.to_byte()
  self.staged += 1
  self.bytes += 1
  if self.staged == deferred_block_size {
    self.flush()
  }
  if self.marker is Some(marker) {
    return if marker.accept(byte) { Some(marker) } else { None }
  }
  if byte == 0xFF {
    self.prefix_offset = offset
    self.prefix_length = min(2, self.prefix_length + 1)
  } else if self.prefix_length > 0 {
    if byte < 128 {
      guard self.prefix_length == 1 else {
        raise InvalidData("stuffed entropy byte after marker fill")
      }
      self.prefix_length = 0
    } else {
      if byte >= 0xD0 && byte <= 0xD7 {
        // Replay validates the interval, counter, and entropy padding.
        self.prefix_length = 0
        return None
      }
      if byte == 0xDC || (byte == 0xF8 && self.frame.height == 0) {
        self.marker = Some(HeightMarker::new(byte, self.prefix_offset))
      } else if self.frame.height > 0 {
        self.ordinary_end = true
      } else {
        self.rejected_marker = byte
        raise InvalidData("first scan is not followed by DNL or late LSE4")
      }
    }
  }
  None
}
