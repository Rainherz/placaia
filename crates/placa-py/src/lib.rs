//! Python bindings for placa-core. The boundary is JSON text so Python adapters stay
//! decoupled from Rust types; the `placaia` Python package wraps these functions.

use placa_core::{
    articles as core_articles,
    boundary::{BoundaryInput, check_boundaries as core_check_boundaries},
    check::{PierForce, SignConvention, verify as core_verify},
    confinement::{ConfinementInput, design_confinement as core_design_confinement},
    interaction::{Axis, interaction as core_interaction},
    section::{Material, Section},
    shear::{ShearInput, design_shear as core_design_shear},
    spectrum::{SpectrumInput, periods as core_periods, spectrum as core_spectrum},
};
use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use serde::Serialize;

mod opt;

pub(crate) fn parse<T: for<'de> serde::Deserialize<'de>>(what: &str, json: &str) -> PyResult<T> {
    serde_json::from_str(json).map_err(|e| PyValueError::new_err(format!("invalid {what}: {e}")))
}

pub(crate) fn dump<T: Serialize>(value: &T) -> PyResult<String> {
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
    #[serde(serialize_with = "placa_core::check::serialize_dc")]
    max_demand_capacity: f64,
    /// Some combination has no capacity at all (Pu beyond the design range).
    out_of_range: bool,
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
        out_of_range: r.checks.iter().any(|c| c.strong.out_of_range || c.weak.out_of_range),
        failures: r.failures().count(),
        result: &r,
    })
}

