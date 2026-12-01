///|
let dnl_one_scan : Bytes = b"\xff\xd8\xff\xf7\x00\x0b\x02\x00\x00\x00\x04\x01\x01\x11\x00\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\xa7\x80\xff\xdc\x00\x04\x00\x01\xff\xd9"

///|
let dnl_two_scans : Bytes = b"\xff\xd8\xff\xf7\x00\x0e\x02\x00\x00\x00\x04\x02\x01\x11\x00\x02\x11\x00\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\xa7\xa7\xb0\xff\xdc\x00\x04\x00\x02\xff\xda\x00\x08\x01\x02\x00\x00\x00\x00\x68\xa6\xd2\xff\xd9"

///|
let dnl_stuffed_prefix : Bytes = b"\xff\xd8\xff\xf7\x00\x0b\x08\x00\x00\x00\x01\x01\x01\x11\x00\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\xff\x00"

///|
test "DNL replays the first scan without counting the bytes twice" {
  // CharLS 3.0.0-dev independently decoded this two-scan fixture.
  for chunk in [1, 7, 4096] {
    let decoder = Decoder::new(Limits::default())
    let mut offset = 0
    let rows : Array[Array[Int32]] = []
    while true {
      let size = (dnl_two_scans.length() - offset).min(chunk)
      let report = decoder.step(dnl_two_scans, offset, size, size == 0)
      offset += report.consumed
      match report.status {
        RowReady => {
          assert_true(offset >= 37)
          assert_eq(decoder.frame_info().unwrap().height, 2)
          let row = decoder.row()
          rows.push(Array::from_iter(row.iter()))
        }
        NeedInput => assert_true(size > 0)
        Done => break
        _ => fail("unexpected deferred decode status")
      }
    }
    assert_eq(offset, dnl_two_scans.length())
    assert_eq(rows, [[0,3,1,2], [1,1,0,3], [1,0,2,2], [3,0,3,1]])
    assert_eq(decoder.deferred_scan_peak_bytes(), 9)
    let metadata = decoder.structure().unwrap()
    assert_eq(metadata.scans[0].entropy_offset, 28L)
    assert_eq(metadata.scans[0].end_offset, 31L)
    assert_eq(metadata.eoi_offset, 50L)
    assert_true(metadata.markers.any(marker => marker.code == 0xDC &&
      marker.offset == 31L && marker.length == 6))
  }
}

///|
test "deferred single scan supports DNL widths and late LSE4" {
  assert_eq(decode(dnl_one_scan).1, [0,3,1,2])
  let dnl24 = dnl_stuffed_prefix + b"\xff\xdc\x00\x05\x00\x00\x08\xff\xd9"
  let dnl32 = dnl_stuffed_prefix + b"\xff\xff\xdc\x00\x06\x00\x00\x00\x08\xff\xd9"
  let late = dnl_stuffed_prefix + b"\xff\xf8\x00\x08\x04\x02\x00\x08\x00\x01\xff\xd9"
  for wire in [dnl24, dnl32, late] {
    let (frame, pixels) = decode(wire)
    assert_eq(frame.height, 8)
    assert_eq(pixels, [0,0,0,0,0,0,0,0])
  }
  // The existing 4 × 2 geometry can accept equal DNL without scanning ahead.
  let redundant = dnl_two_scans[:8].to_owned() + b"\x02" + dnl_two_scans[9:].to_owned()
  assert_eq(decode_multicomponent(redundant).0.height, 2)
  let decoder = Decoder::new(Limits::default())
  assert_eq(decoder.step(redundant, 0, redundant.length(), false).status, RowReady)
  assert_eq(decoder.deferred_scan_peak_bytes(), 0)
}

///|
test "deferred sampled height controls real rows and edge padding" {
  let sampled = b"\xff\xd8\xff\xf7\x00\x11\x08\x00\x00\x00\x05\x03\x01\x22\x00\x02\x11\x00\x03\x11\x00\xff\xda\x00\x0c\x03\x01\x00\x02\x00\x03\x00\x00\x01\x00\x80\x14\x01\x40\x14\x99\x8c\x8e\x31\x92\x64\x42\x6f\xba\x64\xd9\x08\xdb\x71\xa2\x1a\x6e\xab\x2c\xa8\x96\x4b\x00\xff\xdc\x00\x04\x00\x05\xff\xd9"
  let (frame, scans, pixels) = decode_multicomponent(sampled)
  assert_eq(frame.height, 5)
  assert_eq(scans[0].rows_decoded, 11)
  assert_eq(pixels.length(), 43)
  let mut at = 0
  for i in 0..<3 {
    for y in 0..<frame.component_height(i) {
      for x in 0..<frame.component_width(i) {
        assert_eq(pixels[at], i * 13 + x * 19 + y * 5)
        at += 1
      }
    }
  }
}

