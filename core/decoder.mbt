///|
priv enum DecodePhase {
  Sample
  Regular
  RunBits
  RunRemainder
  Interruption
  Padding
  StuffedPadding
  EndPrefix
  EndCode
}

///|
/// Current geometry-resolution work. A single step may pass through a stage.
pub(all) enum DeferredHeightStage {
  AwaitingHeight
  CachingFirstScan
  ReplayingFirstScan
}

///|
pub struct Decoder {
  priv header : HeaderParser
  priv bits : BitReader
  priv golomb : GolombReader
  priv mut frame : Frame?
  priv mut frame_info : FrameInfo?
  priv mut scan : Scan?
  priv mut deferred : DeferredScan?
  priv mut deferred_peak : Int32
  priv mut height_marker : HeightMarker?
  priv mut height_marker_seen : Bool
  priv mut late_lse4_pending : Bool
  priv mut restored_rows : Array[FixedArray[Int32]]
  priv mut opaque_rows : Array[FixedArray[Byte]]
  priv scans : Array[ScanInfo]
  priv restart_intervals : Array[Int64]
  priv restart_counts : Array[Int32]
  priv mut current_scan : Int32
  priv mut next_restart_mcu : Int64
  priv mut restart_due : Bool
  priv mut bytes_read : Int64
  priv mut scan_end_offset : Int64
  priv mut marker_offset : Int64
  priv mut marker_code : Int32
  priv mut error_location : ErrorLocation?
  priv mut phase : DecodePhase
  priv mut phase_index : Int32
  priv mut phase_sign : Int32
  priv mut phase_pred : Int32
  priv mut phase_flag : Int32
  priv mut phase_prefix : Int32
  priv mut error : CodecError?
  priv mut terminal : Status?
}

///|
/// An external table snapshot supplies C.3 selectors without changing image presets.
/// The scalar row is empty on a multi-byte mapped RowReady with opaque output enabled.
/// Height redefinition stages the first scan of a positive-height frame before row delivery.
pub fn Decoder::new(
  limits : Limits,
  opaque_mapping~ : Bool = false,
  external_tables~ : TableContext? = None,
  allow_height_redefinition~ : Bool = false,
) -> Decoder {
  let header = HeaderParser::new(limits, opaque_mapping, allow_height_redefinition~)
  let terminal = try {
    validate_limits(limits)
    if external_tables is Some(tables) {
      header.install_tables(tables)
    }
    None
  } catch {
    error => Some(Failed(error))
  }
  {
    header,
    bits: BitReader::new(),
    golomb: GolombReader::new(),
    frame: None,
    frame_info: None,
    scan: None,
    deferred: None,
    deferred_peak: 0,
    height_marker: None,
    height_marker_seen: false,
    late_lse4_pending: false,
    restored_rows: [],
    opaque_rows: [],
    scans: [],
    restart_intervals: [],
    restart_counts: [],
    current_scan: -1,
    next_restart_mcu: 0L,
    restart_due: false,
    bytes_read: 0L,
    scan_end_offset: -1L,
    marker_offset: -1L,
    marker_code: 0,
    error_location: None,
    phase: Sample,
    phase_index: 0,
    phase_sign: 0,
    phase_pred: 0,
    phase_flag: 0,
    phase_prefix: 0,
    error: None,
    terminal,
  }
}

///|
pub fn Decoder::frame(self : Decoder) -> Frame? {
  self.frame
}

///|
pub fn Decoder::frame_info(self : Decoder) -> FrameInfo? {
  self.frame_info
}

///|
pub fn Decoder::scans(self : Decoder) -> Array[ScanInfo] {
  self.scans.copy()
}

///|
pub fn Decoder::current_scan(self : Decoder) -> ScanInfo? {
  if self.current_scan >= 0 && self.current_scan < self.scans.length() {
    Some(self.scans[self.current_scan])
  } else {
    None
  }
}

///|
pub fn Decoder::current_scan_index(self : Decoder) -> Int32 {
  self.current_scan
}

///|
/// Active restart interval in MCUs at the specified SOS. Zero denotes disabled.
pub fn Decoder::scan_restart_interval(self : Decoder, scan : Int32) -> Int64? {
  if scan >= 0 && scan < self.restart_intervals.length() {
    Some(self.restart_intervals[scan])
  } else {
    None
  }
}

///|
/// Count of validated RST markers in this scan, without retaining every offset.
pub fn Decoder::scan_restart_count(self : Decoder, scan : Int32) -> Int32 {
  if scan >= 0 && scan < self.restart_counts.length() {
    self.restart_counts[scan]
  } else {
    0
  }
}

///|
pub fn Decoder::current_component_index(self : Decoder) -> Int32 {
  match self.scan {
    Some(scan) => {
      let slot = if scan.last_row_idx >= 0 {
        scan.last_row_comp
      } else {
        scan.active_comp
      }
      scan.comp_indices[slot]
    }
    None => -1
  }
}

///|
pub fn Decoder::current_component_id(self : Decoder) -> Int32 {
  match self.scan {
    Some(scan) => {
      let slot = if scan.last_row_idx >= 0 {
        scan.last_row_comp
      } else {
        scan.active_comp
      }
      scan.comp_ids[slot]
    }
    None => -1
  }
}

///|
pub fn Decoder::current_row(self : Decoder) -> Int32 {
  match self.scan {
    Some(scan) => scan.last_row_idx
    None => -1
  }
}

///|
pub fn Decoder::current_row_width(self : Decoder) -> Int32 {
  self.index_row().length()
}

///|
pub fn Decoder::structure(self : Decoder) -> StreamStructure? {
  match self.frame_info {
    Some(frame) =>
      Some({
        soi_offset: self.header.soi_offset,
        sof_offset: self.header.sof_offset,
        sof_length: self.header.sof_length,
        eoi_offset: self.header.eoi_offset,
        frame,
        scans: self.scans.copy(),
        markers: self.header.markers.copy(),
      })
    None => None
  }
}

///|
/// Number of retained structure markers, without creating a structure snapshot.
pub fn Decoder::marker_count(self : Decoder) -> Int32 {
  self.header.markers.length()
}

///|
/// Reads one retained marker without copying the structure.
pub fn Decoder::marker_at(self : Decoder, index : Int32) -> MarkerRecord? {
  guard index >= 0 && index < self.header.markers.length() else { return None }
  Some(self.header.markers[index])
}

