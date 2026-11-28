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
fn each_core_gets_ties_as_e060_21_9_7_6_asks() {
    let (sec, mat) = p1a();
    let z = zones(&sec);
    let ties = core_ties(&sec, &mat, &z);
    assert_eq!(ties.iter().map(|t| t.zone).collect::<Vec<_>>(), vec![Zone::LowEnd, Zone::HighEnd]);
    for t in &ties {
        let db = placa_core::rebar::diameter(&t.smallest_bar).unwrap();
        // (e) s <= min(10 db, least dimension of the boundary element, 250 mm), in 2.5 cm steps
        let limit = (10.0 * db).min(30.0).min(25.0);
        assert!(t.s <= limit + 1e-9 && t.s > limit - 2.5, "{t:?}");
        assert_eq!((t.s / 2.5).fract(), 0.0, "{t:?}");
        // (d) 3/8" ties for longitudinal bars up to 1"
        assert_eq!(t.tie, "3/8\"");
        // P1A cores turn the corner of the C: a stretch along the web and one in the flange
        assert_eq!(t.pieces.len(), 2, "{t:?}");
        for p in &t.pieces {
            // 21.6.4.3: legs or crossties no more than 350 mm apart, each one on a bar
            assert!(p.hx <= 35.0 && p.hx_ok, "{p:?}");
            assert!(p.legs_l >= 2 && p.legs_l <= p.rows_l.max(2), "{p:?}");
        }
        assert!(t.legs_fit);
    }
    // 3/4" bars at the low end: 10 x 1.91 = 19.1 -> 17.5; 1" at the high end: 25 cm governs
    assert_eq!((ties[0].s, ties[1].s), (17.5, 25.0));
}

#[test]
fn larger_bars_need_a_larger_tie() {
    let (mut sec, mat) = p1a();
    let z = zones(&sec);
    for (b, zone) in sec.bars.iter_mut().zip(&z) {
        if *zone == Zone::HighEnd { b.designation = "#11".into(); b.area = 10.06; }
    }
    assert_eq!(core_ties(&sec, &mat, &z)[1].tie, "1/2\"");
}
