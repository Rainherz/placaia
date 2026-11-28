//! Automatic correction and optimisation of an existing layout, zone by zone, on the real P1A.

use placa_core::{
    check::{verify, PierForce, SignConvention},
    redesign::{redesign, zones, Action, Zone},
    section::{Material, Section},
};
use serde::Deserialize;

#[derive(Deserialize)]
struct SectionFile {
    material: Material,
    #[serde(flatten)]
    section: Section,
}

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a");

fn p1a() -> (Section, Material, Vec<PierForce>) {
    let f: SectionFile = serde_json::from_str(&std::fs::read_to_string(format!("{DIR}/section.json")).unwrap()).unwrap();
    let forces = serde_json::from_str(&std::fs::read_to_string(format!("{DIR}/pier_forces.json")).unwrap()).unwrap();
    (f.section, f.material, forces)
}

#[test]
fn zones_follow_the_office_layout() {
    // P1A: 3/4" core at the low end (y <= 115), 1" core at the high end (y >= 440), 1/2" web
    let (sec, _, _) = p1a();
    let z = zones(&sec);
    for (b, zone) in sec.bars.iter().zip(&z) {
        let want = match b.designation.as_str() {
            "#6" => Zone::LowEnd,
            "#8" => Zone::HighEnd,
            _ => Zone::Web,
        };
        assert_eq!(*zone, want, "bar {} at y {}", b.designation, b.y);
    }
}

#[test]
fn failing_layout_is_fixed_where_the_loads_stick_out() {
    let (sec, mat, forces) = p1a();
    let before = verify(&sec, &mat, &forces, SignConvention::AsExported);
    assert!(!before.passes());
    let r = redesign(&sec, &mat, &forces, SignConvention::AsExported);
    assert!(r.passes, "a layout that passes is found");
    assert!(verify(&r.section, &mat, &forces, SignConvention::AsExported).passes());
    // positive M3 compresses the high end in the failing combinations: the tension steel is at the low end
    let first = &r.steps[0];
    assert_eq!((first.action, first.zone), (Action::Upsize, Zone::LowEnd), "{:?}", r.steps);
    assert!(r.steps.iter().filter(|s| s.action == Action::Upsize).all(|s| s.zone == Zone::LowEnd),
        "steel is only added where the loads stick out: {:?}", r.steps);
    assert_eq!(r.before.failures, 2);
    assert_eq!(r.after.failures, 0);
}

#[test]
fn passing_layout_is_lightened_without_losing_any_combination() {
    let (sec, mat, forces) = p1a();
    let r = redesign(&sec, &mat, &forces, SignConvention::Inverted);
    assert!(r.passes);
    assert!(r.steps.iter().all(|s| s.action == Action::Downsize), "{:?}", r.steps);
    assert!(r.after.steel_area < r.before.steel_area - 1.0, "{} -> {}", r.before.steel_area, r.after.steel_area);
    assert!(verify(&r.section, &mat, &forces, SignConvention::Inverted).passes());
    assert!(r.after.max_demand_capacity <= 1.0);
}

#[test]
fn every_step_is_recorded_with_its_effect() {
    let (sec, mat, forces) = p1a();
    let r = redesign(&sec, &mat, &forces, SignConvention::AsExported);
    for s in &r.steps {
        assert!(!s.changes.is_empty() && !s.reason.is_empty());
        assert!(s.steel_area > 0.0);
    }
    assert_eq!(r.section.bars.len(), sec.bars.len(), "positions are kept, only diameters change");
}

#[test]
fn locked_zones_are_never_touched() {
    use placa_core::redesign::{redesign_with, RedesignOptions};
    let (sec, mat, forces) = p1a();
    let z = zones(&sec);
    // the engineer keeps the right end as it is: the engine must solve it elsewhere
    let r = redesign_with(&sec, &mat, &forces, SignConvention::AsExported, &RedesignOptions { locked: vec![Zone::HighEnd] });
    assert!(r.passes);
    assert!(r.steps.iter().all(|s| s.zone != Zone::HighEnd), "{:?}", r.steps);
    for ((b0, b1), zone) in sec.bars.iter().zip(&r.section.bars).zip(&z) {
        if *zone == Zone::HighEnd {
            assert_eq!(b0.designation, b1.designation);
        }
    }
    // with every zone locked nothing can change
    let all = RedesignOptions { locked: vec![Zone::LowEnd, Zone::Web, Zone::HighEnd] };
    let none = redesign_with(&sec, &mat, &forces, SignConvention::AsExported, &all);
    assert!(none.steps.is_empty() && !none.passes);
}
