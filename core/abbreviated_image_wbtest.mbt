///|
test "C.3 external mapping encodes without LSE2 and does not inherit a table-stream preset" {
  // CharLS 3.0.0-dev independently encoded these indices with Tmi=7 and no mapping segments.
  let abbreviated = b"\xff\xd8\xff\xf7\x00\x0b\x02\x00\x01\x00\x04\x01\x01\x11\x00\xff\xda\x00\x08\x01\x01\x07\x00\x00\x00\xa7\x80\xff\xd9"
  let definition : MappingTableSpec = { id: 7, entry_bytes: 1, entries: b"\xc9\xd4\xdf\xea" }
  let context = load_tables(encode_tables([definition], preset=Some({ ..Preset::defaults(), maxval: 2 })))
  let external_tables = Some(context)
  let frame : FrameInfo = {
    width: 4, height: 1, bits: 2, components: [{ id: 1, h_sampling: 1, v_sampling: 1 }],
  }
  let scan : MultiScanSpec = {
    component_ids: [1], interleave: 0, point_transform: 0, near: 0, preset: Preset::defaults(),
  }
  let mappings : Array[ScanMappingTables] = [{ definitions: [], selectors: [7] }]
  assert_eq(
    encode_scans(frame, [scan], [0, 3, 1, 2], mapping_tables=mappings, external_tables~),
    abbreviated,
  )
  let (_, preset, pixels) = decode_with_preset(abbreviated, external_tables~)
  assert_eq(preset.maxval, 3)
  assert_eq(pixels, [201, 234, 212, 223])
  assert_true((Ok(decode(abbreviated)) catch { error => Err(error) }) is Err(UnsupportedFeature(_)))
  let short_table = load_tables(encode_tables([{ ..definition, entries: b"abc" }]))
  assert_true(
    (Ok(decode(abbreviated, external_tables=Some(short_table))) catch { error => Err(error) }) is Err(InvalidData(_)),
  )
  assert_true(
    (Ok(encode_scans(frame, [scan], [0, 3, 1, 2], mapping_tables=mappings,
      external_tables=Some(short_table))) catch { error => Err(error) }) is Err(InvalidArgument(_)),
  )
  assert_true(
    (Ok(encode_scans(frame, [{ ..scan, point_transform: 1 }], [0, 3, 1, 2],
      mapping_tables=mappings, external_tables~)) catch { error => Err(error) }) is Err(InvalidArgument(_)),
  )
}

///|
test "C.3 external table survives local replacement and interleaved sessions" {
  let mixed = b"\xff\xd8\xff\xf7\x00\x0e\x02\x00\x01\x00\x04\x02\x09\x11\x00\x2a\x11\x00\xff\xda\x00\x08\x01\x09\x07\x00\x00\x00\xa7\x80\xff\xf8\x00\x11\x02\x07\x03\x01\x02\x03\x04\x05\x06\x07\x08\x09\x0a\x0b\x0c\xff\xda\x00\x08\x01\x2a\x07\x00\x00\x00\xa7\x80\xff\xd9"
  let seed : MappingTableSpec = { id: 7, entry_bytes: 2, entries: b"\x10\xff\x20\x76\x30\x75\x40\xaa" }
  let external = load_tables(encode_tables([seed]))
  let decoder = Decoder::new(Limits::default(), opaque_mapping=true, external_tables=Some(external))
  let peer = Decoder::new(Limits::default(), opaque_mapping=true, external_tables=Some(external))
  let mut offset = 0
  let mut rows = 0
  while true {
    let count = (mixed.length() - offset).min(1)
    let step = decoder.step(mixed, offset, count, count == 0)
    offset += step.consumed
    match step.status {
      RowReady => {
        assert_eq(decoder.index_row(), [0, 3, 1, 2])
        let expected = if rows == 0 {
          b"\x10\xff\x40\xaa\x20\x76\x30\x75"
        } else {
          b"\x01\x02\x03\x0a\x0b\x0c\x04\x05\x06\x07\x08\x09"
        }
        assert_eq(Bytes::from_array(decoder.opaque_row()[:]), expected)
        rows += 1
      }
      NeedInput => ()
      Done => break
      _ => fail("C.3 fixture must decode")
    }
  }
  assert_eq(rows, 2)
  assert_eq(decoder.scan_mapping_entry_bytes(0, 0), 2)
  assert_eq(decoder.scan_mapping_entry_bytes(1, 0), 3)
  assert_eq(peer.step(mixed, 0, mixed.length(), false).status, RowReady)
  assert_eq(peer.current_row_mapping_entry_bytes(), 2)
  peer.cancel()
  assert_eq(peer.step(b"", 0, 0, true).status, Failed(Cancelled))
  assert_eq(external.table(7).unwrap().entries, seed.entries)
  assert_eq(external.table(7).unwrap().entry_bytes, seed.entry_bytes)
  let orphan = b"\xff\xd8\xff\xf8\x00\x07\x03\x07\x02\x01\x02\xff\xd9"
  let invalid = Decoder::new(Limits::default(), opaque_mapping=true, external_tables=Some(external))
  assert_true(invalid.step(orphan, 0, orphan.length(), true).status is Failed(InvalidData(_)))
  assert_eq(external.table(7).unwrap().entries, seed.entries)
}

///|
test "C.3 external and inline table bytes share the active budget" {
  let inline = b"\xff\xd8\xff\xf7\x00\x0b\x02\x00\x01\x00\x04\x01\x01\x11\x00\xff\xf8\x00\x09\x02\x07\x01\xc9\xd4\xdf\xea\xff\xda\x00\x08\x01\x01\x07\x00\x00\x00\xa7\x80\xff\xd9"
  let definition : MappingTableSpec = { id: 7, entry_bytes: 2, entries: b"abcdefgh" }
  let limits : Limits = { ..Limits::default(), max_metadata_bytes: 11 }
  let same = load_tables(encode_tables([definition]))
  // A scalar decoder still accounts for the borrowed wide payload until a local replacement.
  assert_eq(decode(inline, limits~, external_tables=Some(same)).1, [201, 234, 212, 223])
  let other = load_tables(encode_tables([{ ..definition, id: 8 }]))
  assert_true(
    (Ok(decode(inline, limits~, external_tables=Some(other))) catch { error => Err(error) }) is Err(ResourceLimit(_)),
  )
}
