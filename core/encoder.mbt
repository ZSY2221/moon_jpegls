///|
priv struct ResolvedScan {
  scan_info : ScanInfo
  params : Parameters
  lse_marker : Preset?
  mappings : ScanMappingTables
  restart_interval : Int64
  dri_marker : Int64?
}

///|
pub struct Encoder {
  priv frame_info : FrameInfo
  priv scans : Array[ResolvedScan]
  priv mut scan_index : Int32
  priv mut scan : Scan
  priv bits : BitWriter
  priv defer_height : Bool
  priv mut scan_header : Bool
  priv mut scan_dri_written : Bool
  priv mut scan_preset_written : Bool
  priv mut mapping_table : Int32
  priv mut mapping_offset : Int32
  priv mut mapping_remaining : Int32
  priv mut next_restart_mcu : Int64
  priv mut restart_number : Int32
  priv mut restart_due : Bool
  priv mut trailer : Bool
  priv mut run : Int32
  priv vector : FixedArray[Int32]
  priv mut vector_size : Int32
  priv mut terminal : Status?
}

///|
/// Creates an ILV=0/1/2 encoder. If supplied, mappings align with scans.
/// Mapped component inputs are coding-domain indices. NEAR applies to these indices.
/// Selectors may refer to external tables. Those definitions are omitted from the image.
/// A nonempty restart interval array selects each SOS's interval in MCUs.
/// A deferred-height frame declares its known input height after the first scan.
pub fn Encoder::new_scans(
  frame_info : FrameInfo,
  scans : Array[MultiScanSpec],
  limits : Limits,
  mappings~ : Array[ScanMappings] = [],
  mapping_tables~ : Array[ScanMappingTables] = [],
  external_tables~ : TableContext? = None,
  restart_intervals~ : Array[Int64] = [],
  defer_height~ : Bool = false,
) -> Encoder raise CodecError {
  validate_limits(limits)
  let count = frame_info.components.length()
  guard frame_info.bits >= 2 && frame_info.bits <= 16 else {
    raise InvalidArgument("sample precision must be in 2..16")
  }
  for index in 0..<count {
    let comp = frame_info.components[index]
    guard comp.id >= 0 && comp.id <= 255 else {
      raise InvalidArgument("component id must be in 0..255")
    }
    guard comp.h_sampling >= 1 &&
      comp.h_sampling <= 4 &&
      comp.v_sampling >= 1 &&
      comp.v_sampling <= 4 else {
      raise InvalidArgument("component sampling factors must be in 1..4")
    }
    for earlier in 0..<index {
      guard comp.id != frame_info.components[earlier].id else {
        raise InvalidArgument("duplicate frame component id")
      }
    }
  }
  validate_frame_dimensions(frame_info, limits)
  guard scans.length() > 0 else {
    raise InvalidArgument("at least one scan is required")
  }
  guard restart_intervals.is_empty() || restart_intervals.length() == scans.length() else {
    raise InvalidArgument("restart intervals must align with scans")
  }
  guard mappings.is_empty() || mapping_tables.is_empty() else {
    raise InvalidArgument("choose either byte-width mapping tables or Wt=1 mappings")
  }
  let tables = if mappings.is_empty() {
    mapping_tables
  } else {
    mappings.map(config => {
      definitions: config.definitions.map(table => {
        id: table.id, entries: table.entries, entry_bytes: 1,
      }),
      selectors: config.selectors,
    })
  }
  guard tables.is_empty() || tables.length() == scans.length() else {
    raise InvalidArgument("mapping configurations must align with scans")
  }
  let active_table_lengths = FixedArray::make(if tables.is_empty() { 0 } else { 256 }, 0)
  let active_table_bytes = FixedArray::make(if external_tables is Some(_) { 256 } else { 0 }, 0)
  let mut resident_table_bytes = 0
  if external_tables is Some(context) {
    resident_table_bytes = context.retained_table_bytes()
    guard resident_table_bytes <= limits.max_metadata_bytes else {
      raise ResourceLimit("installed mapping table payload budget")
    }
    if !tables.is_empty() {
      for id in context.table_ids() {
        if context.table_info(id) is Some(table) {
          active_table_lengths[id] = table.entry_count
          active_table_bytes[id] = table.entry_count * table.entry_bytes
        }
      }
    }
  }
  let dimensions_size = extended_dimension_size(frame_info, defer_height~)
  let dimensions_cost = if dimensions_size == 0 { 0 } else { 6 + 2 * dimensions_size }
  let dnl_cost = if defer_height { 4 + restart_interval_byte_width(frame_info.height.to_int64()) } else { 0 }
  let mut metadata_budget = limits.max_metadata_bytes - dimensions_cost - dnl_cost
  guard metadata_budget >= 0 else { raise ResourceLimit("metadata segment budget") }
  let seen = Array::make(count, false)
  let mut scanned_count = 0
  let mut max_vector_size = 0
  let resolved : Array[ResolvedScan] = []
  let mut last_emitted_lse : Preset? = None
  let mut previous_restart_interval = 0L
  for i in 0..<scans.length() {
    let spec = scans[i]
    let ns = spec.component_ids.length()
    guard ns >= 1 && ns <= 4 else {
      raise InvalidArgument("scan component count must be in 1..4")
    }
    guard spec.point_transform >= 0 && spec.point_transform <= 15 else {
      raise InvalidArgument("point transform must be in 0..15")
    }
    guard (ns == 1 && spec.interleave == 0) ||
      (ns > 1 && (spec.interleave == 1 || spec.interleave == 2)) else {
      raise InvalidArgument("invalid scan interleave mode")
    }
    if spec.interleave == 2 {
      max_vector_size = max(max_vector_size, ns)
    }
    let comp_indices : Array[Int32] = []
    let comp_ids : Array[Int32] = []
    for cid in spec.component_ids {
      guard frame_info.find_component(cid) is Some(comp_idx) else {
        raise InvalidArgument("scan references an undeclared component id")
      }
      guard !seen[comp_idx] else {
        raise InvalidArgument("duplicate scan for component id")
      }
      if spec.interleave == 2 && comp_indices.length() > 0 {
        let first = comp_indices[0]
        guard frame_info.component_width(comp_idx) ==
          frame_info.component_width(first) &&
          frame_info.component_height(comp_idx) ==
          frame_info.component_height(first) else {
          raise InvalidArgument(
            "sample-interleaved components must have identical dimensions",
          )
        }
        guard comp_idx > comp_indices[comp_indices.length() - 1] else {
          raise InvalidArgument(
            "sample-interleaved components must follow frame order",
          )
        }
      }
      seen[comp_idx] = true
      comp_indices.push(comp_idx)
      comp_ids.push(cid)
      scanned_count += 1
    }
    let scan_frame : Frame = {
      width: frame_info.width,
      height: frame_info.height,
      bits: frame_info.bits,
      near: spec.near,
    }
    // Table C.2 uses the SOF55 precision P, including when the scan has Pt.
    let effective = resolve_preset(scan_frame, spec.preset)
    let needs_lse = spec.preset != Preset::defaults() ||
      (i == 0 && frame_info.bits > 12) ||
      last_emitted_lse is Some(_)
    let lse_marker = if needs_lse && last_emitted_lse != Some(effective) {
      last_emitted_lse = Some(effective)
      Some(effective)
    } else {
      None
    }
    if lse_marker is Some(_) {
      guard metadata_budget >= 15 else {
        raise ResourceLimit("metadata segment budget")
      }
      metadata_budget -= 15
    }
    let restart_interval = if restart_intervals.is_empty() { 0L } else { restart_intervals[i] }
    guard restart_interval >= 0L && restart_interval <= 4294967295L else {
      raise InvalidArgument("restart interval must be an unsigned 32-bit value")
    }
    let dri_marker = if restart_interval != previous_restart_interval {
      let cost = 4 + restart_interval_byte_width(restart_interval)
      guard cost <= metadata_budget else { raise ResourceLimit("metadata segment budget") }
      metadata_budget -= cost
      previous_restart_interval = restart_interval
      Some(restart_interval)
    } else {
      None
    }
    let scan_mappings : ScanMappingTables = if tables.is_empty() {
      { definitions: [], selectors: [] }
    } else {
      let supplied = tables[i]
      for table in supplied.definitions {
        let entries = table.checked_entry_count()
        let cost = table.wire_bytes()
        guard cost <= metadata_budget else {
          raise ResourceLimit("metadata segment budget")
        }
        metadata_budget -= cost
        if !active_table_bytes.is_empty() {
          resident_table_bytes -= active_table_bytes[table.id]
          guard table.entries.length() <= limits.max_metadata_bytes - resident_table_bytes else {
            raise ResourceLimit("installed mapping table payload budget")
          }
          active_table_bytes[table.id] = table.entries.length()
          resident_table_bytes += active_table_bytes[table.id]
        }
        active_table_lengths[table.id] = entries
      }
      guard supplied.selectors.is_empty() || supplied.selectors.length() == ns else {
        raise InvalidArgument("mapping selectors must align with SOS components")
      }
      for tid in supplied.selectors {
        guard tid >= 0 && tid <= 255 else {
          raise InvalidArgument("mapping selector must be in 0..255")
        }
        if tid != 0 {
          guard spec.point_transform == 0 else {
            raise InvalidArgument("point transform requires zero mapping selectors")
          }
          guard active_table_lengths[tid] == effective.maxval + 1 else {
            raise InvalidArgument("mapping selector requires a table with MAXVAL + 1 entries")
          }
        }
      }
      { definitions: supplied.definitions.copy(), selectors: supplied.selectors.copy() }
    }
    validate_scan_row_storage(frame_info, comp_indices)
    let scan_info : ScanInfo = {
      scan_index: i,
      component_index: comp_indices[0],
      component_id: comp_ids[0],
      component_indices: comp_indices,
      component_ids: comp_ids,
      near: spec.near,
      interleave: spec.interleave,
      point_transform: spec.point_transform,
      preset: effective,
      header_offset: 0L,
      entropy_offset: 0L,
      end_offset: 0L,
      rows_decoded: 0,
      completed: false,
    }
    resolved.push({
      scan_info,
      params: Parameters::new(effective, spec.near),
      lse_marker,
      mappings: scan_mappings,
      restart_interval,
      dri_marker,
    })
  }
  guard scanned_count == count else {
    raise InvalidArgument("scans must cover every declared frame component")
  }
  // A vector can emit four 64-bit Golomb symbols plus the run prefix.
  // Include the partially filled byte and allow as few as seven bits per byte.
  let vector_bytes = ceil_div(64 * max_vector_size + 16 + 7, 7)
  let cap = max(32, max(16 + 3 * count + dimensions_cost, vector_bytes))
  let bits = BitWriter::with_capacity(cap)
  bits.frame_header(frame_info, defer_height~)
  if dimensions_size > 0 {
    bits.lse4(frame_info, dimensions_size, defer_height~)
  }
  let first = resolved[0]
  {
    frame_info,
    scans: resolved,
    scan_index: 0,
    scan: Scan::new_interleaved(frame_info, first.scan_info, first.params),
    bits,
    defer_height,
    scan_header: false,
    scan_dri_written: false,
    scan_preset_written: false,
    mapping_table: 0,
    mapping_offset: 0,
    mapping_remaining: 0,
    next_restart_mcu: first.restart_interval,
    restart_number: 0,
    restart_due: false,
    trailer: false,
    run: -1,
    vector: FixedArray::make(max_vector_size, 0),
    vector_size: 0,
    terminal: None,
  }
}

