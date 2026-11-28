//! Writes app/public/demo/p1a.json: the P1A project analysed with both sign conventions,
//! so the UI can run in a plain browser (demo mode) with real engine output.
use placa_core::check::SignConvention;
use placaia_app_lib::service::{analyze, load_project};

fn main() {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let src = format!("{root}/fixtures/p1a/source");
    let p = load_project(&format!("{src}/P1A.CDB"), &format!("{src}/diseno_P1A.xlsx"), None).expect("P1A files");
    let out = serde_json::json!({
        "project": p,
        "analyses": {
            "as_exported": analyze(&p, SignConvention::AsExported),
            "inverted": analyze(&p, SignConvention::Inverted),
        }
    });
    let path = format!("{root}/app/public/demo/p1a.json");
    std::fs::write(&path, serde_json::to_string(&out).unwrap()).unwrap();
    println!("wrote {path}");
}
