fn main {
  try {
    let frame : @jls.Frame = { width: 12, height: 2, bits: 8, near: 0 }
    let samples = FixedArray::make(24, 0)
    let coded = @jls.encode(frame, samples, restart_interval=1L)
    // CharLS independently reconstructed this FF00/RST0 witness.
    let wire = b"\xff\xd8\xff\xf7\x00\x0b\x08\x00\x02\x00\x0c\x01\x01\x11\x00\xff\xdd\x00\x04\x00\x01\xff\xda\x00\x08\x01\x01\x00\x00\x00\x00\xff\x00\xff\xd0\xff\x00\xff\xd9"
    assert_eq(coded, wire)
    let decoder = @jls.Decoder::new(@jls.Limits::default())
    let mut offset = 0
    let mut rows = 0
    while true {
      let size = (coded.length() - offset).min(1)
      let step = decoder.step(coded, offset, size, size == 0)
      offset += step.consumed
      match step.status {
        RowReady => {
          assert_eq(decoder.current_row(), rows)
          assert_eq(decoder.row(), FixedArray::make(frame.width, 0))
          rows += 1
        }
        NeedInput => ()
        Done => break
        _ => abort("restart fixture should decode")
      }
    }
    assert_eq(rows, 2)
    assert_eq(decoder.scan_restart_interval(0), Some(1L))
    assert_eq(decoder.scan_restart_count(0), 1)
    println("restart bytes=\{coded.length()} rows=\{rows} markers=\{decoder.scan_restart_count(0)}")
  } catch {
    error => abort("consumer verification failed: \{error}")
  }
}
