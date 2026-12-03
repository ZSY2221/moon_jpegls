///|
test "Golomb unary prefix resumes at exact escape and across a stuffed byte" {
  let bits = BitReader::new()
  let reader = GolombReader::new()
  reader.start(3, 13, 4)
  assert_eq(bits.byte(0), 0)
  assert_eq(reader.read(bits), -1)
  assert_eq(reader.zeros, 8)
  assert_eq(bits.left, 0)
  assert_eq(bits.byte(0xB1), 0)
  assert_eq(reader.read(bits), 7)
  assert_eq(bits.left, 3)

  reader.start(2, 13, 4)
  assert_eq(bits.byte(0xFF), 0)
  assert_eq(bits.byte(4), 0)
  assert_eq(bits.left, 7)
  assert_eq(reader.read(bits), 16)
  assert_eq(bits.left, 0)
}

///|
test "Golomb prefix ignores consumed bits and resumes a partial suffix" {
  let bits = BitReader::new()
  let reader = GolombReader::new()
  reader.start(4, 17, 5)
  assert_eq(bits.byte(0x8D), 0)
  assert_eq(bits.take(7), 0x46)
  assert_eq(reader.read(bits), -1)
  assert_eq(reader.left, 4)
  assert_eq(bits.left, 0)
  assert_eq(bits.byte(0xAB), 0)
  assert_eq(reader.read(bits), 10)
  assert_eq(bits.left, 4)
}

///|
test "Golomb limit rejection retains the unread tail" {
  let bits = BitReader::new()
  let reader = GolombReader::new()
  reader.start(2, 9, 4)
  assert_eq(bits.byte(7), 0)
  assert_eq(reader.read(bits), -2)
  assert_eq(reader.zeros, 5)
  assert_eq(bits.left, 3)
  assert_eq(bits.take(3), 7)
}

///|
test "Golomb prefix accepts a full 32-bit reservoir" {
  let bits : BitReader = { word: 0x0001_ABCD, left: 32, stuffed: false }
  let reader = GolombReader::new()
  reader.start(3, 34, 6)
  assert_eq(reader.read(bits), 125)
  assert_eq(bits.left, 13)
}