///|
test "deferred height rejects invalid or incomplete resolution" {
  for tail in [
    b"\xff\xd9",
    b"\xff\xfe\x00\x02\xff\xdc\x00\x04\x00\x08\xff\xd9",
    b"\xff\xdc\x00\x04\x00\x00\xff\xd9",
    b"\xff\xdc\x00\x04\x00\x07\xff\xd9",
    b"\xff\xdc\x00\x04\x00\x09\xff\xd9",
    b"\xff\xdc\x00\x03\x08\xff\xd9",
    b"\xff\xdc\x00\x04\x00\x08\xff\xdc\x00\x04\x00\x08\xff\xd9",
    b"\xff\xf8\x00\x08\x04\x02\x00\x08\x00\x02\xff\xd9",
  ] {
    assert_true((Ok(decode(dnl_stuffed_prefix + tail)) catch { e => Err(e) }) is Err(InvalidData(_)))
  }
  let interrupted = dnl_stuffed_prefix + b"\xff\xdc\x00\x05\x00"
  assert_true((Ok(decode(interrupted)) catch { e => Err(e) }) is Err(Truncated))
  let too_large = dnl_stuffed_prefix + b"\xff\xdc\x00\x06\xff\xff\xff\xff\xff\xd9"
  assert_true((Ok(decode(too_large)) catch { e => Err(e) }) is Err(ResourceLimit(_)))
}

///|
test "DNL replay enforces its byte limit and releases a terminal cache" {
  let wire = dnl_one_scan
  let entropy_start = 25
  let buffered_bytes = wire.length() - entropy_start - 2
  for chunk in [1, 7, 4096] {
    for limit in [buffered_bytes - 1, buffered_bytes, buffered_bytes + 1] {
      let decoder = Decoder::new(Limits::default())
      let head = decoder.step(wire, 0, entropy_start, false)
      assert_eq(head.status, NeedInput)
      assert_eq(head.consumed, entropy_start)
      let staged = decoder.deferred.unwrap()
      decoder.deferred = Some({ ..staged, limit, })
      let mut position = entropy_start
      let mut rows = 0
      while true {
        let size = chunk.min(wire.length() - position)
        let result = decoder.step(wire, position, size, size == 0)
        position += result.consumed
        match result.status {
          NeedInput => assert_true(size > 0)
          RowReady => {
            rows += 1
            assert_eq(Array::from_iter(decoder.row().iter()), [0, 3, 1, 2])
          }
          Done => {
            assert_true(limit >= buffered_bytes)
            assert_eq(position, wire.length())
            assert_eq(rows, 1)
            break
          }
          Failed(ResourceLimit(_)) => {
            assert_true(limit < buffered_bytes)
            assert_eq(rows, 0)
            assert_eq(position, wire.length() - 2)
            let retry = decoder.step(wire, position, 2, true)
            assert_eq(retry.consumed, 0)
            assert_eq(retry.status, result.status)
            break
          }
          _ => fail("unexpected deferred replay status")
        }
      }
      assert_eq(decoder.deferred_scan_peak_bytes(), buffered_bytes.min(limit))
      assert_true(decoder.deferred is None)
    }
  }
  let decoder = Decoder::new(Limits::default())
  assert_eq(decoder.step(wire, 0, wire.length(), false).status, RowReady)
  assert_true(decoder.deferred is Some(held) && held.replay)
  decoder.cancel()
  assert_true(decoder.deferred is None)
  assert_eq(decoder.step(b"", 0, 0, true).status, Failed(Cancelled))
}

///|
test "encoder writes DNL after the first scan only on request" {
  let frame : Frame = { width: 4, height: 1, bits: 2, near: 0 }
  assert_eq(encode(frame, [0,3,1,2], defer_height=true), dnl_one_scan)
  let info : FrameInfo = {
    width: 4, height: 2, bits: 2,
    components: [
      { id: 1, h_sampling: 1, v_sampling: 1 },
      { id: 2, h_sampling: 1, v_sampling: 1 },
    ],
  }
  let scans : Array[ScanSpec] = [
    { component_id: 1, near: 0, preset: Preset::defaults() },
    { component_id: 2, near: 0, preset: Preset::defaults() },
  ]
  let data : FixedArray[Int32] = [0,3,1,2,1,1,0,3,1,0,2,2,3,0,3,1]
  assert_eq(encode_multicomponent(info, scans, data, defer_height=true), dnl_two_scans)
  assert_true(inspect(encode_multicomponent(info, scans, data)).markers
    .all(marker => marker.code != 0xDC))
}

///|
test "deferred height replays a stuffed restart boundary" {
  // Entropy and RST0 from the independently CharLS-decoded restart fixture.
  let end = restart_stuffed_fixture.length() - 2
  let dnl = b"\xff\xdc\x00\x04\x00\x02\xff\xd9"
  let expected = restart_stuffed_fixture[:7].to_owned() + b"\x00\x00" +
    restart_stuffed_fixture[9:end].to_owned() + dnl
  let frame : Frame = { width: 12, height: 2, bits: 8, near: 0 }
  let samples = FixedArray::make(24, 0)
  assert_eq(encode(frame, samples, restart_interval=1L, defer_height=true), expected)
  let (decoder, decoded, _) = read_restart_fixture(expected, 1)
  assert_eq(decoded, Array::make(24, 0))
  assert_eq(decoder.frame().unwrap(), frame)
  assert_eq(decoder.scan_restart_count(0), 1)
  assert_true(decoder.deferred_scan_peak_bytes() > 0)
  let restart = expected.length() - 12
  let wrong = expected[:restart + 1].to_owned() + b"\xd3" + expected[restart+2:].to_owned()
  assert_true((Ok(decode(wrong)) catch { error => Err(error) }) is Err(InvalidData(_)))
}

