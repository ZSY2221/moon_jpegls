///|
// T.87 D.2 and T.81 B.1.1.2 allow FF fill before every marker. The
// two all-zero one-sample scans were also decoded directly with CharLS.
test "Fill bytes do not change the exact marker prefix or the entropy end" {
  let wire = b"\xff\xff\xff\xd8\xff\xff\xe1\x00\x06\xff\xd9\xff\xda\xff\xff\xff\xf7\x00\x0e\x08\x00\x01\x00\x01\x02\x01\x11\x00\x02\x11\x00\xff\xff\xfe\x00\x05\xff\x00\xff\xff\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\x80\xff\xff\xf8\x00\x0d\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xff\xff\xe2\x00\x02\xff\xff\xff\xda\x00\x08\x01\x02\x00\x00\x00\x00\x80\xff\xff\xff\xff\xd9"
  for chunk in [1, 7, 4096] {
    let decoder = Decoder::new(Limits::default())
    let mut position = 0
    let mut rows = 0
    while true {
      let count = chunk.min(wire.length() - position)
      let result = decoder.step(wire, position, count, count == 0)
      position += result.consumed
      match result.status {
        NeedInput => ()
        RowReady => {
          assert_eq(decoder.current_component_id(), rows + 1)
          assert_eq(decoder.row(), [0])
          rows += 1
        }
        Done => break
        _ => fail("valid Annex C marker order")
      }
    }
    assert_eq(rows, 2)
    assert_eq(position, wire.length())
    let st = decoder.structure().unwrap()
    assert_eq(st.soi_offset, 2L)
    assert_eq(st.sof_offset, 15L)
    assert_eq(st.eoi_offset, 88L)
    assert_eq(st.scans[0].end_offset, 51L)
    assert_eq(st.scans[1].end_offset, 85L)
    assert_eq(st.markers.map(m => (m.code, m.offset, m.length)), [
      (0xD8, 2L, 2),
      (0xE1, 5L, 8),
      (0xF7, 15L, 16),
      (0xFE, 32L, 7),
      (0xDA, 40L, 10),
      (0xF8, 52L, 15),
      (0xE2, 68L, 4),
      (0xDA, 74L, 10),
      (0xD9, 88L, 2),
    ])
  }
}

///|
test "APPn and COM obey table and miscellaneous marker positions" {
  let mono = b"\xff\xd8\xff\xf7\x00\x0b\x08\x00\x01\x00\x01\x01\x01\x11\x00\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\x80\xff\xd9"
  let app = b"\xff\xe1\x00\x02"
  let com = b"\xff\xfe\x00\x02"
  let bad_length = b"\xff\xfe\x00\x01"
  let outside_stuffing = b"\xff\x00"
  let prefix = mono[:15].to_owned()
  let scan = mono[15:25].to_owned()
  let entropy = mono[25:26].to_owned()
  assert_eq(decode(prefix + app + com + scan + entropy + b"\xff\xd9").1, [0])
  for
    bad in [
      app + mono,
      prefix + bad_length + scan + entropy + b"\xff\xd9",
      prefix + outside_stuffing + scan + entropy + b"\xff\xd9",
      prefix + scan + app + entropy + b"\xff\xd9",
      prefix + scan + entropy + app + b"\xff\xd9",
      prefix + scan + entropy + com + b"\xff\xd9",
    ] {
    assert_true(
      (Ok(decode(bad)) catch { error => Err(error) }) is Err(InvalidData(_)),
    )
  }
  let truncated_fill = prefix + scan + entropy + b"\xff\xff"
  assert_true(
    (Ok(decode(truncated_fill)) catch { error => Err(error) }) is Err(Truncated),
  )
}

