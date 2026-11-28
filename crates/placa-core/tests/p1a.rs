//! Golden tests against the real P1A wall (C-section, f'c 350, fy 4200).
//! Reference values come from the office files: CSiCOL `P1A 3.0.CDB` and the ETABS
//! Pier Forces export in `Diseño P1A.xlsx`.

use placa_core::{
    check::{verify, PierForce, SignConvention},
    interaction::{interaction, Axis},
    section::{Material, Section},
    shear::{design_shear, ShearInput},
};
use serde::Deserialize;

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a");

#[derive(Deserialize)]
struct SectionFile {
    material: Material,
    #[serde(flatten)]
    section: Section,
}

#[derive(Deserialize)]
struct CsicolPoint {
    p: f64,
    m: f64,
}

fn load<T: for<'de> Deserialize<'de>>(name: &str) -> T {
    let text = std::fs::read_to_string(format!("{FIXTURES}/{name}")).expect("fixture");
    serde_json::from_str(&text).expect("valid fixture json")
}

fn p1a() -> (Section, Material) {
    let f: SectionFile = load("section.json");
    (f.section, f.material)
}

#[test]
fn section_properties_match_csicol() {
    let (sec, _) = p1a();
    let p = sec.props();
    assert!((p.area - 20175.6).abs() < 0.1, "area {}", p.area);
    assert!((p.cx - 18.965).abs() < 0.01, "cx {}", p.cx);
    assert!((p.cy - 298.54).abs() < 0.01, "cy {}", p.cy);
    assert!((p.steel_area - 351.9).abs() < 0.1, "As {}", p.steel_area);
    assert_eq!(sec.bars.len(), 115);
    // CSiCOL reports Ixx = 712 362 112 cm⁴ (strong axis) and Iyy = 4 066 468.5 cm⁴
    assert!((sec.inertia(true) / 712_362_112.0 - 1.0).abs() < 1e-4, "Ixx {}", sec.inertia(true));
    assert!((sec.inertia(false) / 4_066_468.5 - 1.0).abs() < 1e-4, "Iyy {}", sec.inertia(false));
}

#[test]
fn beta1_follows_e060() {
    assert_eq!(placa_core::section::beta1(210.0), 0.85);
    assert!((placa_core::section::beta1(350.0) - 0.80).abs() < 1e-12);
    assert_eq!(placa_core::section::beta1(700.0), 0.65);
}

#[test]
fn axial_limits() {
    let (sec, mat) = p1a();
    let d = interaction(&sec, &mat, Axis::Strong);
    let p = sec.props();
    let p0 = (0.85 * mat.fc * (p.area - p.steel_area) + mat.fy * p.steel_area) / 1000.0;
    assert!((d.p0 - p0).abs() < 1e-9);
    assert!((d.phi_pn_max - 0.7 * 0.8 * p0).abs() < 1e-9);
    assert!((d.pt + mat.fy * p.steel_area / 1000.0).abs() < 1e-9);
}

#[test]
fn strong_axis_matches_csicol_within_tolerance() {
    let (sec, mat) = p1a();
    let d = interaction(&sec, &mat, Axis::Strong);
    let pts: Vec<CsicolPoint> = load("csicol_0deg.json");
    let errs: Vec<f64> = pts
        .iter()
        .filter(|q| (700.0..=4100.0).contains(&q.p) && q.m.abs() >= 500.0)
        .map(|q| {
            let m = d.design_capacity(q.p, q.m.signum());
            (m - q.m.abs()).abs() / q.m.abs()
        })
        .collect();
    assert!(errs.len() >= 8, "compared points: {}", errs.len());
    let mean = errs.iter().sum::<f64>() / errs.len() as f64;
    let max = errs.iter().cloned().fold(0.0, f64::max);
    assert!(mean < 0.015, "mean diff {mean}");
    assert!(max < 0.035, "max diff {max}");
}

