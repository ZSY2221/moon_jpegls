///|
let lse4_sof : Bytes = b"\xff\xf7\x00\x0b\x02\x00\x00\x00\x00\x01\x01\x11\x00"

///|
let lse4_scan : Bytes = b"\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\xa7\x80\xff\xd9"

///|
test "LSE4 resolves 2-, 3-, and 4-byte dimensions before the first scan" {
  // The entropy bytes are from CharLS Wasm 0.10.0 for [0, 3, 1, 2].
  let soi = b"\xff\xd8"
  let frame : Frame = { width: 4, height: 1, bits: 2, near: 0 }
  let samples : FixedArray[Int32] = [0, 3, 1, 2]
  for lse in [
    b"\xff\xf8\x00\x08\x04\x02\x00\x01\x00\x04",
    b"\xff\xf8\x00\x0a\x04\x03\x00\x00\x01\x00\x00\x04",
    b"\xff\xf8\x00\x0c\x04\x04\x00\x00\x00\x01\x00\x00\x00\x04",
  ] {
    for header in [lse + lse4_sof, lse4_sof + lse] {
      let input = soi + header + lse4_scan
      for chunk in [1, 7, 4096] {
        let decoder = Decoder::new({ ..Limits::default(), max_metadata_bytes: lse.length() })
        let mut offset = 0
        let mut rows = 0
        while true {
          let amount = min(chunk, input.length() - offset)
          let step = decoder.step(input, offset, amount, amount == 0)
          offset += step.consumed
          match step.status {
            Done => break
            RowReady => {
              assert_eq(decoder.frame(), Some(frame))
              assert_eq(decoder.row(), samples)
              rows += 1
            }
            NeedInput => ()
            Failed(error) => raise error
            NeedOutput => fail("unexpected NeedOutput")
          }
        }
        assert_eq(rows, 1)
        assert_eq(offset, input.length())
        let marker_index = if header[1] == b'\xf8' { 1 } else { 2 }
        guard decoder.marker_at(marker_index) is Some(marker) else {
          fail("missing LSE4 marker")
        }
        assert_eq(marker.code, 0xf8)
        assert_eq(marker.detail, 4)
        assert_eq(marker.length, lse.length())
      }
    }
  }
}

///|
test "LSE4 distinguishes incomplete, malformed, and over-limit dimensions" {
  let soi = b"\xff\xd8"
  let ordinary_sof = b"\xff\xf7\x00\x0b\x02\x00\x01\x00\x04\x01\x01\x11\x00"
  let header = soi + lse4_sof
  let lse = b"\xff\xf8\x00\x08\x04\x02\x00\x01\x00\x04"
  let replaced = b"\xff\xf8\x00\x08\x04\x02\x00\x01\x00\x06"
  let zero_height = b"\xff\xf8\x00\x08\x04\x02\x00\x00\x00\x04"
  let limits = { ..Limits::default(), max_metadata_bytes: lse.length() - 1 }
  assert_true(
    (Ok(decode(header + lse + lse4_scan, limits~)) catch { error => Err(error) }) is Err(ResourceLimit(_)),
  )
  assert_true(
    (Ok(decode(header + lse4_scan)) catch { error => Err(error) }) is Err(InvalidData(_)),
  )
  assert_true(
    (Ok(decode(header + zero_height + lse4_scan)) catch { error => Err(error) }) is Err(InvalidData(_)),
  )
  assert_eq(decode(header + zero_height + lse + lse4_scan).1, [0, 3, 1, 2])
  assert_eq(decode(header + replaced + lse + lse4_scan).1, [0, 3, 1, 2])
  let unsigned_width = b"\xff\xf8\x00\x0c\x04\x04\x00\x00\x00\x01\xff\xff\xff\xff"
  let signed_max_width = b"\xff\xf8\x00\x0c\x04\x04\x00\x00\x00\x01\x7f\xff\xff\xff"
  let unrestricted = {
    ..Limits::default(), max_width: 2_147_483_647, max_pixels: 2_147_483_647,
  }
  for wire in [unsigned_width, signed_max_width] {
    assert_true(
      (Ok(decode(header + wire + lse4_scan, limits=unrestricted)) catch { error => Err(error) }) is Err(ResourceLimit(_)),
    )
  }
  for malformed in [
    b"\xff\xf8\x00\x03\x04",
    b"\xff\xf8\x00\x08\x04\x01\x00\x01\x00\x04",
    b"\xff\xf8\x00\x08\x04\x02\x00\x01\x00\x00",
  ] {
    assert_true(
      (Ok(decode(header + malformed + lse4_scan)) catch { error => Err(error) }) is Err(InvalidData(_)),
    )
  }
  for conflict in [soi + ordinary_sof + replaced, soi + replaced + ordinary_sof] {
    assert_true(
      (Ok(decode(conflict + lse4_scan)) catch { error => Err(error) }) is Err(InvalidData(_)),
    )
  }
  assert_true((Ok(decode(header + lse[:9].to_owned())) catch { error => Err(error) }) is Err(Truncated))
  let code = header + lse + lse4_scan
  assert_true(
    (Ok(decode(code + b"\x00")) catch { error => Err(error) }) is Err(InvalidData(_)),
  )
}

