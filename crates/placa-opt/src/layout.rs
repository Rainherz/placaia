//! Cost-ordered search over candidate sections.

use std::collections::BTreeSet;

use placa_core::check::{PierForce, SignConvention, summarize};
use placa_core::interaction::{Axis, interaction};
use placa_core::section::{Material, Section};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::error::OptError;

/// One reinforcement layout under consideration. `cost` is in any consistent unit (e.g. kg of steel).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Candidate {
    pub id: String,
    pub cost: f64,
    pub section: Section,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Strategy {
    /// Verify candidates from cheapest to most expensive and stop at the first that passes.
    CostOrdered,
    /// Verify every candidate and return the full table.
    Exhaustive,
}

/// Outcome of one sign convention for one candidate.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SignResult {
    pub sign: SignConvention,
    pub passes: bool,
    #[serde(serialize_with = "placa_core::check::serialize_dc")]
    pub max_demand_capacity: f64,
}

/// Outcome of one candidate across the requested sign conventions.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Evaluation {
    pub id: String,
    pub cost: f64,
    /// True only when every evaluated sign passes.
    pub passes: bool,
    /// Worst demand/capacity over the evaluated signs.
    #[serde(serialize_with = "placa_core::check::serialize_dc")]
    pub max_demand_capacity: f64,
    /// Signs in the order requested. Under `CostOrdered` a failing candidate stops at the first
    /// failing sign, so later signs are absent from its entry.
    pub per_sign: Vec<SignResult>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Optimization {
    pub strategy: Strategy,
    /// Cheapest passing candidate (ties broken by id), if any.
    pub best: Option<Evaluation>,
    /// Number of candidates verified.
    pub evaluated: usize,
    /// Number of candidates supplied.
    pub total: usize,
    /// Evaluations in (cost, id) order: every candidate for `Exhaustive`, the verified prefix for
    /// `CostOrdered`.
    pub table: Vec<Evaluation>,
}

/// Candidates verified per parallel batch of a cost-ordered search. A constant, never derived from the number
/// of threads: the batch only decides how much work may be wasted past the first pass, not the result.
const BATCH: usize = 64;

fn evaluate(
    c: &Candidate,
    mat: &Material,
    forces: &[PierForce],
    signs: &[SignConvention],
    stop_on_fail: bool,
) -> Evaluation {
    // The diagrams depend on the section and the material only, so one pair serves every sign.
    let strong = interaction(&c.section, mat, Axis::Strong);
    let weak = interaction(&c.section, mat, Axis::Weak);
    let mut per_sign = Vec::with_capacity(signs.len());
    for &sign in signs {
        let (passes, worst) = summarize(&strong, &weak, forces, sign);
        per_sign.push(SignResult { sign, passes, max_demand_capacity: worst });
        if stop_on_fail && !passes {
            break;
        }
    }
    Evaluation {
        id: c.id.clone(),
        cost: c.cost,
        passes: per_sign.iter().all(|s| s.passes) && per_sign.len() == signs.len(),
        max_demand_capacity: per_sign
            .iter()
            .map(|s| s.max_demand_capacity)
            .fold(0.0, f64::max),
        per_sign,
    }
}

/// Outcome of one sign convention on one set of force rows, as [`evaluate_many`] reports it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SignOutcome {
    /// Every row of the set passes the P-M check under this sign.
    pub passes: bool,
    /// Worst demand/capacity ratio over the rows of the set.
    #[serde(serialize_with = "placa_core::check::serialize_dc")]
    pub max_demand_capacity: f64,
}

/// Verifies every candidate against every set of force rows under every sign convention, in parallel.
///
/// Returns `[candidate][force set][sign]` in the order given (signs are NOT de-duplicated here, so the index
/// is the position in `signs`). Each candidate's interaction diagrams are built once and serve all the sets
/// and signs, which is what makes checking one layout against many stories cheap. Every number is the one
/// `placa_core::check::verify` gives for that candidate, set and sign; candidates are independent and the
/// output keeps their order, so the result does not depend on the number of threads.
pub fn evaluate_many(
    candidates: &[Candidate],
    force_sets: &[Vec<PierForce>],
    material: &Material,
    signs: &[SignConvention],
) -> Result<Vec<Vec<Vec<SignOutcome>>>, OptError> {
    if signs.is_empty() {
        return Err(OptError::NoSigns);
    }
    if force_sets.is_empty() || force_sets.iter().any(|f| f.is_empty()) {
        return Err(OptError::NoForces);
    }
    Ok(candidates
        .par_iter()
        .map(|c| {
            let strong = interaction(&c.section, material, Axis::Strong);
            let weak = interaction(&c.section, material, Axis::Weak);
            force_sets
                .iter()
                .map(|forces| {
                    signs
                        .iter()
                        .map(|&sign| {
                            let (passes, worst) = summarize(&strong, &weak, forces, sign);
                            SignOutcome { passes, max_demand_capacity: worst }
                        })
                        .collect()
                })
                .collect()
        })
        .collect())
}

/// Finds the cheapest candidate that passes `verify` for every sign convention in `signs`.
///
/// Candidates are ordered by `(cost, id)`; identical ids are rejected, so the order is total and
/// the result does not depend on the order of `candidates`. `signs` is de-duplicated keeping the
/// first occurrence.
pub fn optimize(
    candidates: &[Candidate],
    forces: &[PierForce],
    material: &Material,
    signs: &[SignConvention],
    strategy: Strategy,
) -> Result<Optimization, OptError> {
    if signs.is_empty() {
        return Err(OptError::NoSigns);
    }
    if forces.is_empty() {
        return Err(OptError::NoForces);
    }
    let mut seen = BTreeSet::new();
    for c in candidates {
        if !c.cost.is_finite() || c.cost < 0.0 {
            return Err(OptError::InvalidCost(c.id.clone()));
        }
        if !seen.insert(c.id.as_str()) {
            return Err(OptError::DuplicateId(c.id.clone()));
        }
    }
    let mut unique_signs: Vec<SignConvention> = Vec::with_capacity(signs.len());
    for s in signs {
        if !unique_signs.contains(s) {
            unique_signs.push(*s);
        }
    }

    let mut ordered: Vec<&Candidate> = candidates.iter().collect();
    ordered.sort_by(|a, b| a.cost.total_cmp(&b.cost).then_with(|| a.id.cmp(&b.id)));

    let mut table = Vec::new();
    let mut best = None;
    // Batches of candidates are verified in parallel and consumed in cost order, stopping at the first
    // pass under `CostOrdered`: the table and `evaluated` are those of a sequential search, whatever the
    // number of threads (work done past the first pass is discarded).
    let cost_ordered = strategy == Strategy::CostOrdered;
    'search: for batch in ordered.chunks(BATCH) {
        let evaluated: Vec<Evaluation> = batch
            .par_iter()
            .map(|c| evaluate(c, material, forces, &unique_signs, cost_ordered))
            .collect();
        for e in evaluated {
            let passed = e.passes;
            table.push(e);
            if passed && best.is_none() {
                best = table.last().cloned();
                if cost_ordered {
                    break 'search;
                }
            }
        }
    }
    Ok(Optimization {
        strategy,
        best,
        evaluated: table.len(),
        total: candidates.len(),
        table,
    })
}
