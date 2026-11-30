///|
// Independent CharLS 0.10.0 entropy and direct reconstruction, using MCU groups 2/2/1.
let restart_varied_fixture : Bytes = b"\xff\xd8\xff\xf7\x00\x0b\x08\x00\x05\x00\x07\x01\x01\x11\x00\xff\xdd\x00\x04\x00\x02\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\x00\x00\x58\x00\x00\x03\x64\x0f\xb7\x99\x8b\x1a\x00\x00\x00\xdb\x00\x00\x02\x00\x00\x01\xc4\x00\x00\x70\xff\xd0\x00\x00\x2c\x00\x00\x01\xaa\x01\x48\xe6\xfd\x73\xe8\x00\x00\x10\x00\x00\x05\x6e\x90\x00\x00\x1a\xb0\x00\x00\x1c\x00\xff\xd1\x00\x00\x16\x00\x00\x00\xe9\x14\x4b\x66\x55\x00\xff\xd9"

///|
let restart_stuffed_fixture : Bytes = b"\xff\xd8\xff\xf7\x00\x0b\x08\x00\x02\x00\x0c\x01\x01\x11\x00\xff\xdd\x00\x04\x00\x01\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\xff\x00\xff\xd0\xff\x00\xff\xd9"

///|
fn read_restart_fixture(
  input : Bytes,
  chunk : Int32,
) -> (Decoder, Array[Int32], Array[(Int32, Int32)]) raise {
  let decoder = Decoder::new(Limits::default())
  let mut offset = 0
  let samples : Array[Int32] = []
  let rows : Array[(Int32, Int32)] = []
  while true {
    let offered = chunk.min(input.length() - offset)
    let result = decoder.step(input, offset, offered, offered == 0)
    offset += result.consumed
    match result.status {
      RowReady => {
        rows.push((decoder.current_component_id(), decoder.current_row()))
        for sample in decoder.row() {
          samples.push(sample)
        }
      }
      NeedInput => ()
      Done => break
      _ => fail("valid restart fixture must reach EOI")
    }
  }
  assert_eq(offset, input.length())
  (decoder, samples, rows)
}

///|
test "DRI reinitializes prediction and contexts between independently coded intervals" {
  let values = [
    33, 33, 123, 29, 53, 227, 151, 34, 34, 215, 163, 117, 221, 187, 35, 35, 121,
    239, 107, 237, 101, 36, 36, 161, 193, 103, 147, 197, 37, 37, 143, 217, 41, 127,
    91,
  ]
  let frame : Frame = { width: 7, height: 5, bits: 8, near: 0, }
  let samples = FixedArray::makei(values.length(), i => values[i])
  for chunk in [1, 7, 4096] {
    let (decoded, actual, rows) = read_restart_fixture(
      restart_varied_fixture, chunk,
    )
    assert_eq(actual, values)
    assert_eq(rows, [(1, 0), (1, 1), (1, 2), (1, 3), (1, 4)])
    assert_eq(decoded.scan_restart_interval(0), Some(2L))
    assert_eq(decoded.scan_restart_count(0), 2)
    assert_eq(
      decoded.scans()[0].end_offset,
      restart_varied_fixture.length().to_int64() - 2L,
    )

    let encoder = Encoder::new(frame, Limits::default(), restart_interval=2L)
    let out = FixedArray::make(chunk, b'\x00')
    let coded : Array[Byte] = []
    let mut pos = 0
    while true {
      let step = encoder.step(samples, pos, samples.length() - pos, out, true)
      pos += step.consumed
      for i in 0..<step.produced {
        coded.push(out[i])
      }
      match step.status {
        Done => break
        NeedOutput | RowReady => ()
        _ => fail("restart encoder must finish under output backpressure")
      }
    }
    assert_eq(Bytes::from_array(coded[:]), restart_varied_fixture)
  }
}

