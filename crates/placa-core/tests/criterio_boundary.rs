//! Engineer's criterion on boundary elements (CRIT-01 and CRIT-02-§3), on the P4A predimensioning
//! sheet of Proyecto_BIM: wall 30 x 180 cm, f'c 350, fy 4200, 6Ø5/8" at each end, web 3/8".

use placa_core::boundary::{BoundaryInput, End, check_boundaries, check_boundaries_with};
use placa_core::check::{PierForce, SignConvention};
use placa_core::criterio::{Criterio, TipoAdvertencia};
use placa_core::section::{Bar, Material, Rect, Section};

const MAT: Material = Material { fc: 350.0, fy: 4200.0 };

/// Section y runs along the wall length (cm). Two layers at x = 5 and 25 (cover 5).
fn p4a() -> Section {
    let mut bars = Vec::new();
    let mut add = |y: f64, area: f64| {
        for x in [5.0, 25.0] {
            bars.push(Bar { x, y, area, designation: String::new() });
        }
    };
    for y in [5.0, 15.0, 25.0] {
        add(y, 1.99); // 6 bars of 5/8" within 0.15·Lm = 27 cm of the low end
        add(180.0 - y, 1.99); // and of the high end
    }
    for k in 0..7 {
        add(45.0 + 15.0 * k as f64, 0.71); // 14 bars of 3/8" in the web: ρv = 0.00263
    }
    Section {
        rects: vec![Rect { x: 0.0, y: 0.0, w: 30.0, h: 180.0 }],
        bars,
        web: None,
    }
}

fn row(p: f64, m3: f64) -> PierForce {
    PierForce {
        story: "N1".into(),
        pier: "P4A".into(),
        combo: "COMB 3".into(),
        location: "Bottom".into(),
        p,
        v2: 20.0,
        v3: 0.0,
        t: 0.0,
        m2: 0.0,
        m3,
    }
}

const INPUT: BoundaryInput = BoundaryInput { delta_u: 4.6, hm: 34.5 };

#[test]
fn crit_01_s2_the_engine_uses_the_closed_form_c_of_the_sheet() {
    // P = -339.6 tonf (compression in ETABS) and a small moment: the high end is compressed.
    let ends = check_boundaries_with(
        &p4a(), &MAT, &[row(-339.6, 5.0)], SignConvention::AsExported, &INPUT, Criterio::Ingeniero,
    );
    let high = ends.iter().find(|e| e.end == End::High).unwrap();
    assert!((high.c_max - 51.26).abs() < 0.5, "c = {}", high.c_max);
    assert_eq!(high.criterio, Criterio::Ingeniero);
    // The strain-compatibility depth on the real section is kept beside it for the engineer.
    assert!(high.c_max_strain > 0.0 && (high.c_max_strain - high.c_max).abs() > 1e-6);
    let low = ends.iter().find(|e| e.end == End::Low).unwrap();
    assert_eq!(low.c_max, 0.0, "the low end is in tension for this combination");
}

#[test]
fn crit_01_s3a_displacement_limit_is_60_cm_and_c_below_it_does_not_ask_for_a_core() {
    let ends = check_boundaries_with(
        &p4a(), &MAT, &[row(-339.6, 5.0)], SignConvention::AsExported, &INPUT, Criterio::Ingeniero,
    );
    let high = ends.iter().find(|e| e.end == End::High).unwrap();
    assert!((high.c_limit - 60.0).abs() < 1e-9);
    assert!(!high.needs_by_displacement);
}

#[test]
fn crit_01_s3b_stress_of_0_2_fc_asks_for_a_core_even_when_c_does_not() {
    // Strong moment on the same P: σ = 62.9 + M·90/I exceeds 0.2·350 = 70 kg/cm².
    let ends = check_boundaries_with(
        &p4a(), &MAT, &[row(-339.6, 150.0)], SignConvention::AsExported, &INPUT, Criterio::Ingeniero,
    );
    let high = ends.iter().find(|e| e.end == End::High).unwrap();
    assert!(high.stress_max >= 70.0 && high.needs_by_stress);
    assert!(high.needs_special);
    // One criterion says yes and the other no: the criterion's open point is reported, not hidden.
    if !high.needs_by_displacement {
        assert!(high
            .advertencias
            .iter()
            .any(|a| a.criterio == "CRIT-01-§3.uno-basta" && a.tipo == TipoAdvertencia::Pendiente));
    }
}