///|
/// Creates a multi-component non-interleaved (ILV=0, Ns=1 per scan) encoder.
pub fn Encoder::new_multicomponent(
  frame_info : FrameInfo,
  scans : Array[ScanSpec],
  limits : Limits,
  restart_intervals~ : Array[Int64] = [],
  defer_height~ : Bool = false,
) -> Encoder raise CodecError {
  let multi : Array[MultiScanSpec] = []
  for spec in scans {
    multi.push({
      component_ids: [spec.component_id],
      interleave: 0,
      near: spec.near,
      point_transform: 0,
      preset: spec.preset,
    })
  }
  Encoder::new_scans(frame_info, multi, limits, restart_intervals~, defer_height~)
}

///|
pub fn Encoder::new(
  frame : Frame,
  limits : Limits,
  preset~ : Preset = Preset::defaults(),
  point_transform~ : Int32 = 0,
  restart_interval~ : Int64 = 0L,
  defer_height~ : Bool = false,
) -> Encoder raise CodecError {
  Encoder::new_scans(
    {
      width: frame.width,
      height: frame.height,
      bits: frame.bits,
      components: [{ id: 1, h_sampling: 1, v_sampling: 1, }],
    },
    [
      {
        component_ids: [1],
        interleave: 0,
        near: frame.near,
        point_transform,
        preset,
      },
    ],
    limits,
    restart_intervals=if restart_interval == 0L { [] } else { [restart_interval] },
    defer_height~,
  )
}

