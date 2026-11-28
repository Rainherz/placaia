//! Flexo-compression check of every ETABS pier-force row against both interaction diagrams.

use serde::{Deserialize, Serialize};

use crate::interaction::{interaction, Axis, Diagram};
use crate::section::{Material, Section};

/// One row of the ETABS "Pier Forces" table (tonf, tonf·m). ETABS P is negative in compression.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PierForce {
    pub story: String,
    pub pier: String,
    pub combo: String,
    pub location: String,
    pub p: f64,
    pub v2: f64,
    pub v3: f64,
    pub t: f64,
    pub m2: f64,
    pub m3: f64,
}

/// How ETABS moment signs map onto the section drawn in CSiCOL.
/// Must be confirmed by the engineer: the C-section is asymmetric, so it changes the result.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignConvention {
    AsExported,
    Inverted,
}

impl SignConvention {
    fn factor(self) -> f64 {
        match self {
            SignConvention::AsExported => 1.0,
            SignConvention::Inverted => -1.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct AxisCheck {
    pub mu: f64,
    pub capacity: f64,
    pub demand_capacity: f64,
    pub inside: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Check {
    pub force: PierForce,
    /// Factored axial load, compression positive (tonf).
    pub pu: f64,
    pub strong: AxisCheck,
    pub weak: AxisCheck,
}

impl Check {
    pub fn passes(&self) -> bool {
        self.strong.inside && self.weak.inside
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Verification {
    pub strong: Diagram,
    pub weak: Diagram,
    pub checks: Vec<Check>,
}

impl Verification {
    pub fn failures(&self) -> impl Iterator<Item = &Check> {
        self.checks.iter().filter(|c| !c.passes())
    }
    pub fn passes(&self) -> bool {
        self.failures().next().is_none()
    }
    pub fn max_demand_capacity(&self) -> f64 {
        self.checks
            .iter()
            .map(|c| c.strong.demand_capacity.max(c.weak.demand_capacity))
            .fold(0.0, f64::max)
    }
}

fn check_axis(d: &Diagram, mu: f64, pu: f64) -> AxisCheck {
    let sign = if mu < 0.0 { -1.0 } else { 1.0 };
    let capacity = d.design_capacity(pu, sign);
    let inside = d.contains(mu, pu);
    let ratio = if capacity > 0.0 { mu.abs() / capacity } else if inside { 0.0 } else { f64::INFINITY };
    // A point outside the polygon is never reported below 1, even where the crossing is ambiguous.
    let demand_capacity = if inside { ratio } else { ratio.max(1.0001) };
    AxisCheck { mu, capacity, demand_capacity, inside }
}

pub fn verify(sec: &Section, mat: &Material, forces: &[PierForce], sign: SignConvention) -> Verification {
    let strong = interaction(sec, mat, Axis::Strong);
    let weak = interaction(sec, mat, Axis::Weak);
    let k = sign.factor();
    let checks = forces
        .iter()
        .map(|f| {
            let pu = -f.p;
            Check {
                force: f.clone(),
                pu,
                strong: check_axis(&strong, k * f.m3, pu),
                weak: check_axis(&weak, k * f.m2, pu),
            }
        })
        .collect();
    Verification { strong, weak, checks }
}
