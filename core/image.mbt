///|
/// Convenience arbitrary-scan encoder. Samples match the scan traversal order:
/// - ILV=0: full plane for each scan's component;
/// - ILV=1: each component's group of V_i real rows in scan order per MCU.
///   Each row has that component's width; the encoder supplies any final padding rows.
/// - ILV=2: each pixel's samples in scan component order, then the next pixel.
/// Supply original samples at frame precision or indices for mapped components.
/// Nonzero Pt is applied before coding and requires zero mapping selectors.
pub fn encode_scans(
  frame : FrameInfo,
  scans : Array[MultiScanSpec],
  samples : FixedArray[Int32],
  limits~ : Limits = Limits::default(),
  mappings~ : Array[ScanMappings] = [],
  mapping_tables~ : Array[ScanMappingTables] = [],
  external_tables~ : TableContext? = None,
  restart_intervals~ : Array[Int64] = [],
  defer_height~ : Bool = false,
) -> Bytes raise CodecError {
  let encoder = Encoder::new_scans(
    frame, scans, limits, mappings~, mapping_tables~, external_tables~, restart_intervals~, defer_height~,
  )
  let mut expected = 0L
  for s in scans {
    for cid in s.component_ids {
      guard frame.find_component(cid) is Some(ci) else {
        raise InvalidArgument("scan references undeclared component")
      }
      expected += frame.component_width(ci).to_int64() *
        frame.component_height(ci).to_int64()
    }
  }
  guard samples.length().to_int64() == expected else {
    raise InvalidArgument("incorrect number of samples")
  }
  let block = FixedArray::make(4096, b'\x00')
  let result : Array[Byte] = []
  let mut position = 0
  while true {
    let report = encoder.step(
      samples,
      position,
      samples.length() - position,
      block,
      true,
    )
    position += report.consumed
    for index in 0..<report.produced {
      result.push(block[index])
    }
    match report.status {
      RowReady | NeedOutput => ()
      Done => return Bytes::from_array(result[:])
      Failed(error) => raise error
      NeedInput => raise Truncated
    }
  }
  raise Truncated
}

///|
/// Convenience multi-component encoder. Input samples are planar in scan order
/// (scan 0 full component plane, followed by scan 1 full component plane, etc.).
pub fn encode_multicomponent(
  frame : FrameInfo,
  scans : Array[ScanSpec],
  samples : FixedArray[Int32],
  limits~ : Limits = Limits::default(),
  restart_intervals~ : Array[Int64] = [],
  defer_height~ : Bool = false,
) -> Bytes raise CodecError {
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
  encode_scans(frame, multi, samples, limits~, restart_intervals~, defer_height~)
}

///|
/// Convenience multi-component decoder returning FrameInfo, per-scan info, and planar Int32 samples
/// ordered by declared component index (comp 0 plane, comp 1 plane, ...).
pub fn decode_multicomponent(
  input : Bytes,
  limits~ : Limits = Limits::default(),
  external_tables~ : TableContext? = None,
  allow_height_redefinition~ : Bool = false,
) -> (FrameInfo, Array[ScanInfo], FixedArray[Int32]) raise CodecError {
  let decoder = Decoder::new(limits, external_tables~, allow_height_redefinition~)
  let mut position = 0
  let mut pixels : FixedArray[Int32] = []
  let comp_offsets : Array[Int32] = []
  let comp_widths : Array[Int32] = []
  while true {
    let report = decoder.step(input, position, input.length() - position, true)
    position += report.consumed
    match report.status {
      RowReady => {
        guard decoder.frame_info() is Some(info) else {
          raise InvalidData("missing frame")
        }
        if pixels.length() == 0 {
          let total = info.total_samples()
          guard total <= 2_147_483_647L else {
            raise ResourceLimit("frame buffer exceeds array index limit")
          }
          let mut off = 0
          for ci in 0..<info.components.length() {
            let cw = info.component_width(ci)
            let ch = info.component_height(ci)
            comp_offsets.push(off)
            comp_widths.push(cw)
            off += cw * ch
          }
          pixels = FixedArray::make(total.to_int(), 0)
        }
        let row = decoder.row()
        let comp_idx = decoder.current_component_index()
        let row_idx = decoder.current_row()
        let cw = comp_widths[comp_idx]
        let base = comp_offsets[comp_idx] + row_idx * cw
        for x in 0..<cw {
          pixels[base + x] = row[x]
        }
      }
      Done => {
        guard position == input.length() else {
          raise InvalidData("trailing bytes after EOI")
        }
        guard decoder.frame_info() is Some(info) else {
          raise InvalidData("missing frame")
        }
        return (info, decoder.scans(), pixels)
      }
      Failed(error) => raise error
      NeedInput | NeedOutput => raise Truncated
    }
  }
  raise Truncated
}