///|
pub fn Encoder::frame_info(self : Encoder) -> FrameInfo {
  self.frame_info
}

///|
pub fn Encoder::scan_index(self : Encoder) -> Int32 {
  self.scan_index
}

///|
pub fn Encoder::scan_count(self : Encoder) -> Int32 {
  self.scans.length()
}

///|
pub fn Encoder::component_index(self : Encoder) -> Int32 {
  self.scans[self.scan_index].scan_info.component_index
}

///|
pub fn Encoder::component_id(self : Encoder) -> Int32 {
  self.scans[self.scan_index].scan_info.component_id
}

///|
pub fn Encoder::current_component_index(self : Encoder) -> Int32 {
  let slot = if self.scan.last_row_idx >= 0 {
    self.scan.last_row_comp
  } else {
    self.scan.active_comp
  }
  self.scan.comp_indices[slot]
}

///|
pub fn Encoder::current_component_id(self : Encoder) -> Int32 {
  let slot = if self.scan.last_row_idx >= 0 {
    self.scan.last_row_comp
  } else {
    self.scan.active_comp
  }
  self.scan.comp_ids[slot]
}

///|
pub fn Encoder::current_row(self : Encoder) -> Int32 {
  self.scan.last_row_idx
}

///|
pub fn Encoder::row_index(self : Encoder) -> Int32 {
  if self.scan.comp_prev.length() == 0 {
    self.scan.rows
  } else {
    self.scan.total_rows
  }
}

///|
pub fn Encoder::preset(self : Encoder) -> Preset {
  self.scan.params.preset()
}

///|
/// Resolved coding parameters for the specified scan, before or during encoding.
pub fn Encoder::preset_at(self : Encoder, scan_index : Int32) -> Preset? {
  if scan_index >= 0 && scan_index < self.scans.length() {
    Some(self.scans[scan_index].scan_info.preset)
  } else {
    None
  }
}

///|
pub fn Encoder::workspace_bytes(self : Encoder) -> Int32 {
  (self.scan.workspace_bytes() + self.bits.pending.length().to_int64() +
   4L * self.vector.length().to_int64()).min(2_147_483_647L).to_int()
}

///|
pub fn Encoder::pending_bytes(self : Encoder) -> Int32 {
  self.bits.end - self.bits.start
}

///|
pub fn Encoder::cancel(self : Encoder) -> Unit {
  if self.terminal is None {
    self.terminal = Some(Failed(Cancelled))
  }
}

///|
fn Encoder::regular(
  self : Encoder,
  sample : Int32,
  a : Int32,
  b : Int32,
  c : Int32,
  id : Int32,
) -> Unit {
  let scan = self.scan
  scan.store(scan.encode_regular(self.bits, sample, a, b, c, id))
}

///|
fn Scan::encode_regular(
  scan : Scan, bits : BitWriter, sample : Int, a : Int, b : Int, c : Int, id : Int,
) -> Int {
  let p = scan.params
  let index = abs_i32(id)
  let sign = sign_of(id)
  let predicted = scan.prediction_at(a, b, c, index, sign)
  let error = p.reduce(sign * (sample - predicted))
  let k = golomb_order(scan.ctx_a[index], scan.ctx_n[index])
  let mapped = map_regular(error) ^ scan.regular_invert(index, k)
  bits.symbol(mapped, k, p.limit, p.qbpp)
  scan.update_regular(index, error)
  if p.near == 0 { sample } else { p.reconstruct(predicted, sign * error) }
}

