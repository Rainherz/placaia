//! Confinement ties of each end core, for the detail drawing (E.060 21.9.7.6 / 21.6.4).

use placa_core::{
    redesign::{zones, Zone},
    section::{Material, Section},
    ties::core_ties,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct SectionFile {
    material: Material,
    #[serde(flatten)]
    section: Section,
}

fn p1a() -> (Section, Material) {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a");
    let f: SectionFile = serde_json::from_str(&std::fs::read_to_string(format!("{dir}/section.json")).unwrap()).unwrap();
    (f.section, f.material)
}

#[test]
fn each_core_gets_ties_within_the_code_limits() {
    let (sec, mat) = p1a();
    let z = zones(&sec);
    let ties = core_ties(&sec, &mat, &z);
    assert_eq!(ties.iter().map(|t| t.zone).collect::<Vec<_>>(), vec![Zone::LowEnd, Zone::HighEnd]);
    for t in &ties {
        let db = placa_core::rebar::diameter(&t.smallest_bar).unwrap();
        // P1A cores turn the corner of the C: a stretch along the web and one in the flange
        assert_eq!(t.pieces.len(), 2, "{t:?}");
        for p in &t.pieces {
            let limit = (6.0 * db).min(p.b / 3.0).min(placa_core::confinement::so(p.hx));
            assert!(p.s <= limit + 1e-9 && p.s > 0.0, "{p:?}");
            assert_eq!((p.s / 2.5).fract(), 0.0, "spacing in 2.5 cm steps: {p:?}");
            assert!(p.legs_b >= 2 && p.legs_l >= 2, "{p:?}");
            assert!((p.b - 30.0).abs() < 1e-6, "confined across the 30 cm thickness: {p:?}");
            assert!(p.hx_ok && p.hx <= 15.0, "bars 10-12 cm apart: {p:?}");
        }
        assert_eq!(t.s, t.pieces.iter().map(|p| p.s).fold(f64::INFINITY, f64::min));
        assert!(t.legs_fit, "the legs fit on the core bars: {t:?}");
        for p in &t.pieces { assert!(p.legs_b <= p.rows_b && p.legs_l <= p.rows_l, "{p:?}"); }
    }
}

#[test]
fn larger_core_bars_allow_a_wider_spacing() {
    // 6·db governs a 30 cm core with small bars: 5/8" (1.59 cm) -> 9.5 cm -> 7.5; 1" -> 15.2 -> limited by b/3 = 10
    let (sec, mat) = p1a();
    let z = zones(&sec);
    let mut small = sec.clone();
    for (b, zone) in small.bars.iter_mut().zip(&z) {
        if *zone != Zone::Web { b.designation = "#5".into(); b.area = 1.99; }
    }
    let s_small = core_ties(&small, &mat, &z)[0].s;
    let s_big = core_ties(&sec, &mat, &z)[1].s; // the 1" core
    assert!(s_small < s_big, "{s_small} vs {s_big}");
}