/// Moment capacity (tonf·m) at axial load `p` on the side of `sign`; `kind` is "nominal" or "design".
#[pyfunction]
fn capacity(
    section: &str,
    material: &str,
    axis: &str,
    p: f64,
    sign: f64,
    kind: &str,
) -> PyResult<f64> {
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
fn check_boundaries(
    section: &str,
    material: &str,
    forces: &str,
    sign: &str,
    input: &str,
) -> PyResult<String> {
    let sec: Section = parse("section", section)?;
    let mat: Material = parse("material", material)?;
    let forces: Vec<PierForce> = parse("pier forces", forces)?;
    let sign: SignConvention = parse("sign convention", &format!("\"{sign}\""))?;
    let input: BoundaryInput = parse("boundary input", input)?;
    dump(&core_check_boundaries(&sec, &mat, &forces, sign, &input))
}

/// Minimum distributed web steel and spacing limit for a wall web; `input` follows
/// placa_core::web::WebInput (horizontal / vertical steel optional).
#[pyfunction]
fn web_check(input: &str) -> PyResult<String> {
    let i: placa_core::web::WebInput = parse("web input", input)?;
    dump(&placa_core::web::check_web(&i).map_err(PyValueError::new_err)?)
}

#[pyfunction]
fn design_confinement(input: &str) -> PyResult<String> {
    let i: ConfinementInput = parse("confinement input", input)?;
    dump(&core_design_confinement(&i))
}

/// E.030 design spectrum on a 0..t_max grid at step dt (Tp and TL included). `input` is
/// {"z", "u", "s", "tp", "tl", "r", "g"}; the result lists the articles applied.
#[pyfunction]
fn spectrum(input: &str, t_max: f64, dt: f64) -> PyResult<String> {
    let i: SpectrumInput = parse("spectrum input", input)?;
    if !(dt > 0.0 && t_max > 0.0) {
        return Err(PyValueError::new_err("t_max y dt deben ser positivos"));
    }
    let s =
        core_spectrum(&i, &core_periods(t_max, dt, i.tp, i.tl)).map_err(PyValueError::new_err)?;
    dump(&s)
}

/// Minimum dynamic base shear check (E.030-2018 art. 29.4); `input` is
/// {"v_static", "v_dynamic", "regular"} with both shears in the same unit.
#[pyfunction]
fn dynamic_shear_check(input: &str) -> PyResult<String> {
    #[derive(serde::Deserialize)]
    struct In {
        v_static: f64,
        v_dynamic: f64,
        regular: bool,
    }
    let i: In = parse("dynamic shear input", input)?;
    dump(
        &placa_core::seismic::dynamic_shear_check(i.v_static, i.v_dynamic, i.regular)
            .map_err(PyValueError::new_err)?,
    )
}

/// Articles the engine applies (each with its verification state); `module` is a core module
/// name such as "shear", or "" / "all" for the whole registry.
#[pyfunction]
fn articles(module: &str) -> PyResult<String> {
    let list = match module {
        "" | "all" => core_articles::registry(),
        name => core_articles::for_module(name),
    };
    dump(&list)
}

/// Steel take-off of a story group (kg); `input` follows placa_core::takeoff::TakeoffInput.
#[pyfunction]
fn takeoff(input: &str) -> PyResult<String> {
    let i: placa_core::takeoff::TakeoffInput = parse("takeoff input", input)?;
    dump(&placa_core::takeoff::takeoff(&i).map_err(PyValueError::new_err)?)
}

/// Biaxial check of every pier-force row (ratio along the demand direction at Pu).
#[pyfunction]
fn check_biaxial(
    section: &str,
    material: &str,
    forces: &str,
    sign: &str,
    angles: usize,
) -> PyResult<String> {
    let sec: Section = parse("section", section)?;
    let mat: Material = parse("material", material)?;
    let forces: Vec<PierForce> = parse("pier forces", forces)?;
    let sign: SignConvention = parse("sign convention", &format!("\"{sign}\""))?;
    dump(&placa_core::biaxial::check_biaxial(
        &sec, &mat, &forces, sign, angles,
    ))
}

/// Biaxial check of every pier-force row for several sign conventions in one call: the contour at each Pu
/// is built once and shared by the signs. Returns a JSON list of verifications in the order of `signs`.
#[pyfunction]
fn check_biaxial_signs(
    py: Python<'_>,
    section: &str,
    material: &str,
    forces: &str,
    signs: &str,
    angles: usize,
) -> PyResult<String> {
    let sec: Section = parse("section", section)?;
    let mat: Material = parse("material", material)?;
    let forces: Vec<PierForce> = parse("pier forces", forces)?;
    let signs: Vec<SignConvention> = parse("sign conventions", signs)?;
    let out = py.detach(|| placa_core::biaxial::check_biaxial_signs(&sec, &mat, &forces, &signs, angles));
    dump(&out)
}

/// Index of the first pier-force row (in the order given) that fails the biaxial check under any of `signs`, or
/// `None` when all pass: a cheap screen for many candidate sections (see `placa_core::biaxial::first_failing_row`).
#[pyfunction]
fn biaxial_first_failure(
    py: Python<'_>,
    section: &str,
    material: &str,
    forces: &str,
    signs: &str,
    angles: usize,
) -> PyResult<Option<usize>> {
    let sec: Section = parse("section", section)?;
    let mat: Material = parse("material", material)?;
    let forces: Vec<PierForce> = parse("pier forces", forces)?;
    let signs: Vec<SignConvention> = parse("sign conventions", signs)?;
    Ok(py.detach(|| placa_core::biaxial::first_failing_row(&sec, &mat, &forces, &signs, angles)))
}

/// [`biaxial_first_failure`] for a JSON list of sections: a JSON list with the first failing row index (or null)
/// of each one, screened in parallel.
#[pyfunction]
fn biaxial_first_failures(
    py: Python<'_>,
    sections: &str,
    material: &str,
    forces: &str,
    signs: &str,
    angles: usize,
) -> PyResult<String> {
    let secs: Vec<Section> = parse("sections", sections)?;
    let mat: Material = parse("material", material)?;
    let forces: Vec<PierForce> = parse("pier forces", forces)?;
    let signs: Vec<SignConvention> = parse("sign conventions", signs)?;
    let out = py.detach(|| placa_core::biaxial::first_failing_rows(&secs, &mat, &forces, &signs, angles));
    dump(&out)
}

/// Simply supported beam under a uniform load, solved by the stiffness method; `input_json`
/// follows placa_core::beam::SimpleInput.
#[pyfunction]
fn beam_simple(input_json: &str) -> PyResult<String> {
    let i: placa_core::beam::SimpleInput = parse("beam input", input_json)?;
    dump(&placa_core::beam::simple_report(&i).map_err(PyValueError::new_err)?)
}

/// Predimensioning (placa_core::predim::predim_slab); JSON in and out.
#[pyfunction]
fn predim_slab(input: &str) -> PyResult<String> {
    let i: placa_core::predim::SlabInput = parse("predim_slab input", input)?;
    dump(&placa_core::predim::predim_slab(&i).map_err(PyValueError::new_err)?)
}

/// Predimensioning (placa_core::predim::predim_beam); JSON in and out.
#[pyfunction]
fn predim_beam(input: &str) -> PyResult<String> {
    let i: placa_core::predim::BeamInput = parse("predim_beam input", input)?;
    dump(&placa_core::predim::predim_beam(&i).map_err(PyValueError::new_err)?)
}

/// Predimensioning (placa_core::predim::predim_wall); JSON in and out.
#[pyfunction]
fn predim_wall(input: &str) -> PyResult<String> {
    let i: placa_core::predim::WallInput = parse("predim_wall input", input)?;
    dump(&placa_core::predim::predim_wall(&i).map_err(PyValueError::new_err)?)
}

/// Predimensioning (placa_core::predim::wall_density); JSON in and out.
#[pyfunction]
fn wall_density(input: &str) -> PyResult<String> {
    let i: placa_core::predim::WallDensityInput = parse("wall_density input", input)?;
    dump(&placa_core::predim::wall_density(&i).map_err(PyValueError::new_err)?)
}

/// Predimensioning (placa_core::predim::predim_column); JSON in and out.
#[pyfunction]
fn predim_column(input: &str) -> PyResult<String> {
    let i: placa_core::predim::ColumnInput = parse("predim_column input", input)?;
    dump(&placa_core::predim::predim_column(&i).map_err(PyValueError::new_err)?)
}

#[pymodule]
fn _core(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(beam_simple, m)?)?;
    m.add_function(wrap_pyfunction!(interaction, m)?)?;
    m.add_function(wrap_pyfunction!(verify, m)?)?;
    m.add_function(wrap_pyfunction!(design_shear, m)?)?;
    m.add_function(wrap_pyfunction!(capacity, m)?)?;
    m.add_function(wrap_pyfunction!(check_boundaries, m)?)?;
    m.add_function(wrap_pyfunction!(design_confinement, m)?)?;
    m.add_function(wrap_pyfunction!(web_check, m)?)?;
    m.add_function(wrap_pyfunction!(spectrum, m)?)?;
    m.add_function(wrap_pyfunction!(takeoff, m)?)?;
    m.add_function(wrap_pyfunction!(dynamic_shear_check, m)?)?;
    m.add_function(wrap_pyfunction!(check_biaxial, m)?)?;
    m.add_function(wrap_pyfunction!(check_biaxial_signs, m)?)?;
    m.add_function(wrap_pyfunction!(biaxial_first_failure, m)?)?;
    m.add_function(wrap_pyfunction!(biaxial_first_failures, m)?)?;
    m.add_function(wrap_pyfunction!(predim_slab, m)?)?;
    m.add_function(wrap_pyfunction!(predim_beam, m)?)?;
    m.add_function(wrap_pyfunction!(predim_wall, m)?)?;
    m.add_function(wrap_pyfunction!(wall_density, m)?)?;
    m.add_function(wrap_pyfunction!(predim_column, m)?)?;
    m.add_function(wrap_pyfunction!(articles, m)?)?;
    opt::register(m)?;
    Ok(())
}
