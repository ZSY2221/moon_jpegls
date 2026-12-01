///|
priv enum HeaderPhase {
  StartPrefix
  StartCode
  MarkerPrefix
  MarkerCode
  LengthHigh
  LengthLow
  Payload
}

///|
priv struct MappingTable {
  width : Int32
  mut entries : Int32
  chunks : Array[FixedArray[Byte]]
}

///|
priv struct HeaderParser {
  limits : Limits
  opaque_mapping : Bool
  table_only : Bool
  allow_height_redefinition : Bool
  segment : FixedArray[Byte]
  mut phase : HeaderPhase
  mut marker : Int32
  mut length : Int32
  mut index : Int32
  mut metadata_bytes : Int32
  mut width : Int32
  mut height : Int32
  mut extended_width : Int64
  mut extended_height : Int64
  mut bits : Int32
  components : Array[ComponentSpec]
  seen_components : Array[Bool]
  mut scanned_count : Int32
  mut scan_count : Int32
  mut soi_offset : Int64
  mut sof_offset : Int64
  mut sof_length : Int32
  mut marker_offset : Int64
  mut eoi_offset : Int64
  mut restart_interval : Int64
  markers : Array[MarkerRecord]
  mut last_component_id : Int32
  preset : FixedArray[Int32]
  mut preset_defined : Bool
  mappings : Map[Int32, MappingTable]
  scan_selectors : Array[Array[Int32]]
  scan_mapping_widths : Array[Array[Int32]]
  mut continuation_tid : Int32
  mut mapping_chunk : FixedArray[Byte]
  mut mapping_bytes : Int32
}

///|
fn HeaderParser::new(
  limits : Limits, opaque_mapping : Bool, table_only~ : Bool = false,
  allow_height_redefinition~ : Bool = false,
) -> HeaderParser {
  {
    limits,
    opaque_mapping,
    table_only,
    allow_height_redefinition,
    segment: FixedArray::make(771, b'\x00'),
    phase: StartPrefix,
    marker: 0,
    length: 0,
    index: 0,
    metadata_bytes: 0,
    width: 0,
    height: 0,
    extended_width: 0L,
    extended_height: 0L,
    bits: 0,
    components: [],
    seen_components: [],
    scanned_count: 0,
    scan_count: 0,
    soi_offset: -1L,
    sof_offset: -1L,
    sof_length: 0,
    marker_offset: 0L,
    eoi_offset: -1L,
    restart_interval: 0L,
    markers: [],
    last_component_id: -1,
    preset: FixedArray::make(5, 0),
    preset_defined: false,
    mappings: {},
    scan_selectors: [],
    scan_mapping_widths: [],
    continuation_tid: 0,
    mapping_chunk: [],
    mapping_bytes: 0,
  }
}

///|
fn HeaderParser::frame_info(self : HeaderParser) -> FrameInfo {
  {
    width: self.width,
    height: self.height,
    bits: self.bits,
    components: self.components.copy(),
  }
}

///|
fn HeaderParser::all_components_scanned(self : HeaderParser) -> Bool {
  self.bits > 0 && self.scanned_count == self.components.length()
}

///|
fn HeaderParser::find_component(self : HeaderParser, id : Int32) -> Int32? {
  for index in 0..<self.components.length() {
    if self.components[index].id == id {
      return Some(index)
    }
  }
  None
}

///|
fn HeaderParser::record_marker(
  self : HeaderParser,
  code : Int32,
  offset : Int64,
  length : Int32,
  scan_index : Int32,
  detail : Int32,
) -> Unit {
  if !self.table_only {
    self.markers.push({ code, offset, length, scan_index, detail })
  }
}

///|
fn HeaderParser::begin_inter_scan(
  self : HeaderParser,
  marker_offset : Int64,
) -> Unit {
  self.phase = MarkerCode
  self.marker_offset = marker_offset
  self.marker = 0
  self.last_component_id = -1
  self.length = 0
  self.index = 0
}

///|
fn HeaderParser::at(self : HeaderParser, index : Int32) -> Int32 {
  self.segment[index].to_int()
}

///|
fn HeaderParser::word(self : HeaderParser, index : Int32) -> Int32 {
  (self.at(index) << 8) | self.at(index + 1)
}

