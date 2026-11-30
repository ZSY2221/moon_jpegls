///|
test "embedded mapping yields exact samples before EOI is available" {
  // CharLS 3.0.0-dev independently decoded the indices [0, 3, 1, 2]
  // and extracted the single-byte mapping table with selector 7.
  let input = b"\xff\xd8\xff\xf7\x00\x0b\x02\x00\x01\x00\x04\x01\x01\x11\x00\xff\xf8\x00\x09\x02\x07\x01\xc9\xd4\xdf\xea\xff\xda\x00\x08\x01\x01\x07\x00\x00\x00\xa7\x80\xff\xd9"
  let decoder = Decoder::new(Limits::default())
  let mut offset = 0
  let mut rows = 0
  let prefix = input.length() - 2
  while offset < prefix {
    let step = decoder.step(input, offset, 1, false)
    offset += step.consumed
    match step.status {
      NeedInput =>
        assert_eq(decoder.step(input, offset, 0, false).status, NeedInput)
      RowReady => {
        assert_eq(decoder.row(), [201, 234, 212, 223])
        assert_eq(decoder.scan_mapping_selector(0, 0), 7)
        assert_eq(decoder.current_row_mapping_selector(), 7)
        rows += 1
      }
      _ => fail("unexpected early decode status")
    }
  }
  if rows == 0 {
    assert_eq(decoder.step(input, offset, 0, false).status, RowReady)
    assert_eq(decoder.row(), [201, 234, 212, 223])
    rows += 1
  }
  assert_eq(rows, 1)
  assert_eq(decoder.step(input, offset, 0, false).status, NeedInput)
  assert_eq(decoder.step(input, offset, 2, true).status, Done)
}


///|
test "Wt1 encodes the Annex H indices and accepts repeat table values" {
  let frame : FrameInfo = {
    width: 3,
    height: 4,
    bits: 2,
    components: [{ id: 1, h_sampling: 1, v_sampling: 1 }],
  }
  let scan : MultiScanSpec = {
    component_ids: [1], interleave: 0, point_transform: 0, near: 0,
    preset: Preset::defaults(),
  }
  let sample : FixedArray[Int32] = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3]
  let maps : Array[ScanMappings] = [
    { definitions: [{ id: 5, entries: b"\xff\x59\x59\x00" }], selectors: [5] },
  ]
  let expected = b"\xff\xd8\xff\xf7\x00\x0b\x02\x00\x04\x00\x03\x01\x01\x11\x00\xff\xf8\x00\x09\x02\x05\x01\xff\x59\x59\x00\xff\xda\x00\x08\x01\x01\x05\x00\x00\x00\xdb\x95\xf0\xff\xd9"
  assert_eq(encode_scans(frame, [scan], sample, mappings=maps), expected)
  assert_eq(decode(expected).1, [255, 255, 89, 89, 89, 89, 89, 89, 0, 0, 0, 0])
  let limits : Limits = { ..Limits::default(), max_metadata_bytes: 10 }
  assert_true(
    (Ok(Encoder::new_scans(frame, [scan], limits, mappings=maps)) catch { error => Err(error) })
    is Err(ResourceLimit(_)),
  )
  let wrong : Array[ScanMappings] = [{ definitions: [], selectors: [5] }]
  assert_true(
    (Ok(Encoder::new_scans(frame, [scan], Limits::default(), mappings=wrong)) catch { error => Err(error) })
    is Err(InvalidArgument(_)),
  )
  let e = Encoder::new_scans(frame, [scan], Limits::default(), mappings=maps)
  assert_eq(e.step(sample, 0, sample.length(), [], true).status, NeedOutput)
  let out = FixedArray::make(1, b'\x00')
  let result : Array[Byte] = []
  let mut pos = 0
  while true {
    let step = e.step(sample, pos, sample.length() - pos, out, true)
    pos += step.consumed
    if result.length() < 35 {
      assert_eq(pos, 0)
    }
    if step.produced > 0 {
      result.push(out[0])
    }
    match step.status {
      Done => break
      NeedOutput | RowReady => ()
      _ => fail("mapped encoder must finish with 1 byte output blocks")
    }
  }
  assert_eq(Bytes::from_array(result[:]), expected)
}


///|
test "Annex H keeps opaque values and reconstructed indices distinct" {
  // T.87 H.4.5, Figures H.12 and H.13.
  let official = b"\xff\xd8\xff\xf7\x00\x0b\x02\x00\x04\x00\x03\x01\x01\x11\x00\xff\xf8\x00\x11\x02\x05\x03\xff\xff\xff\xff\x00\x00\x00\xff\x00\x00\x00\xff\xff\xda\x00\x08\x01\x01\x05\x00\x00\x00\xdb\x95\xf0\xff\xd9"
  let frame : FrameInfo = {
    width: 3, height: 4, bits: 2,
    components: [{ id: 1, h_sampling: 1, v_sampling: 1 }],
  }
  let scan : MultiScanSpec = {
    component_ids: [1], interleave: 0, point_transform: 0, near: 0,
    preset: Preset::defaults(),
  }
  let entries = b"\xff\xff\xff\xff\x00\x00\x00\xff\x00\x00\x00\xff"
  let mapping_tables : Array[ScanMappingTables] = [{
    definitions: [{ id: 5, entry_bytes: 3, entries }],
    selectors: [5],
  }]
  let indices : FixedArray[Int32] = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3]
  assert_eq(encode_scans(frame, [scan], indices, mapping_tables~), official)
  assert_true((Ok(decode(official)) catch { e => Err(e) }) is Err(UnsupportedFeature(_)))

  let decoder = Decoder::new(Limits::default(), opaque_mapping=true)
  let mut position = 0
  let mut row = 0
  while true {
    let len = (official.length() - position).min(1)
    let step = decoder.step(official, position, len, len == 0)
    position += step.consumed
    match step.status {
      RowReady => {
        assert_true(decoder.row().is_empty())
        assert_eq(decoder.current_row_width(), 3)
        assert_eq(decoder.current_row_mapping_entry_bytes(), 3)
        let bytes = decoder.opaque_row()
        let coded = decoder.index_row()
        assert_eq(bytes.length(), 9)
        for x in 0..<3 {
          let index = indices[row * 3 + x]
          assert_eq(coded[x], index)
          for i in 0..<3 {
            assert_eq(bytes[x * 3 + i], entries[index * 3 + i])
          }
        }
        row += 1
      }
      Done => break
      NeedInput => ()
      _ => fail("Annex H stream must finish")
    }
  }
  assert_eq(row, 4)
  assert_eq(position, official.length())
}
