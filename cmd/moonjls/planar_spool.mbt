///|
priv struct PlanarSpoolOptions {
  directory : String?
  input_limit : Int64
  staging_limit : Int64
  input_timeout : Int32
}

///|
priv struct PlanarSpoolStats {
  bytes : Int64
  read_calls : Int64
  high_water : Int32
  payload_peak : Int32
  elapsed_ms : Int64
}

///|
fn parse_spool_bytes(value : String) -> Int64 raise {
  let limit = @string.parse_int64(value[:])
  guard limit > 0L else { raise Usage("spool byte budgets must be positive") }
  limit
}

///|
async fn make_planar_spool_directory(parent : String?) -> String {
  match parent {
    None => @fs.tmpdir(prefix="moonjls-planar"[:])
    Some(parent) => {
      let name = StringBuilder()
      name.write_string("moonjls-planar-")
      guard @env.rand(16) is Some(entropy) else {
        raise Input("could not generate a private spool directory name")
      }
      for byte in entropy {
        name.write_string(byte.to_hex())
      }
      let path = "\{parent}/\{name.to_string()}"
      @fs.mkdir(path[:], permission=0o700, allow_existing=false)
      path
    }
  }
}

///|
async fn spool_input_read(
  input : &@io.BinaryReader,
  buffer : FixedArray[Byte],
  count : Int32,
  timeout : Int32,
) -> Int32 {
  @async.with_timeout(
    timeout,
    () => input.read_into(buffer.mut_view(end=count)),
    error=Input("planar spool input timed out waiting for bytes or EOF"),
  )
}

///|
async fn write_planar_spool(
  input : &@io.BinaryReader,
  destination : @fs.File,
  expected : Int64,
  wide : Bool,
  chunk : Int32,
  timeout : Int32,
  started : Int64,
) -> PlanarSpoolStats {
  let buffer = FixedArray::make(chunk, b'\x00')
  let mut bytes = 0L
  let mut read_calls = 0L
  let mut high_water = 0
  while bytes < expected {
    let requested = (expected - bytes).min(chunk.to_int64()).to_int()
    let count = spool_input_read(input, buffer, requested, timeout)
    read_calls += 1L
    if count == 0 {
      guard !wide || bytes % 2L == 0L else {
        raise Input("incomplete 16-bit sample")
      }
      raise Input("truncated raw planes")
    }
    // expected was checked against both quotas before acquiring the spool.
    // Requesting only the remaining bytes bounds every write before it starts.
    destination.write(Bytes::from_array(buffer[:count])[:])
    bytes += count.to_int64()
    high_water = high_water.max(count)
  }
  guard spool_input_read(input, buffer, 1, timeout) == 0 else {
    raise Input("extra bytes after raw planes")
  }
  {
    bytes,
    read_calls: read_calls + 1L,
    high_water,
    payload_peak: chunk + high_water,
    elapsed_ms: (@async.now() - started).max(0L),
  }
}

///|
async fn[T] with_planar_spool(
  input : String,
  frame : @jls.FrameInfo,
  settings : PlanarSpoolOptions,
  chunk : Int32,
  action : async (@fs.File, PlanarSpoolStats) -> T,
) -> T {
  let wide = frame.bits > 8
  let sample_bytes = if wide { 2L } else { 1L }
  let samples = frame.total_samples()
  guard samples > 0L && samples <= 9_223_372_036_854_775_807L / sample_bytes else {
    raise @jls.ResourceLimit("planar spool size exceeds Int64")
  }
  let expected = samples * sample_bytes
  guard expected <= settings.input_limit else {
    raise @jls.ResourceLimit("planar spool input byte budget")
  }
  guard expected <= settings.staging_limit else {
    raise @jls.ResourceLimit("planar spool staging byte budget")
  }
  if input != "-" {
    guard @fs.kind(input[:]) is Pipe else {
      raise Usage("planar spool input must be stdin or a named FIFO")
    }
  }
  let started = @async.now()
  let directory_path = @async.protect_from_cancel(() => {
    make_planar_spool_directory(settings.directory)
  })
  defer @fs.remove(directory_path[:], allow_missing=true)
  let directory = @fs.opendir(directory_path[:])
  defer directory.close()
  let leaf = "input.raw"
  let destination = @async.protect_from_cancel(() => {
    directory.open(leaf[:], mode=WriteOnly, create_mode=CreateNew, permission=0o600)
  })
  defer @async.protect_from_cancel(() => directory.remove(leaf[:], allow_missing=true))
  let stats = {
    defer destination.close()
    if input == "-" {
      write_planar_spool(@stdio.stdin, destination, expected, wide, chunk, settings.input_timeout, started)
    } else {
      let reader = @async.with_timeout(
        settings.input_timeout,
        () => @fs.open(input[:], mode=ReadOnly),
        error=Input("planar spool input timed out waiting for a FIFO producer"),
      )
      defer reader.close()
      guard reader.kind() is Pipe else {
        raise Input("planar spool input changed before open")
      }
      write_planar_spool(reader, destination, expected, wide, chunk, settings.input_timeout, started)
    }
  }
  let staged = directory.open(leaf[:], mode=ReadOnly)
  defer staged.close()
  action(staged, stats)
}