///|
test "RST sequencing wraps and byte stuffing terminates the interval" {
  let cycle = b"\xff\xd8\xff\xf7\x00\x0b\x08\x00\x0a\x00\x01\x01\x01\x11\x00\xff\xdd\x00\x04\x00\x01\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\x80\xff\xd0\x80\xff\xd1\x80\xff\xd2\x80\xff\xd3\x80\xff\xd4\x80\xff\xd5\x80\xff\xd6\x80\xff\xd7\x80\xff\xd0\x80\xff\xd9"
  for chunk in [1, 7, 4096] {
    let (decoded, pixels, _) = read_restart_fixture(
      restart_stuffed_fixture, chunk,
    )
    assert_eq(pixels, Array::make(24, 0))
    assert_eq(decoded.scan_restart_count(0), 1)
    let (cycled, tiny, _) = read_restart_fixture(cycle, chunk)
    assert_eq(tiny, Array::make(10, 0))
    assert_eq(cycled.scan_restart_count(0), 9)
  }
  let stuffed : Frame = { width: 12, height: 2, bits: 8, near: 0, }
  let zeroes : Frame = { width: 1, height: 10, bits: 8, near: 0, }
  assert_eq(
    encode(stuffed, FixedArray::make(24, 0), restart_interval=1L),
    restart_stuffed_fixture,
  )
  assert_eq(encode(zeroes, FixedArray::make(10, 0), restart_interval=1L), cycle)
}

///|
test "DRI counts full ILV1 sampled MCU groups and ILV2 component row groups" {
  let sampled = b"\xff\xd8\xff\xf7\x00\x0e\x08\x00\x05\x00\x01\x02\x03\x12\x00\x09\x11\x00\xff\xdd\x00\x04\x00\x01\xff\xda\x00\x0a\x02\x03\x00\x09\x00\x00\x01\x00\xe0\xff\xd0\xe0\xff\xd1\xe0\xff\xd9"
  let ilv2 = b"\xff\xd8\xff\xf7\x00\x0e\x08\x00\x03\x00\x01\x02\x03\x11\x00\x09\x11\x00\xff\xdd\x00\x04\x00\x02\xff\xda\x00\x0a\x02\x03\x00\x09\x00\x00\x02\x00\xc0\xff\xd0\x80\xff\xd9"
  for chunk in [1, 7, 4096] {
    let (d1, vals1, rows1) = read_restart_fixture(sampled, chunk)
    assert_eq(vals1, Array::make(8, 0))
    assert_eq(rows1, [
      (3, 0),
      (3, 1),
      (9, 0),
      (3, 2),
      (3, 3),
      (9, 1),
      (3, 4),
      (9, 2),
    ])
    assert_eq(d1.scan_restart_count(0), 2)
    let (d2, vals2, rows2) = read_restart_fixture(ilv2, chunk)
    assert_eq(vals2, Array::make(6, 0))
    assert_eq(rows2, [(3, 0), (9, 0), (3, 1), (9, 1), (3, 2), (9, 2)])
    assert_eq(d2.scan_restart_count(0), 1)
  }
  let sampled_frame : FrameInfo = {
    width: 1,
    height: 5,
    bits: 8,
    components: [
      { id: 3, h_sampling: 1, v_sampling: 2, },
      { id: 9, h_sampling: 1, v_sampling: 1, },
    ],
  }
  let ordered : MultiScanSpec = {
    component_ids: [3, 9],
    interleave: 1,
    near: 0,
    point_transform: 0,
    preset: Preset::defaults(),
  }
  assert_eq(
    encode_scans(sampled_frame, [ordered], FixedArray::make(8, 0), restart_intervals=[
      1L,
    ]),
    sampled,
  )
  let equal_frame : FrameInfo = {
    ..sampled_frame,
    height: 3,
    components: [
      { id: 3, h_sampling: 1, v_sampling: 1, },
      { id: 9, h_sampling: 1, v_sampling: 1, },
    ],
  }
  assert_eq(
    encode_scans(
      equal_frame,
      [{ ..ordered, interleave: 2, }],
      FixedArray::make(6, 0),
      restart_intervals=[2L],
    ),
    ilv2,
  )
}