///|
pub fn Decoder::error_location(self : Decoder) -> ErrorLocation? {
  self.error_location
}

///|
pub fn Decoder::preset(self : Decoder) -> Preset? {
  self.scan.map(scan => scan.params.preset())
}

///|
/// Returns the SOS mapping selector for the given component slot. Zero denotes identity and -1 denotes an invalid slot.
pub fn Decoder::scan_mapping_selector(
  self : Decoder,
  scan_index : Int32,
  slot : Int32,
) -> Int32 {
  guard scan_index >= 0 && scan_index < self.header.scan_selectors.length() else {
    return -1
  }
  let selectors = self.header.scan_selectors[scan_index]
  guard slot >= 0 && slot < selectors.length() else { return -1 }
  selectors[slot]
}

///|
/// Mapping selector of the last delivered row, or zero when unmapped or unavailable.
pub fn Decoder::current_row_mapping_selector(self : Decoder) -> Int32 {
  match self.scan {
    Some(scan) if scan.last_row_idx >= 0 =>
      self.scan_mapping_selector(self.current_scan, scan.last_row_comp).max(0)
    _ => 0
  }
}

///|
/// Returns the entry width selected at this SOS. Zero denotes identity, -1 an invalid slot.
pub fn Decoder::scan_mapping_entry_bytes(self : Decoder, scan_index : Int32, slot : Int32) -> Int32 {
  let widths = self.header.scan_mapping_widths
  guard scan_index >= 0 && scan_index < widths.length() else { return -1 }
  let scan = widths[scan_index]
  guard slot >= 0 && slot < scan.length() else { return -1 }
  scan[slot]
}

///|
/// Entry byte width of the delivered row. Zero denotes identity or no row.
pub fn Decoder::current_row_mapping_entry_bytes(self : Decoder) -> Int32 {
  match self.scan {
    Some(scan) if scan.last_row_idx >= 0 =>
      self.scan_mapping_entry_bytes(self.current_scan, scan.last_row_comp).max(0)
    _ => 0
  }
}

///|
/// Borrows the reconstructed coding-domain samples or indices. Copy before another step.
pub fn Decoder::index_row(self : Decoder) -> FixedArray[Int32] {
  match self.scan {
    Some(scan) if scan.last_row_idx >= 0 => scan.decoded_row()
    _ => []
  }
}

///|
/// Borrows width × Wt bytes in transmission order on an opaque RowReady. Copy before another step.
pub fn Decoder::opaque_row(self : Decoder) -> FixedArray[Byte] {
  match self.scan {
    Some(scan) if scan.last_row_idx >= 0 && self.opaque_rows.length() > 0 =>
      self.opaque_rows[scan.last_row_comp]
    _ => []
  }
}

///|
/// Borrows the last scalar row after sample mapping or inverse point transform.
/// An opaque RowReady has no scalar row. Use opaque_row and index_row.
/// Copy it before another `step`.
pub fn Decoder::row(self : Decoder) -> FixedArray[Int32] {
  match self.scan {
    Some(scan) if scan.last_row_idx >= 0 =>
      if self.current_row_mapping_entry_bytes() > 1 {
        []
      } else if self.restored_rows.length() > 0 &&
        self.restored_rows[scan.last_row_comp].length() > 0 {
        self.restored_rows[scan.last_row_comp]
      } else {
        scan.decoded_row()
      }
    _ => []
  }
}

///|
fn Decoder::start_scan(
  self : Decoder,
  frame : Frame,
  params : Parameters,
  scan_info : ScanInfo,
) -> Unit {
  if frame.height == 0 || (self.header.allow_height_redefinition && self.current_scan < 0) {
    self.deferred = Some(DeferredScan::new(frame, params, scan_info))
    return
  }
  self.start_resolved_scan(frame, params, scan_info)
}

///|
fn Decoder::start_resolved_scan(
  self : Decoder,
  frame : Frame,
  params : Parameters,
  scan_info : ScanInfo,
) -> Unit {
  let info = match self.frame_info {
    Some(existing) => existing
    None => {
      let created = self.header.frame_info()
      self.frame_info = Some(created)
      created
    }
  }
  self.frame = Some(frame)
  self.scans.push(scan_info)
  self.restart_intervals.push(self.header.restart_interval)
  self.restart_counts.push(0)
  self.next_restart_mcu = self.header.restart_interval
  self.current_scan = self.scans.length() - 1
  let scan = Scan::new_interleaved(info, scan_info, params)
  let restored : Array[FixedArray[Int32]] = []
  let byte_rows : Array[FixedArray[Byte]] = []
  let entry_widths = self.header.scan_mapping_widths[self.current_scan]
  if scan.point_transform != 0 || entry_widths.any(width => width != 0) {
    for slot in 0..<scan.comp_widths.length() {
      let width = if scan.point_transform != 0 || entry_widths[slot] == 1 {
        scan.comp_widths[slot]
      } else {
        0
      }
      restored.push(FixedArray::make(width, 0))
      byte_rows.push(if entry_widths[slot] > 1 {
        FixedArray::make(scan.comp_widths[slot] * entry_widths[slot], b'\x00')
      } else {
        []
      })
    }
  }
  self.restored_rows = restored
  self.opaque_rows = byte_rows
  self.scan = Some(scan)
}

///|
/// Logical codec array and counter payload, including peak first-scan lookahead.
pub fn Decoder::workspace_bytes(self : Decoder) -> Int32 {
  let mut overhead = self.header.mapping_bytes.to_int64() +
    (self.header.segment.length() + 4 * self.header.preset.length()).to_int64()
  for row in self.restored_rows {
    overhead += 4L * row.length().to_int64()
  }
  for row in self.opaque_rows {
    overhead += row.length().to_int64()
  }
  if self.scan is Some(scan) {
    overhead += scan.workspace_bytes()
  }
  if self.scan is None && self.deferred is Some(held) {
    overhead += 4L * held.params.q_lut.length().to_int64()
  }
  if self.deferred_peak > 0 || self.deferred is Some(_) {
    overhead += self.deferred_peak.to_int64() + deferred_block_size.to_int64()
  }
  overhead.min(2_147_483_647L).to_int()
}

