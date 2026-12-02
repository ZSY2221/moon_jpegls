///|
async fn read_raster_plan_request(path : String) -> Json {
  guard path != "-" && @fs.kind(path[:]) is Regular else {
    raise Usage("raster exchange request must be a regular file")
  }
  let file = @fs.open(path[:], mode=ReadOnly)
  defer file.close()
  guard file.kind() is Regular else {
    raise Usage("raster exchange request must be a regular file")
  }
  guard file.size() <= 16384L else {
    raise Usage("raster exchange request exceeds 16 KiB")
  }
  read_bounded_config(file, 16384, "raster exchange request exceeds 16 KiB")
}

///|
fn raster_plan_budget(
  id : Int32,
  record : Json,
) -> @raster.RasterScanBudget raise {
  let fields = config_object(
    record,
    ["name", "path", "format", "calibration"],
    "v2 component",
  )
  let name : String = config_required(fields, "name")
  guard !name.is_empty() &&
    name.iter().count() <= 80 &&
    name.trim().to_owned() == name &&
    name.iter().all(char => char.is_printable()) else {
    raise Usage("invalid name for component \{id}")
  }
  let path : String = config_required(fields, "path")
  guard !path.is_empty() && !path.contains("\u0000") else {
    raise Usage("invalid path for component \{id}")
  }
  let format : String = config_required(fields, "format")
  guard format == "pgm" || format == "raw-u16le" || format == "raw-u16be" else {
    raise Usage("invalid format for component \{id}")
  }
  let calibration_json : Json = config_required(fields, "calibration")
  guard calibration_json is Object(calibration) else {
    raise Usage("calibration for component \{id} must be an object")
  }
  let source : String = config_required(calibration, "source")
  guard source == "user_declared" else {
    raise Usage("multicomponent calibration must be user_declared")
  }
  let unit : String = config_required(calibration, "unit")
  guard !unit.is_empty() &&
    unit.length() <= 32 &&
    unit.trim().to_owned() == unit &&
    !["unknown", "unspecified", "未知"].contains(unit.to_lower()) &&
    !unit.iter().any(char => char.is_control() || char is ('\u2028' | '\u2029')) else {
    raise Usage("invalid unit for component \{id}")
  }
  {
    id,
    scale: config_required(calibration, "scale"),
    offset: config_required(calibration, "offset"),
    epsilon: config_required(calibration, "epsilon"),
  }
}

///|
async fn plan_raster_exchange(path : String) -> Unit {
  let fields = config_object(
    read_raster_plan_request(path),
    [
      "schema", "width", "height", "bits", "maxval", "sofOrder", "components", "scans",
    ],
    "raster exchange request",
  )
  let schema : String = config_required(fields, "schema")
  guard schema == "moonjls.raster-exchange-request/v2" else {
    raise Usage("expected raster exchange request v2")
  }
  let width : Int32 = config_required(fields, "width")
  let height : Int32 = config_required(fields, "height")
  let bits : Int32 = config_required(fields, "bits")
  let maxval : Int32 = config_required(fields, "maxval")
  let ids : Array[Int32] = config_required(fields, "sofOrder")
  guard ids.length() >= 2 && ids.length() <= 4 else {
    raise Usage("raster exchange requires 2 to 4 SOF components")
  }
  let records : Map[String, Json] = config_required(fields, "components")
  guard records.length() == ids.length() else {
    raise Usage("component records must match SOF IDs")
  }
  let components = ids.map(id => {
    guard records.get(id.to_string()) is Some(record) else {
      raise Usage("component records must match SOF IDs")
    }
    raster_plan_budget(id, record)
  })
  let scans : Array[Json] = config_required(fields, "scans")
  let manual = scans.map(scan => {
    let group = config_object(scan, ["componentIds", "interleave"], "v2 scan")
    @raster.RasterScanGroup::{
      component_ids: config_required(group, "componentIds"),
      interleave: config_required(group, "interleave"),
    }
  })
  let plans = @raster.plan_raster_scans(
    width,
    height,
    bits,
    maxval,
    components,
    manual=Some(manual),
  )
  let result = Json::object({
    "schema": Json("moonjls.raster-scan-plans/v1"),
    "width": Json(width),
    "height": Json(height),
    "bits": Json(bits),
    "maxval": Json(maxval),
    "sofOrder": Json(ids),
    "plans": Json::array(plans.map(plan => plan.to_json())),
  }).stringify()
  @stdio.stdout.text.write("\{result}\n"[:])
}