///|
fn Encoder::run_sample(self : Encoder, sample : Int32, a : Int32) -> Unit {
  let scan = self.scan
  let p = scan.params
  let exponent = run_exponents[scan.run_index]
  if abs_i32(sample - a) <= p.near {
    self.run += 1
    scan.store(a)
    if self.run == 1 << exponent {
      self.bits.bits(1, 1)
      scan.run_index = min(31, scan.run_index + 1)
      self.run = 0
    }
    if scan.x == scan.active_width && self.run != 0 {
      self.bits.bits(1, 1)
    }
  } else {
    self.bits.bits(0, 1)
    self.bits.bits(self.run, exponent)
    let b = scan.previous[scan.x]
    let (kind, predicted, sign) = if abs_i32(a - b) <= p.near {
      (1, a, 1)
    } else {
      (0, b, sign_of(b - a))
    }
    self.interruption(sample, kind, predicted, sign, exponent)
    scan.run_index = max(0, scan.run_index - 1)
    self.run = -1
  }
}

///|
fn Encoder::interruption(
  self : Encoder,
  sample : Int32,
  kind : Int32,
  predicted : Int32,
  sign : Int32,
  exponent : Int32,
) -> Unit {
  let scan = self.scan
  let p = scan.params
  let k = scan.run_order(kind)
  let error = p.reduce(sign * (sample - predicted))
  let mapped_sign = if error != 0 &&
    (error < 0) == scan.run_negative_odd(kind, k) {
    1
  } else {
    0
  }
  let mapped = 2 * abs_i32(error) - kind - mapped_sign
  self.bits.symbol(mapped, k, p.limit - exponent - 1, p.qbpp)
  scan.update_run(kind, error, mapped)
  scan.store(p.reconstruct(predicted, sign * error))
}

///|
fn Encoder::sample_vector(self : Encoder, value : Int32) -> Unit {
  let scan = self.scan
  let count = scan.comp_indices.length()
  self.vector[self.vector_size] = value
  self.vector_size += 1
  if self.vector_size < count {
    return
  }
  self.vector_size = 0
  if self.run < 0 {
    let { a, b, c, d } = scan.neighbors()
    let first_id = scan.context_id(a, b, c, d)
    if first_id == 0 && scan.other_components_in_run_context(scan.x) {
      self.run = 0
    } else {
      self.regular(self.vector[0], a, b, c, first_id)
      for slot in 1..<count {
        let { a, b, c, d } = scan.neighbors()
        self.regular(self.vector[slot], a, b, c, scan.context_id(a, b, c, d))
      }
      return
    }
  }
  let mut continues = true
  for slot in 0..<count {
    scan.select_component(slot)
    if abs_i32(self.vector[slot] - scan.left()) > scan.params.near {
      continues = false
      break
    }
  }
  scan.select_component(0)
  let exponent = run_exponents[scan.run_index]
  if continues {
    for _ in 0..<count {
      scan.store(scan.left())
    }
    self.run += 1
    if self.run == 1 << exponent {
      self.bits.bits(1, 1)
      scan.run_index = min(31, scan.run_index + 1)
      self.run = 0
    }
    if scan.x == scan.active_width && self.run != 0 {
      self.bits.bits(1, 1)
    }
  } else {
    self.bits.bits(0, 1)
    self.bits.bits(self.run, exponent)
    for slot in 0..<count {
      let b = scan.previous[scan.x]
      self.interruption(
        self.vector[slot],
        0,
        b,
        sign_of(b - scan.left()),
        exponent,
      )
    }
    scan.run_index = max(0, scan.run_index - 1)
    self.run = -1
  }
}

///|
fn Encoder::sample(self : Encoder, value : Int32) -> Unit {
  let scan = self.scan
  if self.run >= 0 {
    self.run_sample(value, scan.left())
  } else {
    let { a, b, c, d } = scan.neighbors()
    let id = scan.context_id(a, b, c, d)
    if id == 0 {
      self.run = 0
      self.run_sample(value, a)
    } else {
      self.regular(value, a, b, c, id)
    }
  }
}

