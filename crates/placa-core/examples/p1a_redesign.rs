//! Prints the automatic correction / lightening of P1A for both sign conventions.
use placa_core::{check::*, redesign::redesign, section::*};
#[derive(serde::Deserialize)]
struct F { material: Material, #[serde(flatten)] section: Section }
fn main() {
    let d = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/");
    let f: F = serde_json::from_str(&std::fs::read_to_string(format!("{d}section.json")).unwrap()).unwrap();
    let forces: Vec<PierForce> = serde_json::from_str(&std::fs::read_to_string(format!("{d}pier_forces.json")).unwrap()).unwrap();
    for sign in [SignConvention::AsExported, SignConvention::Inverted] {
        let r = redesign(&f.section, &f.material, &forces, sign);
        println!("{sign:?}: As {:.1} -> {:.1} cm², D/C {:.2} -> {:.2}, fallas {} -> {}", r.before.steel_area, r.after.steel_area,
            r.before.max_demand_capacity, r.after.max_demand_capacity, r.before.failures, r.after.failures);
        for s in &r.steps {
            let ch: Vec<String> = s.changes.iter().map(|c| format!("{}×{}→{}", c.count, c.from, c.to)).collect();
            println!("  {:?} {:?}: {}  (As {:.1}, D/C {:.2})", s.action, s.zone, ch.join(", "), s.steel_area, s.max_demand_capacity);
        }
    }
}
