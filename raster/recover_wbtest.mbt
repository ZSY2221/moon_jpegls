///|
test "restore canonical uint16 little-endian output and strict termination" {
  let frame : @jls.Frame = { width: 2, height: 2, bits: 16, near: 0 }
  let spec : RasterSpec = {
    width: 2, height: 2, bits: 16, maxval: 65535, near: 0,
  }
  let encoded = @jls.encode(frame, [0, 127, 32768, 65535])
  assert_eq(
    recover_u16le(encoded, spec),
    b"\x00\x00\x7f\x00\x00\x80\xff\xff",
  )
  for invalid in [encoded[:encoded.length() - 1].to_owned(), encoded + b"\x00"] {
    assert_true((Ok(recover_u16le(invalid, spec)) catch { error => Err(error) }) is Err(_))
  }
  assert_true(
    (Ok(recover_u16le(encoded, { ..spec, width: 1, height: 4 })) catch {
      error => Err(error)
    }) is Err(@jls.InvalidData(_)),
  )
  assert_true(
    (Ok(recover_u16le(encoded, { ..spec, maxval: 65534 })) catch {
      error => Err(error)
    }) is Err(@jls.InvalidData(_)),
  )
}
