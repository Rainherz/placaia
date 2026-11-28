//! Bindings for placa-opt. JSON in, JSON out, like the rest of the module.

use placa_core::check::{PierForce, SignConvention};
use placa_core::section::Material;
use placa_opt::{
    evaluate_many as opt_evaluate_many, group_stories as opt_group_stories, optimize as opt_optimize, Candidate, GroupCandidate, OptError, Strategy,
};
use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use serde::Deserialize;

use crate::{dump, parse};

fn opt_err(e: OptError) -> PyErr {
    PyValueError::new_err(e.to_string())
}

/// Cheapest candidate that passes every sign convention. `candidates` is
/// `[{"id", "cost", "section": {"rects", "bars"}}]`, `signs` is a list of "as_exported" /
/// "inverted", `strategy` is "cost_ordered" or "exhaustive".
#[pyfunction]
fn optimize(candidates: &str, forces: &str, material: &str, signs: &str, strategy: &str) -> PyResult<String> {
    let candidates: Vec<Candidate> = parse("candidates", candidates)?;
    let forces: Vec<PierForce> = parse("pier forces", forces)?;
    let material: Material = parse("material", material)?;
    let signs: Vec<SignConvention> = parse("sign conventions", signs)?;
    let strategy: Strategy = parse("strategy", &format!("\"{strategy}\""))?;
    let r = opt_optimize(&candidates, &forces, &material, &signs, strategy).map_err(opt_err)?;
    dump(&r)
}

/// Every candidate against every force set under every sign (see `placa_opt::evaluate_many`). `candidates`
/// is `[{"id", "cost", "section"}]`, `force_sets` is `[[pier force rows]]`; the result is
/// `[candidate][force set][sign] -> {"passes", "max_demand_capacity"}`, in the order given.
#[pyfunction]
fn evaluate_many(py: Python<'_>, candidates: &str, force_sets: &str, material: &str, signs: &str) -> PyResult<String> {
    let candidates: Vec<Candidate> = parse("candidates", candidates)?;
    let force_sets: Vec<Vec<PierForce>> = parse("force sets", force_sets)?;
    let material: Material = parse("material", material)?;
    let signs: Vec<SignConvention> = parse("sign conventions", signs)?;
    let r = py
        .detach(|| opt_evaluate_many(&candidates, &force_sets, &material, &signs))
        .map_err(opt_err)?;
    dump(&r)
}

#[derive(Deserialize)]
struct GroupInput {
    heights: Vec<f64>,
    candidates: Vec<GroupCandidate>,
    feasible: Vec<Vec<bool>>,
    max_groups: usize,
}

/// Exact story grouping. `input` is `{"heights": [m], "candidates": [{"id", "cost_per_m"}],
/// "feasible": [[bool]], "max_groups": int}`; the result is the grouping or JSON `null` when infeasible.
#[pyfunction]
fn group_stories(input: &str) -> PyResult<String> {
    let i: GroupInput = parse("grouping input", input)?;
    let r = opt_group_stories(&i.heights, &i.candidates, &i.feasible, i.max_groups).map_err(opt_err)?;
    dump(&r)
}

pub fn register(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(optimize, m)?)?;
    m.add_function(wrap_pyfunction!(group_stories, m)?)?;
    m.add_function(wrap_pyfunction!(evaluate_many, m)?)?;
    Ok(())
}
