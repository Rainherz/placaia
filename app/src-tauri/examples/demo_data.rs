//! Writes app/public/demo/p1a.json: the P1A project analysed with both sign conventions,
//! so the UI can run in a plain browser (demo mode) with real engine output.
use placa_core::check::SignConvention;
use placaia_app_lib::service::{
    analyze, apply_revision, biaxial, boundary, load_project, propose_redesign, shear, BoundaryParams, SignRequest,
    WallShearParams,
};

fn main() {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let src = format!("{root}/fixtures/p1a/source");
    let p = load_project(&format!("{src}/P1A.CDB"), Some(&format!("{src}/diseno_P1A.xlsx")), None).expect("P1A files");
    // Example inputs from the office template P1a.xlsx (another model): only for the demo.
    let sp = WallShearParams { story: "N1".into(), hm: 37.25, r: 6.0, bar: "3/8\"".into(), layers: 2 };
    let bp = BoundaryParams { story: "N1".into(), location: "Bottom".into(), delta_u: 21.24, hm: 37.25 };
    let per_sign = |s: SignConvention| {
        // the engine's corrected / lightened layout and its analysis, so the demo can apply it
        let conn = placaia_app_lib::audit::open_in_memory().unwrap();
        let rev = propose_redesign(&conn, &p, s).unwrap();
        let mut after = p.clone();
        apply_revision(&conn, &mut after, rev.id).unwrap();
        serde_json::json!({
            "analysis": analyze(&p, s),
            "shear": shear(&p, s, &sp).unwrap(),
            "boundary": boundary(&p, s, &bp).unwrap(),
            "redesign": { "revision": rev, "analysis_after": analyze(&after, s) },
        })
    };
    let out = serde_json::json!({
        "project": p,
        "example": { "shear": sp, "boundary": bp },
        // both signs side by side, as the Biaxial tab shows them
        "biaxial": biaxial(&p, SignRequest::Both),
        "signs": { "as_exported": per_sign(SignConvention::AsExported), "inverted": per_sign(SignConvention::Inverted) },
    });
    let path = format!("{root}/app/public/demo/p1a.json");
    std::fs::write(&path, serde_json::to_string(&out).unwrap()).unwrap();
    println!("wrote {path}");
}
