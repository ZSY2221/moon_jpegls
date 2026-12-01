///|
/// One-component exchange profile. Byte-order and calibration metadata are host-owned.
pub(all) struct RasterSpec {
  width : Int32
  height : Int32
  bits : Int32
  maxval : Int32
  near : Int32
}

///|
/// Recover a Part 1 image into canonical little-endian uint16 samples.
/// The application must verify the sidecar's codestream digest before this call
/// and the recovered raster digest after it. The retained buffers are capped.
pub fn recover_u16le(input : Bytes, expected : RasterSpec) -> Bytes raise @jls.CodecError {
  guard expected.width >= 1 && expected.height >= 1 && expected.bits >= 2 &&
    expected.bits <= 16 && expected.maxval >= 1 && expected.maxval < (1 << expected.bits) &&
    expected.near >= 0 && expected.near <= 255 && expected.near <= expected.maxval / 2 else {
    raise @jls.InvalidArgument("invalid raster exchange metadata")
  }
  let count = expected.width.to_int64() * expected.height.to_int64()
  guard count <= 2_097_152L && input.length() <= 4_194_304 else {
    raise @jls.ResourceLimit("raster exchange retains at most 4 MiB each of stream and uint16 output")
  }
  let decoder = @jls.Decoder::new({ ..@jls.Limits::default(), max_pixels: count.to_int() })
  let mut output : FixedArray[Byte] = []
  let mut position = 0
  let mut samples = 0
  while true {
    let step = decoder.step(input, position, input.length() - position, true)
    position += step.consumed
    match step.status {
      RowReady => {
        guard decoder.frame_info() is Some(info) &&
          decoder.frame() is Some(frame) &&
          decoder.preset() is Some(preset) &&
          decoder.current_scan() is Some(scan) else {
          raise @jls.InvalidData("missing raster exchange frame metadata")
        }
        guard info.components.length() == 1 && scan.interleave == 0 &&
          scan.point_transform == 0 && decoder.current_row_mapping_selector() == 0 else {
          raise @jls.UnsupportedFeature("raster exchange requires one unmapped Pt=0 component")
        }
        guard frame.width == expected.width && frame.height == expected.height &&
          frame.bits == expected.bits && frame.near == expected.near &&
          preset.maxval == expected.maxval else {
          raise @jls.InvalidData("JPEG-LS frame disagrees with raster exchange metadata")
        }
        if samples == 0 {
          output = FixedArray::make(count.to_int() * 2, b'\x00')
        }
        let row = decoder.row()
        guard row.length() <= count.to_int() - samples else {
          raise @jls.InvalidData("raster exchange recovered too many samples")
        }
        for sample in row {
          output[2 * samples] = (sample & 255).to_byte()
          output[2 * samples + 1] = (sample >> 8).to_byte()
          samples += 1
        }
      }
      Done => {
        guard position == input.length() else {
          raise @jls.InvalidData("trailing bytes after EOI")
        }
        guard samples.to_int64() == count else {
          raise @jls.InvalidData("raster exchange sample count mismatch")
        }
        return Bytes::from_array(output[:])
      }
      Failed(error) => raise error
      NeedInput | NeedOutput => raise @jls.Truncated
    }
  }
  raise @jls.Truncated
}