///|
test "Scan marker diagnostics distinguish observed marker, missing prefix and truncation" {
  // One zero-valued sample uses one set bit in each restarted interval.
  let known = b"\xff\xd8\xff\xf7\x00\x0b\x08\x00\x02\x00\x01\x01\x01\x11\x00\xff\xdd\x00\x04\x00\x01\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\x80"
  let deferred = known[:8].to_owned() + b"\x00" + known[9:].to_owned()
  let first_scan = b"\xff\xd8\xff\xf7\x00\x0e\x08\x00\x01\x00\x01\x02\x01\x11\x00\x02\x11\x00\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\x80"
  let between_scans = first_scan + b"\xff\xff\xfe\x00\x02"
  let no_height = dnl_one_scan[:27].to_owned()
  let cases = [
    (known + b"\xff\xff\xd3\x80\xff\xd9", 0, 1, 0xD3, 33L, false),
    (known + b"\x00\xd0\x80\xff\xd9", 0, 1, 0, 32L, false),
    (known + b"\xff\xff\xd0\x80\x00\xd9", 0, 1, 0, 36L, false),
    (known + b"\xff\xff\xff\xd0\x80\x00\xd9", 0, 1, 0, 37L, false),
    (known + b"\xff\xff\xd0\x80\xff\xff\xff", 0, 1, 0, 38L, true),
    (known + b"\xff\xff\xd0\x80", 0, 1, 0, 36L, true),
    (known + b"\xff\xff\xd0\x80\xff\xff\xdc\x00\x03\x00\x02\xff\xd9", 0, 1, 0xDC, 37L, false),
    (deferred + b"\xff\xff\xd3\x80\xff\xff\xdc\x00\x04\x00\x02\xff\xd9", 0, 1, 0xD3, 33L, false),
    (no_height + b"\xff\xff\xf8\x00\x08\x04\x02\x00\x01\x00\x05", 0, 1, 0xF8, 28L, false),
    (no_height + b"\xff\xff\xdc\x00\x04\x00", 0, 1, 0xDC, 28L, true),
    (no_height + b"\xff\xff\xd9", 0, 1, 0xD9, 28L, false),
    (between_scans + b"\x00", 1, -1, 0, 34L, false),
    (between_scans + b"\xff\xff\xdc", 1, -1, 0xDC, 35L, false),
    (between_scans + b"\xff\xff", 1, -1, 0, 35L, true),
  ]
  for (wire, scan_index, component_id, marker, offset, truncated) in cases {
    for chunk in [1, 7, 4096] {
      let decoder = Decoder::new(Limits::default())
      let mut position = 0
      let status = while true {
        let count = chunk.min(wire.length() - position)
        let result = decoder.step(wire, position, count, count == 0)
        position += result.consumed
        match result.status {
          Failed(_) => break result.status
          RowReady => ()
          NeedInput => assert_true(count > 0)
          _ => fail("expected malformed scan marker")
        }
      } nobreak {
        NeedInput
      }
      if truncated {
        assert_true(status is Failed(Truncated))
      } else {
        assert_true(status is Failed(InvalidData(_)))
      }
      assert_eq(decoder.error_location(), Some({
        scan_index, component_id, marker, offset,
      }))
      let terminal = decoder.step(wire, position, 0, true)
      assert_eq((terminal.consumed, terminal.status), (0, status))
    }
  }
  let valid = known + b"\xff\xff\xd0\x80\xff\xff\xd9"
  for chunk in [1, 7, 4096] {
    let decoder = Decoder::new(Limits::default())
    let mut position = 0
    let mut rows = 0
    while true {
      let count = chunk.min(valid.length() - position)
      let result = decoder.step(valid, position, count, count == 0)
      position += result.consumed
      match result.status {
        RowReady => {
          assert_eq(decoder.row(), [0])
          rows += 1
        }
        NeedInput => assert_true(count > 0)
        Done => break
        _ => fail("expected completed scan")
      }
    }
    assert_eq((rows, position, decoder.error_location()), (2, valid.length(), None))
    assert_eq(decoder.structure().unwrap().eoi_offset, 37L)
    let terminal = decoder.step(valid, position, 0, true)
    assert_eq((terminal.consumed, terminal.status), (0, Done))
  }
}

///|
test "C.4 marker fill preserves LSE3 adjacency while a real APP does not" {
  let entries = Bytes::makei(257 * 255, i => (i * 37 + 91).to_byte())
  let wire = encode_tables([{ id: 11, entry_bytes: 255, entries, }])
  let lse3 = 2 + 7 + 256 * 255
  let filled = wire[:lse3].to_owned() +
    b"\xff\xff" +
    wire[lse3:wire.length() - 2].to_owned() +
    b"\xff\xff\xff\xd9"
  let loader = TableLoader::new()
  assert_eq(loader.step(filled, 0, filled.length(), false).status, NeedInput)
  assert_eq(loader.parser.unwrap().eoi_offset, filled.length().to_int64() - 2L)
  assert_eq(loader.step(b"", 0, 0, true).status, Done)
  assert_eq(loader.context().unwrap().table(11).unwrap().entries, entries)
  let interrupted = wire[:lse3].to_owned() +
    b"\xff\xe1\x00\x02" +
    wire[lse3:].to_owned()
  assert_true(
    (Ok(load_tables(interrupted)) catch { error => Err(error) })
    is Err(InvalidData(_)),
  )
}
