///|
test "decimal budget never rounds an epsilon upward" {
  let lower = Budget::new(65535, "0.5", "-10000", "1.4999999999999999999999999999999")
  let exact = Budget::new(65535, "0.5", "-10000", "1.5")
  assert_eq(lower.near, 2)
  assert_eq(exact.near, 3)
  assert_eq(exact.physical_error(exact.near), "1.5")
  assert_eq(exact.physical_value(20000), "0")
  assert_eq(exact.physical_value(20001), "0.5")
  assert_eq(exact.physical_value(19999), "-0.5")
}

///|
test "signed scale and MAXVAL apply independently" {
  let bounded = Budget::new(3, "-0.25", "1.5", "100")
  assert_eq(bounded.near, 1)
  assert_eq(bounded.physical_error(bounded.near), "0.25")
  assert_eq(bounded.physical_value(3), "0.75")
  assert_eq(Budget::new(65535, "0.1", "0", "1e8").near, 255)
  assert_eq(Budget::new(65535, "0.1", "0", "0").near, 0)
  assert_eq(Budget::new(65535, "1e-128", "0", "2.5e-128").near, 2)
}

///|
test "raster units reject unsupported numeric values" {
  for invalid in ["", "NaN", "Infinity", "0.1.2", "1e", "1e+", " 1", "1e129"] {
    assert_true(
      (Ok(Budget::new(255, invalid, "0", "1")) catch { error => Err(error) }) is Err(InvalidDecimal(_)),
    )
  }
  assert_true(
    (Ok(Budget::new(255, "0", "0", "1")) catch { error => Err(error) }) is Err(InvalidBudget(_)),
  )
  assert_true(
    (Ok(Budget::new(255, "1", "0", "-1")) catch { error => Err(error) }) is Err(InvalidBudget(_)),
  )
}