///|
test "DRI persists across SOS and explicitly disabling it emits no additional RST" {
  let expected = b"\xff\xd8\xff\xf7\x00\x11\x08\x00\x03\x00\x01\x03\x01\x11\x00\x03\x11\x00\x05\x11\x00\xff\xdd\x00\x04\x00\x02\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\xc0\xff\xd0\x80\xff\xda\x00\x08\x01\x03\x00\x00\x00\x00\xc0\xff\xd0\x80\xff\xdd\x00\x04\x00\x00\xff\xda\x00\x08\x01\x05\x00\x00\x00\x00\xe0\xff\xd9"
  let frame : FrameInfo = {
    width: 1,
    height: 3,
    bits: 8,
    components: [
      { id: 1, h_sampling: 1, v_sampling: 1, },
      { id: 3, h_sampling: 1, v_sampling: 1, },
      { id: 5, h_sampling: 1, v_sampling: 1, },
    ],
  }
  let scans : Array[ScanSpec] = []
  for id in [1, 3, 5] {
    scans.push({ component_id: id, near: 0, preset: Preset::defaults(), })
  }
  let actual = encode_multicomponent(frame, scans, FixedArray::make(9, 0), restart_intervals=[
    2L, 2L, 0L,
  ])
  assert_eq(actual, expected)
  for chunk in [1, 7, 4096] {
    let (decoded, values, _) = read_restart_fixture(expected, chunk)
    assert_eq(values, Array::make(9, 0))
    for i in 0..<2 {
      assert_eq(decoded.scan_restart_interval(i), Some(2L))
      assert_eq(decoded.scan_restart_count(i), 1)
    }
    assert_eq(decoded.scan_restart_interval(2), Some(0L))
    assert_eq(decoded.scan_restart_count(2), 0)
  }
}

///|
test "unsigned DRI widths, padding errors and partial restart markers are distinct" {
  let frame : Frame = { width: 1, height: 1, bits: 8, near: 0, }
  for
    pair in [
      (65535L, b"\xff\xdd\x00\x04\xff\xff"),
      (65536L, b"\xff\xdd\x00\x05\x01\x00\x00"),
      (4294967295L, b"\xff\xdd\x00\x06\xff\xff\xff\xff"),
    ] {
    let (interval, marker) = pair
    let actual = encode(frame, [0], restart_interval=interval)
    assert_eq(actual[15:15 + marker.length()].to_owned(), marker)
    let (decoded, values, _) = read_restart_fixture(actual, 1)
    assert_eq(values, [0])
    assert_eq(decoded.scan_restart_interval(0), Some(interval))
    assert_eq(decoded.scan_restart_count(0), 0)
  }
  let wire = restart_stuffed_fixture
  let no_marker = wire[:33].to_owned() + wire[35:].to_owned()
  let bad_stuffed = wire[:32].to_owned() + b"\x01" + wire[33:].to_owned()
  let bad_sequence = wire[:34].to_owned() + b"\xd1" + wire[35:].to_owned()
  let extra = wire[:37].to_owned() + b"\xff\xd1" + wire[37:].to_owned()
  for bad in [no_marker, bad_stuffed, bad_sequence, extra] {
    assert_true(
      (Ok(decode(bad)) catch { error => Err(error) }) is Err(InvalidData(_)),
    )
  }
  let with_fill = wire[:34].to_owned() + b"\xff" + wire[34:].to_owned()
  assert_eq(decode(with_fill).1, FixedArray::make(24, 0))
  let split = wire[:34].to_owned()
  assert_true(
    (Ok(decode(split)) catch { error => Err(error) }) is Err(Truncated),
  )
  let (limit, invalid) = (
    { ..Limits::default(), max_metadata_bytes: 5, },
    4294967296L,
  )
  assert_true(
    (Ok(Encoder::new(frame, Limits::default(), restart_interval=invalid)) catch {
      error => Err(error)
    })
    is Err(InvalidArgument(_)),
  )
  assert_true(
    (Ok(Encoder::new(frame, limit, restart_interval=1L)) catch {
      error => Err(error)
    })
    is Err(ResourceLimit(_)),
  )
}

