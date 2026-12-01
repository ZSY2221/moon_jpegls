///|
pub struct PhysicalBudgetPort {
  plan : @raster.Budget?
  error : String
}

///|
#export_name("physical_budget_new")
pub fn physical_budget_new(
  maxval : Int32, scale : String, offset : String, epsilon : String,
) -> PhysicalBudgetPort {
  try {
    { plan: Some(@raster.Budget::new(maxval, scale, offset, epsilon)), error: "" }
  } catch {
    @raster.InvalidDecimal(field) => { plan: None, error: "Invalid decimal " + field }
    @raster.InvalidBudget(message) => { plan: None, error: message }
  }
}

///|
#export_name("physical_budget_near")
pub fn physical_budget_near(port : PhysicalBudgetPort) -> Int32 {
  port.plan.map(plan => plan.near).unwrap_or(-1)
}

///|
#export_name("physical_budget_message")
pub fn physical_budget_message(port : PhysicalBudgetPort) -> String {
  port.error
}

///|
#export_name("physical_budget_error")
pub fn physical_budget_error(port : PhysicalBudgetPort, sample_error : Int32) -> String {
  try {
    port.plan.unwrap().physical_error(sample_error)
  } catch {
    _ => ""
  }
}

///|
#export_name("physical_budget_value")
pub fn physical_budget_value(port : PhysicalBudgetPort, sample : Int32) -> String {
  try {
    port.plan.unwrap().physical_value(sample)
  } catch {
    _ => ""
  }
}
