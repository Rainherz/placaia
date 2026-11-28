//! Python bindings for placa-core. The boundary is JSON text so Python adapters stay
//! decoupled from Rust types; the `placaia` Python package wraps these functions.

use placa_core::{
    boundary::{check_boundaries as core_check_boundaries, BoundaryInput},
    confinement::{design_confinement as core_design_confinement, ConfinementInput},
    check::{verify as core_verify, PierForce, SignConvention},
    interaction::{interaction as core_interaction, Axis},
    section::{Material, Section},
    shear::{design_shear as core_design_shear, ShearInput},
};
use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use serde::Serialize;

fn parse<T: for<'de> serde::Deserialize<'de>>(what: &str, json: &str) -> PyResult<T> {
    serde_json::from_str(json).map_err(|e| PyValueError::new_err(format!("invalid {what}: {e}")))
}

fn dump<T: Serialize>(value: &T) -> PyResult<String> {
    serde_json::to_string(value).map_err(|e| PyValueError::new_err(e.to_string()))
}

/// Interaction diagram for `axis` ("strong" or "weak") as JSON.
#[pyfunction]
fn interaction(section: &str, material: &str, axis: &str) -> PyResult<String> {
    let sec: Section = parse("section", section)?;
    let mat: Material = parse("material", material)?;
    let axis: Axis = parse("axis", &format!("\"{axis}\""))?;
    dump(&core_interaction(&sec, &mat, axis))
}

#[derive(Serialize)]
struct VerifyOut<'a> {
    passes: bool,
    max_demand_capacity: f64,
    failures: usize,
    #[serde(flatten)]
    result: &'a placa_core::check::Verification,
}

/// Checks every pier-force row against both diagrams. `sign` is "as_exported" or "inverted".
#[pyfunction]
fn verify(section: &str, material: &str, forces: &str, sign: &str) -> PyResult<String> {
    let sec: Section = parse("section", section)?;
    let mat: Material = parse("material", material)?;
    let forces: Vec<PierForce> = parse("pier forces", forces)?;
    let sign: SignConvention = parse("sign convention", &format!("\"{sign}\""))?;
    let r = core_verify(&sec, &mat, &forces, sign);
    dump(&VerifyOut {
        passes: r.passes(),
        max_demand_capacity: r.max_demand_capacity(),
        failures: r.failures().count(),
        result: &r,
    })
}

/// Moment capacity (tonf·m) at axial load `p` on the side of `sign`; `kind` is "nominal" or "design".
#[pyfunction]
fn capacity(section: &str, material: &str, axis: &str, p: f64, sign: f64, kind: &str) -> PyResult<f64> {
    let sec: Section = parse("section", section)?;
    let mat: Material = parse("material", material)?;
    let axis: Axis = parse("axis", &format!("\"{axis}\""))?;
    let d = core_interaction(&sec, &mat, axis);
    match kind {
        "nominal" => Ok(d.nominal_capacity(p, sign)),
        "design" => Ok(d.design_capacity(p, sign)),
        other => Err(PyValueError::new_err(format!("invalid kind: {other}"))),
    }
}

#[pyfunction]
fn design_shear(input: &str) -> PyResult<String> {
    let i: ShearInput = parse("shear input", input)?;
    dump(&core_design_shear(&i))
}

/// Boundary-element need and extent at both ends (strong axis). `input` is {"delta_u": cm, "hm": m}.
#[pyfunction]
fn check_boundaries(section: &str, material: &str, forces: &str, sign: &str, input: &str) -> PyResult<String> {
    let sec: Section = parse("section", section)?;
    let mat: Material = parse("material", material)?;
    let forces: Vec<PierForce> = parse("pier forces", forces)?;
    let sign: SignConvention = parse("sign convention", &format!("\"{sign}\""))?;
    let input: BoundaryInput = parse("boundary input", input)?;
    dump(&core_check_boundaries(&sec, &mat, &forces, sign, &input))
}

#[pyfunction]
fn design_confinement(input: &str) -> PyResult<String> {
    let i: ConfinementInput = parse("confinement input", input)?;
    dump(&core_design_confinement(&i))
}

#[pymodule]
fn _core(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(interaction, m)?)?;
    m.add_function(wrap_pyfunction!(verify, m)?)?;
    m.add_function(wrap_pyfunction!(design_shear, m)?)?;
    m.add_function(wrap_pyfunction!(capacity, m)?)?;
    m.add_function(wrap_pyfunction!(check_boundaries, m)?)?;
    m.add_function(wrap_pyfunction!(design_confinement, m)?)?;
    Ok(())
}
