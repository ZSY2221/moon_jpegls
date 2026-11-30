///|
pub struct TableLoadPort {
  codec : @jls.TableLoader
  input : FixedArray[Byte]
  mut status : @jls.Status
  mut consumed : Int32
}

///|
#export_name("table_loader_new")
pub fn table_loader_new(
  capacity : Int32, max_width : Int32, max_height : Int32,
  max_pixels : Int32, max_metadata : Int32,
) -> TableLoadPort {
  table_loader_new_with_base(
    @jls.TableContext::empty(), capacity, max_width, max_height, max_pixels, max_metadata,
  )
}

///|
#export_name("table_loader_new_with_base")
pub fn table_loader_new_with_base(
  base : @jls.TableContext,
  capacity : Int32, max_width : Int32, max_height : Int32,
  max_pixels : Int32, max_metadata : Int32,
) -> TableLoadPort {
  {
    codec: @jls.TableLoader::new(base~, limits=limits(max_width, max_height, max_pixels, max_metadata)),
    input: FixedArray::make(capacity, b'\x00'),
    status: NeedInput,
    consumed: 0,
  }
}

///|
#export_name("table_loader_set")
pub fn table_loader_set(port : TableLoadPort, index : Int32, byte : Int32) -> Unit {
  port.input[index] = byte.to_byte()
}

///|
#export_name("table_loader_step")
pub fn table_loader_step(port : TableLoadPort, count : Int32, eof : Int32) -> Int32 {
  let bytes = Bytes::from_array(port.input[:count])
  let report = port.codec.step(bytes, 0, count, eof != 0)
  port.status = report.status
  port.consumed = report.consumed
  status_code(report.status)
}

///|
#export_name("table_loader_message")
pub fn table_loader_message(port : TableLoadPort) -> String {
  status_message(port.status)
}

///|
#export_name("table_loader_consumed")
pub fn table_loader_consumed(port : TableLoadPort) -> Int32 {
  port.consumed
}

///|
#export_name("table_loader_cancel")
pub fn table_loader_cancel(port : TableLoadPort) -> Unit {
  port.codec.cancel()
}

///|
#export_name("table_loader_context")
pub fn table_loader_context(port : TableLoadPort) -> @jls.TableContext {
  port.codec.context().unwrap()
}

///|
#export_name("table_context_info")
pub fn table_context_info(context : @jls.TableContext, id : Int32, field : Int32) -> Int32 {
  match context.table_info(id) {
    Some(info) => if field == 0 { info.entry_bytes } else { info.entry_count }
    None => 0
  }
}

///|
#export_name("table_context_retained_bytes")
pub fn table_context_retained_bytes(context : @jls.TableContext) -> Int32 {
  context.retained_table_bytes()
}

///|
#export_name("table_context_preset")
pub fn table_context_preset(context : @jls.TableContext, field : Int32) -> Int32 {
  match context.raw_preset() {
    Some(preset) => get_preset_field(preset, 0, field)
    None => -1
  }
}

///|
#export_name("table_context_byte")
pub fn table_context_byte(context : @jls.TableContext, id : Int32, offset : Int32) -> Int32 {
  context.table_byte(id, offset).map(value => value.to_int()).unwrap_or(-1)
}
