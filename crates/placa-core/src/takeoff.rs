//! Steel take-off (metrado) of a wall story group: longitudinal bars, horizontal shear
//! reinforcement and confinement ties, by weight. Only quantities are computed here; the
//! reinforcement itself (bars, spacings, ties) comes from the engine's design results.
//!
//! Weights use 7850 kg/m³ (0.785 kg per cm² of bar per metre). Laps, hooks and waste are a
//! single factor the engineer sets (`waste`, e.g. 0.07 for 7 %).

use serde::{Deserialize, Serialize};

use crate::confinement::EndDetail;

/// kg per metre of bar for each cm² of cross-section (7850 kg/m³).
pub const KG_PER_CM2_M: f64 = 0.785;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HorizontalSteel {
    /// Story height (m) over which this horizontal reinforcement is placed.
    pub height: f64,
    /// Area of one bar (cm²), spacing (cm) and number of curtains.
    pub bar_area: f64,
    pub spacing: f64,
    pub layers: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoreTies {
    /// What the core gets: special hoops and crossties, ordinary ties (a perimeter hoop at the
    /// spacing given) or nothing; a core with no ties weighs no steel and its other fields are
    /// not read. Defaults to special.
    #[serde(default)]
    pub kind: EndDetail,
    /// Hoop perimeter (cm) and crossties: count and length of each (cm).
    pub hoop_perimeter: f64,
    pub crossties: u32,
    pub crosstie_length: f64,
    /// Tie bar area (cm²) and spacing (cm) along the height.
    pub bar_area: f64,
    pub spacing: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TakeoffInput {
    /// Total area of longitudinal bars (cm²) and group height (m).
    pub longitudinal_area: f64,
    pub height: f64,
    /// Horizontal bar length across the wall (m), usually the total wall length.
    pub horizontal_length: f64,
    pub horizontal: Vec<HorizontalSteel>,
    pub cores: Vec<CoreTies>,
    /// Concrete area of the section (cm²), for the concrete volume and the kg/m³ ratio.
    pub concrete_area: f64,
    /// Extra for laps, hooks and waste (fraction).
    #[serde(default)]
    pub waste: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Takeoff {
    pub longitudinal_kg: f64,
    pub horizontal_kg: f64,
    /// Ties of all cores: `confinement_special_kg` plus `confinement_ordinary_kg`.
    pub confinement_kg: f64,
    pub confinement_special_kg: f64,
    pub confinement_ordinary_kg: f64,
    pub net_kg: f64,
    pub total_kg: f64,
    pub concrete_m3: f64,
    /// Steel per cubic metre of concrete (kg/m³), with waste.
    pub kg_per_m3: f64,
}

pub fn takeoff(i: &TakeoffInput) -> Result<Takeoff, String> {
    let positive = [
        i.longitudinal_area,
        i.height,
        i.horizontal_length,
        i.concrete_area,
    ];
    if positive.iter().any(|v| !(v.is_finite() && *v > 0.0)) {
        return Err(
            "área de acero, altura, longitud y área de concreto deben ser positivas".into(),
        );
    }
    if !(i.waste.is_finite() && (0.0..1.0).contains(&i.waste)) {
        return Err("el desperdicio debe estar entre 0 y 1".into());
    }
    let longitudinal_kg = i.longitudinal_area * i.height * KG_PER_CM2_M;
    let mut horizontal_kg = 0.0;
    for h in &i.horizontal {
        if !(h.spacing > 0.0 && h.height >= 0.0 && h.bar_area > 0.0) {
            return Err("refuerzo horizontal inválido".into());
        }
        let bars = (h.height * 100.0 / h.spacing).floor() + 1.0;
        horizontal_kg += bars * h.layers as f64 * h.bar_area * i.horizontal_length * KG_PER_CM2_M;
    }
    let (mut confinement_special_kg, mut confinement_ordinary_kg) = (0.0, 0.0);
    for c in &i.cores {
        if c.kind == EndDetail::None {
            continue;
        }
        if !(c.spacing > 0.0 && c.bar_area > 0.0 && c.hoop_perimeter > 0.0) {
            return Err("estribos de núcleo inválidos".into());
        }
        let sets = (i.height * 100.0 / c.spacing).floor() + 1.0;
        let length_m = (c.hoop_perimeter + c.crossties as f64 * c.crosstie_length) / 100.0;
        let kg = sets * length_m * c.bar_area * KG_PER_CM2_M;
        match c.kind {
            EndDetail::Ordinary => confinement_ordinary_kg += kg,
            _ => confinement_special_kg += kg,
        }
    }
    let confinement_kg = confinement_special_kg + confinement_ordinary_kg;
    let net_kg = longitudinal_kg + horizontal_kg + confinement_kg;
    let total_kg = net_kg * (1.0 + i.waste);
    let concrete_m3 = i.concrete_area / 1e4 * i.height;
    Ok(Takeoff {
        longitudinal_kg,
        horizontal_kg,
        confinement_kg,
        confinement_special_kg,
        confinement_ordinary_kg,
        net_kg,
        total_kg,
        concrete_m3,
        kg_per_m3: total_kg / concrete_m3,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> TakeoffInput {
        TakeoffInput {
            longitudinal_area: 100.0, // cm²
            height: 3.0,              // m
            horizontal_length: 4.0,   // m
            horizontal: vec![HorizontalSteel {
                height: 3.0,
                bar_area: 0.71,
                spacing: 20.0,
                layers: 2,
            }],
            cores: vec![CoreTies {
                kind: EndDetail::Special,
                hoop_perimeter: 200.0,
                crossties: 2,
                crosstie_length: 30.0,
                bar_area: 0.71,
                spacing: 10.0,
            }],
            concrete_area: 30.0 * 400.0,
            waste: 0.0,
        }
    }

    #[test]
    fn longitudinal_weight_is_area_times_height_times_density() {
        let t = takeoff(&base()).unwrap();
        assert!((t.longitudinal_kg - 100.0 * 3.0 * 0.785).abs() < 1e-9); // 235.5 kg
    }

    #[test]
    fn horizontal_bars_are_counted_per_spacing_and_curtain() {
        // 300/20 + 1 = 16 bars per curtain, 2 curtains, 4 m each, 0.71 cm².
        let t = takeoff(&base()).unwrap();
        assert!((t.horizontal_kg - 16.0 * 2.0 * 4.0 * 0.71 * 0.785).abs() < 1e-9);
    }

    #[test]
    fn ties_include_hoop_and_crossties() {
        // 300/10 + 1 = 31 sets of (2.0 + 2·0.30) m of 0.71 cm².
        let t = takeoff(&base()).unwrap();
        assert!((t.confinement_kg - 31.0 * 2.6 * 0.71 * 0.785).abs() < 1e-9);
    }

    #[test]
    fn ordinary_ties_are_a_hoop_at_their_own_spacing_and_are_reported_apart() {
        // Same core as above but ordinary at 20 cm: 300/20 + 1 = 16 hoops of 2.0 m (no crossties).
        let mut input = base();
        input.cores[0].kind = EndDetail::Ordinary;
        input.cores[0].crossties = 0;
        input.cores[0].spacing = 20.0;
        let t = takeoff(&input).unwrap();
        assert!((t.confinement_ordinary_kg - 16.0 * 2.0 * 0.71 * 0.785).abs() < 1e-9);
        assert_eq!(t.confinement_special_kg, 0.0);
        assert!((t.confinement_kg - t.confinement_ordinary_kg).abs() < 1e-12);
    }

    #[test]
    fn a_core_without_ties_weighs_nothing_and_is_not_validated() {
        let mut input = base();
        input.cores.push(CoreTies {
            kind: EndDetail::None,
            hoop_perimeter: 0.0,
            crossties: 0,
            crosstie_length: 0.0,
            bar_area: 0.0,
            spacing: 0.0,
        });
        let with_none = takeoff(&input).unwrap();
        let without = takeoff(&base()).unwrap();
        assert!((with_none.confinement_kg - without.confinement_kg).abs() < 1e-12);
    }

    #[test]
    fn waste_and_ratio_follow_from_the_net_weight() {
        let t = takeoff(&TakeoffInput {
            waste: 0.07,
            ..base()
        })
        .unwrap();
        assert!((t.total_kg - t.net_kg * 1.07).abs() < 1e-9);
        assert!((t.concrete_m3 - 1.2 * 3.0).abs() < 1e-12);
        assert!((t.kg_per_m3 - t.total_kg / 3.6).abs() < 1e-9);
    }

    #[test]
    fn invalid_input_is_refused() {
        assert!(
            takeoff(&TakeoffInput {
                height: 0.0,
                ..base()
            })
            .is_err()
        );
        assert!(
            takeoff(&TakeoffInput {
                waste: 1.5,
                ..base()
            })
            .is_err()
        );
        let mut bad = base();
        bad.horizontal[0].spacing = 0.0;
        assert!(takeoff(&bad).is_err());
    }
}
