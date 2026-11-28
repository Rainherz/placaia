//! Writes app/public/demo/p1a.json: the P1A project analysed with both sign conventions,
//! so the UI can run in a plain browser (demo mode) with real engine output.
use placa_core::check::SignConvention;
use placaia_app_lib::service::{
    analyze, biaxial, boundary, load_project, propose_redesign, shear, BoundaryParams, SignRequest,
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
        // one proposal per lock the demo offers: none, or keep one zone as it is
        let conn = placaia_app_lib::audit::open_in_memory().unwrap();
        use placa_core::redesign::{RedesignOptions, Zone};
        let free = RedesignOptions::default;
        let cores = |l: f64| RedesignOptions { core_length_low: Some(l), core_length_high: Some(l), ..Default::default() };
        let variants: serde_json::Map<String, serde_json::Value> = [
            ("none", free()),
            ("low_end", RedesignOptions { locked: vec![Zone::LowEnd], ..free() }),
            ("web", RedesignOptions { locked: vec![Zone::Web], ..free() }),
            ("high_end", RedesignOptions { locked: vec![Zone::HighEnd], ..free() }),
            ("cores_150", cores(150.0)),
        ]
        .into_iter()
        .map(|(k, o)| (k.to_string(), serde_json::to_value(propose_redesign(&conn, &p, s, &o).unwrap()).unwrap()))
        .collect();
        serde_json::json!({
            "analysis": analyze(&p, s),
            "shear": shear(&p, s, &sp).unwrap(),
            "boundary": boundary(&p, s, &bp).unwrap(),
            "proposals": variants,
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
