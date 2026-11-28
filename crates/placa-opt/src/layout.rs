//! Cost-ordered search over candidate sections.

use std::collections::BTreeSet;

use placa_core::check::{PierForce, SignConvention, verify};
use placa_core::section::{Material, Section};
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

fn evaluate(
    c: &Candidate,
    mat: &Material,
    forces: &[PierForce],
    signs: &[SignConvention],
    stop_on_fail: bool,
) -> Evaluation {
    let mut per_sign = Vec::with_capacity(signs.len());
    for &sign in signs {
        let v = verify(&c.section, mat, forces, sign);
        let passes = v.passes();
        per_sign.push(SignResult {
            sign,
            passes,
            max_demand_capacity: v.max_demand_capacity(),
        });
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
    for c in ordered {
        let e = evaluate(
            c,
            material,
            forces,
            &unique_signs,
            strategy == Strategy::CostOrdered,
        );
        let passed = e.passes;
        table.push(e);
        if passed && best.is_none() {
            best = table.last().cloned();
            if strategy == Strategy::CostOrdered {
                break;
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
