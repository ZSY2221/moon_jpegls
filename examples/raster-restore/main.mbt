///|
suberror RestoreError {
  InvalidInput(String)
}

///|
fn number(value : String) -> Int32 raise {
  @string.parse_int(value[:])
}

///|
/// The host verifies the sidecar's digests. This executable validates and
/// reconstructs the same private staged .jls via the installed raster package.
async fn restore(
  input : String,
  output : String,
  spec : @raster.RasterSpec,
  scale : String,
  offset : String,
  epsilon : String,
) -> Unit {
  let budget = @raster.Budget::new(spec.maxval, scale, offset, epsilon)
  guard spec.near == budget.near else {
    raise InvalidInput("sidecar NEAR disagrees with physical error budget")
  }
  let file = @fs.open(input[:], mode=ReadOnly)
  defer file.close()
  let size = file.size()
  guard size > 0L && size <= 4_194_304L else {
    raise InvalidInput("JPEG-LS input must contain 1..4194304 bytes")
  }
  let encoded = file.read_exactly(size.to_int())
  let extra = FixedArray::make(1, b'\x00')
  guard file.read_into(extra.mut_view()) == 0 else {
    raise InvalidInput("JPEG-LS grew during file read")
  }
  let reconstructed = @raster.recover_u16le(encoded, spec)
  @fs.write_binary(output[:], reconstructed[:], create_mode=CreateNew)
  let bound = budget.physical_error(budget.near)
  @stdio.stdout.text.write("\{bound}\n"[:])
}

///|
async fn dispatch(args : ArrayView[String]) -> Unit {
  match args {
    ["budget", maxval, scale, offset, epsilon] => {
      let budget = @raster.Budget::new(number(maxval), scale, offset, epsilon)
      let bound = budget.physical_error(budget.near)
      @stdio.stdout.text.write("\{budget.near}\n\{bound}\n"[:])
    }
    ["restore", input, output, width, height, bits, maxval, near, scale, offset, epsilon] =>
      restore(input, output, {
        width: number(width),
        height: number(height),
        bits: number(bits),
        maxval: number(maxval),
        near: number(near),
      }, scale, offset, epsilon)
    _ => raise InvalidInput("use budget MAXVAL SCALE OFFSET EPSILON or restore INPUT OUTPUT WIDTH HEIGHT BITS MAXVAL NEAR SCALE OFFSET EPSILON")
  }
}

///|
async fn main {
  let args = @env.args()
  dispatch(args[1:]) catch {
    error => {
      let message = match error {
        InvalidInput(message) | @raster.InvalidBudget(message) => message
        @raster.InvalidDecimal(field) => "invalid decimal: \{field}"
        @jls.InvalidData(message) | @jls.InvalidArgument(message) |
        @jls.ResourceLimit(message) | @jls.UnsupportedFeature(message) =>
          "\{error.to_string()}: \{message}"
        _ => error.to_string()
      }
      @stdio.stderr.text.write("\{message}\n"[:])
      @env.exit(1)
    }
  }
}