///|
/// Decodes and validates a full JPEG-LS stream, returning parsed frame, scan, and marker offsets.
pub fn inspect(
  input : Bytes,
  limits~ : Limits = Limits::default(),
  external_tables~ : TableContext? = None,
  opaque_mapping~ : Bool = false,
  allow_height_redefinition~ : Bool = false,
) -> StreamStructure raise CodecError {
  let decoder = Decoder::new(limits, external_tables~, opaque_mapping~, allow_height_redefinition~)
  let mut position = 0
  while true {
    let report = decoder.step(input, position, input.length() - position, true)
    position += report.consumed
    match report.status {
      RowReady => ()
      Done => {
        guard position == input.length() else {
          raise InvalidData("trailing bytes after EOI")
        }
        guard decoder.structure() is Some(structure) else {
          raise InvalidData("missing stream structure")
        }
        return structure
      }
      Failed(error) => raise error
      NeedInput | NeedOutput => raise Truncated
    }
  }
  raise Truncated
}

///|
/// Convenience encoder. The returned compressed image is collected in memory.
pub fn encode(
  frame : Frame,
  pixels : FixedArray[Int32],
  limits~ : Limits = Limits::default(),
  preset~ : Preset = Preset::defaults(),
  point_transform~ : Int32 = 0,
  restart_interval~ : Int64 = 0L,
  defer_height~ : Bool = false,
) -> Bytes raise CodecError {
  encode_scans(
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
    pixels,
    limits~,
    restart_intervals=if restart_interval == 0L { [] } else { [restart_interval] },
    defer_height~,
  )
}

///|
/// Convenience decoder. Allocates an entire reconstructed image and rejects trailing bytes.
pub fn decode(
  input : Bytes,
  limits~ : Limits = Limits::default(),
  external_tables~ : TableContext? = None,
  allow_height_redefinition~ : Bool = false,
) -> (Frame, FixedArray[Int32]) raise CodecError {
  let (frame, _, pixels) = decode_with_preset(input, limits~, external_tables~, allow_height_redefinition~)
  (frame, pixels)
}

///|
/// Whole-image decode with the effective scan parameters (single-component streams).
pub fn decode_with_preset(
  input : Bytes,
  limits~ : Limits = Limits::default(),
  external_tables~ : TableContext? = None,
  allow_height_redefinition~ : Bool = false,
) -> (Frame, Preset, FixedArray[Int32]) raise CodecError {
  let decoder = Decoder::new(limits, external_tables~, allow_height_redefinition~)
  let mut position = 0
  let mut rows = 0
  let mut pixels : FixedArray[Int32] = []
  while true {
    let report = decoder.step(input, position, input.length() - position, true)
    position += report.consumed
    match report.status {
      RowReady => {
        guard decoder.frame_info() is Some(info) else {
          raise InvalidData("missing frame")
        }
        guard info.components.length() == 1 else {
          raise UnsupportedFeature("multi-component stream requires decode_multicomponent")
        }
        guard decoder.frame() is Some(frame) else {
          raise InvalidData("missing frame")
        }
        if rows == 0 {
          pixels = FixedArray::make(frame.width * frame.height, 0)
        }
        let row = decoder.row()
        for x in 0..<row.length() {
          pixels[rows * frame.width + x] = row[x]
        }
        rows += 1
      }
      Done => {
        guard position == input.length() else {
          raise InvalidData("trailing bytes after EOI")
        }
        guard decoder.frame() is Some(frame) else {
          raise InvalidData("missing frame")
        }
        guard decoder.preset() is Some(preset) else {
          raise InvalidData("missing scan parameters")
        }
        return (frame, preset, pixels)
      }
      Failed(error) => raise error
      NeedInput | NeedOutput => raise Truncated
    }
  }
  raise Truncated
}
