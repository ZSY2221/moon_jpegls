fn check_c3_image() -> Unit raise {
  let tables = @jls.load_tables(b"\xff\xd8\xff\xf8\x00\x09\x02\x07\x01\xc9\xd4\xdf\xea\xff\xd9")
  let frame : @jls.FrameInfo = {
    width: 4, height: 1, bits: 2,
    components: [{ id: 1, h_sampling: 1, v_sampling: 1 }],
  }
  let scans : Array[@jls.MultiScanSpec] = [{
    component_ids: [1], interleave: 0, point_transform: 0, near: 0,
    preset: @jls.Preset::defaults(),
  }]
  let mappings : Array[@jls.ScanMappingTables] = [{ selectors: [7], definitions: [] }]
  let external_tables = Some(tables)
  let coded = @jls.encode_scans(frame, scans, [0, 3, 1, 2], mapping_tables=mappings, external_tables~)
  // CharLS 3.0.0-dev emits the same image using its explicit external selector API.
  assert_eq(coded, b"\xff\xd8\xff\xf7\x00\x0b\x02\x00\x01\x00\x04\x01\x01\x11\x00\xff\xda\x00\x08\x01\x01\x07\x00\x00\x00\xa7\x80\xff\xd9")
  let (_, pixels) = @jls.decode(coded, external_tables~)
  assert_eq(pixels, [201, 234, 212, 223])
  println("abbreviated_image bytes=\{coded.length()} samples=\{pixels.length()}")
}

fn main {
  try check_c3_image() catch {
    error => abort("consumer verification failed: \{error}")
  }
}
