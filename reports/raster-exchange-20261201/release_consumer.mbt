///|
fn main {
  let plan = @raster.Budget::new(65535, "0.5", "-10000", "1.4999999999999999999") catch {
    _ => abort("installed package rejected a valid raster budget or sample vector")
  }
  let frame : @jls.Frame = { width: 2, height: 2, bits: 16, near: 0 }
  let wire = @jls.encode(frame, [0, 127, 32768, 65535]) catch {
    _ => abort("installed package rejected a valid raster budget or sample vector")
  }
  let result = @raster.recover_u16le(wire, { width: 2, height: 2, bits: 16, maxval: 65535, near: 0 }) catch {
    _ => abort("installed package rejected a valid raster budget or sample vector")
  }
  let error_bound = plan.physical_error(plan.near) catch { _ => abort("installed package rejected a valid raster budget or sample vector") }
  guard plan.near == 2 && error_bound == "1" && result == b"\x00\x00\x7f\x00\x00\x80\xff\xff" else {
    abort("Published budget or restored bytes disagreed")
  }
  println("near=\{plan.near} physical_bound=\{error_bound} restored_bytes=\{result.length()}")
}