///|
/// Observe the current stage without stepping the decoder or retaining its buffers.
pub fn Decoder::deferred_height_stage(self : Decoder) -> DeferredHeightStage? {
  if self.terminal is Some(_) {
    return None
  }
  match self.deferred {
    Some(held) if held.replay => Some(ReplayingFirstScan)
    Some(_) => Some(CachingFirstScan)
    None if self.header.bits > 0 && self.header.height == 0 && self.header.extended_height == 0L =>
      Some(AwaitingHeight)
    None => None
  }
}

///|
/// Peak retained bytes from a first scan awaiting its height marker.
pub fn Decoder::deferred_scan_peak_bytes(self : Decoder) -> Int32 {
  self.deferred_peak
}

///|
pub fn Decoder::pending_bits(self : Decoder) -> Int32 {
  self.bits.left
}

///|
pub fn Decoder::cancel(self : Decoder) -> Unit {
  if self.terminal is None {
    self.deferred = None
    self.terminal = Some(Failed(Cancelled))
  }
}

///|
fn Decoder::start_sample(self : Decoder, scan : Scan) -> Unit {
  let { a, b, c, d } = scan.neighbors()
  let id = scan.context_id(a, b, c, d)
  let run = id == 0 && (scan.ilv != 2 || scan.other_components_in_run_context(scan.x))
  if run {
    self.phase = RunBits
    self.phase_pred = a
  } else {
    self.start_regular(scan, a, b, c, id)
  }
}

///|
fn Decoder::start_regular(
  self : Decoder,
  scan : Scan,
  a : Int32,
  b : Int32,
  c : Int32,
  id : Int32,
) -> Unit {
  let index = abs_i32(id)
  let sign = sign_of(id)
  let k = golomb_order(scan.ctx_a[index], scan.ctx_n[index])
  let p = scan.params
  self.golomb.start(k, p.limit, p.qbpp)
  self.phase = Regular
  self.phase_index = index
  self.phase_sign = sign
  self.phase_pred = scan.prediction_at(a, b, c, index, sign)
  self.phase_flag = scan.regular_invert(index, k)
}

///|
fn Decoder::start_interruption(self : Decoder, scan : Scan, a : Int32) -> Unit {
  let b = scan.previous[scan.x]
  let (kind, predicted, sign) = if scan.ilv != 2 &&
    abs_i32(a - b) <= scan.params.near {
    (1, a, 1)
  } else {
    (0, b, sign_of(b - a))
  }
  let k = scan.run_order(kind)
  let p = scan.params
  self.golomb.start(k, p.limit - run_exponents[scan.run_index] - 1, p.qbpp)
  self.phase = Interruption
  self.phase_index = kind
  self.phase_pred = predicted
  self.phase_sign = sign
  self.phase_flag = if scan.run_negative_odd(kind, k) { 1 } else { 0 }
}

///|
fn fill_run(scan : Scan, value : Int32, count : Int32) -> Unit {
  let start = scan.x
  if scan.ilv == 2 {
    for slot in 0..<scan.comp_indices.length() {
      scan.select_component(slot)
      let a = scan.left()
      for i in 0..<count {
        scan.current[start + i] = a
      }
    }
    scan.select_component(0)
  } else {
    for i in 0..<count {
      scan.current[start + i] = value
    }
  }
  scan.x = start + count
}

///|
// Returns 1 when making progress, 0 when another entropy byte is needed, -1 on error.
fn Decoder::advance_scan(self : Decoder, scan : Scan) -> Int32 {
  let p = scan.params
  match self.phase {
    Sample => {
      self.start_sample(scan)
      1
    }
    Regular => {
      let mapped = self.golomb.read(self.bits)
      if mapped == -1 {
        return 0
      }
      if mapped == -2 {
        self.error = Some(InvalidData("Golomb unary exceeds limit"))
        return -1
      }
      let error = unmap_regular(mapped ^ self.phase_flag)
      if !p.is_valid_error(error) {
        self.error = Some(InvalidData("prediction residual outside RANGE"))
        return -1
      }
      scan.update_regular(self.phase_index, error)
      scan.store(p.reconstruct(self.phase_pred, self.phase_sign * error))
      if scan.active_comp != 0 && scan.ilv == 2 {
        let { a, b, c, d } = scan.neighbors()
        self.start_regular(scan, a, b, c, scan.context_id(a, b, c, d))
      } else {
        self.phase = Sample
      }
      1
    }
    RunBits => {
      if self.bits.left == 0 {
        return 0
      }
      let exponent = run_exponents[scan.run_index]
      let a = self.phase_pred
      if self.bits.take(1) == 1 {
        let block = 1 << exponent
        let count = min(block, scan.active_width - scan.x)
        fill_run(scan, a, count)
        if count == block {
          scan.run_index = min(31, scan.run_index + 1)
        }
      } else {
        self.phase = RunRemainder
        self.phase_flag = exponent
        self.phase_prefix = 0
      }
      1
    }
    RunRemainder => {
      let remaining = self.phase_flag
      let take = min(remaining, self.bits.left)
      let value = (self.phase_prefix << take) | self.bits.take(take)
      if take < remaining {
        self.phase_flag = remaining - take
        self.phase_prefix = value
        return 0
      }
      if value >= scan.active_width - scan.x {
        self.error = Some(InvalidData("run interruption outside row"))
        return -1
      }
      let a = self.phase_pred
      fill_run(scan, a, value)
      self.start_interruption(scan, a)
      1
    }
    Interruption => {
      let mapped = self.golomb.read(self.bits)
      if mapped == -1 {
        return 0
      }
      if mapped == -2 {
        self.error = Some(InvalidData("Golomb unary exceeds limit"))
        return -1
      }
      let kind = self.phase_index
      let shifted = mapped + kind
      let magnitude = (shifted + 1) >> 1
      let negative = ((shifted & 1) == 1) == (self.phase_flag != 0)
      let error = if negative { -magnitude } else { magnitude }
      if !p.is_valid_error(error) {
        self.error = Some(InvalidData("prediction residual outside RANGE"))
        return -1
      }
      scan.update_run(kind, error, mapped)
      scan.store(p.reconstruct(self.phase_pred, self.phase_sign * error))
      if scan.active_comp != 0 && scan.ilv == 2 {
        self.start_interruption(scan, scan.left())
      } else {
        scan.run_index = max(0, scan.run_index - 1)
        self.phase = Sample
      }
      1
    }
    _ => 0
  }
}