///|
fn HeaderParser::sized_dimension(
  self : HeaderParser,
  index : Int32,
  size : Int32,
) -> Int64 {
  let mut value = 0L
  for i in index..<(index + size) {
    value = (value << 8) | self.at(i).to_int64()
  }
  value
}

///|
fn is_metadata(code : Int32) -> Bool {
  code == 0xFE || (code >= 0xE0 && code <= 0xEF)
}

///|
fn HeaderParser::charge_metadata(self : HeaderParser) -> Unit raise CodecError {
  self.charge_metadata_bytes(self.length + 4)
}

///|
fn HeaderParser::charge_metadata_bytes(self : HeaderParser, cost : Int32) -> Unit raise CodecError {
  guard cost <= self.limits.max_metadata_bytes - self.metadata_bytes else {
    raise ResourceLimit("metadata segment budget")
  }
  self.metadata_bytes += cost
}

///|
fn HeaderParser::frame_segment(self : HeaderParser) -> Unit raise CodecError {
  guard self.bits == 0 else { raise InvalidData("duplicate SOF55") }
  let count = self.at(5)
  let bits = self.at(0)
  guard count > 0 && self.length == 6 + 3 * count && bits >= 2 && bits <= 16 else {
    raise InvalidData("SOF55 fields or length")
  }
  let parsed : Array[ComponentSpec] = []
  for index in 0..<count {
    let pos = 6 + 3 * index
    let id = self.at(pos)
    let sampling = self.at(pos + 1)
    let h = sampling >> 4
    let v = sampling & 15
    guard h >= 1 && h <= 4 && v >= 1 && v <= 4 && self.at(pos + 2) == 0 else {
      raise InvalidData("SOF55 component fields")
    }
    for earlier in 0..<index {
      guard id != parsed[earlier].id else {
        raise InvalidData("duplicate SOF55 component identifier")
      }
    }
    parsed.push({ id, h_sampling: h, v_sampling: v, })
  }
  let height = self.word(1)
  let width = self.word(3)
  guard (width == 0 || self.extended_width == 0L || width.to_int64() == self.extended_width) &&
    (height == 0 || self.extended_height == 0L || height.to_int64() == self.extended_height) else {
    raise InvalidData("LSE4 conflicts with SOF55 dimensions")
  }
  if width > 0 {
    let minimum_height = if self.allow_height_redefinition { 1 } else { height.max(1) }
    validate_frame_dimensions({ width, height: minimum_height, bits, components: parsed }, self.limits)
  }
  self.width = width
  self.height = height
  self.bits = bits
  for comp in parsed {
    self.components.push(comp)
    self.seen_components.push(false)
  }
  self.sof_offset = self.marker_offset
  self.sof_length = self.length + 4
  self.record_marker(0xF7, self.marker_offset, self.length + 4, -1, count)
}

///|
fn HeaderParser::extended_dimensions_segment(self : HeaderParser) -> Unit raise CodecError {
  guard self.length >= 2 else { raise InvalidData("extended dimensions length") }
  let size = self.at(1)
  guard size >= 2 && size <= 4 && self.length == 2 + 2 * size else {
    raise InvalidData("extended dimensions length")
  }
  let height = self.sized_dimension(2, size)
  let width = self.sized_dimension(2 + size, size)
  guard width != 0L else { raise InvalidData("extended width is zero") }
  guard !self.table_only else { raise UnsupportedFeature("dimensions in table specification stream") }
  guard (self.width == 0 || self.width.to_int64() == width) &&
    (self.height == 0 || height == 0L || self.height.to_int64() == height) else {
    raise InvalidData("LSE4 conflicts with established frame dimensions")
  }
  self.charge_metadata()
  if self.scan_count == 0 {
    self.extended_width = width
    self.extended_height = height
  } else {
    guard height == self.height.to_int64() else {
      raise InvalidData("LSE4 cannot change dimensions after the first scan")
    }
  }
  let scan_hint = if self.bits == 0 { -1 } else { self.scan_count }
  self.record_marker(0xF8, self.marker_offset, self.length + 4, scan_hint, 4)
}