///|
/// Encodes a slice and writes at most `output.length()` bytes from offset zero.
/// Keep the unconsumed input and call again after handling the reported status.
pub fn Encoder::step(
  self : Encoder,
  input : FixedArray[Int32],
  offset : Int32,
  length : Int32,
  output : FixedArray[Byte],
  eof : Bool,
) -> EncodeStep {
  if self.terminal is Some(status) {
    return { consumed: 0, produced: 0, status, }
  }
  let mut consumed = 0
  let mut produced = 0
  let out_safe = output.length() - 14
  let status = try {
    guard offset >= 0 &&
      length >= 0 &&
      offset <= input.length() &&
      length <= input.length() - offset else {
      raise InvalidArgument("input sample slice")
    }
    while true {
      produced += self.bits.drain(output, produced)
      if self.pending_bytes() > 0 {
        break NeedOutput
      }
      if !self.scan_header {
        let cur = self.scans[self.scan_index]
        if !self.scan_dri_written {
          self.scan_dri_written = true
          if cur.dri_marker is Some(interval) {
            self.bits.dri(interval)
            continue
          }
        }
        if !self.scan_preset_written {
          self.scan_preset_written = true
          if cur.lse_marker is Some(marker_preset) {
            self.bits.lse1(marker_preset)
            if !cur.mappings.definitions.is_empty() {
              continue
            }
          }
        }
        if self.mapping_table < cur.mappings.definitions.length() {
          let table = cur.mappings.definitions[self.mapping_table]
          if self.mapping_remaining == 0 {
            let width = table.entry_bytes
            let segment_bytes = mapping_payload_limit / width * width
            let count = min(segment_bytes, table.entries.length() - self.mapping_offset)
            let kind = if self.mapping_offset == 0 { 2 } else { 3 }
            self.bits.mapping_header(kind, table.id, width, count)
            self.mapping_remaining = count
            continue
          }
          if produced == output.length() {
            break NeedOutput
          }
          let count = min(self.mapping_remaining, output.length() - produced)
          for i in 0..<count {
            output[produced + i] = table.entries[self.mapping_offset + i]
          }
          produced += count
          self.mapping_offset += count
          self.mapping_remaining -= count
          if self.mapping_offset == table.entries.length() {
            self.mapping_table += 1
            self.mapping_offset = 0
          }
          continue
        }
        self.scan_header = true
        let si = cur.scan_info
        self.bits.scan_header(
          si.component_ids,
          cur.mappings.selectors,
          si.near,
          si.interleave,
          si.point_transform,
        )
        continue
      }
      if self.trailer {
        break Done
      }
      if self.restart_due {
        self.bits.finish_scan()
        self.bits.word16(0xFFD0 + self.restart_number)
        self.scan.restart()
        self.next_restart_mcu += self.scans[self.scan_index].restart_interval
        self.restart_number = (self.restart_number + 1) & 7
        self.restart_due = false
        continue
      }
      if self.scan.x == self.scan.active_width {
        let is_real = self.scan.next_line_or_finish()
        self.run = -1
        self.restart_due = self.next_restart_mcu > 0L &&
          self.scan.completed_mcus().to_int64() == self.next_restart_mcu &&
          !self.scan.is_finished()
        if is_real {
          break RowReady
        }
        continue
      }
      if self.scan.is_finished() {
        if self.scan_index + 1 < self.scans.length() {
          self.bits.finish_scan()
          if self.defer_height && self.scan_index == 0 {
            self.bits.dnl(self.frame_info.height)
          }
          self.scan_index += 1
          let next_cfg = self.scans[self.scan_index]
          self.scan = Scan::new_interleaved(
            self.frame_info,
            next_cfg.scan_info,
            next_cfg.params,
          )
          self.run = -1
          self.scan_header = false
          self.scan_dri_written = false
          self.scan_preset_written = false
          self.mapping_table = 0
          self.next_restart_mcu = next_cfg.restart_interval
          self.restart_number = 0
          continue
        }
        guard consumed == length else {
          raise InvalidArgument("extra samples after the declared frame")
        }
        if !eof {
          break NeedInput
        }
        if self.defer_height && self.scan_index == 0 {
          self.bits.finish_scan()
          self.bits.dnl(self.frame_info.height)
          self.bits.finish_frame()
        } else {
          self.bits.finish()
        }
        self.trailer = true
        continue
      }
      if self.scan.is_padding_line() {
        // Repeat the preceding reconstructed line using the existing prediction buffer.
        self.sample(self.scan.previous[self.scan.x])
        continue
      }
      if consumed == length {
        if eof {
          raise Truncated
        }
        break NeedInput
      }
      let pt = self.scan.point_transform
      if pt == 0 && self.scan.ilv != 2 && produced <= out_safe {
        let scan = self.scan
        let p = scan.params
        let prev = scan.previous
        let curr = scan.current
        let width = scan.active_width
        let width_m1 = width - 1
        let near = p.near
        let maxval = p.maxval
        let maxval_u = maxval.reinterpret_as_uint()
        let step = p.step
        let range = p.range
        let half_range = p.half_range
        let min_err = p.min_err
        let qbpp = p.qbpp
        let escape_limit = p.escape_limit
        let t3 = p.t3
        let q_lut = p.q_lut
        // The unsigned check at each lookup also rejects negative indices.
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
        let mut run = self.run
        let mut run_index = scan.run_index
        let mut pos = offset + consumed
        let end = offset + length
        let mut a = if x == 0 { prev[0] } else { curr[x - 1] }
        let mut b = prev[x]
        let mut c = if x == 0 { scan.previous_left } else { prev[x - 1] }
        let g2_0 = b - c
        let idx2_0 = g2_0 + t3
        let mut q2 = if idx2_0.reinterpret_as_uint() < q_lut_len_u {
          q_lut.unsafe_get(idx2_0)
        } else if g2_0 < 0 {
          -4
        } else {
          4
        }
        let mut cap = 8
        let mut nbits = 8 - self.bits.free
        let init_mask = (1U << nbits) - 1U
        let mut buf = (self.bits.word >> self.bits.free).reinterpret_as_uint() &
          init_mask
        let mut invalid_sample = false
        while x < width && pos < end && produced <= out_safe {
          if run >= 0 {
            let sample = input[pos]
            if sample.reinterpret_as_uint() > maxval_u {
              invalid_sample = true
              break
            }
            let exponent = run_exponents[run_index]
            let diff = sample - a
            if (if diff < 0 { -diff } else { diff }) <= near {
              run += 1
              curr[x] = a
              x += 1
              pos += 1
              if run == 1 << exponent {
                buf = (buf << 1) | 1U
                nbits += 1
                if nbits >= cap {
                  nbits -= cap
                  let out_byte = (buf >> nbits).reinterpret_as_int() &
                    (if cap == 7 { 0x7F } else { 0xFF })
                  output[produced] = out_byte.to_byte()
                  produced += 1
                  cap = if out_byte == 255 { 7 } else { 8 }
                }
                if run_index < 31 {
                  run_index += 1
                }
                run = 0
              }
              if x == width && run != 0 {
                buf = (buf << 1) | 1U
                nbits += 1
                if nbits >= cap {
                  nbits -= cap
                  let out_byte = (buf >> nbits).reinterpret_as_int() &
                    (if cap == 7 { 0x7F } else { 0xFF })
                  output[produced] = out_byte.to_byte()
                  produced += 1
                  cap = if out_byte == 255 { 7 } else { 8 }
                }
              }
            } else {
              // Emit 0 bit + run remainder (1 + exponent bits, <= 16 <= 24)
              let prefix_len = 1 + exponent
              buf = (buf << prefix_len) | run.reinterpret_as_uint()
              nbits += prefix_len
              while nbits >= cap {
                nbits -= cap
                let out_byte = (buf >> nbits).reinterpret_as_int() &
                  (if cap == 7 { 0x7F } else { 0xFF })
                output[produced] = out_byte.to_byte()
                produced += 1
                cap = if out_byte == 255 { 7 } else { 8 }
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
              let error = p.reduce(sign * (sample - predicted))
              let neg_odd = k != 0 || run_neg[kind] << 1 >= rn
              let mapped_sign = if error == 0 {
                0
              } else if (error < 0) == neg_odd {
                1
              } else {
                0
              }
              let err_mag = if error < 0 { -error } else { error }
              let mapped = (err_mag << 1) - kind - mapped_sign
              let r_esc = escape_limit - exponent - 1
              let unary = mapped >> k
              if unary < r_esc {
                let total = unary + 1 + k
                if total <= 24 {
                  let code = (1U << k) |
                    (mapped & ((1 << k) - 1)).reinterpret_as_uint()
                  buf = (buf << total) | code
                  nbits += total
                  while nbits >= cap {
                    nbits -= cap
                    let out_byte = (buf >> nbits).reinterpret_as_int() &
                      (if cap == 7 { 0x7F } else { 0xFF })
                    output[produced] = out_byte.to_byte()
                    produced += 1
                    cap = if out_byte == 255 { 7 } else { 8 }
                  }
                } else {
                  let mut zeros_left = unary
                  while zeros_left > 24 {
                    buf = buf << 24
                    nbits += 24
                    zeros_left -= 24
                    while nbits >= cap {
                      nbits -= cap
                      let out_byte = (buf >> nbits).reinterpret_as_int() &
                        (if cap == 7 { 0x7F } else { 0xFF })
                      output[produced] = out_byte.to_byte()
                      produced += 1
                      cap = if out_byte == 255 { 7 } else { 8 }
                    }
                  }
                  let rem_len = zeros_left + 1 + k
                  if rem_len <= 24 {
                    let code = (1U << k) |
                      (mapped & ((1 << k) - 1)).reinterpret_as_uint()
                    buf = (buf << rem_len) | code
                    nbits += rem_len
                    while nbits >= cap {
                      nbits -= cap
                      let out_byte = (buf >> nbits).reinterpret_as_int() &
                        (if cap == 7 { 0x7F } else { 0xFF })
                      output[produced] = out_byte.to_byte()
                      produced += 1
                      cap = if out_byte == 255 { 7 } else { 8 }
                    }
                  } else {
                    buf = buf << zeros_left
                    nbits += zeros_left
                    while nbits >= cap {
                      nbits -= cap
                      let out_byte = (buf >> nbits).reinterpret_as_int() &
                        (if cap == 7 { 0x7F } else { 0xFF })
                      output[produced] = out_byte.to_byte()
                      produced += 1
                      cap = if out_byte == 255 { 7 } else { 8 }
                    }
                    let code = (1U << k) |
                      (mapped & ((1 << k) - 1)).reinterpret_as_uint()
                    buf = (buf << (1 + k)) | code
                    nbits += 1 + k
                    while nbits >= cap {
                      nbits -= cap
                      let out_byte = (buf >> nbits).reinterpret_as_int() &
                        (if cap == 7 { 0x7F } else { 0xFF })
                      output[produced] = out_byte.to_byte()
                      produced += 1
                      cap = if out_byte == 255 { 7 } else { 8 }
                    }
                  }
                }
              } else {
                let mut zeros_left = r_esc
                while zeros_left > 24 {
                  buf = buf << 24
                  nbits += 24
                  zeros_left -= 24
                  while nbits >= cap {
                    nbits -= cap
                    let out_byte = (buf >> nbits).reinterpret_as_int() &
                      (if cap == 7 { 0x7F } else { 0xFF })
                    output[produced] = out_byte.to_byte()
                    produced += 1
                    cap = if out_byte == 255 { 7 } else { 8 }
                  }
                }
                buf = buf << zeros_left
                nbits += zeros_left
                while nbits >= cap {
                  nbits -= cap
                  let out_byte = (buf >> nbits).reinterpret_as_int() &
                    (if cap == 7 { 0x7F } else { 0xFF })
                  output[produced] = out_byte.to_byte()
                  produced += 1
                  cap = if out_byte == 255 { 7 } else { 8 }
                }
                let code = (1U << qbpp) |
                  ((mapped - 1) & ((1 << qbpp) - 1)).reinterpret_as_uint()
                buf = (buf << (1 + qbpp)) | code
                nbits += 1 + qbpp
                while nbits >= cap {
                  nbits -= cap
                  let out_byte = (buf >> nbits).reinterpret_as_int() &
                    (if cap == 7 { 0x7F } else { 0xFF })
                  output[produced] = out_byte.to_byte()
                  produced += 1
                  cap = if out_byte == 255 { 7 } else { 8 }
                }
              }
              let mut neg = run_neg[kind] + (if error < 0 { 1 } else { 0 })
              let mut ua = ra + ((mapped + 1 - kind) >> 1).reinterpret_as_uint()
              let mut un = rn
              if un == reset {
                ua = ua >> 1
                un = un >> 1
                neg = neg >> 1
              }
              run_a[kind] = ua
              run_n[kind] = un + 1
              run_neg[kind] = neg
              let recon = p.reconstruct(predicted, sign * error)
              curr[x] = recon
              x += 1
              pos += 1
              if run_index > 0 {
                run_index -= 1
              }
              run = -1
              a = recon
              if x < width {
                b = prev[x]
                c = prev[x - 1]
                let g2_r = b - c
                let idx2_r = g2_r + t3
                q2 = if idx2_r.reinterpret_as_uint() < q_lut_len_u {
                  q_lut.unsafe_get(idx2_r)
                } else if g2_r < 0 {
                  -4
                } else {
                  4
                }
              }
            }
          } else {
            let sample = input[pos]
            if sample.reinterpret_as_uint() > maxval_u {
              invalid_sample = true
              break
            }
            let d = if x < width_m1 { prev[x + 1] } else { b }
            let g1 = d - b
            let idx1 = g1 + t3
            let q1 = if idx1.reinterpret_as_uint() < q_lut_len_u {
              q_lut.unsafe_get(idx1)
            } else if g1 < 0 {
              -4
            } else {
              4
            }
            let g3 = c - a
            let idx3 = g3 + t3
            let q3 = if idx3.reinterpret_as_uint() < q_lut_len_u {
              q_lut.unsafe_get(idx3)
            } else if g3 < 0 {
              -4
            } else {
              4
            }
            let id = (q1 * 9 + q2) * 9 + q3
            if id == 0 {
              run = 0
              continue
            }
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
            let delta = sign * (sample - predicted)
            let ca = ctx_a.unsafe_get(index)
            let mut cn = ctx_n.unsafe_get(index)
            let mut cb = ctx_b.unsafe_get(index)
            let k = golomb_order(ca, cn)
            let quantized = if near == 0 {
              delta
            } else if delta < 0 {
              let mag = -delta + near
              let q = match step {
                3 => mag / 3
                5 => mag / 5
                7 => mag / 7
                _ => mag / step
              }
              -q
            } else {
              let mag = delta + near
              match step {
                3 => mag / 3
                5 => mag / 5
                7 => mag / 7
                _ => mag / step
              }
            }
            let error = if quantized >= half_range {
              quantized - range
            } else if quantized < min_err {
              quantized + range
            } else {
              quantized
            }
            let invert = if near == 0 && k == 0 && cb << 1 <= -cn {
              1
            } else {
              0
            }
            let mapped = (if error < 0 { -2 * error - 1 } else { 2 * error }) ^
              invert
            let unary = mapped >> k
            if unary < escape_limit {
              let total = unary + 1 + k
              if total <= 24 {
                let code = (1U << k) |
                  (mapped & ((1 << k) - 1)).reinterpret_as_uint()
                buf = (buf << total) | code
                nbits += total
                while nbits >= cap {
                  nbits -= cap
                  let out_byte = (buf >> nbits).reinterpret_as_int() &
                    (if cap == 7 { 0x7F } else { 0xFF })
                  output[produced] = out_byte.to_byte()
                  produced += 1
                  cap = if out_byte == 255 { 7 } else { 8 }
                }
              } else {
                let mut zeros_left = unary
                while zeros_left > 24 {
                  buf = buf << 24
                  nbits += 24
                  zeros_left -= 24
                  while nbits >= cap {
                    nbits -= cap
                    let out_byte = (buf >> nbits).reinterpret_as_int() &
                      (if cap == 7 { 0x7F } else { 0xFF })
                    output[produced] = out_byte.to_byte()
                    produced += 1
                    cap = if out_byte == 255 { 7 } else { 8 }
                  }
                }
                let rem_len = zeros_left + 1 + k
                if rem_len <= 24 {
                  let code = (1U << k) |
                    (mapped & ((1 << k) - 1)).reinterpret_as_uint()
                  buf = (buf << rem_len) | code
                  nbits += rem_len
                  while nbits >= cap {
                    nbits -= cap
                    let out_byte = (buf >> nbits).reinterpret_as_int() &
                      (if cap == 7 { 0x7F } else { 0xFF })
                    output[produced] = out_byte.to_byte()
                    produced += 1
                    cap = if out_byte == 255 { 7 } else { 8 }
                  }
                } else {
                  buf = buf << zeros_left
                  nbits += zeros_left
                  while nbits >= cap {
                    nbits -= cap
                    let out_byte = (buf >> nbits).reinterpret_as_int() &
                      (if cap == 7 { 0x7F } else { 0xFF })
                    output[produced] = out_byte.to_byte()
                    produced += 1
                    cap = if out_byte == 255 { 7 } else { 8 }
                  }
                  let code = (1U << k) |
                    (mapped & ((1 << k) - 1)).reinterpret_as_uint()
                  buf = (buf << (1 + k)) | code
                  nbits += 1 + k
                  while nbits >= cap {
                    nbits -= cap
                    let out_byte = (buf >> nbits).reinterpret_as_int() &
                      (if cap == 7 { 0x7F } else { 0xFF })
                    output[produced] = out_byte.to_byte()
                    produced += 1
                    cap = if out_byte == 255 { 7 } else { 8 }
                  }
                }
              }
            } else {
              let mut zeros_left = escape_limit
              while zeros_left > 24 {
                buf = buf << 24
                nbits += 24
                zeros_left -= 24
                while nbits >= cap {
                  nbits -= cap
                  let out_byte = (buf >> nbits).reinterpret_as_int() &
                    (if cap == 7 { 0x7F } else { 0xFF })
                  output[produced] = out_byte.to_byte()
                  produced += 1
                  cap = if out_byte == 255 { 7 } else { 8 }
                }
              }
              buf = buf << zeros_left
              nbits += zeros_left
              while nbits >= cap {
                nbits -= cap
                let out_byte = (buf >> nbits).reinterpret_as_int() &
                  (if cap == 7 { 0x7F } else { 0xFF })
                output[produced] = out_byte.to_byte()
                produced += 1
                cap = if out_byte == 255 { 7 } else { 8 }
              }
              let code = (1U << qbpp) |
                ((mapped - 1) & ((1 << qbpp) - 1)).reinterpret_as_uint()
              buf = (buf << (1 + qbpp)) | code
              nbits += 1 + qbpp
              while nbits >= cap {
                nbits -= cap
                let out_byte = (buf >> nbits).reinterpret_as_int() &
                  (if cap == 7 { 0x7F } else { 0xFF })
                output[produced] = out_byte.to_byte()
                produced += 1
                cap = if out_byte == 255 { 7 } else { 8 }
              }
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
              sample
            } else {
              p.reconstruct(predicted, sign * error)
            }
            curr[x] = recon
            a = recon
            c = b
            b = d
            q2 = q1
            x += 1
            pos += 1
          }
        }
        scan.x = x
        scan.run_index = run_index
        self.run = run
        self.bits.free = cap - nbits
        let rem_mask = (1U << nbits) - 1U
        self.bits.word = ((buf & rem_mask) << self.bits.free).reinterpret_as_int()
        consumed = pos - offset
        if invalid_sample {
          raise InvalidArgument("sample is outside MAXVAL")
        }
        continue
      }
      if pt == 0 && self.scan.ilv == 2 && self.vector_size == 0 && self.run < 0 &&
        length - consumed >= self.scan.comp_indices.length() &&
        output.length() - produced >= self.bits.pending.length() {
        let scan = self.scan
        let count = scan.comp_indices.length()
        let width = scan.active_width
        let maxval = scan.params.maxval.reinterpret_as_uint()
        let start = offset + consumed
        let end = offset + length
        let safe_end = output.length() - self.bits.pending.length()
        let mut x = scan.x
        let mut first = scan.neighbors()
        let mut first_id = scan.context_id(first.a, first.b, first.c, first.d)
        if first_id != 0 || !scan.other_components_in_run_context(x) {
          // Only a certified regular vector needs a temporary writer. Its
          // output is borrowed, and one vector fits the existing pending bound.
          let direct : BitWriter = {
            pending: output, start: produced, end: produced,
            word: self.bits.word, free: self.bits.free,
          }
          let mut pos = start
          while true {
            // The OR bounds each unsigned sample. With a non-mask MAXVAL it
            // may exceed MAXVAL even when every individual sample is valid.
            let mut sample_bits = 0
            for i in pos..<(pos + count) { sample_bits = sample_bits | input[i] }
            if sample_bits.reinterpret_as_uint() > maxval {
              let mut invalid = false
              for i in pos..<(pos + count) {
                if input[i].reinterpret_as_uint() > maxval {
                  invalid = true
                  break
                }
              }
              // Let the ordinary input path report the precise valid prefix.
              if invalid { break }
            }
            scan.current[x] = scan.encode_regular(
              direct, input[pos], first.a, first.b, first.c, first_id,
            )
            let next_x = min(x + 1, width - 1)
            for slot in 1..<count {
              let current = scan.comp_curr[slot]
              let { a, b, c, d } = row_neighbors(
                scan.comp_prev[slot], current, scan.comp_prev_left[slot], x, next_x,
              )
              let id = scan.context_id(a, b, c, d)
              current[x] = scan.encode_regular(direct, input[pos + slot], a, b, c, id)
            }
            pos += count
            x += 1
            if x == width || end - pos < count || direct.end > safe_end { break }
            first = row_neighbors(scan.previous, scan.current, scan.previous_left, x,
              min(x + 1, width - 1))
            first_id = scan.context_id(first.a, first.b, first.c, first.d)
            if first_id == 0 && scan.other_components_in_run_context(x) { break }
          }
          if pos != start {
            self.bits.word = direct.word
            self.bits.free = direct.free
            produced = direct.end
            consumed = pos - offset
            scan.x = x
            continue
          }
        }
      }
      let original = input[offset + consumed]
      if pt != 0 {
        guard original >= 0 && original <= self.frame_info.maxval() else {
          raise InvalidArgument("sample is outside the frame precision")
        }
      }
      let sample = original >> pt
      guard sample >= 0 && sample <= self.scan.params.maxval else {
        raise InvalidArgument("sample is outside MAXVAL")
      }
      consumed += 1
      if self.scan.ilv == 2 {
        self.sample_vector(sample)
      } else {
        self.sample(sample)
      }
    } nobreak {
      NeedInput
    }
  } catch {
    error => Failed(error)
  }
  match status {
    Done | Failed(_) => self.terminal = Some(status)
    _ => ()
  }
  { consumed, produced, status, }
}
