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
    let r = redesign_with(&sec, &mat, &forces, SignConvention::AsExported, &RedesignOptions { locked: vec![Zone::HighEnd], ..Default::default() });
    assert!(r.passes);
    assert!(r.steps.iter().all(|s| s.zone != Zone::HighEnd), "{:?}", r.steps);
    for ((b0, b1), zone) in sec.bars.iter().zip(&r.section.bars).zip(&z) {
        if *zone == Zone::HighEnd {
            assert_eq!(b0.designation, b1.designation);
        }
    }
    // with every zone locked nothing can change
    let all = RedesignOptions { locked: vec![Zone::LowEnd, Zone::Web, Zone::HighEnd], ..Default::default() };
    let none = redesign_with(&sec, &mat, &forces, SignConvention::AsExported, &all);
    assert!(none.steps.is_empty() && !none.passes);
}

#[test]
fn core_lengths_can_be_set_and_the_bars_follow() {
    use placa_core::redesign::{redesign_with, Action, RedesignOptions};
    let (sec, mat, forces) = p1a();
    // equal 150 cm cores at both ends (today: 115 cm low, 155 cm high)
    let opts = RedesignOptions { core_length_low: Some(150.0), core_length_high: Some(150.0), ..Default::default() };
    let r = redesign_with(&sec, &mat, &forces, SignConvention::Inverted, &opts);
    let hi = 595.0;
    for (b, z) in r.section.bars.iter().zip(&r.zones) {
        let want = if b.y <= 150.0 { Zone::LowEnd } else if hi - b.y <= 150.0 { Zone::HighEnd } else { Zone::Web };
        assert_eq!(*z, want, "bar at y {}", b.y);
    }
    // each zone ends up with one bar size, the one its core had (the engine may then resize it)
    for zone in [Zone::LowEnd, Zone::HighEnd] {
        let sizes: std::collections::HashSet<_> = r.section.bars.iter().zip(&r.zones).filter(|(_, z)| **z == zone).map(|(b, _)| b.designation.clone()).collect();
        assert_eq!(sizes.len(), 1, "{zone:?}: {sizes:?}");
    }
    let reshape: Vec<_> = r.steps.iter().filter(|s| s.action == Action::Reshape).collect();
    assert_eq!(reshape.len(), 2, "one reshape step per end: {:?}", r.steps);
    assert!(reshape.iter().all(|s| s.reason.contains("150")));
    assert!(verify(&r.section, &mat, &forces, SignConvention::Inverted).passes() == r.passes);
}

#[test]
fn a_core_length_longer_than_half_the_wall_is_ignored() {
    use placa_core::redesign::{redesign_with, RedesignOptions};
    let (sec, mat, forces) = p1a();
    let opts = RedesignOptions { core_length_low: Some(400.0), ..Default::default() };
    let r = redesign_with(&sec, &mat, &forces, SignConvention::Inverted, &opts);
    assert!(r.steps.iter().all(|s| s.action != placa_core::redesign::Action::Reshape));
}

const ORDER: [&str; 6] = ["#3", "#4", "#5", "#6", "#8", "#11"];
fn rank(d: &str) -> usize {
    let code = match d { "3/8\"" => "#3", "1/2\"" => "#4", "5/8\"" => "#5", "3/4\"" => "#6", "1\"" => "#8", "1 3/8\"" => "#11", c => c };
    ORDER.iter().position(|c| *c == code).unwrap()
}

#[test]
fn a_minimum_core_bar_is_kept_and_reached() {
    // as exported the low end has 3/4" and the high end 1"; ask 1" at least in both cores
    use placa_core::redesign::{redesign_with, RedesignOptions};
    let (sec, mat, forces) = p1a();
    let r = redesign_with(&sec, &mat, &forces, SignConvention::Inverted,
        &RedesignOptions { core_min_size: Some("1\"".into()), ..Default::default() });
    for (b, z) in r.section.bars.iter().zip(&r.zones) {
        if *z != Zone::Web { assert!(rank(&b.designation) >= rank("1\""), "{} in {:?}", b.designation, z); }
    }
    assert!(r.steps.iter().any(|s| s.reason.contains("mínimo")), "the raise is recorded");
}

#[test]
fn no_bar_goes_above_the_maximum_asked() {
    use placa_core::redesign::{redesign_with, RedesignOptions};
    let (sec, mat, forces) = p1a();
    let r = redesign_with(&sec, &mat, &forces, SignConvention::AsExported,
        &RedesignOptions { max_size: Some("3/4\"".into()), ..Default::default() });
    for s in &r.steps {
        if s.action == Action::Upsize { for c in &s.changes { assert!(rank(&c.to) <= rank("3/4\""), "{:?}", c); } }
    }
}
