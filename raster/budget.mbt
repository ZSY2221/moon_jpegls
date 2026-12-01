///|
/// Numeric metadata must use finite ASCII decimal notation.
#derive(Debug)
pub(all) suberror BudgetError {
  InvalidDecimal(String)
  InvalidBudget(String)
}

///|
priv struct Decimal {
  coefficient : @bigint.BigInt
  exponent : Int32
}

///|
fn ascii_digit(c : Int32) -> Bool {
  c >= 48 && c <= 57
}

///|
fn parse_decimal(value : String, field : String) -> Decimal raise BudgetError {
  let length = value.length()
  guard length > 0 && length <= 48 else { raise InvalidDecimal(field) }
  let first = value.code_unit_at(0).to_int()
  let mut index = if first == 43 || first == 45 { 1 } else { 0 }
  let mut coefficient = 0N
  let mut digits = 0
  let mut fraction = 0
  let mut decimal_point = false
  while index < length {
    let c = value.code_unit_at(index).to_int()
    if ascii_digit(c) {
      digits += 1
      guard digits <= 32 else { raise InvalidDecimal(field) }
      coefficient = coefficient * 10N + @bigint.BigInt::from_int(c - 48)
      if decimal_point {
        fraction += 1
      }
    } else if c == 46 && !decimal_point {
      decimal_point = true
    } else {
      break
    }
    index += 1
  }
  guard digits > 0 else { raise InvalidDecimal(field) }
  let mut exponent = 0
  if index < length {
    let e = value.code_unit_at(index).to_int()
    guard e == 69 || e == 101 else { raise InvalidDecimal(field) }
    index += 1
    guard index < length else { raise InvalidDecimal(field) }
    let sign = value.code_unit_at(index).to_int()
    if sign == 43 || sign == 45 {
      index += 1
    }
    guard index < length else { raise InvalidDecimal(field) }
    guard index < length else { raise InvalidDecimal(field) }
    while index < length {
      let c = value.code_unit_at(index).to_int()
      guard ascii_digit(c) else { raise InvalidDecimal(field) }
      exponent = exponent * 10 + c - 48
      guard exponent <= 128 else { raise InvalidDecimal(field) }
      index += 1
    }
    if sign == 45 {
      exponent = -exponent
    }
  }
  {
    coefficient: if first == 45 { -coefficient } else { coefficient },
    exponent: exponent - fraction,
  }
}

///|
fn power_of_ten(exponent : Int32) -> @bigint.BigInt {
  let ten = 10N
  ten.pow(@bigint.BigInt::from_int(exponent))
}

///|
fn Decimal::render(self : Decimal) -> String {
  if self.coefficient == 0N {
    return "0"
  }
  let digits = self.coefficient.abs().to_string()
  let point = digits.length() + self.exponent
  let mut end = digits.length()
  while end > point.max(0) && digits.code_unit_at(end - 1) == '0' {
    end -= 1
  }
  let out = StringBuilder()
  if self.coefficient < 0N {
    out.write_char('-')
  }
  if point <= 0 {
    out.write_string("0.")
    for _ in 0..<(-point) {
      out.write_char('0')
    }
    out.write_string(digits[:end].to_owned())
  } else if point >= end {
    out.write_string(digits[:end].to_owned())
    for _ in end..<point {
      out.write_char('0')
    }
  } else {
    out.write_string(digits[:point].to_owned())
    out.write_char('.')
    out.write_string(digits[point:end].to_owned())
  }
  out.to_string()
}

///|
/// Exact physical error budget for unsigned integer samples, Pt=0, no mapping.
/// Each decimal accepts at most 32 significand digits and exponent magnitude 128.
pub struct Budget {
  near : Int32
  maxval : Int32
  priv scale : Decimal
  priv offset : Decimal
}

///|
/// Choose the largest legal NEAR with abs(scale) * NEAR <= epsilon.
pub fn Budget::new(
  maxval : Int32,
  scale : String,
  offset : String,
  epsilon : String,
) -> Budget raise BudgetError {
  guard maxval >= 1 && maxval <= 65535 else {
    raise InvalidBudget("MAXVAL must be in 1..65535")
  }
  let scale = parse_decimal(scale, "scale")
  let offset = parse_decimal(offset, "offset")
  let epsilon = parse_decimal(epsilon, "epsilon")
  guard scale.coefficient != 0N else { raise InvalidBudget("scale must be nonzero") }
  guard epsilon.coefficient >= 0N else { raise InvalidBudget("epsilon must be nonnegative") }
  let shift = epsilon.exponent - scale.exponent
  let mut numerator = epsilon.coefficient
  let mut denominator = scale.coefficient.abs()
  if shift >= 0 {
    numerator = numerator * power_of_ten(shift)
  } else {
    denominator = denominator * power_of_ten(-shift)
  }
  let legal = (maxval / 2).min(255)
  let quotient = numerator / denominator
  let near = if quotient >= @bigint.BigInt::from_int(legal) { legal } else { quotient.to_int() }
  { near, maxval, scale, offset }
}

///|
/// Render the exact physical magnitude of an observed sample error.
pub fn Budget::physical_error(self : Budget, sample_error : Int32) -> String raise BudgetError {
  guard sample_error >= 0 && sample_error <= self.maxval else {
    raise InvalidBudget("sample error must be in 0..MAXVAL")
  }
  let value : Decimal = {
    coefficient: self.scale.coefficient.abs() * @bigint.BigInt::from_int(sample_error),
    exponent: self.scale.exponent,
  }
  value.render()
}

///|
/// Render the exact linear physical value of a stored sample.
pub fn Budget::physical_value(self : Budget, sample : Int32) -> String raise BudgetError {
  guard sample >= 0 && sample <= self.maxval else {
    raise InvalidBudget("sample must be in 0..MAXVAL")
  }
  let exponent = self.scale.exponent.min(self.offset.exponent)
  let scaled = self.scale.coefficient * @bigint.BigInt::from_int(sample) *
    power_of_ten(self.scale.exponent - exponent)
  let offset = self.offset.coefficient * power_of_ten(self.offset.exponent - exponent)
  let value : Decimal = { coefficient: scaled + offset, exponent }
  value.render()
}