#[test]
fn crit_01_s4_boundary_length_is_the_initial_one_rounded_up_to_5_cm() {
    let ends = check_boundaries_with(
        &p4a(), &MAT, &[row(-339.6, 5.0)], SignConvention::AsExported, &INPUT, Criterio::Ingeniero,
    );
    let high = ends.iter().find(|e| e.end == End::High).unwrap();
    let initial = (high.c_max / 2.0).max(high.c_max - 18.0);
    assert!((high.length_initial - initial).abs() < 1e-9);
    assert!((initial - 33.26).abs() < 0.5, "{initial}");
    assert_eq!(high.length, 35.0);
    assert!(high.advertencias.iter().any(|a| a.criterio == "CRIT-01-§4.leb-adoptada"));
    assert!(high.advertencias.iter().any(|a| a.criterio == "CRIT-01-§1.combinacion-critica"));
}

#[test]
fn crit_02_s3_edge_ratio_uses_the_zone_of_0_15_lm_and_1_6_sqrt_fc_over_fy() {
    let ends = check_boundaries_with(
        &p4a(), &MAT, &[row(-339.6, 5.0)], SignConvention::AsExported, &INPUT, Criterio::Ingeniero,
    );
    let high = ends.iter().find(|e| e.end == End::High).unwrap();
    // 11.94 cm² over 30 x 27 cm = 0.01474 >= 1.6·√350/4200 = 0.00713.
    assert!((high.rho_end - 11.94 / (30.0 * 27.0)).abs() < 1e-9);
    assert!(high.rho_ok);
}

#[test]
fn the_e060_profile_keeps_todays_answers_and_adds_no_warning() {
    let rows = [row(-339.6, 5.0), row(-120.0, -90.0)];
    let legacy = check_boundaries(&p4a(), &MAT, &rows, SignConvention::AsExported, &INPUT);
    let e060 = check_boundaries_with(&p4a(), &MAT, &rows, SignConvention::AsExported, &INPUT, Criterio::E060);
    assert_eq!(legacy, e060);
    for e in &e060 {
        assert!(e.advertencias.is_empty());
        assert_eq!((e.criterio, e.length_initial, e.c_max_strain), (Criterio::E060, e.length, e.c_max));
    }
}

#[test]
fn crit_01_s1_the_governing_combination_is_the_one_with_the_largest_c_and_it_is_said() {
    // Two combinations compress the high end: the sheet picks one by hand, the engine takes the larger c.
    let light = row(-120.0, 5.0);
    let heavy = PierForce { combo: "COMB 9".into(), ..row(-339.6, 5.0) };
    let ends = check_boundaries_with(
        &p4a(), &MAT, &[light, heavy], SignConvention::AsExported, &INPUT, Criterio::Ingeniero,
    );
    let high = ends.iter().find(|e| e.end == End::High).unwrap();
    assert_eq!(high.governing.as_deref(), Some("N1 COMB 9 Bottom"));
    assert!(high
        .advertencias
        .iter()
        .any(|a| a.criterio == "CRIT-01-§1.combinacion-critica" && a.tipo == TipoAdvertencia::Pendiente));
}

#[test]
fn crit_02_s5_every_combination_must_fall_inside_the_design_curve() {
    use placa_core::check::verify;
    // P4A section: a light combination is inside the curve at 0° and 90°, a huge moment is not.
    let inside = verify(&p4a(), &MAT, &[row(-100.0, 20.0)], SignConvention::AsExported);
    assert!(inside.passes());
    let outside = verify(&p4a(), &MAT, &[row(-100.0, 20.0), row(-100.0, 5000.0)], SignConvention::AsExported);
    assert!(!outside.passes() && outside.failures().count() == 1);
}

#[test]
fn crit_04_s1_an_l_section_is_verified_whole_on_both_axes() {
    use placa_core::check::verify;
    // L-shaped wall: a 30 x 180 web along y and a 30 x 90 flange along x, one bar per corner and end.
    let mut bars = Vec::new();
    for (x, y) in [(5.0, 5.0), (5.0, 175.0), (85.0, 5.0), (85.0, 25.0), (25.0, 175.0), (25.0, 5.0)] {
        bars.push(Bar { x, y, area: 1.99, designation: String::new() });
    }
    let l = Section {
        rects: vec![Rect { x: 0.0, y: 0.0, w: 30.0, h: 180.0 }, Rect { x: 30.0, y: 0.0, w: 60.0, h: 30.0 }],
        bars,
        web: None,
    };
    let r = verify(&l, &MAT, &[row(-60.0, 10.0)], SignConvention::AsExported);
    assert_eq!(r.checks.len(), 1);
    assert!(r.checks[0].strong.capacity > 0.0 && r.checks[0].weak.capacity > 0.0, "both axes checked");
}