///|
fn HeaderParser::resolve_dimensions(self : HeaderParser) -> Unit raise CodecError {
  let width = if self.width == 0 { self.extended_width } else { self.width.to_int64() }
  let height = if self.height == 0 { self.extended_height } else { self.height.to_int64() }
  guard width > 0L else { raise InvalidData("frame width must be defined before first SOS") }
  let minimum_height = if self.allow_height_redefinition { 1L } else { height.max(1L) }
  guard width <= self.limits.max_width.to_int64() &&
    minimum_height <= self.limits.max_height.to_int64() && height <= 2_147_483_647L else {
    raise ResourceLimit("frame dimensions exceed limits")
  }
  validate_frame_dimensions(
    { width: width.to_int(), height: minimum_height.to_int(), bits: self.bits, components: self.components },
    self.limits,
  )
  self.width = width.to_int()
  self.height = height.to_int()
}

///|
fn HeaderParser::preset_segment(self : HeaderParser) -> Unit raise CodecError {
  match self.at(0) {
    1 => {
      guard self.length == 11 else { raise InvalidData("LSE preset length") }
      self.charge_metadata()
      self.preset_defined = true
      // An ID=1 segment replaces the raw values, including zeros, preserving default semantics across scans.
      for index in 0..<5 {
        self.preset[index] = self.word(1 + 2 * index)
      }
      let scan_hint = if self.bits == 0 { -1 } else { self.scan_count }
      self.record_marker(0xF8, self.marker_offset, self.length + 4, scan_hint, 1)
    }
    0 => raise InvalidData("LSE identifier zero")
    2 | 3 => {
      guard self.length >= 4 else { raise InvalidData("mapping table length") }
      let scan_hint = if self.bits == 0 { -1 } else { self.scan_count }
      self.record_marker(
        0xF8, self.marker_offset, self.length + 4, scan_hint, self.at(0),
      )
      self.mapping_chunk = []
    }
    4 => self.extended_dimensions_segment()
    _ => raise UnsupportedFeature("LSE identifier")
  }
}

///|
fn HeaderParser::start_mapping(
  self : HeaderParser,
  width : Int32,
) -> Unit raise CodecError {
  let tid = self.at(1)
  let kind = self.at(0)
  let bytes = self.length - 3
  guard tid > 0 && width > 0 && bytes > 0 && bytes % width == 0 else {
    raise InvalidData("mapping table fields or length")
  }
  let previous = self.mappings.get(tid)
  let capacity = mapping_payload_limit / width
  let table = if kind == 3 {
    guard self.continuation_tid == tid && previous is Some(table) &&
      table.width == width && table.entries % capacity == 0 else {
      raise InvalidData("mapping table continuation does not match its predecessor")
    }
    table
  } else {
    { width, entries: 0, chunks: [], }
  }
  let entries = bytes / width
  guard entries <= 65536 - table.entries else {
    raise InvalidData("too many mapping table entries")
  }
  self.charge_metadata()
  let replaced = if kind == 2 && previous is Some(old) && !old.chunks.is_empty() {
    old.entries * old.width
  } else {
    0
  }
  let retain = width == 1 || self.opaque_mapping
  guard !retain || bytes <= self.limits.max_metadata_bytes - (self.mapping_bytes - replaced) else {
    raise ResourceLimit("installed mapping table payload budget")
  }
  if kind == 2 {
    self.mapping_bytes -= replaced
    self.mappings[tid] = table
  }
  table.entries += entries
  if retain {
    let chunk = FixedArray::make(bytes, b'\x00')
    table.chunks.push(chunk)
    self.mapping_chunk = chunk
    self.mapping_bytes += bytes
  }
  self.continuation_tid = tid
}