///|
fn Decoder::complete_current_scan(self : Decoder) -> Unit {
  if self.current_scan >= 0 && self.current_scan < self.scans.length() {
    let cur = self.scans[self.current_scan]
    self.scans[self.current_scan] = {
      ..cur,
      end_offset: self.scan_end_offset,
      completed: true,
    }
  }
}

///|
fn Decoder::record_scan_error_location(
  self : Decoder, marker : Int32, offset : Int64,
) -> Unit {
  // Entropy errors refer to the component being read, even after earlier row deliveries.
  let component_id = match self.scan {
    Some(scan) if scan.ilv == 2 => scan.comp_ids[scan.active_comp]
    _ => self.current_component_id()
  }
  self.error_location = Some({
    scan_index: self.current_scan, component_id, marker, offset,
  })
}

///|
fn Decoder::record_error_location(self : Decoder, error : CodecError) -> Unit {
  if self.error_location is Some(_) {
    return
  }
  if self.scan is None {
    let scan_idx = if self.header.bits > 0 {
      self.header.scan_count
    } else {
      -1
    }
    let (component_id, marker, offset) = match self.header.phase {
      StartPrefix | MarkerPrefix if error is Truncated => (-1, 0, self.bytes_read)
      _ => (self.header.last_component_id, self.header.marker, self.header.marker_offset)
    }
    self.error_location = Some({ scan_index: scan_idx, component_id, marker, offset })
  } else {
    let (marker, offset) = match self.phase {
      EndCode => (self.marker_code, self.marker_offset)
      _ => (0, self.bytes_read)
    }
    self.record_scan_error_location(marker, offset)
  }
}

///|
// Returns 1 on Done (EOI after all scans), 0 while continuing, -1 if transitioned to inter-scan HeaderParser.
fn Decoder::advance_end(self : Decoder, byte : Int32) -> Int32 raise CodecError {
  match self.phase {
    StuffedPadding => {
      guard byte == 0 else { raise InvalidData("nonzero stuffed pad byte") }
      if !self.restart_due {
        self.scan_end_offset = self.bytes_read
      }
      self.phase = EndPrefix
    }
    EndPrefix => {
      guard byte == 0xFF else {
        self.record_scan_error_location(0, self.bytes_read - 1L)
        raise InvalidData(if self.restart_due { "missing restart marker prefix" } else { "missing EOI prefix" })
      }
      self.marker_offset = self.bytes_read - 1L
      self.marker_code = 0
      self.phase = EndCode
    }
    EndCode => {
      if byte == 0xFF {
        self.marker_offset = self.bytes_read - 1L
        return 0
      }
      // The marker starts at the last FF; earlier FF bytes are fill.
      self.marker_offset = self.bytes_read - 2L
      self.marker_code = byte
      if self.restart_due {
        let count = self.restart_counts[self.current_scan]
        let expected = 0xD0 + (count & 7)
        guard byte == expected else {
          raise InvalidData("missing or out-of-sequence restart marker")
        }
        self.scan.unwrap().restart()
        self.restart_counts[self.current_scan] = count + 1
        self.next_restart_mcu += self.restart_intervals[self.current_scan]
        self.restart_due = false
        self.bits.reset()
        self.golomb.reset()
        self.phase = Sample
        return 0
      }
      self.complete_current_scan()
      if byte == 0xDC || (byte == 0xF8 && self.late_lse4_pending) {
        guard self.current_scan == 0 && !self.height_marker_seen else {
          raise InvalidData("duplicate or displaced DNL")
        }
        self.height_marker = Some(HeightMarker::new(byte, self.bytes_read - 2L))
        return 0
      }
      if byte == 0xD9 {
        guard self.header.all_components_scanned() else {
          raise InvalidData("premature EOI: missing frame components")
        }
        self.header.eoi_offset = self.marker_offset
        self.header.record_marker(0xD9, self.marker_offset, 2, -1, 0)
        return 1
      }
      if self.header.all_components_scanned() {
        match byte {
          0xD0..<=0xD7 => raise InvalidData("restart marker after final interval")
          _ => raise InvalidData("unexpected marker after final scan")
        }
      }
      self.scan = None
      self.bits.reset()
      self.golomb.reset()
      self.phase = Sample
      self.header.begin_inter_scan(self.marker_offset)
      return -1
    }
    _ => ()
  }
  0
}

///|
fn Decoder::resolve_deferred(
  self : Decoder,
  held : DeferredScan,
  marker : HeightMarker?,
) -> Unit raise CodecError {
  let height = match marker {
    Some(value) => value.number_of_lines(self.header.width)
    None => held.frame.height.to_int64()
  }
  guard height <= self.header.limits.max_height.to_int64() && height <= 2_147_483_647L else {
    raise ResourceLimit("deferred height exceeds frame dimensions limit")
  }
  self.header.height = height.to_int()
  let info = self.header.frame_info()
  validate_frame_dimensions(info, self.header.limits) catch {
    InvalidArgument(_) => raise ResourceLimit("deferred frame exceeds supported dimensions")
    error => raise error
  }
  if held.info.interleave == 2 {
    let first = info.component_height(held.info.component_indices[0])
    for component in held.info.component_indices {
      guard info.component_height(component) == first else {
        raise InvalidData("sample-interleaved components must have identical dimensions")
      }
    }
  }
  if marker is Some(value) {
    self.header.charge_metadata_bytes(value.size + 4)
  }
  held.flush()
  held.replay = true
  self.late_lse4_pending = marker is Some(value) && value.code == 0xF8
  self.bytes_read = held.info.entropy_offset
  self.start_resolved_scan({ ..held.frame, height: height.to_int(), }, held.params, held.info)
}

