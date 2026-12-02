///|
fn raster_plan_budgets() -> Array[RasterScanBudget] {
  [
    { id: 11, scale: "-0.25", offset: "275", epsilon: "0.74999999999999", },
    { id: 4, scale: "0.5", offset: "-100", epsilon: "1.5", },
    { id: 19, scale: "1.5", offset: "0", epsilon: "0", },
  ]
}

///|
test "raster planner computes mixed scan limits and bounds exactly" {
  let plans = plan_raster_scans(
    144,
    111,
    16,
    65535,
    raster_plan_budgets(),
    manual=Some([
      { component_ids: [11, 4], interleave: 2, },
      { component_ids: [19], interleave: 0, },
    ]),
  )
  assert_eq(plans.map(plan => plan.strategy), [
    "independent", "line", "sample", "manual",
  ])
  assert_eq(plans[0].scans.map(scan => scan.near), [2, 3, 0])
  for shared in [plans[1], plans[2]] {
    assert_eq(shared.scans[0].near, 0)
    assert_eq(shared.scans[0].limiting_component_ids, [19])
  }
  let mixed = plans[3]
  assert_eq(mixed.id, "p-2-2-11-4_0-0-19")
  assert_eq(mixed.scans.map(scan => scan.near), [2, 0])
  assert_eq(mixed.scans.map(scan => scan.limiting_component_ids), [[11], [19]])
  assert_eq(mixed.components.map(component => component.near_limit), [2, 3, 0])
  assert_eq(mixed.components.map(component => component.actual_near), [2, 2, 0])
  assert_eq(mixed.components.map(component => component.physical_error_bound), [
    "0.5", "1", "0",
  ])
}

///|
test "raster planner deduplicates actual SOS order and keeps all limiting IDs" {
  let components : Array[RasterScanBudget] = [
    { id: 4, scale: "0.1", offset: "0", epsilon: "0.2", },
    { id: 3, scale: "0.3", offset: "0", epsilon: "0", },
    { id: 11, scale: "-0.3", offset: "-1", epsilon: "0.6", },
    { id: 200, scale: "1", offset: "0", epsilon: "0", },
  ]
  let plans = plan_raster_scans(
    5,
    3,
    9,
    300,
    components,
    manual=Some([
      { component_ids: [4, 11], interleave: 2, },
      { component_ids: [3, 200], interleave: 2, },
    ]),
  )
  assert_eq(plans.map(plan => plan.strategy), [
    "independent", "line", "sample", "equal-line", "equal-sample",
  ])
  let equal = plans[4]
  assert_eq(equal.id, "p-2-2-4-11_2-0-3-200")
  assert_eq(equal.scans.map(scan => scan.component_ids), [[4, 11], [3, 200]])
  assert_eq(equal.scans.map(scan => scan.limiting_component_ids), [
    [4, 11],
    [3, 200],
  ])
  assert_eq(equal.components.map(component => component.id), [4, 3, 11, 200])
  assert_eq(equal.components.map(component => component.actual_near), [
    2, 0, 2, 0,
  ])
}

///|
test "raster planner rejects invalid manual groups and default core resource limits" {
  for
    groups in [
      [],
      [{ component_ids: [11, 4], interleave: 2, }],
      [
        { component_ids: [11, 4], interleave: 0, },
        { component_ids: [19], interleave: 0, },
      ],
      [{ component_ids: [11, 4, 19], interleave: 3, }],
      [{ component_ids: [11, 4, 20], interleave: 1, }],
      [{ component_ids: [11, 4, 4], interleave: 1, }],
      [{ component_ids: [4, 11, 19], interleave: 2, }],
    ] {
    assert_true(
      (Ok(
        plan_raster_scans(
          5,
          3,
          16,
          65535,
          raster_plan_budgets(),
          manual=Some(groups),
        ),
      ) catch {
        error => Err(error)
      })
      is Err(@jls.InvalidArgument(_)),
    )
  }
  assert_true(
    (Ok(plan_raster_scans(65535, 65535, 16, 65535, raster_plan_budgets())) catch {
      error => Err(error)
    })
    is Err(@jls.ResourceLimit(_)),
  )
}
