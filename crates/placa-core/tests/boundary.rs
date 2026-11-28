//! Boundary elements and confinement. Formula tests use the exact numbers of the office
//! template `P1a.xlsx` (sheet "M. Rectangulares"); the integration test uses the real P1A wall.

use placa_core::{
    boundary::{
        BoundaryInput, End, boundary_length, c_limit, check_boundaries, neutral_axis_depth,
    },
    check::{PierForce, SignConvention},
    confinement::{ConfinementInput, design_confinement, rho_min_end, so},
    interaction::Axis,
    section::{Material, Section},
};
use serde::Deserialize;

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a");

#[derive(Deserialize)]
struct SectionFile {
    material: Material,
    #[serde(flatten)]
    section: Section,
}

fn load<T: for<'de> Deserialize<'de>>(name: &str) -> T {
    serde_json::from_str(&std::fs::read_to_string(format!("{FIXTURES}/{name}")).unwrap()).unwrap()
}

fn close(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

// ---- formulas pinned to the office template ----

#[test]
fn c_limit_matches_template() {
    // lm 595 cm, δu 21.24 cm, hm 37.25 m -> 173.915 cm
    assert!(close(c_limit(595.0, 21.24, 37.25), 173.9152, 1e-3));
    // δu/hm is never taken below 0.005
    assert!(close(c_limit(595.0, 1.0, 37.25), 595.0 / 3.0, 1e-9));
}

#[test]
fn boundary_length_matches_template() {
    assert!(close(boundary_length(183.8296, 595.0), 124.3296, 1e-4));
    assert!(close(boundary_length(100.0, 595.0), 50.0, 1e-12));
}

#[test]
fn rho_min_end_matches_template() {
    assert!(close(
        rho_min_end(&Material {
            fc: 350.0,
            fy: 4200.0
        }),
        0.0071270,
        1e-6
    ));
}

#[test]
fn so_follows_hx_and_is_bounded() {
    assert!(close(so(20.0), 15.0, 1e-12)); // 10 + 15/3 = 15
    assert!(close(so(10.0), 15.0, 1e-12)); // template gives 18.33; E.060/ACI cap it at 15
    assert!(close(so(35.0), 10.0, 1e-12));
}

#[test]
fn confinement_core_30x80_matches_template() {
    let mat = Material {
        fc: 350.0,
        fy: 4200.0,
    };
    let r = design_confinement(&ConfinementInput {
        b: 30.0,
        h: 80.0,
        cover_to_tie: 2.0,
        db_long: 1.905,
        hx: 10.0,
        tie_area: 1.27,
        material: mat,
    });
    assert!(close(r.s_max, 10.0, 1e-9));
    assert_eq!(r.s, 10.0);
    // Ash along each direction: the template's Av1 / Av2
    assert!(close(r.ash_across_b.0, 1.3947, 1e-4) && close(r.ash_across_b.1, 1.95, 1e-9));
    assert!(close(r.ash_across_h.0, 4.0769, 1e-4) && close(r.ash_across_h.1, 5.70, 1e-9));
    assert_eq!((r.legs_across_b, r.legs_across_h), (2, 5));
}

// ---- strain compatibility and the real P1A wall ----

fn p1a() -> (Section, Material) {
    let f: SectionFile = load("section.json");
    (f.section, f.material)
}

#[test]
fn neutral_axis_depth_balances_axial_load() {
    let (sec, mat) = p1a();
    for pn in [0.0, 500.0, 1500.0, 3000.0] {
        let c = neutral_axis_depth(&sec, &mat, Axis::Strong, End::High, pn).expect("solution");
        let back = placa_core::interaction::nominal_point(&sec, &mat, Axis::Strong, End::High, c);
        assert!(close(back.0, pn, 0.5), "P at c={c}: {} vs {pn}", back.0);
    }
    // More compression -> deeper neutral axis
    let c1 = neutral_axis_depth(&sec, &mat, Axis::Strong, End::Low, 500.0).unwrap();
    let c2 = neutral_axis_depth(&sec, &mat, Axis::Strong, End::Low, 1500.0).unwrap();
    assert!(c2 > c1);
    // Beyond pure compression there is no solution
    assert!(neutral_axis_depth(&sec, &mat, Axis::Strong, End::Low, 1e6).is_none());
}

#[test]
fn p1a_boundary_check_is_consistent() {
    let (sec, mat) = p1a();
    let forces: Vec<PierForce> = load("pier_forces.json");
    let n1: Vec<PierForce> = forces
        .into_iter()
        .filter(|f| f.story == "N1" && f.location == "Bottom")
        .collect();
    let input = BoundaryInput {
        delta_u: 21.24,
        hm: 37.25,
    };
    let ends = check_boundaries(&sec, &mat, &n1, SignConvention::AsExported, &input);
    assert_eq!(ends.len(), 2);
    let lm = 595.0;
    for e in &ends {
        assert!(close(e.c_limit, 173.9152, 1e-3));
        assert_eq!(e.needs_by_displacement, e.c_max >= e.c_limit);
        assert_eq!(e.needs_by_stress, e.stress_max >= 0.2 * mat.fc);
        assert!(close(e.length, boundary_length(e.c_max, lm), 1e-9));
        // ρ of the end zone uses the bars within 0.15·lm of that end over (web × 0.15·lm)
        let zone = 0.15 * lm;
        let a: f64 = sec
            .bars
            .iter()
            .filter(|b| match e.end {
                End::Low => b.y <= zone,
                End::High => b.y >= lm - zone,
            })
            .map(|b| b.area)
            .sum();
        assert!(close(e.rho_end, a / (30.0 * zone), 1e-9));
        assert_eq!(e.rho_ok, e.rho_end >= rho_min_end(&mat));
        assert!(e.governing.is_some());
    }
}

// ---- ends without a special boundary element (E.060 21.9.7.6) ----

use placa_core::confinement::EndDetail;
use placa_core::section::{Bar, Rect};

/// 35 x 200 cm wall (P4-like): cores of `core_bar` (area, cm²) at 15 cm over 60 cm at each end in two
/// layers, web 3/8" at 20 cm. Section y runs along the wall length.
fn wall_35x200(core_area: f64) -> (Section, Material) {
    let mut bars = Vec::new();
    let mut add = |y: f64, area: f64| {
        for x in [6.0, 29.0] {
            bars.push(Bar {
                x,
                y,
                area,
                designation: String::new(),
            });
        }
    };
    for k in 0..4 {
        add(6.0 + 15.0 * k as f64, core_area);
        add(194.0 - 15.0 * k as f64, core_area);
    }
    for k in 0..6 {
        add(66.0 + 20.0 * k as f64, 0.71);
    }
    (
        Section {
            rects: vec![Rect {
                x: 0.0,
                y: 0.0,
                w: 35.0,
                h: 200.0,
            }],
            bars,
            web: None,
        },
        Material {
            fc: 210.0,
            fy: 4200.0,
        },
    )
}

fn row(p: f64, m3: f64) -> PierForce {
    PierForce {
        story: "N3".into(),
        pier: "P4".into(),
        combo: "C1".into(),
        location: "Bottom".into(),
        p,
        v2: 20.0,
        v3: 0.0,
        t: 0.0,
        m2: 0.0,
        m3,
    }
}

#[test]
fn light_demand_ends_get_ordinary_ties_when_the_end_ratio_exceeds_2_8_over_fy() {
    // E.060 21.9.7.6: 4 bars 5/8" (7.96 cm²) in the 30 cm end zone of 35 cm: rho = 0.00758 > 2.8/411.88 = 0.0068
    let (sec, mat) = wall_35x200(1.99);
    let ends = check_boundaries(
        &sec,
        &mat,
        &[row(-60.0, 40.0)],
        SignConvention::AsExported,
        &BoundaryInput {
            delta_u: 4.0,
            hm: 20.0,
        },
    );
    assert_eq!(ends.len(), 2);
    for e in &ends {
        assert!(
            !e.needs_special && !e.needs_by_displacement && !e.needs_by_stress,
            "{e:?}"
        );
        assert!(close(e.rho_end, 7.96 / (35.0 * 30.0), 1e-9));
        assert!(close(e.rho_limit, 2.8 / (4200.0 * 0.0980665), 1e-12));
        assert_eq!(
            (e.detail, e.tie_spacing_max),
            (EndDetail::Ordinary, Some(20.0))
        );
    }
}

#[test]
fn light_demand_ends_with_light_steel_get_no_confinement() {
    // E.060 21.9.7.6: 4 bars 1/2" (5.16 cm²): rho = 0.00491 <= 0.0068 -> only the web's horizontal bars
    let (sec, mat) = wall_35x200(1.29);
    let ends = check_boundaries(
        &sec,
        &mat,
        &[row(-60.0, 40.0)],
        SignConvention::AsExported,
        &BoundaryInput {
            delta_u: 4.0,
            hm: 20.0,
        },
    );
    assert!(
        ends.iter()
            .all(|e| e.detail == EndDetail::None && e.tie_spacing_max.is_none())
    );
}

#[test]
fn the_compressed_end_that_needs_a_boundary_element_stays_special() {
    // 150 tonf·m with 60 tonf: extreme-fibre stress 72 kg/cm² >= 0.2 f'c = 42 at the high end only.
    let (sec, mat) = wall_35x200(1.99);
    let ends = check_boundaries(
        &sec,
        &mat,
        &[row(-60.0, 150.0)],
        SignConvention::AsExported,
        &BoundaryInput {
            delta_u: 4.0,
            hm: 20.0,
        },
    );
    let high = ends.iter().find(|e| e.end == End::High).unwrap();
    let low = ends.iter().find(|e| e.end == End::Low).unwrap();
    assert!(
        high.needs_special && high.detail == EndDetail::Special && high.tie_spacing_max.is_none()
    );
    assert!(!low.needs_special && low.detail == EndDetail::Ordinary);
}