///|
fn HeaderParser::scan_segment(
  self : HeaderParser,
  entropy_offset : Int64,
) -> (Frame, Parameters, ScanInfo) raise CodecError {
  guard self.bits > 0 else { raise InvalidData("SOS precedes SOF55") }
  if self.scan_count == 0 {
    self.resolve_dimensions()
  }
  let count = self.at(0)
  guard count > 0 && count <= 4 && self.length == 4 + 2 * count else {
    raise InvalidData("SOS length or component count")
  }
  let mut any_mapping = false
  let selected : Array[Int32] = []
  let comp_ids : Array[Int32] = []
  let selectors : Array[Int32] = []
  for i in 0..<count {
    let cs = self.at(1 + 2 * i)
    let tm = self.at(2 + 2 * i)
    self.last_component_id = cs
    guard self.find_component(cs) is Some(comp_idx) else {
      raise InvalidData("SOS component selector")
    }
    for earlier in selected {
      guard comp_idx != earlier else {
        raise InvalidData("duplicate component selector in SOS")
      }
    }
    selected.push(comp_idx)
    comp_ids.push(cs)
    selectors.push(tm)
    if tm != 0 {
      any_mapping = true
    }
  }
  let tail = 1 + 2 * count
  let near = self.at(tail)
  let ilv = self.at(tail + 1)
  let transform = self.at(tail + 2)
  guard ilv >= 0 &&
    ilv <= 2 &&
    ((count == 1 && ilv == 0) || (count > 1 && ilv > 0)) &&
    transform >> 4 == 0 else {
    raise InvalidData("SOS scan parameters")
  }
  guard transform == 0 || !any_mapping else {
    raise InvalidData("point transform requires zero mapping selectors")
  }
  if ilv == 2 {
    let frame = self.frame_info()
    let first = selected[0]
    let width = frame.component_width(first)
    let height = frame.component_height(first)
    for i in 1..<selected.length() {
      let ci = selected[i]
      self.last_component_id = comp_ids[i]
      guard ci > selected[i - 1] else {
        raise InvalidData(
          "sample-interleaved components must follow frame order",
        )
      }
      guard frame.component_width(ci) == width &&
        ((self.allow_height_redefinition && self.scan_count == 0) ||
          frame.component_height(ci) == height) else {
        raise InvalidData(
          "sample-interleaved components must have identical dimensions",
        )
      }
    }
  }
  for comp_idx in selected {
    guard !self.seen_components[comp_idx] else {
      self.last_component_id = self.components[comp_idx].id
      raise InvalidData("duplicate scan for component")
    }
  }
  let comp_idx = selected[0]
  let comp_id = comp_ids[0]
  self.last_component_id = comp_id
  let frame : Frame = {
    width: self.width,
    height: self.height,
    bits: self.bits,
    near,
  }
  let requested : Preset = {
    maxval: self.preset[0],
    t1: self.preset[1],
    t2: self.preset[2],
    t3: self.preset[3],
    reset: self.preset[4],
  }
  let effective = resolve_preset(frame, requested) catch {
    InvalidArgument(message) => raise InvalidData(message)
    error => raise error
  }
  let mapping_widths = Array::make(selectors.length(), 0)
  for i in 0..<selectors.length() {
    let tid = selectors[i]
    if tid != 0 {
      self.last_component_id = comp_ids[i]
      guard self.mappings.get(tid) is Some(table) else {
        raise UnsupportedFeature("mapping selector needs an external table")
      }
      guard table.entries == effective.maxval + 1 else {
        raise InvalidData("mapping table size does not match the active MAXVAL")
      }
      guard table.width == 1 || self.opaque_mapping else {
        raise UnsupportedFeature("multi-byte mapping requires opaque output")
      }
      mapping_widths[i] = table.width
    }
  }
  validate_scan_row_storage(self.frame_info(), selected, mapping_widths~, point_transform=transform)
  let scan_index = self.scan_count
  for ci in selected {
    self.seen_components[ci] = true
  }
  self.scanned_count += count
  self.scan_count += 1
  self.scan_selectors.push(selectors)
  self.scan_mapping_widths.push(mapping_widths)
  self.record_marker(
    0xDA,
    self.marker_offset,
    self.length + 4,
    scan_index,
    comp_id,
  )
  let scan_info : ScanInfo = {
    scan_index,
    component_index: comp_idx,
    component_id: comp_id,
    component_indices: selected,
    component_ids: comp_ids,
    near,
    interleave: ilv,
    point_transform: transform,
    preset: effective,
    header_offset: self.marker_offset,
    entropy_offset,
    end_offset: -1L,
    rows_decoded: 0,
    completed: false,
  }
  (frame, Parameters::new(effective, near), scan_info)
}

///|
fn HeaderParser::finish_segment(
  self : HeaderParser,
  stream_pos : Int64,
) -> (Frame, Parameters, ScanInfo)? raise CodecError {
  self.phase = MarkerPrefix
  match self.marker {
    0xF7 => self.frame_segment()
    0xF8 => self.preset_segment()
    0xDA => return Some(self.scan_segment(stream_pos))
    0xDD => {
      let mut interval = 0L
      for index in 0..<self.length {
        interval = (interval << 8) | self.at(index).to_int64()
      }
      self.charge_metadata()
      self.restart_interval = interval
      let scan_hint = if self.bits == 0 { -1 } else { self.scan_count }
      let detail = if interval <= 2147483647L { interval.to_int() } else { -1 }
      self.record_marker(0xDD, self.marker_offset, self.length + 4, scan_hint, detail)
    }
    code if is_metadata(code) => {
      let scan_hint = if self.bits == 0 { -1 } else { self.scan_count }
      self.record_marker(code, self.marker_offset, self.length + 4, scan_hint, self.length)
    }
    _ => ()
  }
  None
}

