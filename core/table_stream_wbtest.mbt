///|
test "C.4 table stream preserves Annex H mapping entries without a frame" {
  // LSE2 from T.87 H.4.5, within the frameless envelope of T.81 B.5.
  let wire = b"\xff\xd8\xff\xf8\x00\x11\x02\x05\x03\xff\xff\xff\xff\x00\x00\x00\xff\x00\x00\x00\xff\xff\xd9"
  let bytes = b"\xff\xff\xff\xff\x00\x00\x00\xff\x00\x00\x00\xff"
  let decoded = load_tables(wire)
  assert_eq(decoded.table_ids(), [5])
  assert_eq(decoded.retained_table_bytes(), 12)
  assert_eq(decoded.table_info(5).unwrap().entry_count, 4)
  assert_eq(decoded.table(5).unwrap().entries, bytes)
  assert_true(decoded.raw_preset() is None)
  assert_true(decoded.table_byte(5, 12) is None)
  assert_true(decoded.table_byte(0, 0) is None)
  assert_eq(encode_tables([{ id: 5, entry_bytes: 3, entries: bytes }]), wire)
  assert_true((Ok(decode(wire)) catch { e => Err(e) }) is Err(InvalidData(_)))
}

///|
test "C.4 whole-entry continuation and unresolved preset survive chunking" {
  let entries = Bytes::makei(65538, i => ((11 * (i / 3) + 37 * (i % 3) + 201) & 255).to_byte())
  let wire = encode_tables([{ id: 5, entry_bytes: 3, entries }], preset=Some(Preset::defaults()))
  assert_eq(wire[19], b'\xff')
  assert_eq(wire[20], b'\xfe')
  assert_eq(wire[65555], b'\x00')
  assert_eq(wire[65556], b'\x0e')
  for chunk in [1, 7, 4096] {
    let loader = TableLoader::new()
    for start = 0; start < wire.length(); start = start + chunk {
      let len = chunk.min(wire.length() - start)
      let report = loader.step(wire, start, len, false)
      assert_eq(report.status, NeedInput)
      assert_eq(report.consumed, len)
      assert_true(loader.context() is None)
    }
    assert_eq(loader.step(b"", 0, 0, true).status, Done)
    let ctx = loader.context().unwrap()
    assert_eq(ctx.raw_preset(), Some(Preset::defaults()))
    assert_eq(ctx.retained_table_bytes(), entries.length())
    assert_eq(ctx.table_info(5).unwrap().entry_count, 21846)
    assert_eq(ctx.table(5).unwrap().entries, entries)
  }
}

///|
test "C.4 loads replace IDs atomically and preserve independent bases" {
  let left = { id: 7, entry_bytes: 1, entries: b"abcd" }
  let other = { id: 255, entry_bytes: 1, entries: b"AB" }
  let base = load_tables(encode_tables([left, other], preset=Some(Preset::defaults())))
  let changes = encode_tables([{ id: 7, entry_bytes: 2, entries: b"012345" }])
  let first = TableLoader::new(base~)
  let second = TableLoader::new(base~)
  assert_eq(first.step(changes, 0, changes.length(), false).status, NeedInput)
  assert_eq(second.step(b"\xff\xd8\xff\xd9", 0, 4, true).status, Done)
  assert_true(first.context() is None)
  let inherited = second.context().unwrap()
  assert_eq(inherited.table(7).unwrap().entries, b"abcd")
  assert_true(inherited.raw_preset() is None)
  assert_eq(first.step(b"", 0, 0, true).status, Done)
  let replaced = first.context().unwrap()
  assert_eq(replaced.table(7).unwrap().entries, b"012345")
  assert_eq(replaced.table(7).unwrap().entry_bytes, 2)
  assert_eq(replaced.table(255).unwrap().entries, b"AB")
  assert_eq(replaced.retained_table_bytes(), 8)
  assert_eq(base.table(7).unwrap().entry_bytes, 1)
  assert_eq(base.retained_table_bytes(), 6)
  assert_eq(encode_tables([]), b"\xff\xd8\xff\xd9")
}

///|
test "C.4 failure keeps a base snapshot and drops provisional replacements" {
  let base = load_tables(encode_tables([{ id: 7, entry_bytes: 1, entries: b"abcd" }]))
  let update = encode_tables([{ id: 7, entry_bytes: 2, entries: b"012345" }])
  let tailed = TableLoader::new(base~)
  assert_eq(tailed.step(update, 0, update.length(), false).status, NeedInput)
  assert_true(tailed.step(b"\x00", 0, 1, false).status is Failed(InvalidData(_)))
  assert_true(tailed.context() is None)
  assert_true(tailed.step(update, 0, update.length(), true).status is Failed(InvalidData(_)))
  let cancelled = TableLoader::new(base~)
  assert_eq(cancelled.step(update, 0, update.length() - 1, false).status, NeedInput)
  cancelled.cancel()
  assert_eq(cancelled.step(b"", 0, 0, true).status, Failed(Cancelled))
  assert_true(cancelled.context() is None)
  assert_true(
    (Ok(load_tables(update[:update.length()-1].to_owned(), base~)) catch { e => Err(e) }) is Err(Truncated),
  )
  assert_eq(base.table(7).unwrap().entries, b"abcd")
}

///|
test "C.4 charges wire bytes and installed payload independently" {
  let limits : Limits = { ..Limits::default(), max_metadata_bytes: 11 }
  let table : MappingTableSpec = { id: 7, entry_bytes: 1, entries: b"abcd" }
  let wire = encode_tables([table], limits~)
  assert_eq(wire.length(), 15)
  assert_eq(load_tables(wire, limits~).retained_table_bytes(), 4)
  let too_small : Limits = { ..limits, max_metadata_bytes: 10 }
  assert_true((Ok(encode_tables([table], limits=too_small)) catch { e => Err(e) }) is Err(ResourceLimit(_)))
  assert_true((Ok(load_tables(wire, limits=too_small)) catch { e => Err(e) }) is Err(ResourceLimit(_)))

  let base = load_tables(encode_tables([{ ..table, entries: b"012345678" }]))
  let add = encode_tables([{ ..table, id: 8 }])
  assert_true((Ok(load_tables(add, base~, limits~)) catch { e => Err(e) }) is Err(ResourceLimit(_)))
  assert_eq(load_tables(wire, base~, limits~).retained_table_bytes(), 4)
  let repeated = encode_tables([table, table])
  assert_true((Ok(load_tables(repeated, limits~)) catch { e => Err(e) }) is Err(ResourceLimit(_)))
}