#[test]
fn sign_convention_as_exported_leaves_two_n1_combos_outside() {
    let (sec, mat) = p1a();
    let forces: Vec<PierForce> = load("pier_forces.json");
    let r = verify(&sec, &mat, &forces, SignConvention::AsExported);
    assert_eq!(r.checks.len(), 90);
    let fails: Vec<_> = r.failures().collect();
    assert_eq!(fails.len(), 2);
    for f in &fails {
        assert_eq!(f.force.story, "N1");
        assert_eq!(f.force.location, "Bottom");
        assert!(["Comb2 Max", "Comb4 Max"].contains(&f.force.combo.as_str()), "{}", f.force.combo);
    }
    assert!((1.5..1.65).contains(&r.max_demand_capacity()), "max D/C {}", r.max_demand_capacity());
    assert!(!r.passes());
}

#[test]
fn sign_convention_inverted_passes_everything() {
    let (sec, mat) = p1a();
    let forces: Vec<PierForce> = load("pier_forces.json");
    let r = verify(&sec, &mat, &forces, SignConvention::Inverted);
    assert_eq!(r.failures().count(), 0);
    assert!(r.max_demand_capacity() < 0.85, "max D/C {}", r.max_demand_capacity());
    assert!(r.passes());
}

#[test]
fn in_plane_shear_n1_governing_combo() {
    let (sec, mat) = p1a();
    let forces: Vec<PierForce> = load("pier_forces.json");
    let g = forces
        .iter()
        .filter(|f| f.story == "N1")
        .max_by(|a, b| a.v2.abs().total_cmp(&b.v2.abs()))
        .unwrap();
    let d = interaction(&sec, &mat, Axis::Strong);
    let pu = -g.p;
    let mn = d.nominal_capacity(pu, g.m3.signum());
    let r = design_shear(&ShearInput {
        vua: g.v2.abs(),
        mua: g.m3.abs(),
        mn,
        r: 6.0,
        hm: 37.25,
        lm: 5.95,
        thickness: 30.0,
        material: mat,
        bar_area: 0.71,
        layers: 2,
        critical: None,
        web_area: None,
    });
    assert!((r.vu - 345.0).abs() < 2.0, "Vu {}", r.vu);
    assert!((r.alpha_c - 0.53).abs() < 1e-12);
    assert_eq!(r.spacing, 15.0);
    assert!(r.within_max_strength);
}

#[test]
fn rebar_table_uses_peruvian_bars() {
    use placa_core::rebar;
    assert_eq!(rebar::area("1\""), Some(5.10));
    assert_eq!(rebar::diameter("3/8\""), Some(0.95));
    assert_eq!(rebar::area("7/8\""), None);
}

#[test]
fn wall_shear_picks_the_governing_combination_of_the_story() {
    use placa_core::shear::{design_wall, WallShearParams};
    let (sec, mat) = p1a();
    let forces: Vec<PierForce> = load("pier_forces.json");
    let params = WallShearParams { story: "N1".into(), hm: 37.25, r: 6.0, bar: "3/8\"".into(), layers: 2 };
    let w = design_wall(&sec, &mat, &forces, SignConvention::AsExported, &params).unwrap();
    assert_eq!(w.governing.story, "N1");
    let max_v2 = forces.iter().filter(|f| f.story == "N1").map(|f| f.v2.abs()).fold(0.0, f64::max);
    assert_eq!(w.governing.v2.abs(), max_v2);
    assert!((w.result.vu - 345.0).abs() < 2.0, "Vu {}", w.result.vu);
    assert_eq!(w.result.spacing, 15.0);
    assert!((w.lm - 5.95).abs() < 1e-9 && (w.thickness - 30.0).abs() < 1e-9);

    let missing = WallShearParams { story: "N9".into(), ..params.clone() };
    assert!(design_wall(&sec, &mat, &forces, SignConvention::AsExported, &missing).is_err());
    let bad_bar = WallShearParams { bar: "7/8\"".into(), ..params };
    assert!(design_wall(&sec, &mat, &forces, SignConvention::AsExported, &bad_bar).is_err());
}
