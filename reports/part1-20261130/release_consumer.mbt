fn main {
  try {
    let limits : @jls.Limits = { ..@jls.Limits::default(), max_width: 65536 }
    let frame : @jls.Frame = { width: 65536, height: 1, bits: 8, near: 0 }
    let samples = FixedArray::make(65536, 0)
    let coded = @jls.encode(frame, samples, limits~, defer_height=true)
    let (geometry, output) = @jls.decode(coded, limits~)
    assert_eq(geometry, frame)
    assert_eq(output, samples)
    let structure = @jls.inspect(coded, limits~)
    assert_true(structure.markers.any(m => m.code == 0xF8 && m.detail == 4))
    assert_true(structure.markers.any(m => m.code == 0xDC && m.detail == 1))
    assert_eq(coded[15:27].to_owned(), b"\xff\xf8\x00\x0a\x04\x03\x00\x00\x00\x01\x00\x00")
    println("extended_width=\{geometry.width} deferred_height=\{geometry.height} samples=\{output.length()} coded_bytes=\{coded.length()}")
  } catch {
    error => abort("consumer verification failed: \{error}")
  }
}