///|
// Independent Annex A/B Python model, initialized separately for every MCU.
test "Restart resets sampled near-lossless point transform without delivering padded rows" {
  let primary = b"\xff\xd8\xff\xf7\x00\x0e\x08\x00\x05\x00\x05\x02\x03\x22\x00\x09\x11\x00\xff\xdd\x00\x04\x00\x01\xff\xda\x00\x0a\x02\x03\x00\x09\x00\x03\x01\x02\xc7\xee\x92\x58\x60\xff\xd0\xc1\xf8\xb2\x40\x67\x90\xff\xd1\xc0\x60\x24\xea\xb1\xc0\xff\xd9"
  let alternate = b"\xff\xd8\xff\xf7\x00\x0e\x08\x00\x05\x00\x05\x02\x03\x22\x00\x09\x11\x00\xff\xdd\x00\x04\x00\x01\xff\xda\x00\x0a\x02\x03\x00\x09\x00\x03\x01\x02\xc7\xee\x92\x58\x60\xff\xd0\xc1\xf8\xb2\x40\x67\x90\xff\xd1\xc0\x60\x24\x95\x12\x58\xe0\xff\xd9"
  let expected = [
    0, 0, 84, 112, 140, 56, 84, 112, 140, 168, 0, 0, 112, 0, 0, 140, 168, 196, 140,
    140, 168, 196, 0, 112, 116, 148, 0, 0, 196, 0, 28, 0, 0, 168,
  ]
  let source = [
    0, 0, 83, 106, 129, 68, 91, 114, 137, 160, 0, 0, 120, 0, 0, 145, 168, 191, 130,
    153, 176, 199, 2, 105, 128, 151, 0, 0, 207, 10, 33, 0, 0, 182,
  ]
  for wire in [primary, alternate] {
    for chunk in [1, 7, 4096] {
      let (decoded, actual, rows) = read_restart_fixture(wire, chunk)
      assert_eq(actual, expected)
      assert_eq(rows, [
        (3, 0),
        (3, 1),
        (9, 0),
        (3, 2),
        (3, 3),
        (9, 1),
        (3, 4),
        (9, 2),
      ])
      assert_eq(decoded.scan_restart_count(0), 2)
    }
  }
  let frame : FrameInfo = {
    width: 5,
    height: 5,
    bits: 8,
    components: [
      { id: 3, h_sampling: 2, v_sampling: 2, },
      { id: 9, h_sampling: 1, v_sampling: 1, },
    ],
  }
  let scan : MultiScanSpec = {
    component_ids: [3, 9],
    interleave: 1,
    near: 3,
    point_transform: 2,
    preset: Preset::defaults(),
  }
  let coded = encode_scans(
    frame,
    [scan],
    FixedArray::makei(source.length(), i => source[i]),
    restart_intervals=[1L],
  )
  assert_eq(coded, primary)
}

///|
test "Sampled non-interleaved scan uses its own component height" {
  let expected = b"\xff\xd8\xff\xf7\x00\x0e\x08\x00\x04\x00\x01\x02\x05\x11\x00\x09\x12\x00\xff\xdd\x00\x04\x00\x02\xff\xda\x00\x08\x01\x05\x00\x00\x00\x00\xc0\xff\xda\x00\x08\x01\x09\x00\x00\x00\x00\xc0\xff\xd0\xc0\xff\xd9"
  let frame : FrameInfo = {
    width: 1,
    height: 4,
    bits: 8,
    components: [
      { id: 5, h_sampling: 1, v_sampling: 1, },
      { id: 9, h_sampling: 1, v_sampling: 2, },
    ],
  }
  let scans : Array[ScanSpec] = [
    { component_id: 5, near: 0, preset: Preset::defaults(), },
    { component_id: 9, near: 0, preset: Preset::defaults(), },
  ]
  assert_eq(
    encode_multicomponent(frame, scans, FixedArray::make(6, 0), restart_intervals=[
      2L, 2L,
    ]),
    expected,
  )
  for chunk in [1, 7, 4096] {
    let (decoded, values, rows) = read_restart_fixture(expected, chunk)
    assert_eq(values, Array::make(6, 0))
    assert_eq(rows, [(5, 0), (5, 1), (9, 0), (9, 1), (9, 2), (9, 3)])
    assert_eq(decoded.scan_restart_count(0), 0)
    assert_eq(decoded.scan_restart_count(1), 1)
  }
}