///|
/// Decodes one slice and stops at a row event or the exact EOI byte.
/// Deferred geometry retains only the first coded scan until the height is confirmed.
pub fn Decoder::step(
  self : Decoder,
  input : Bytes,
  offset : Int32,
  length : Int32,
  eof : Bool,
) -> DecodeStep {
  if self.terminal is Some(status) {
    return { consumed: 0, status, }
  }
  let mut consumed = 0
  let status = try {
    guard offset >= 0 && length >= 0 && offset <= input.length() &&
      length <= input.length() - offset else { raise InvalidArgument("input byte slice") }
    while true {
      match self.deferred {
        None => {
          let result = self.step_known(input, offset + consumed, length - consumed, eof)
          consumed += result.consumed
          if self.deferred is None || !(result.status is NeedInput) {
            break result.status
          }
        }
        Some(held) if held.replay => {
          if held.replay_block == held.blocks.length() {
            guard (held.ordinary_end && self.scan is None) ||
              (self.height_marker_seen && self.phase is EndPrefix) else {
              raise InvalidData("first scan does not match the declared line count")
            }
            self.deferred = None
            continue
          }
          let bytes = held.blocks[held.replay_block]
          self.deferred = None
          let result = self.step_known(
            bytes, held.replay_offset, bytes.length() - held.replay_offset, false,
          )
          if result.status is Failed(_) || result.status is Done {
            break result.status
          }
          held.replay_offset += result.consumed
          if held.replay_offset == bytes.length() {
            held.blocks[held.replay_block] = b""
            held.replay_block += 1
            held.replay_offset = 0
          }
          self.deferred = Some(held)
          if !(result.status is NeedInput) {
            break result.status
          }
        }
        Some(held) => {
          if consumed == length {
            if eof { raise Truncated }
            break NeedInput
          }
          let byte = input[offset + consumed].to_int()
          consumed += 1
          self.bytes_read += 1L
          let marker = held.accept(byte, self.bytes_read - 1L)
          self.deferred_peak = held.bytes
          if marker is Some(_) || held.ordinary_end {
            self.resolve_deferred(held, marker)
          }
        }
      }
    } nobreak { NeedInput }
  } catch {
    error => {
      if self.deferred is Some(held) && !held.replay {
        let (marker, offset) = match held.marker {
          Some(marker) => (marker.code, marker.offset)
          None if held.rejected_marker != 0 => (held.rejected_marker, held.prefix_offset)
          None if error is Truncated && held.prefix_length > 0 => (0, held.prefix_offset)
          None if error is Truncated || error is InvalidArgument(_) => (0, self.bytes_read)
          None => (0, self.bytes_read - 1L)
        }
        self.error_location = Some({
          scan_index: 0, component_id: held.info.component_id, marker, offset,
        })
      } else {
        self.record_error_location(error)
      }
      self.deferred = None
      self.terminal = Some(Failed(error))
      Failed(error)
    }
  }
  { consumed, status, }
}

///|
// Decode common ILV2 regular symbols in wire order. A 0xff, a long code
// or a possible joint run resumes the incremental reader at the exact bit.
fn Decoder::read_vector_regular(
  self : Decoder, scan : Scan, input : Bytes, start : Int, end : Int,
) -> Int {
  let p = scan.params
  let count = scan.comp_indices.length()
  let width = scan.active_width
  let mut x = scan.x
  let mut slot = 0
  let mut pos = start
  let mut left = self.bits.left
  let mut window = if left == 0 { 0U } else {
    self.bits.word.reinterpret_as_uint() << (32 - left)
  }
  while x < width {
    let curr = scan.comp_curr[slot]
    let { a, b, c, d } = row_neighbors(
      scan.comp_prev[slot], curr, scan.comp_prev_left[slot], x, min(x + 1, width - 1),
    )
    let id = scan.context_id(a, b, c, d)
    // Once any component is regular, every slot of this vector is regular,
    // including slot zero and any later slots whose own context is zero.
    if slot == 0 && id == 0 && scan.other_components_in_run_context(x) { break }
    while left <= 24 && pos < end {
      let byte = input[pos].to_int()
      if byte == 255 { break }
      window = window | (byte.reinterpret_as_uint() << (24 - left))
      pos += 1
      left += 8
    }
    if left == 0 { break }
    let index = abs_i32(id)
    let sign = sign_of(id)
    let k = golomb_order(scan.ctx_a[index], scan.ctx_n[index])
    let zeros = window.clz()
    let size = zeros + 1 + k
    if zeros >= p.escape_limit || size > left || size >= 32 { break }
    let suffix = (window >> (32 - size)).reinterpret_as_int() & ((1 << k) - 1)
    let mapped = (zeros << k) | suffix
    let error = unmap_regular(mapped ^ scan.regular_invert(index, k))
    if !p.is_valid_error(error) { break }
    let predicted = scan.prediction_at(a, b, c, index, sign)
    scan.update_regular(index, error)
    curr[x] = p.reconstruct(predicted, sign * error)
    window = window << size
    left -= size
    slot += 1
    if slot == count {
      slot = 0
      x += 1
    }
  }
  if x == scan.x && slot == 0 { return 0 }
  // Entry has at most one partial byte. All lookahead bytes are ordinary
  // eight-bit bytes; return completely unused ones to the caller.
  let used = pos - start - left / 8
  self.bits.left = left % 8
  if used > 0 { self.bits.word = input[start + used - 1].to_int() }
  scan.x = x
  if slot != 0 {
    scan.select_component(slot)
    let { a, b, c, d } = scan.neighbors()
    self.start_regular(scan, a, b, c, scan.context_id(a, b, c, d))
  }
  used
}