///|
fn HeaderParser::accept(
  self : HeaderParser,
  byte : Int32,
  stream_pos : Int64,
) -> (Frame, Parameters, ScanInfo)? raise CodecError {
  match self.phase {
    StartPrefix => {
      self.marker_offset = stream_pos - 1L
      guard byte == 0xFF else { raise InvalidData("missing SOI prefix") }
      self.phase = StartCode
    }
    StartCode => {
      if byte == 0xFF {
        self.marker_offset = stream_pos - 1L
        return None
      }
      self.marker = byte
      self.marker_offset = stream_pos - 2L
      guard byte == 0xD8 else { raise InvalidData("missing SOI") }
      self.soi_offset = self.marker_offset
      self.record_marker(0xD8, self.soi_offset, 2, -1, 0)
      self.phase = MarkerPrefix
    }
    MarkerPrefix => {
      self.marker = 0
      self.last_component_id = -1
      self.marker_offset = stream_pos - 1L
      guard byte == 0xFF else { raise InvalidData("missing marker prefix") }
      self.phase = MarkerCode
    }
    MarkerCode => {
      if byte == 0xFF {
        self.marker_offset = stream_pos - 1L
        return None
      }
      self.marker_offset = stream_pos - 2L
      self.marker = byte
      if byte != 0xF8 {
        self.continuation_tid = 0
      }
      if self.table_only {
        if byte == 0xD9 {
          self.eoi_offset = self.marker_offset
          return None
        }
        guard byte == 0xF8 || is_metadata(byte) else {
          raise InvalidData("unexpected marker in table specification stream")
        }
      } else if !is_metadata(byte) {
        match byte {
          0xF7 | 0xF8 | 0xDA | 0xDD => ()
          0xD9 =>
            if self.bits > 0 {
              raise InvalidData("premature EOI: missing frame components")
            } else {
              raise InvalidData("unexpected EOI before frame")
            }
          0xDC => raise InvalidData("DNL must immediately follow the first scan")
          0xF9 =>
            raise UnsupportedFeature("marker outside JPEG-LS baseline subset")
          0xC0..<=0xCF if self.bits == 0 =>
            raise UnsupportedFeature("JPEG stream uses a different frame type")
          _ => raise InvalidData("unexpected marker before scan")
        }
      }
      self.phase = LengthHigh
    }
    LengthHigh => {
      self.length = byte << 8
      self.phase = LengthLow
    }
    LengthLow => {
      self.length = self.length + byte - 2
      self.index = 0
      guard self.length >= 0 else {
        raise InvalidData("segment length below 2")
      }
      if is_metadata(self.marker) {
        self.charge_metadata()
      } else {
        let valid = match self.marker {
          0xF7 => self.length >= 9 && self.length <= 771
          0xF8 => self.length >= 1 && self.length <= 65533
          0xDA => self.length >= 6 && self.length <= 12
          _ => self.length >= 2 && self.length <= 4
        }
        guard valid else { raise InvalidData("invalid segment length") }
      }
      if self.length == 0 {
        return self.finish_segment(stream_pos)
      }
      self.phase = Payload
    }
    Payload => {
      if self.marker == 0xF8 && self.index == 0 && byte != 2 && byte != 3 {
        self.continuation_tid = 0
      }
      if self.marker == 0xF8 && self.index >= 3 &&
        (self.at(0) == 2 || self.at(0) == 3) {
        if self.mapping_chunk.length() > 0 {
          self.mapping_chunk[self.index - 3] = byte.to_byte()
        }
      } else if !is_metadata(self.marker) && self.index < self.segment.length() {
        self.segment[self.index] = byte.to_byte()
        if self.marker == 0xF8 && self.index == 2 &&
          (self.at(0) == 2 || self.at(0) == 3) {
          self.start_mapping(byte)
        }
      }
      self.index += 1
      if self.index == self.length {
        return self.finish_segment(stream_pos)
      }
    }
  }
  None
}
