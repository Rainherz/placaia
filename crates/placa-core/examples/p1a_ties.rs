//! Prints the ties of the P1A cores.
use placa_core::{redesign::zones, section::{Material, Section}, ties::core_ties};
#[derive(serde::Deserialize)]
struct F { material: Material, #[serde(flatten)] section: Section }
fn main() {
    let f: F = serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/section.json")).unwrap()).unwrap();
    for t in core_ties(&f.section, &f.material, &zones(&f.section)) { println!("{t:?}"); }
}