///|
fn Decoder::step_known(
  self : Decoder,
  input : Bytes,
  offset : Int32,
  length : Int32,
  eof : Bool,
) -> DecodeStep {
  if self.terminal is Some(status) {
    return { consumed: 0, status, }
  }
  let mut consumed = 0
  let status = try {
    guard offset >= 0 &&
      length >= 0 &&
      offset <= input.length() &&
      length <= input.length() - offset else {
      raise InvalidArgument("input byte slice")
    }
    while true {
      match self.scan {
        Some(scan) if !scan.is_finished() && !self.restart_due => {
          if scan.x == scan.active_width {
            let is_real = scan.next_line_or_finish()
            if self.current_scan >= 0 && self.current_scan < self.scans.length() {
              let cur = self.scans[self.current_scan]
              self.scans[self.current_scan] = {
                ..cur,
                rows_decoded: scan.total_rows,
              }
            }
            let complete = scan.is_finished()
            self.restart_due = !complete && self.next_restart_mcu > 0L &&
              scan.completed_mcus().to_int64() == self.next_restart_mcu
            self.phase = if complete || self.restart_due { Padding } else { Sample }
            if is_real {
              let pt = scan.point_transform
              let tid = self.current_row_mapping_selector()
              // Prediction rows always retain the reconstructed coding-domain indices.
              if pt != 0 {
                let coded = scan.decoded_row()
                let restored = self.restored_rows[scan.last_row_comp]
                for x in 0..<coded.length() {
                  restored[x] = coded[x] << pt
                }
              } else if tid != 0 && self.header.mappings.get(tid) is Some(table) {
                let coded = scan.decoded_row()
                let width = table.width
                let capacity = mapping_payload_limit / width
                if width == 1 {
                  let restored = self.restored_rows[scan.last_row_comp]
                  for x in 0..<coded.length() {
                    let index = coded[x]
                    restored[x] = table.chunks[index / capacity][index % capacity].to_int()
                  }
                } else {
                  let row = self.opaque_rows[scan.last_row_comp]
                  for x in 0..<coded.length() {
                    let index = coded[x]
                    let chunk = table.chunks[index / capacity]
                    let start = (index % capacity) * width
                    for b in 0..<width {
                      row[x * width + b] = chunk[start + b]
                    }
                  }
                }
              }
              break RowReady
            }
            continue
          }
          if scan.ilv == 2 && self.phase is Sample && !self.bits.stuffed &&
            length - consumed >= 4 {
            let used = self.read_vector_regular(scan, input, offset + consumed, offset + length)
            consumed += used
            self.bytes_read += used.to_int64()
            if scan.x == scan.active_width { continue }
          }
          if scan.ilv != 2 && self.phase is Sample && consumed < length {
            let p = scan.params
            let prev = scan.previous
            let curr = scan.current
            let width = scan.active_width
            let width_m1 = width - 1
            let near = p.near
            let maxval = p.maxval
            let step = p.step
            let range = p.range
            let min_err = p.min_err
            let max_err = p.max_err
            let wrap = p.wrap
            let maxval_plus_near = p.maxval_plus_near
            let neg_near = p.neg_near
            let qbpp = p.qbpp
            let limit = p.limit
            let escape_limit = p.escape_limit
            let t3 = p.t3
            let q_lut = p.q_lut
            let q_lut_len_u = q_lut.length().reinterpret_as_uint()
            let reset = p.reset
            let ctx_a = scan.ctx_a
            let ctx_b = scan.ctx_b
            let ctx_c = scan.ctx_c
            let ctx_n = scan.ctx_n
            let run_a = scan.run_a
            let run_n = scan.run_n
            let run_neg = scan.run_neg
            let mut x = scan.x
            let mut run_index = scan.run_index
            let mut pos = offset + consumed
            let end = offset + length
            let mut bleft = self.bits.left
            let mask0 = if bleft == 0 { 0U } else { (1U << bleft) - 1U }
            let mut bbuf = if bleft == 0 {
              0U
            } else {
              (self.bits.word.reinterpret_as_uint() & mask0) << (32 - bleft)
            }
            let mut stuffed = self.bits.stuffed
            let mut stuffed_mask = 0U
            let mut pushed = 0
            let mut a = if x == 0 { prev[0] } else { curr[x - 1] }
            let mut b = prev[x]
            let mut c = if x == 0 { scan.previous_left } else { prev[x - 1] }
            let g2_0 = b - c
            let idx2_0 = g2_0 + t3
            let mut q2 = if idx2_0.reinterpret_as_uint() < q_lut_len_u {
              q_lut[idx2_0]
            } else if g2_0 < 0 {
              -4
            } else {
              4
            }
            let mut abort_fast = false
            while x < width && !abort_fast {
              while bleft <= 24 && pos < end {
                let byte = input[pos].to_int()
                if stuffed {
                  if byte >= 128 {
                    break
                  }
                  bbuf = bbuf | (byte.reinterpret_as_uint() << (25 - bleft))
                  bleft += 7
                  stuffed = false
                  stuffed_mask = (stuffed_mask << 1) | 1U
                  pos += 1
                  pushed += 1
                } else if byte == 255 {
                  if pos + 1 >= end || input[pos + 1].to_int() >= 128 {
                    break
                  }
                  bbuf = bbuf | (255U << (24 - bleft))
                  bleft += 8
                  stuffed = true
                  stuffed_mask = stuffed_mask << 1
                  pos += 1
                  pushed += 1
                } else {
                  bbuf = bbuf | (byte.reinterpret_as_uint() << (24 - bleft))
                  bleft += 8
                  stuffed = false
                  stuffed_mask = stuffed_mask << 1
                  pos += 1
                  pushed += 1
                }
              }
              let d = if x < width_m1 { prev[x + 1] } else { b }
              let g1 = d - b
              let idx1 = g1 + t3
              let q1 = if idx1.reinterpret_as_uint() < q_lut_len_u {
                q_lut[idx1]
              } else if g1 < 0 {
                -4
              } else {
                4
              }
              let g3 = c - a
              let idx3 = g3 + t3
              let q3 = if idx3.reinterpret_as_uint() < q_lut_len_u {
                q_lut[idx3]
              } else if g3 < 0 {
                -4
              } else {
                4
              }
              let id = (q1 * 9 + q2) * 9 + q3
              if id != 0 {
                let (index, sign) = if id < 0 { (-id, -1) } else { (id, 1) }
                let (low, high) = if a < b { (a, b) } else { (b, a) }
                let edge = if c >= high {
                  low
                } else if c <= low {
                  high
                } else {
                  a + b - c
                }
                // Check the index once for all four fixed-length context arrays.
                let cc = ctx_c[index]
                let raw_pred = edge + cc * sign
                let predicted = if raw_pred < 0 {
                  0
                } else if raw_pred > maxval {
                  maxval
                } else {
                  raw_pred
                }
                let ca = ctx_a.unsafe_get(index)
                let mut cn = ctx_n.unsafe_get(index)
                let mut cb = ctx_b.unsafe_get(index)
                let k = golomb_order(ca, cn)
                let zeros = bbuf.clz()
                if zeros < 31 && zeros < escape_limit && zeros + 1 + k <= bleft {
                  bbuf = bbuf << (zeros + 1)
                  bleft -= zeros + 1
                  let rem = if k == 0 {
                    0
                  } else {
                    let r = (bbuf >> (32 - k)).reinterpret_as_int()
                    bbuf = bbuf << k
                    bleft -= k
                    r
                  }
                  let mut mapped = (zeros << k) | rem
                  if near == 0 && k == 0 && cb << 1 <= -cn {
                    mapped = mapped ^ 1
                  }
                  let error = if (mapped & 1) == 0 {
                    mapped >> 1
                  } else {
                    -((mapped + 1) >> 1)
                  }
                  if error < min_err || error > max_err {
                    self.error = Some(
                      InvalidData("prediction residual outside RANGE"),
                    )
                    abort_fast = true
                    break
                  }
                  let err_abs = if error < 0 { -error } else { error }
                  let mut ua = ca + err_abs.reinterpret_as_uint()
                  cb = cb + error * step
                  if cn == reset {
                    ua = ua >> 1
                    cb = cb >> 1
                    cn = cn >> 1
                  }
                  cn += 1
                  let mut uc = cc
                  if cb <= -cn {
                    cb += cn
                    if cb <= -cn {
                      cb = -cn + 1
                    }
                    if uc > -128 {
                      uc -= 1
                    }
                  } else if cb > 0 {
                    cb -= cn
                    if cb > 0 {
                      cb = 0
                    }
                    if uc < 127 {
                      uc += 1
                    }
                  }
                  ctx_a.unsafe_set(index, ua)
                  ctx_b.unsafe_set(index, cb)
                  ctx_c.unsafe_set(index, uc)
                  ctx_n.unsafe_set(index, cn)
                  let recon = if near == 0 {
                    let corr = predicted + sign * error
                    if corr < 0 {
                      corr + range
                    } else if corr > maxval {
                      corr - range
                    } else {
                      corr
                    }
                  } else {
                    let corr = predicted + sign * error * step
                    let in_r = if corr < neg_near {
                      corr + wrap
                    } else if corr > maxval_plus_near {
                      corr - wrap
                    } else {
                      corr
                    }
                    clamp_sample(in_r, maxval)
                  }
                  curr[x] = recon
                  a = recon
                  c = b
                  b = d
                  q2 = q1
                  x += 1
                } else {
                  self.golomb.start(k, limit, qbpp)
                  self.phase = Regular
                  self.phase_index = index
                  self.phase_sign = sign
                  self.phase_pred = predicted
                  self.phase_flag = if near == 0 && k == 0 && cb << 1 <= -cn {
                    1
                  } else {
                    0
                  }
                  abort_fast = true
                  break
                }
              } else {
                while x < width {
                  while bleft <= 24 && pos < end {
                    let byte = input[pos].to_int()
                    if stuffed {
                      if byte >= 128 {
                        break
                      }
                      bbuf = bbuf | (byte.reinterpret_as_uint() << (25 - bleft))
                      bleft += 7
                      stuffed = false
                      stuffed_mask = (stuffed_mask << 1) | 1U
                      pos += 1
                      pushed += 1
                    } else if byte == 255 {
                      if pos + 1 >= end || input[pos + 1].to_int() >= 128 {
                        break
                      }
                      bbuf = bbuf | (255U << (24 - bleft))
                      bleft += 8
                      stuffed = true
                      stuffed_mask = stuffed_mask << 1
                      pos += 1
                      pushed += 1
                    } else {
                      bbuf = bbuf | (byte.reinterpret_as_uint() << (24 - bleft))
                      bleft += 8
                      stuffed = false
                      stuffed_mask = stuffed_mask << 1
                      pos += 1
                      pushed += 1
                    }
                  }
                  if bleft == 0 {
                    self.phase = RunBits
                    self.phase_pred = a
                    abort_fast = true
                    break
                  }
                  let exponent = run_exponents[run_index]
                  if bbuf.reinterpret_as_int() < 0 {
                    bbuf = bbuf << 1
                    bleft -= 1
                    let block = 1 << exponent
                    let rem_row = width - x
                    let count = if block < rem_row { block } else { rem_row }
                    let stop_x = x + count
                    while x < stop_x {
                      curr[x] = a
                      x += 1
                    }
                    if count == block && run_index < 31 {
                      run_index += 1
                    }
                  } else if bleft < 1 + exponent {
                    bbuf = bbuf << 1
                    bleft -= 1
                    self.phase = RunRemainder
                    self.phase_pred = a
                    self.phase_flag = exponent
                    self.phase_prefix = 0
                    abort_fast = true
                    break
                  } else {
                    bbuf = bbuf << 1
                    bleft -= 1
                    let run_rem = if exponent == 0 {
                      0
                    } else {
                      let r = (bbuf >> (32 - exponent)).reinterpret_as_int()
                      bbuf = bbuf << exponent
                      bleft -= exponent
                      r
                    }
                    if run_rem >= width - x {
                      self.error = Some(
                        InvalidData("run interruption outside row"),
                      )
                      abort_fast = true
                      break
                    }
                    let stop_x = x + run_rem
                    while x < stop_x {
                      curr[x] = a
                      x += 1
                    }
                    while bleft <= 24 && pos < end {
                      let byte = input[pos].to_int()
                      if stuffed {
                        if byte >= 128 {
                          break
                        }
                        bbuf = bbuf |
                          (byte.reinterpret_as_uint() << (25 - bleft))
                        bleft += 7
                        stuffed = false
                        stuffed_mask = (stuffed_mask << 1) | 1U
                        pos += 1
                        pushed += 1
                      } else if byte == 255 {
                        if pos + 1 >= end || input[pos + 1].to_int() >= 128 {
                          break
                        }
                        bbuf = bbuf | (255U << (24 - bleft))
                        bleft += 8
                        stuffed = true
                        stuffed_mask = stuffed_mask << 1
                        pos += 1
                        pushed += 1
                      } else {
                        bbuf = bbuf |
                          (byte.reinterpret_as_uint() << (24 - bleft))
                        bleft += 8
                        stuffed = false
                        stuffed_mask = stuffed_mask << 1
                        pos += 1
                        pushed += 1
                      }
                    }
                    let rb = prev[x]
                    let d_ab = a - rb
                    let (kind, predicted, sign) = if (if d_ab < 0 {
                        -d_ab
                      } else {
                        d_ab
                      }) <=
                      near {
                      (1, a, 1)
                    } else {
                      (0, rb, if rb < a { -1 } else { 1 })
                    }
                    let rn = run_n[kind]
                    let ra = run_a[kind]
                    let k = golomb_order(
                      ra +
                      ((rn >> 1) & (if kind != 0 { -1 } else { 0 })).reinterpret_as_uint(),
                      rn,
                    )
                    let r_esc = escape_limit - exponent - 1
                    let zeros = bbuf.clz()
                    if zeros < 31 && zeros < r_esc && zeros + 1 + k <= bleft {
                      bbuf = bbuf << (zeros + 1)
                      bleft -= zeros + 1
                      let rem = if k == 0 {
                        0
                      } else {
                        let r = (bbuf >> (32 - k)).reinterpret_as_int()
                        bbuf = bbuf << k
                        bleft -= k
                        r
                      }
                      let mapped = (zeros << k) | rem
                      let shifted = mapped + kind
                      let magnitude = (shifted + 1) >> 1
                      let neg_odd = k != 0 || run_neg[kind] << 1 >= rn
                      let negative = ((shifted & 1) == 1) == neg_odd
                      let error = if negative { -magnitude } else { magnitude }
                      if error < min_err || error > max_err {
                        self.error = Some(
                          InvalidData("prediction residual outside RANGE"),
                        )
                        abort_fast = true
                        break
                      }
                      let mut rneg = run_neg[kind] +
                        (if error < 0 { 1 } else { 0 })
                      let mut ua = ra +
                        ((mapped + 1 - kind) >> 1).reinterpret_as_uint()
                      let mut un = rn
                      if un == reset {
                        ua = ua >> 1
                        un = un >> 1
                        rneg = rneg >> 1
                      }
                      run_a[kind] = ua
                      run_n[kind] = un + 1
                      run_neg[kind] = rneg
                      let recon = p.reconstruct(predicted, sign * error)
                      curr[x] = recon
                      x += 1
                      if run_index > 0 {
                        run_index -= 1
                      }
                      a = recon
                      if x < width {
                        b = prev[x]
                        c = prev[x - 1]
                        let g2_r = b - c
                        let idx2_r = g2_r + t3
                        q2 = if idx2_r.reinterpret_as_uint() < q_lut_len_u {
                          q_lut[idx2_r]
                        } else if g2_r < 0 {
                          -4
                        } else {
                          4
                        }
                      }
                      break
                    } else {
                      self.golomb.start(k, limit - exponent - 1, qbpp)
                      self.phase = Interruption
                      self.phase_index = kind
                      self.phase_pred = predicted
                      self.phase_sign = sign
                      self.phase_flag = if k != 0 || run_neg[kind] << 1 >= rn {
                        1
                      } else {
                        0
                      }
                      abort_fast = true
                      break
                    }
                  }
                }
              }
            }
            while pushed > 0 {
              let w = if (stuffed_mask & 1U) != 0U { 7 } else { 8 }
              if bleft < w {
                break
              }
              pos -= 1
              bleft -= w
              stuffed = w == 7
              stuffed_mask = stuffed_mask >> 1
              pushed -= 1
            }
            self.bits.left = bleft
            self.bits.word = if bleft == 0 {
              0
            } else {
              (bbuf >> (32 - bleft)).reinterpret_as_int()
            }
            self.bits.stuffed = stuffed
            scan.x = x
            scan.run_index = run_index
            let next_consumed = pos - offset
            self.bytes_read += (next_consumed - consumed).to_int64()
            consumed = next_consumed
            if self.error is Some(err) {
              self.error = None
              raise err
            }
            if scan.x == width || !(self.phase is Sample) || consumed < length {
              continue
            }
          }
          let res = self.advance_scan(scan)
          if res > 0 {
            continue
          }
          if res < 0 {
            if self.error is Some(err) {
              self.error = None
              raise err
            }
          }
        }
        Some(_) if self.phase is Padding => {
          guard self.bits.take(self.bits.left) == 0 else {
            raise InvalidData("nonzero entropy padding")
          }
          if !self.bits.stuffed && !self.restart_due {
            self.scan_end_offset = self.bytes_read
          }
          self.phase = if self.bits.stuffed {
            StuffedPadding
          } else {
            EndPrefix
          }
        }
        _ => ()
      }
      if consumed == length {
        if eof {
          raise Truncated
        }
        break NeedInput
      }
      let byte = input[offset + consumed].to_int()
      consumed += 1
      self.bytes_read += 1L
      match self.scan {
        None =>
          if self.header.accept(byte, self.bytes_read)
            is Some((frame, params, scan_info)) {
            self.start_scan(frame, params, scan_info)
            if self.deferred is Some(_) {
              break NeedInput
            }
          }
        Some(_) =>
          if self.height_marker is Some(marker) {
            if marker.accept(byte) {
              let height = marker.number_of_lines(self.header.width)
              guard height == self.header.height.to_int64() else {
                raise UnsupportedFeature("DNL would change the nonzero frame height")
              }
              // Deferred replay already charged this marker when resolving the geometry.
              if self.deferred_peak == 0 {
                self.header.charge_metadata_bytes(marker.size + 4)
              }
              self.header.record_marker(
                marker.code, marker.offset, marker.size + 4, 0,
                if marker.code == 0xDC { self.header.height } else { 4 },
              )
              self.height_marker_seen = true
              self.late_lse4_pending = false
              self.height_marker = None
              self.phase = EndPrefix
            }
          } else {
            match self.phase {
              StuffedPadding | EndPrefix | EndCode => {
                let end_state = self.advance_end(byte)
                if end_state > 0 {
                  break Done
                } else if end_state < 0 {
                  if self.header.accept(byte, self.bytes_read)
                    is Some((frame, params, scan_info)) {
                    self.start_scan(frame, params, scan_info)
                  }
                }
              }
              _ => {
                let err_code = self.bits.byte(byte)
                if err_code != 0 {
                  if byte == 0xFF {
                    self.record_scan_error_location(0, self.bytes_read - 1L)
                  } else {
                    self.record_scan_error_location(byte, self.bytes_read - 2L)
                  }
                  raise InvalidData(if err_code == 1 {
                    "restart marker before interval boundary"
                  } else {
                    "marker inside an incomplete scan"
                  })
                }
              }
            }
          }
      }
    } nobreak {
      NeedInput
    }
  } catch {
    error => {
      self.record_error_location(error)
      Failed(error)
    }
  }
  match status {
    Done | Failed(_) => self.terminal = Some(status)
    _ => ()
  }
  { consumed, status, }
}