///|
test "DNL emits deferred height above 65535 without a redundant LSE4" {
  let limits : Limits = { ..Limits::default(), max_height: 65536 }
  let frame : Frame = { width: 1, height: 65536, bits: 8, near: 0 }
  let samples = FixedArray::make(frame.height, 0)
  let coded = encode(frame, samples, limits~, defer_height=true)
  assert_eq(coded[15:17].to_owned(), b"\xff\xda")
  assert_eq(coded[coded.length()-9:].to_owned(), b"\xff\xdc\x00\x05\x01\x00\x00\xff\xd9")
  assert_eq(decode(coded, limits~), (frame, samples))
  assert_true((Ok(decode(coded)) catch { error => Err(error) }) is Err(ResourceLimit(_)))
}

///|
test "LSE4 resolves extended width while DNL supplies height" {
  let limits : Limits = { ..Limits::default(), max_width: 65536 }
  let frame : Frame = { width: 65536, height: 1, bits: 8, near: 0 }
  let samples = FixedArray::make(frame.width, 0)
  let coded = encode(frame, samples, limits~, defer_height=true)
  assert_eq(coded[15:27].to_owned(), b"\xff\xf8\x00\x0a\x04\x03\x00\x00\x00\x01\x00\x00")
  assert_eq(coded[coded.length()-8:].to_owned(), b"\xff\xdc\x00\x04\x00\x01\xff\xd9")
  assert_eq(decode(coded, limits~), (frame, samples))
}

///|
test "late LSE4 is charged before replaying rows" {
  let late = dnl_stuffed_prefix + b"\xff\xf8\x00\x08\x04\x02\x00\x08\x00\x01\xff\xd9"
  let limits : Limits = { ..Limits::default(), max_metadata_bytes: 10 }
  assert_eq(decode(late, limits~).1, FixedArray::make(8, 0))
  let decoder = Decoder::new({ ..limits, max_metadata_bytes: 9 })
  assert_true(decoder.step(late, 0, late.length(), true).status is Failed(ResourceLimit(_)))
}

///|
test "an interscan LSE4 preserves established geometry" {
  let head = dnl_two_scans[:37].to_owned()
  let tail = dnl_two_scans[37:].to_owned()
  let dimensions = b"\xff\xf8\x00\x08\x04\x02\x00\x02\x00\x04"
  let wrong = b"\xff\xf8\x00\x08\x04\x02\x00\x03\x00\x04"
  assert_eq(decode_multicomponent(head + dimensions + tail).0.height, 2)
  assert_true((Ok(decode_multicomponent(head + wrong + tail)) catch { error => Err(error) }) is Err(InvalidData(_)))
}

///|
test "opt-in DNL replaces a positive provisional line count" {
  let smaller = dnl_one_scan[:8].to_owned() + b"\x02" + dnl_one_scan[9:].to_owned()
  let limits : Limits = { ..Limits::default(), max_height: 1 }
  let (frame, only) = decode(smaller, limits~, allow_height_redefinition=true)
  assert_eq(frame.height, 1)
  assert_eq(only, [0,3,1,2])
  let larger = dnl_two_scans[:8].to_owned() + b"\x01" + dnl_two_scans[9:].to_owned()
  let (info, _, rows) = decode_multicomponent(larger, allow_height_redefinition=true)
  assert_eq(info.height, 2)
  assert_eq(rows, [0,3,1,2,1,1,0,3,1,0,2,2,3,0,3,1])
  assert_true((Ok(decode(smaller)) catch { e => Err(e) }) is Err(_))
  assert_true((Ok(decode_multicomponent(larger)) catch { e => Err(e) }) is Err(_))
}

///|
test "opt-in resolution uses initial height when first scan ends ordinarily" {
  let one = dnl_one_scan[:8].to_owned() + b"\x01" + dnl_one_scan[9:27].to_owned() + b"\xff\xd9"
  let two = dnl_two_scans[:8].to_owned() + b"\x02" + dnl_two_scans[9:31].to_owned() +
    b"\xff\xfe\x00\x03\x7c" + dnl_two_scans[37:].to_owned()
  assert_eq(decode(one, allow_height_redefinition=true), decode(one))
  assert_eq(decode_multicomponent(two, allow_height_redefinition=true), decode_multicomponent(two))
  let staged = Decoder::new(Limits::default(), allow_height_redefinition=true)
  assert_eq(staged.step(one, 0, one.length() - 2, false).status, NeedInput)
  assert_true(staged.frame() is None)
  assert_eq(staged.step(one, one.length() - 2, 2, false).status, RowReady)
  assert_eq(staged.step(b"", 0, 0, true).status, Done)
}
