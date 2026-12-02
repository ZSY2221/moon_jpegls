///|
fn[T : @json.FromJson] planner_field(
  fields : Map[String, Json],
  key : String,
) -> T raise {
  guard fields.get(key) is Some(raw) else {
    raise @jls.InvalidArgument("missing planner field \{key}")
  }
  @json.from_json(raw) catch {
    _ => raise @jls.InvalidArgument("invalid planner field \{key}")
  }
}

///|
fn planner_budget(input : Json) -> @raster.RasterScanBudget raise {
  guard input is Object(fields) else {
    raise @jls.InvalidArgument("planner component must be an object")
  }
  {
    id: planner_field(fields, "id"),
    scale: planner_field(fields, "scale"),
    offset: planner_field(fields, "offset"),
    epsilon: planner_field(fields, "epsilon"),
  }
}

///|
fn planner_group(input : Json) -> @raster.RasterScanGroup raise {
  guard input is Object(fields) else {
    raise @jls.InvalidArgument("planner scan must be an object")
  }
  {
    component_ids: planner_field(fields, "componentIds"),
    interleave: planner_field(fields, "interleave"),
  }
}

///|
fn planner_reply(plan : @raster.RasterScanPlan) -> Json {
  let scans = plan.scans.map(scan => {
    Json::object({
      "componentIds": Json(scan.component_ids),
      "interleave": Json(scan.interleave),
      "near": Json(scan.near),
      "pointTransform": Json(scan.point_transform),
      "limitingComponentIds": Json(scan.limiting_component_ids),
    })
  })
  let components = plan.components.map(component => {
    Json::object({
      "id": Json(component.id),
      "nearLimit": Json(component.near_limit),
      "actualNear": Json(component.actual_near),
      "physicalErrorBound": Json(component.physical_error_bound),
    })
  })
  Json::object({
    "id": Json(plan.id),
    "strategy": Json(plan.strategy),
    "scans": Json::array(scans),
    "components": Json::array(components),
  })
}

///|
fn planner_failure(code : String, message : String) -> String {
  Json::object({ "code": Json(code), "message": Json(message) }).stringify()
}

///|
#export_name("raster_scan_plans")
pub fn raster_scan_plans(request : String) -> String {
  try {
    guard request.length() <= 4096 else {
      raise @jls.InvalidArgument("planner request exceeds 4096 code units")
    }
    guard @json.parse(
        request[:],
        reject_duplicate_keys=true,
        max_nesting_depth=8,
      )
      is Object(fields) else {
      raise @jls.InvalidArgument("planner request must be an object")
    }
    let inputs : Array[Json] = planner_field(fields, "components")
    let manual = match fields.get("manual") {
      None => None
      Some(Array(groups)) => Some(groups.map(planner_group))
      Some(_) =>
        raise @jls.InvalidArgument("manual planner groups must be an array")
    }
    let result = @raster.plan_raster_scans(
      planner_field(fields, "width"),
      planner_field(fields, "height"),
      planner_field(fields, "bits"),
      planner_field(fields, "maxval"),
      inputs.map(planner_budget),
      manual~,
    )
    Json::array(result.map(planner_reply)).stringify()
  } catch {
    @jls.InvalidArgument(message) => planner_failure("InvalidArgument", message)
    @jls.ResourceLimit(message) => planner_failure("ResourceLimit", message)
    _ => planner_failure("InvalidArgument", "invalid planner request")
  }
}
