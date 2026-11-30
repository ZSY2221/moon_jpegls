///|
fn MappingTableSpec::checked_entry_count(self : MappingTableSpec) -> Int32 raise CodecError {
  let bytes = self.entries.length()
  let width = self.entry_bytes
  guard self.id >= 1 && self.id <= 255 && width >= 1 && width <= 255 &&
    bytes >= width && bytes % width == 0 && bytes / width <= 65536 else {
    raise InvalidArgument("mapping table id, entry width or byte count")
  }
  bytes / width
}

///|
// The width and byte count have already passed checked_entry_count.
fn MappingTableSpec::wire_bytes(self : MappingTableSpec) -> Int32 {
  let capacity = mapping_payload_limit / self.entry_bytes * self.entry_bytes
  let count = self.entries.length()
  count + 7 * ceil_div(count, capacity)
}

///|
/// Metadata for an installed table. The entry width is in bytes.
pub(all) struct MappingTableInfo {
  id : Int32
  entry_bytes : Int32
  entry_count : Int32
}

///|
/// Immutable mapping table snapshot. Loads can share tables with an earlier snapshot.
pub struct TableContext {
  priv mappings : Map[Int32, MappingTable]
  priv payload_bytes : Int32
  priv preset : Preset?
}

///|
pub fn TableContext::empty() -> TableContext {
  { mappings: {}, payload_bytes: 0, preset: None }
}

///|
pub fn TableContext::table_ids(self : TableContext) -> Array[Int32] {
  let ids = []
  for id in 1..=255 {
    if self.mappings.get(id) is Some(_) {
      ids.push(id)
    }
  }
  ids
}

///|
pub fn TableContext::retained_table_bytes(self : TableContext) -> Int32 {
  self.payload_bytes
}

///|
/// The raw LSE1 of the last loaded stream. Fields are not resolved without an image.
pub fn TableContext::raw_preset(self : TableContext) -> Preset? {
  self.preset
}

///|
pub fn TableContext::table_info(self : TableContext, id : Int32) -> MappingTableInfo? {
  self.mappings.get(id).map(table => { id, entry_bytes: table.width, entry_count: table.entries })
}

///|
fn MappingTable::byte_at(self : MappingTable, offset : Int32) -> Byte {
  let capacity = mapping_payload_limit / self.width * self.width
  self.chunks[offset / capacity][offset % capacity]
}

///|
/// Reads one byte from the concatenated table payload, in transmission order.
pub fn TableContext::table_byte(self : TableContext, id : Int32, offset : Int32) -> Byte? {
  guard self.mappings.get(id) is Some(table) && offset >= 0 &&
    offset < table.entries * table.width else {
    return None
  }
  Some(table.byte_at(offset))
}

///|
/// Copies the selected table into immutable Bytes in entry order.
pub fn TableContext::table(self : TableContext, id : Int32) -> MappingTableSpec? {
  self.mappings.get(id).map(table => {
    id,
    entry_bytes: table.width,
    entries: Bytes::makei(table.entries * table.width, i => table.byte_at(i)),
  })
}

///|
// Only the table references are installed. Each stream has its own marker and preset state.
fn HeaderParser::install_tables(self : HeaderParser, base : TableContext) -> Unit raise CodecError {
  guard base.payload_bytes <= self.limits.max_metadata_bytes else {
    raise ResourceLimit("installed mapping table payload budget")
  }
  for id in base.table_ids() {
    if base.mappings.get(id) is Some(table) {
      self.mappings[id] = table
    }
  }
  self.mapping_bytes = base.payload_bytes
}

///|
/// Incremental C.4 loader. The output snapshot becomes available after EOI and EOF.
pub struct TableLoader {
  priv mut parser : HeaderParser?
  priv mut result : TableContext?
  priv mut position : Int64
  priv mut terminal : Status?
}

///|
/// A load stages changes against the base snapshot. The base is never mutated.
pub fn TableLoader::new(
  base~ : TableContext = TableContext::empty(),
  limits~ : Limits = Limits::default(),
) -> TableLoader {
  let mut terminal : Status? = None
  let parser = try {
    validate_limits(limits)
    let header = HeaderParser::new(limits, true, table_only=true)
    header.install_tables(base)
    Some(header)
  } catch {
    error => {
      terminal = Some(Failed(error))
      None
    }
  }
  { parser, result: None, position: 0L, terminal }
}

