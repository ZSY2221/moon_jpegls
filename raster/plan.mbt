///|
/// A component in SOF order and its exact physical calibration and budget.
pub(all) struct RasterScanBudget {
  id : Int32
  scale : String
  offset : String
  epsilon : String
}

///|
/// One user-selected SOS group. The planner computes its NEAR and uses Pt=0.
pub(all) struct RasterScanGroup {
  component_ids : Array[Int32]
  interleave : Int32
}

///|
pub(all) struct PlannedRasterScan {
  component_ids : Array[Int32]
  interleave : Int32
  near : Int32
  point_transform : Int32
  limiting_component_ids : Array[Int32]
}

///|
pub(all) struct PlannedRasterComponent {
  id : Int32
  near_limit : Int32
  actual_near : Int32
  physical_error_bound : String
}

///|
pub(all) struct RasterScanPlan {
  /// Scan content in wire order. The caller binds this ID to the input snapshot.
  id : String
  strategy : String
  scans : Array[PlannedRasterScan]
  /// Component budgets in SOF order.
  components : Array[PlannedRasterComponent]
}

///|
fn raster_plan_bound(
  maxval : Int32,
  component : RasterScanBudget,
) -> Budget raise @jls.CodecError {
  Budget::new(maxval, component.scale, component.offset, component.epsilon) catch {
    InvalidDecimal(field) =>
      raise @jls.InvalidArgument(
        "component \{component.id}: invalid decimal \{field}",
      )
    InvalidBudget(reason) =>
      raise @jls.InvalidArgument("component \{component.id}: \{reason}")
  }
}

///|
fn add_raster_scan_plan(
  plans : Array[RasterScanPlan],
  strategy : String,
  groups : Array[RasterScanGroup],
  frame : @jls.FrameInfo,
  maxval : Int32,
  budgets : Array[Budget],
) -> Unit raise @jls.CodecError {
  guard groups.length() >= 1 && groups.length() <= frame.components.length() else {
    raise @jls.InvalidArgument(
      "scan count must be between one and the component count",
    )
  }
  let actual = Array::make(budgets.length(), 0)
  let scans : Array[PlannedRasterScan] = []
  let specs : Array[@jls.MultiScanSpec] = []
  let tokens : Array[String] = []
  for group in groups {
    guard group.component_ids.length() >= 1 &&
      group.component_ids.length() <= frame.components.length() else {
      raise @jls.InvalidArgument("invalid number of components in a scan")
    }
    let indices = group.component_ids.map(id => {
      guard frame.find_component(id) is Some(index) else {
        raise @jls.InvalidArgument("scan references undeclared component \{id}")
      }
      index
    })
    let mut near = 255
    for index in indices {
      let limit = budgets[index].near
      if limit < near {
        near = limit
      }
    }
    let limiting : Array[Int32] = []
    for index in indices {
      actual[index] = near
      if budgets[index].near == near {
        limiting.push(frame.components[index].id)
      }
    }
    let component_ids = group.component_ids.copy()
    let interleave = group.interleave
    let ids = component_ids.map(id => id.to_string()).join("-")
    tokens.push("\{interleave}-\{near}-\{ids}")
    scans.push({
      component_ids,
      interleave,
      near,
      point_transform: 0,
      limiting_component_ids: limiting,
    })
    specs.push({
      component_ids,
      interleave,
      near,
      point_transform: 0,
      preset: { ..@jls.Preset::defaults(), maxval, },
    })
  }
  let id = "p-" + tokens.join("_")
  if plans.any(plan => plan.id == id) {
    return
  }
  // Validate the exact SOF/SOS contract with the same constructor used by encoders.
  // It allocates row workspace and headers only, and never takes any source samples.
  ignore(@jls.Encoder::new_scans(frame, specs, @jls.Limits::default()))
  let components = Array::makei(budgets.length(), index => {
    let budget = budgets[index]
    let actual_near = actual[index]
    let physical_error_bound = budget.physical_error(actual_near) catch {
      _ =>
        raise @jls.InvalidArgument(
          "planned error is outside the component budget",
        )
    }
    {
      id: frame.components[index].id,
      near_limit: budget.near,
      actual_near,
      physical_error_bound,
    }
  })
  plans.push({ id, strategy, scans, components, })
}

///|
/// Plan v2 exchanges for 2–4 same-size unsigned components at H=V=1, Pt=0.
/// Each scan uses the minimum of its members' exact NEAR limits. Default plans
/// are deduplicated by SOF/SOS semantics, with at most one additional manual plan.
/// A plan indicates valid scan settings. Actual file sizes require encoding.
pub fn plan_raster_scans(
  width : Int32,
  height : Int32,
  bits : Int32,
  maxval : Int32,
  components : Array[RasterScanBudget],
  manual~ : Array[RasterScanGroup]? = None,
) -> Array[RasterScanPlan] raise @jls.CodecError {
  guard components.length() >= 2 && components.length() <= 4 else {
    raise @jls.InvalidArgument("planner requires 2 to 4 components")
  }
  guard width > 0 &&
    height > 0 &&
    bits >= 2 &&
    bits <= 16 &&
    maxval >= 1 &&
    maxval < 1 << bits else {
    raise @jls.InvalidArgument(
      "invalid shared raster geometry, precision or MAXVAL",
    )
  }
  let ids : Array[Int32] = []
  for component in components {
    guard component.id >= 0 &&
      component.id <= 255 &&
      !ids.contains(component.id) else {
      raise @jls.InvalidArgument("component ids must be unique and in 0..255")
    }
    ids.push(component.id)
  }
  let frame : @jls.FrameInfo = {
    width,
    height,
    bits,
    components: ids.map(id => { id, h_sampling: 1, v_sampling: 1, }),
  }
  let budgets = components.map(component => raster_plan_bound(maxval, component))
  let plans : Array[RasterScanPlan] = []
  let single = ids.map(id => RasterScanGroup::{
    component_ids: [id],
    interleave: 0,
  })
  add_raster_scan_plan(plans, "independent", single, frame, maxval, budgets)
  add_raster_scan_plan(
    plans,
    "line",
    [{ component_ids: ids, interleave: 1, }],
    frame,
    maxval,
    budgets,
  )
  add_raster_scan_plan(
    plans,
    "sample",
    [{ component_ids: ids, interleave: 2, }],
    frame,
    maxval,
    budgets,
  )
  // Keep groups in first-SOF-member order and members in SOF order.
  let group_limits : Array[Int32] = []
  let group_ids : Array[Array[Int32]] = []
  for index in 0..<ids.length() {
    let limit = budgets[index].near
    if group_limits.search(limit) is Some(group) {
      group_ids[group].push(ids[index])
    } else {
      group_limits.push(limit)
      group_ids.push([ids[index]])
    }
  }
  let groups = ilv => {
    group_ids.map(members => RasterScanGroup::{
      component_ids: members,
      interleave: if members.length() == 1 {
        0
      } else {
        ilv
      },
    })
  }
  add_raster_scan_plan(plans, "equal-line", groups(1), frame, maxval, budgets)
  add_raster_scan_plan(plans, "equal-sample", groups(2), frame, maxval, budgets)
  if manual is Some(groups) {
    add_raster_scan_plan(plans, "manual", groups, frame, maxval, budgets)
  }
  plans
}
