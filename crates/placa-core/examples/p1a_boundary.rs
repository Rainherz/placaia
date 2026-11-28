//! Prints the boundary-element check for P1A at N1 Bottom (δu, hm from the office template).
use placa_core::{boundary::*, check::*, section::*};
#[derive(serde::Deserialize)]
struct F { material: Material, #[serde(flatten)] section: Section }
fn main() {
    let d = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/");
    let f: F = serde_json::from_str(&std::fs::read_to_string(format!("{d}section.json")).unwrap()).unwrap();
    let forces: Vec<PierForce> = serde_json::from_str(&std::fs::read_to_string(format!("{d}pier_forces.json")).unwrap()).unwrap();
    let n1: Vec<_> = forces.into_iter().filter(|x| x.story == "N1" && x.location == "Bottom").collect();
    for sign in [SignConvention::AsExported, SignConvention::Inverted] {
        for e in check_boundaries(&f.section, &f.material, &n1, sign, &BoundaryInput { delta_u: 21.24, hm: 37.25 }) {
            println!("{sign:?} {:?}: c={:.1} (lim {:.1}) disp={} σ={:.1} stress={} L={:.1} ρ={:.4} ok={} by {:?}",
                e.end, e.c_max, e.c_limit, e.needs_by_displacement, e.stress_max, e.needs_by_stress, e.length, e.rho_end, e.rho_ok, e.governing);
        }
    }
}