///|
pub fn TableLoader::context(self : TableLoader) -> TableContext? {
  self.result
}

///|
pub fn TableLoader::cancel(self : TableLoader) -> Unit {
  if self.terminal is None {
    self.parser = None
    self.terminal = Some(Failed(Cancelled))
  }
}

///|
pub fn TableLoader::step(
  self : TableLoader, input : Bytes, offset : Int32, length : Int32, eof : Bool,
) -> DecodeStep {
  if self.terminal is Some(status) {
    return { consumed: 0, status }
  }
  let mut consumed = 0
  let status = try {
    guard offset >= 0 && length >= 0 && offset <= input.length() &&
      length <= input.length() - offset else {
      raise InvalidArgument("input byte slice")
    }
    guard self.parser is Some(header) else { raise Truncated }
    while consumed < length && header.eoi_offset < 0L {
      let byte = input[offset + consumed].to_int()
      self.position += 1L
      consumed += 1
      ignore(header.accept(byte, self.position))
    }
    guard header.eoi_offset < 0L || consumed == length else {
      raise InvalidData("trailing bytes after table stream EOI")
    }
    if eof {
      guard header.eoi_offset >= 0L else { raise Truncated }
      let preset : Preset? = if header.preset_defined {
        Some({
          maxval: header.preset[0], t1: header.preset[1], t2: header.preset[2],
          t3: header.preset[3], reset: header.preset[4],
        })
      } else {
        None
      }
      self.result = Some({ mappings: header.mappings, payload_bytes: header.mapping_bytes, preset })
      Done
    } else {
      NeedInput
    }
  } catch {
    error => Failed(error)
  }
  if status is Done || status is Failed(_) {
    self.terminal = Some(status)
    self.parser = None
  }
  { consumed, status }
}

///|
/// Loads exactly one frameless table stream with strict trailing validation.
pub fn load_tables(
  input : Bytes,
  base~ : TableContext = TableContext::empty(),
  limits~ : Limits = Limits::default(),
) -> TableContext raise CodecError {
  let loader = TableLoader::new(base~, limits~)
  match loader.step(input, 0, input.length(), true).status {
    Done => loader.context().unwrap()
    Failed(error) => raise error
    _ => raise Truncated
  }
}

///|
/// Emits one C.4 stream. Definitions are emitted in input order, with aligned LSE3 segments.
pub fn encode_tables(
  definitions : Array[MappingTableSpec],
  preset~ : Preset? = None,
  limits~ : Limits = Limits::default(),
) -> Bytes raise CodecError {
  validate_limits(limits)
  let mut budget = limits.max_metadata_bytes.min(2_147_483_643)
  let mut size = 4
  if preset is Some(raw) {
    for field in [raw.maxval, raw.t1, raw.t2, raw.t3, raw.reset] {
      guard field >= 0 && field <= 65535 else {
        raise InvalidArgument("table stream preset fields require unsigned 16-bit values")
      }
    }
    guard budget >= 15 else { raise ResourceLimit("metadata segment budget") }
    budget -= 15
    size += 15
  }
  for table in definitions {
    ignore(table.checked_entry_count())
    let cost = table.wire_bytes()
    guard cost <= budget else { raise ResourceLimit("metadata segment budget") }
    budget -= cost
    size += cost
  }

  let output = FixedArray::make(size, b'\x00')
  let writer = BitWriter::with_capacity(17)
  writer.word16(0xFFD8)
  if preset is Some(raw) {
    writer.lse1(raw)
  }
  let mut offset = writer.drain(output, 0)
  for table in definitions {
    let width = table.entry_bytes
    let capacity = mapping_payload_limit / width * width
    for start = 0; start < table.entries.length(); start = start + capacity {
      let count = capacity.min(table.entries.length() - start)
      writer.mapping_header(if start == 0 { 2 } else { 3 }, table.id, width, count)
      offset += writer.drain(output, offset)
      for i in 0..<count {
        output[offset + i] = table.entries[start + i]
      }
      offset += count
    }
  }
  writer.finish_frame()
  ignore(writer.drain(output, offset))
  Bytes::from_array(output[:])
}