///|
test "LSE4 encoder emits minimal extent fields and preserves SOF55-only geometry at 65535" {
  let limits = {
    ..Limits::default(), max_width: 65536, max_height: 16_777_216,
  }
  for (width, height, marker) in [
    (65535, 1, b""),
    (65536, 1, b"\xff\xf8\x00\x0a\x04\x03\x00\x00\x01\x01\x00\x00"),
    (1, 65536, b"\xff\xf8\x00\x0a\x04\x03\x01\x00\x00\x00\x00\x01"),
  ] {
    let frame : Frame = { width, height, bits: 2, near: 0 }
    let input = FixedArray::makei(width * height, i => (i * 17 + (i >> 5)) & 3)
    let coded = encode(frame, input, limits~)
    let sof = if marker.length() == 0 {
      b"\xff\xf7\x00\x0b\x02\x00\x01\xff\xff\x01\x01\x11\x00"
    } else {
      lse4_sof
    }
    let expected = b"\xff\xd8" + sof + marker + b"\xff\xda"
    assert_eq(coded[:expected.length()].to_owned(), expected)
    let (returned, samples) = decode(coded, limits~)
    assert_eq(returned, frame)
    assert_eq(samples, input)
    if marker.length() != 0 {
      assert_true(
        (Ok(decode(coded)) catch { error => Err(error) }) is Err(ResourceLimit(_)),
      )
      let under = { ..limits, max_metadata_bytes: marker.length() - 1 }
      assert_true(
        (Ok(Encoder::new(frame, under)) catch { error => Err(error) }) is Err(ResourceLimit(_)),
      )
    }
  }
  let frame : Frame = { width: 1, height: 16_777_216, bits: 2, near: 0 }
  let encoder = Encoder::new(frame, limits)
  let output : FixedArray[Byte] = FixedArray::make(64, b'\x00')
  let step = encoder.step([], 0, 0, output, false)
  assert_true(step.status is NeedInput)
  let expected = b"\xff\xd8" + lse4_sof +
    b"\xff\xf8\x00\x0c\x04\x04\x01\x00\x00\x00\x00\x00\x00\x01\xff\xda"
  assert_eq(Bytes::from_array(output[:expected.length()]), expected)
}

///|
test "large sampled geometry does not overflow before its resource check" {
  let wide : FrameInfo = {
    width: 2_147_483_647, height: 2_147_483_647, bits: 2,
    components: [
      { id: 1, h_sampling: 4, v_sampling: 4 },
      { id: 2, h_sampling: 3, v_sampling: 3 },
      { id: 3, h_sampling: 4, v_sampling: 4 },
      { id: 4, h_sampling: 4, v_sampling: 4 },
    ],
  }
  assert_eq(wide.component_width(1), 1_610_612_736)
  assert_eq(wide.component_height(1), 1_610_612_736)
  assert_eq(wide.total_samples(), 9_223_372_036_854_775_807L)
  let limits = { ..Limits::default(), max_width: wide.width, max_height: wide.height }
  assert_true(
    (Ok(validate_frame_dimensions(wide, limits)) catch { error => Err(error) }) is Err(ResourceLimit(_)),
  )
}
