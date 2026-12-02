///|
/// Render the canonical scan plan fields shared by the SDK and Native CLI.
pub fn RasterScanPlan::to_json(self : RasterScanPlan) -> Json {
  let scans = self.scans.map(scan => {
    Json::object({
      "componentIds": Json(scan.component_ids),
      "interleave": Json(scan.interleave),
      "near": Json(scan.near),
      "pointTransform": Json(scan.point_transform),
      "limitingComponentIds": Json(scan.limiting_component_ids),
    })
  })
  let components = self.components.map(component => {
    Json::object({
      "id": Json(component.id),
      "nearLimit": Json(component.near_limit),
      "actualNear": Json(component.actual_near),
      "physicalErrorBound": Json(component.physical_error_bound),
    })
  })
  Json::object({
    "id": Json(self.id),
    "strategy": Json(self.strategy),
    "scans": Json::array(scans),
    "components": Json::array(components),
  })
}
