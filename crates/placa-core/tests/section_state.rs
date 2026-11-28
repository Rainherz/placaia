//! Strain state of the section at a combination: what the UI draws (neutral axis, Whitney block,
//! bars in tension or compression). Checked against equilibrium on the real P1A wall.

use placa_core::{
    interaction::{neutral_axis_depth, section_state, Axis, End},
    section::{Material, Section},
};
use serde::Deserialize;

#[derive(Deserialize)]
struct SectionFile {
    material: Material,
    #[serde(flatten)]
    section: Section,
}

fn p1a() -> (Section, Material) {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/section.json");
    let f: SectionFile = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    (f.section, f.material)
}

#[test]
fn state_is_in_equilibrium_with_the_axial_load() {
    let (sec, mat) = p1a();
    for (pu, end) in [(500.0, End::High), (1500.0, End::Low), (-200.0, End::High)] {
        let s = section_state(&sec, &mat, Axis::Strong, end, pu).expect("state");
        assert_eq!(s.bars.len(), sec.bars.len());
        assert!((s.c - neutral_axis_depth(&sec, &mat, Axis::Strong, end, pu).unwrap()).abs() < 1e-9);
        assert!((s.a - 0.80 * s.c).abs() < 1e-9, "β1 = 0.80 for f'c 350");
        // equilibrium: concrete block + Σ fs·As = Pu (tonf)
        let steel: f64 = s.bars.iter().zip(&sec.bars).map(|(b, bar)| b.stress * bar.area).sum::<f64>() / 1000.0;
        assert!((s.concrete_force + steel - pu).abs() < 0.5, "Pu {pu}: {} + {steel}", s.concrete_force);
    }
}

#[test]
fn bars_on_the_compressed_side_are_compressed_and_the_far_ones_pulled() {
    let (sec, mat) = p1a();
    let s = section_state(&sec, &mat, Axis::Strong, End::High, 300.0).unwrap();
    // End::High compresses the high-y end (y = 595); the neutral axis sits at y = 595 - c.
    assert!((s.neutral_axis - (595.0 - s.c)).abs() < 1e-9);
    for (b, bar) in s.bars.iter().zip(&sec.bars) {
        if bar.y > s.neutral_axis + 1.0 {
            assert!(b.strain > 0.0, "bar at y {} should be compressed", bar.y);
        } else if bar.y < s.neutral_axis - 1.0 {
            assert!(b.strain < 0.0, "bar at y {} should be in tension", bar.y);
        }
        assert!(b.stress.abs() <= mat.fy + 1e-9);
    }
    assert!(s.bars.iter().any(|b| b.yielded), "a long wall at low Pu yields its far bars");
}

#[test]
fn beyond_pure_compression_there_is_no_state() {
    let (sec, mat) = p1a();
    assert!(section_state(&sec, &mat, Axis::Strong, End::High, 1e6).is_none());
}
