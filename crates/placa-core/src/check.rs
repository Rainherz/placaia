//! Flexo-compression check of every ETABS pier-force row against both interaction diagrams.

use serde::{Deserialize, Serialize, Serializer};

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

/// Value written to JSON in place of a non-finite demand/capacity ratio (a combination with no
/// capacity at all, e.g. Pu beyond the pure-compression limit). `serde_json` would write `null`
/// for an infinite `f64`, which crashes every consumer, so the wire format carries this large
/// finite cap together with an explicit `out_of_range` flag; it always fails the check.
pub const DC_CAP: f64 = 999.0;

/// `serialize_with` helper: finite ratios as they are, non-finite ones as [`DC_CAP`].
pub fn serialize_dc<S: Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
    s.serialize_f64(if v.is_finite() { *v } else { DC_CAP })
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct AxisCheck {
    pub mu: f64,
    pub capacity: f64,
    #[serde(serialize_with = "serialize_dc")]
    pub demand_capacity: f64,
    pub inside: bool,
    /// The axial load is beyond the design range: no moment capacity exists (ratio is infinite).
    pub out_of_range: bool,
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
    AxisCheck { mu, capacity, demand_capacity, inside, out_of_range: !demand_capacity.is_finite() }
}

pub fn verify(sec: &Section, mat: &Material, forces: &[PierForce], sign: SignConvention) -> Verification {
    let strong = interaction(sec, mat, Axis::Strong);
    let weak = interaction(sec, mat, Axis::Weak);
    verify_with(strong, weak, forces, sign)
}

/// [`verify`] on diagrams that were already computed. The diagrams depend only on the section and the
/// material, never on the forces or the sign convention (a sign only flips the moments), so a caller that
/// checks several signs or several force sets of one section builds them once and gets exactly the numbers
/// `verify` would give.
pub fn verify_with(strong: Diagram, weak: Diagram, forces: &[PierForce], sign: SignConvention) -> Verification {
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

/// Outcome of checking a set of force rows against already computed diagrams: whether every row passes and
/// the worst demand/capacity ratio. Same numbers as `verify_with(..).passes()` / `.max_demand_capacity()`
/// without allocating the per-row checks.
pub fn summarize(strong: &Diagram, weak: &Diagram, forces: &[PierForce], sign: SignConvention) -> (bool, f64) {
    let k = sign.factor();
    let (mut passes, mut worst) = (true, 0.0_f64);
    for f in forces {
        let pu = -f.p;
        let s = check_axis(strong, k * f.m3, pu);
        let w = check_axis(weak, k * f.m2, pu);
        passes &= s.inside && w.inside;
        worst = worst.max(s.demand_capacity.max(w.demand_capacity));
    }
    (passes, worst)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::section::{Bar, Rect};

    #[test]
    fn uniaxial_without_capacity_serialises_a_finite_capped_ratio_and_a_flag() {
        let sec = Section {
            rects: vec![Rect { x: 0.0, y: 0.0, w: 30.0, h: 300.0 }],
            bars: (0..6)
                .map(|i| Bar { x: 6.0, y: 6.0 + 57.6 * i as f64, area: 2.84, designation: "3/4\"".into() })
                .collect(),
            web: None,
        };
        let mat = Material { fc: 280.0, fy: 4200.0 };
        let f = PierForce {
            story: "N1".into(), pier: "P".into(), combo: "C".into(), location: "Bottom".into(),
            p: -1e5, v2: 0.0, v3: 0.0, t: 0.0, m2: 1.0, m3: 1.0,
        };
        let v = verify(&sec, &mat, &[f], SignConvention::AsExported);
        assert!(!v.passes() && v.max_demand_capacity().is_infinite());
        let j = serde_json::to_value(&v).unwrap();
        assert_eq!(j["checks"][0]["strong"]["demand_capacity"].as_f64(), Some(DC_CAP));
        assert_eq!(j["checks"][0]["strong"]["out_of_range"], true);
    }

    #[test]
    fn shared_diagrams_and_the_summary_give_the_numbers_of_verify() {
        let sec = Section {
            rects: vec![Rect { x: 0.0, y: 0.0, w: 25.0, h: 300.0 }],
            bars: (0..12)
                .flat_map(|i| {
                    let y = 6.0 + 288.0 * i as f64 / 11.0;
                    [6.0, 19.0].map(|x| Bar { x, y, area: 1.99, designation: "5/8\"".into() })
                })
                .collect(),
            web: None,
        };
        let mat = Material { fc: 210.0, fy: 4200.0 };
        let rows: Vec<PierForce> = [(-80.0, 3.0, 150.0), (-300.0, 1.0, 900.0), (20.0, 0.5, 60.0)]
            .iter()
            .map(|&(p, m2, m3)| PierForce {
                story: "N1".into(), pier: "P".into(), combo: "C".into(), location: "Bottom".into(),
                p, v2: 0.0, v3: 0.0, t: 0.0, m2, m3,
            })
            .collect();
        for sign in [SignConvention::AsExported, SignConvention::Inverted] {
            let v = verify(&sec, &mat, &rows, sign);
            let shared = verify_with(interaction(&sec, &mat, Axis::Strong), interaction(&sec, &mat, Axis::Weak), &rows, sign);
            assert_eq!(v.checks, shared.checks);
            let (passes, worst) = summarize(&v.strong, &v.weak, &rows, sign);
            assert_eq!(passes, v.passes());
            assert_eq!(worst.to_bits(), v.max_demand_capacity().to_bits());
        }
    }
}
