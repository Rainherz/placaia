//! Python bindings for placa-core. The boundary is JSON text so Python adapters stay
//! decoupled from Rust types; the `placaia` Python package wraps these functions.

use placa_core::{
    articles as core_articles,
    boundary::{BoundaryInput, check_boundaries_with as core_check_boundaries},
    check::{PierForce, SignConvention, verify as core_verify},
    confinement::{ConfinementInput, design_confinement_with as core_design_confinement},
    criterio::{self as core_criterio, Advertencia, Criterio},
    interaction::{Axis, interaction as core_interaction},
    section::{Material, Section},
    shear::{ShearInput, design_shear_with as core_design_shear},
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

/// The profile named by Python ("ingeniero" or "e060").
fn profile(criterio: &str) -> PyResult<Criterio> {
    Criterio::parse(criterio).map_err(PyValueError::new_err)
}

/// A result object with the criterion's warnings and the profile added as keys.
fn with_warnings<T: Serialize>(
    result: &T,
    warns: &[Advertencia],
    criterio: Criterio,
) -> PyResult<String> {
    let mut v = serde_json::to_value(result).map_err(|e| PyValueError::new_err(e.to_string()))?;
    if let Some(map) = v.as_object_mut() {
        map.insert(
            "advertencias".into(),
            serde_json::to_value(warns).map_err(|e| PyValueError::new_err(e.to_string()))?,
        );
        map.insert("criterio".into(), serde_json::Value::String(criterio.id().into()));
    }
    dump(&v)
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

/// In-plane shear design under a profile (`criterio` "ingeniero" or "e060"); the result carries the
/// warnings of the criterion in `advertencias`.
#[pyfunction]
#[pyo3(signature = (input, criterio = "e060"))]
fn design_shear(input: &str, criterio: &str) -> PyResult<String> {
    let i: ShearInput = parse("shear input", input)?;
    let c = profile(criterio)?;
    let (r, warns) = core_design_shear(&i, c);
    with_warnings(&r, &warns, c)
}

/// Boundary-element need and extent at both ends (strong axis). `input` is {"delta_u": cm, "hm": m}.
#[pyfunction]
#[pyo3(signature = (section, material, forces, sign, input, criterio = "e060"))]
fn check_boundaries(
    section: &str,
    material: &str,
    forces: &str,
    sign: &str,
    input: &str,
    criterio: &str,
) -> PyResult<String> {
    let sec: Section = parse("section", section)?;
    let mat: Material = parse("material", material)?;
    let forces: Vec<PierForce> = parse("pier forces", forces)?;
    let sign: SignConvention = parse("sign convention", &format!("\"{sign}\""))?;
    let input: BoundaryInput = parse("boundary input", input)?;
    dump(&core_check_boundaries(&sec, &mat, &forces, sign, &input, profile(criterio)?))
}

/// Minimum distributed web steel and spacing limit for a wall web; `input` follows
/// placa_core::web::WebInput (horizontal / vertical steel optional).
#[pyfunction]
#[pyo3(signature = (input, criterio = "e060"))]
fn web_check(input: &str, criterio: &str) -> PyResult<String> {
    let i: placa_core::web::WebInput = parse("web input", input)?;
    let c = profile(criterio)?;
    let (check, warns) = placa_core::web::check_web_with(&i, c).map_err(PyValueError::new_err)?;
    with_warnings(&check, &warns, c)
}

#[pyfunction]
#[pyo3(signature = (input, criterio = "e060"))]
fn design_confinement(input: &str, criterio: &str) -> PyResult<String> {
    let i: ConfinementInput = parse("confinement input", input)?;
    let c = profile(criterio)?;
    let (r, warns) = core_design_confinement(&i, c);
    with_warnings(&r, &warns, c)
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

/// Story drift check (E.030-2018 arts. 31 and 32); `input` is {"elastic", "factor", "material"}
/// (material defaults to "concreto_armado"): inelastic = factor x elastic against the limit.
#[pyfunction]
fn drift_check(input: &str) -> PyResult<String> {
    #[derive(serde::Deserialize)]
    struct In {
        elastic: f64,
        factor: f64,
        #[serde(default = "concrete")]
        material: String,
    }
    fn concrete() -> String {
        "concreto_armado".into()
    }
    let i: In = parse("drift input", input)?;
    dump(
        &placa_core::drift::drift_check(i.elastic, i.factor, &i.material)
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
#[pyo3(signature = (input, criterio = "e060"))]
fn takeoff(input: &str, criterio: &str) -> PyResult<String> {
    let i: placa_core::takeoff::TakeoffInput = parse("takeoff input", input)?;
    let c = profile(criterio)?;
    with_warnings(
        &placa_core::takeoff::takeoff(&i).map_err(PyValueError::new_err)?,
        &[],
        c,
    )
}

/// Every criterion of the engineer's repository (applied or pending) as JSON.
#[pyfunction]
fn criterio_registry() -> PyResult<String> {
    dump(&core_criterio::registry())
}

/// Criteria the engine applies in `module` under a profile (empty for "e060").
#[pyfunction]
fn criterio_for_module(module: &str, criterio: &str) -> PyResult<String> {
    dump(&core_criterio::for_module(module, profile(criterio)?))
}

/// Criteria of `module` that stay open in the source (not applied), under a profile.
#[pyfunction]
fn criterio_pendientes(module: &str, criterio: &str) -> PyResult<String> {
    dump(&core_criterio::pendientes(module, profile(criterio)?))
}

/// Parameters of the engineer's criterion: cover, spacing list, bar tables, factors, arrangements and
/// combinations. Python adapters read them from here instead of repeating them.
#[pyfunction]
fn criterio_params() -> PyResult<String> {
    use core_criterio::{BARRAS, Etapa, bar_area};
    let bars: Vec<serde_json::Value> = BARRAS
        .iter()
        .map(|(d, dia, _)| {
            serde_json::json!({
                "designation": d,
                "diameter": dia,
                "predim": bar_area(d, Etapa::Predim),
                "final": bar_area(d, Etapa::Final),
            })
        })
        .collect();
    dump(&serde_json::json!({
        "recubrimiento_cm": core_criterio::RECUBRIMIENTO_CM,
        "espaciamientos_cm": core_criterio::ESPACIAMIENTOS_CM,
        "factor_redundante": core_criterio::FACTOR_REDUNDANTE,
        "libre_max_restringidas_cm": core_criterio::LIBRE_MAX_RESTRINGIDAS_CM,
        "rho_v_alma": core_criterio::RHO_V_ALMA,
        "barras": bars,
        "arreglos_nucleo": core_criterio::arreglos_nucleo(),
        "combinaciones": core_criterio::combinaciones(),
    }))
}

/// Forces of a redundant wall multiplied by 1.25 (CRIT-00-§6); unchanged when `redundante` is false.
#[pyfunction]
fn apply_redundancy(forces: &str, redundante: bool) -> PyResult<String> {
    let rows: Vec<PierForce> = parse("pier forces", forces)?;
    dump(&core_criterio::apply_redundancy(&rows, redundante))
}

/// The predimensioning sheet of the engineer end to end (CRIT-01 and CRIT-02).
#[pyfunction]
fn predim_nucleo(input: &str) -> PyResult<String> {
    let i: core_criterio::PredimNucleoIn = parse("predim_nucleo input", input)?;
    dump(&core_criterio::predim_nucleo(&i))
}

/// Notation of a spacing in drawings: `kind` "web" (0.175) or "tie" (.10); spacing in cm.
#[pyfunction]
fn spacing_label(spacing_cm: f64, kind: &str) -> PyResult<String> {
    match kind {
        "web" => Ok(core_criterio::spacing_label_m(spacing_cm)),
        "tie" => Ok(core_criterio::tie_spacing_label(spacing_cm)),
        other => Err(PyValueError::new_err(format!("invalid kind: {other}"))),
    }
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
    m.add_function(wrap_pyfunction!(drift_check, m)?)?;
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
    m.add_function(wrap_pyfunction!(criterio_registry, m)?)?;
    m.add_function(wrap_pyfunction!(criterio_for_module, m)?)?;
    m.add_function(wrap_pyfunction!(criterio_pendientes, m)?)?;
    m.add_function(wrap_pyfunction!(criterio_params, m)?)?;
    m.add_function(wrap_pyfunction!(apply_redundancy, m)?)?;
    m.add_function(wrap_pyfunction!(predim_nucleo, m)?)?;
    m.add_function(wrap_pyfunction!(spacing_label, m)?)?;
    opt::register(m)?;
    Ok(())
}
