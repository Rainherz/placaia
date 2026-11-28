//! Application service: loads the office files and runs the engine. Free of Tauri types so it is
//! testable on its own; `commands.rs` only adapts it to IPC.

use placa_core::{
    boundary::{check_boundaries, BoundaryInput, EndCheck},
    check::{verify, PierForce, SignConvention, Verification},
    interaction::Diagram,
};
pub use placa_core::shear::{WallShear, WallShearParams};

use crate::audit::{self, ApprovalRecord, NewApproval, SourceFile};
use placa_io::cdb::Wall;
use placa_io::etabs_section::SectionSource;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Project {
    pub name: String,
    /// Input files with their SHA-256, recorded with every approval.
    pub sources: Sources,
    pub wall: Wall,
    /// Model, pier and story group the section was built from; only for PlacaIA section files.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section_source: Option<SectionSource>,
    pub piers: Vec<String>,
    pub pier: Option<String>,
    pub forces: Vec<PierForce>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Sources {
    pub cdb: SourceFile,
    pub etabs: SourceFile,
}

#[derive(Debug, Clone, Serialize)]
pub struct Summary {
    pub passes: bool,
    pub combinations: usize,
    pub failures: usize,
    pub max_demand_capacity: f64,
    pub steel_area: f64,
    pub rho: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CheckRow {
    pub story: String,
    pub combo: String,
    pub location: String,
    pub pu: f64,
    pub m3: f64,
    pub m2: f64,
    pub dc_strong: f64,
    pub dc_weak: f64,
    pub passes: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Analysis {
    pub sign: SignConvention,
    pub summary: Summary,
    pub strong: Diagram,
    pub weak: Diagram,
    pub checks: Vec<CheckRow>,
}

/// A section file the app can open: CSiCOL `.CDB`, or a PlacaIA section built from ETABS (`.json`).
fn read_section(path: &str) -> Result<(Wall, Option<SectionSource>), String> {
    let is_json = std::path::Path::new(path).extension().is_some_and(|e| e.eq_ignore_ascii_case("json"));
    if is_json {
        let s = placa_io::etabs_section::read(path).map_err(|e| e.to_string())?;
        Ok((s.wall, Some(s.source)))
    } else {
        Ok((placa_io::cdb::read(path).map_err(|e| e.to_string())?, None))
    }
}

/// Open a section (CSiCOL `.CDB` or PlacaIA `.json`) and an ETABS Pier Forces table. With no
/// `pier`, the section's own pier is used when the table has it, otherwise the first one. A
/// PlacaIA section is only valid for its story group, so only those stories' forces are loaded.
pub fn load_project(cdb: &str, etabs: &str, pier: Option<&str>) -> Result<Project, String> {
    let (wall, section_source) = read_section(cdb)?;
    let piers = placa_io::etabs::piers(etabs).map_err(|e| e.to_string())?;
    let own_pier = section_source.as_ref().map(|s| s.pier.clone()).filter(|p| piers.contains(p));
    let pier = pier.map(str::to_string).or(own_pier).or_else(|| piers.first().cloned());
    if let Some(p) = &pier
        && !piers.contains(p)
    {
        return Err(format!("El pier {p} no está en la tabla de ETABS (hay: {}).", piers.join(", ")));
    }
    let mut forces = placa_io::etabs::read(etabs, pier.as_deref()).map_err(|e| e.to_string())?;
    if let Some(src) = section_source.as_ref().filter(|s| !s.stories.is_empty()) {
        forces.retain(|f| src.stories.contains(&f.story));
        if forces.is_empty() {
            return Err(format!(
                "La tabla de ETABS no tiene fuerzas del pier {} en los pisos de la sección ({}).",
                pier.as_deref().unwrap_or("-"),
                src.stories.join(", ")
            ));
        }
    }
    let name = pier.clone().unwrap_or_else(|| file_stem(cdb));
    let source = |path: &str| -> Result<SourceFile, String> {
        let name = std::path::Path::new(path).file_name().map_or_else(|| path.to_string(), |n| n.to_string_lossy().into_owned());
        Ok(SourceFile { name, sha256: audit::sha256_file(path)? })
    };
    let sources = Sources { cdb: source(cdb)?, etabs: source(etabs)? };
    Ok(Project { name, sources, wall, section_source, piers, pier, forces })
}

pub fn analyze(project: &Project, sign: SignConvention) -> Analysis {
    let w = &project.wall;
    let r: Verification = verify(&w.section, &w.material, &project.forces, sign);
    let props = w.section.props();
    let checks: Vec<CheckRow> = r
        .checks
        .iter()
        .map(|c| CheckRow {
            story: c.force.story.clone(),
            combo: c.force.combo.clone(),
            location: c.force.location.clone(),
            pu: c.pu,
            m3: c.strong.mu,
            m2: c.weak.mu,
            dc_strong: c.strong.demand_capacity,
            dc_weak: c.weak.demand_capacity,
            passes: c.passes(),
        })
        .collect();
    Analysis {
        sign,
        summary: Summary {
            passes: r.passes(),
            combinations: checks.len(),
            failures: r.failures().count(),
            max_demand_capacity: r.max_demand_capacity(),
            steel_area: props.steel_area,
            rho: props.steel_area / props.area,
        },
        strong: r.strong,
        weak: r.weak,
        checks,
    }
}

/// Re-run the flexure check with some bar diameters swapped, e.g. {"1\"": "3/4\""}.
/// The loaded project is not modified; this is what the assistant uses to test alternatives.
pub fn analyze_alternative(
    project: &Project,
    sign: SignConvention,
    replace: &std::collections::BTreeMap<String, String>,
) -> Result<Analysis, String> {
    let mut alt = project.clone();
    for (from, to) in replace {
        let area = placa_core::rebar::area(to).ok_or_else(|| format!("Diámetro de barra no disponible: {to}"))?;
        for b in alt.wall.section.bars.iter_mut().filter(|b| &b.designation == from) {
            b.designation = to.clone();
            b.area = area;
        }
    }
    Ok(analyze(&alt, sign))
}

/// In-plane shear design for one story. hm and R must come from the engineer's model.
pub fn shear(project: &Project, sign: SignConvention, params: &WallShearParams) -> Result<WallShear, String> {
    if !(params.hm > 0.0 && params.r >= 1.0 && params.layers >= 1) {
        return Err("Revisa los datos: hm debe ser positivo, R al menos 1 y al menos una capa de barras.".into());
    }
    if placa_core::rebar::area(&params.bar).is_none() {
        return Err(format!("Diámetro de barra no disponible: {}", params.bar));
    }
    if !project.forces.iter().any(|f| f.story == params.story) {
        return Err(format!("No hay combinaciones para el piso {}.", params.story));
    }
    let w = &project.wall;
    placa_core::shear::design_wall(&w.section, &w.material, &project.forces, sign, params)
}

#[derive(Debug, Clone, serde::Deserialize, Serialize)]
pub struct BoundaryParams {
    pub story: String,
    pub location: String,
    /// Design top displacement δu (cm) and total height hm (m), from the engineer's model.
    pub delta_u: f64,
    pub hm: f64,
}

/// Boundary-element check at both wall ends for the combinations of one story section.
pub fn boundary(project: &Project, sign: SignConvention, params: &BoundaryParams) -> Result<Vec<EndCheck>, String> {
    if !(params.delta_u > 0.0 && params.hm > 0.0) {
        return Err("Revisa los datos: δu y hm deben ser positivos.".into());
    }
    let rows: Vec<PierForce> = project
        .forces
        .iter()
        .filter(|f| f.story == params.story && f.location == params.location)
        .cloned()
        .collect();
    if rows.is_empty() {
        return Err(format!("No hay combinaciones para el piso {} en {}.", params.story, params.location));
    }
    let w = &project.wall;
    Ok(check_boundaries(&w.section, &w.material, &rows, sign, &BoundaryInput { delta_u: params.delta_u, hm: params.hm }))
}

/// Write the reinforcement detail as DXF R12.
pub fn export_dxf(project: &Project, path: &str) -> Result<(), String> {
    let text = placa_io::dxf::section_drawing(&project.wall, &project.name);
    std::fs::write(path, text).map_err(|e| format!("No se pudo guardar {path}: {e}"))
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct ApprovalRequest {
    pub engineer: String,
    pub cip: Option<String>,
    #[serde(default)]
    pub notes: String,
    /// The engineer states they checked the sign convention against the pier's local axis.
    pub sign_confirmed: bool,
    pub hm: Option<f64>,
    pub delta_u: Option<f64>,
}

/// Record the engineer's approval. The verdict is recomputed here, so an approval can only be
/// stored for a design the engine says passes.
pub fn approve(
    conn: &rusqlite::Connection,
    project: &Project,
    sign: SignConvention,
    req: &ApprovalRequest,
) -> Result<ApprovalRecord, String> {
    if req.engineer.trim().is_empty() {
        return Err("Ingresa el nombre del ingeniero responsable.".into());
    }
    if !req.sign_confirmed {
        return Err("Confirma que revisaste la convención de signo con el eje local del pier.".into());
    }
    let a = analyze(project, sign);
    if !a.summary.passes {
        return Err(format!(
            "No se puede aprobar: {} de {} combinaciones quedan fuera del diagrama (D/C máx {:.2}).",
            a.summary.failures, a.summary.combinations, a.summary.max_demand_capacity
        ));
    }
    let sign = match sign {
        SignConvention::AsExported => "as_exported",
        SignConvention::Inverted => "inverted",
    };
    audit::insert(
        conn,
        &NewApproval {
            pier: project.name.clone(),
            sign: sign.into(),
            passes: true,
            max_demand_capacity: a.summary.max_demand_capacity,
            failures: a.summary.failures,
            combinations: a.summary.combinations,
            steel_area: a.summary.steel_area,
            engineer: req.engineer.clone(),
            cip: req.cip.clone(),
            notes: req.notes.clone(),
            cdb: project.sources.cdb.clone(),
            etabs: project.sources.etabs.clone(),
            hm: req.hm,
            delta_u: req.delta_u,
        },
    )
    .map_err(|e| format!("No se pudo registrar la aprobación: {e}"))
}

fn file_stem(path: &str) -> String {
    std::path::Path::new(path).file_stem().map_or_else(|| "placa".into(), |s| s.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/source");

    fn p1a() -> Project {
        load_project(&format!("{SOURCE}/P1A.CDB"), &format!("{SOURCE}/diseno_P1A.xlsx"), None).unwrap()
    }

    #[test]
    fn loads_office_files_and_defaults_to_first_pier() {
        let p = p1a();
        assert_eq!(p.pier.as_deref(), Some("P1a"));
        assert_eq!(p.name, "P1a");
        assert_eq!(p.forces.len(), 90);
        assert_eq!(p.wall.section.bars.len(), 115);
    }

    #[test]
    fn unknown_pier_is_reported_with_the_available_ones() {
        let e = load_project(&format!("{SOURCE}/P1A.CDB"), &format!("{SOURCE}/diseno_P1A.xlsx"), Some("P9")).unwrap_err();
        assert!(e.contains("P9") && e.contains("P1a"), "{e}");
    }

    #[test]
    fn shear_for_a_story_uses_the_engine() {
        let p = p1a();
        let params = WallShearParams { story: "N1".into(), hm: 37.25, r: 6.0, bar: "3/8\"".into(), layers: 2 };
        let w = shear(&p, SignConvention::AsExported, &params).unwrap();
        assert!((w.result.vu - 345.0).abs() < 2.0);
        assert!(shear(&p, SignConvention::AsExported, &WallShearParams { hm: 0.0, ..params }).is_err());
    }

    #[test]
    fn boundary_needs_story_location_and_positive_inputs() {
        let p = p1a();
        let ok = BoundaryParams { story: "N1".into(), location: "Bottom".into(), delta_u: 21.24, hm: 37.25 };
        let ends = boundary(&p, SignConvention::AsExported, &ok).unwrap();
        assert_eq!(ends.len(), 2);
        assert!(ends.iter().any(|e| e.needs_by_displacement));
        let none = BoundaryParams { story: "N9".into(), ..ok.clone() };
        assert!(boundary(&p, SignConvention::AsExported, &none).is_err());
        assert!(boundary(&p, SignConvention::AsExported, &BoundaryParams { delta_u: -1.0, ..ok }).is_err());
    }

    #[test]
    fn exports_the_dxf_to_the_chosen_path() {
        let p = p1a();
        let out = std::env::temp_dir().join("placaia_service_test.dxf");
        export_dxf(&p, out.to_str().unwrap()).unwrap();
        let text = std::fs::read_to_string(&out).unwrap();
        assert!(text.contains("PLACA P1a") && text.trim_end().ends_with("EOF"));
    }

    #[test]
    fn alternative_swaps_diameters_and_reverifies() {
        let p = p1a();
        let base = analyze(&p, SignConvention::Inverted);
        let swap = std::collections::BTreeMap::from([("1\"".to_string(), "3/4\"".to_string())]);
        let alt = analyze_alternative(&p, SignConvention::Inverted, &swap).unwrap();
        assert!((alt.summary.steel_area - (base.summary.steel_area - 40.0 * (5.10 - 2.84))).abs() < 0.01);
        assert!(alt.summary.max_demand_capacity > base.summary.max_demand_capacity);
        // the loaded project itself is untouched
        assert_eq!(p.wall.section.bars.iter().filter(|b| b.designation == "1\"").count(), 40);
        let bad = std::collections::BTreeMap::from([("1\"".to_string(), "7/8\"".to_string())]);
        assert!(analyze_alternative(&p, SignConvention::Inverted, &bad).is_err());
    }

    fn request(engineer: &str, confirmed: bool) -> ApprovalRequest {
        ApprovalRequest { engineer: engineer.into(), cip: None, notes: String::new(), sign_confirmed: confirmed, hm: Some(37.25), delta_u: None }
    }

    #[test]
    fn records_file_fingerprints_when_loading() {
        let p = p1a();
        assert_eq!(p.sources.cdb.name, "P1A.CDB");
        assert_eq!(p.sources.etabs.name, "diseno_P1A.xlsx");
        assert!(p.sources.cdb.sha256.len() == 64 && p.sources.etabs.sha256.len() == 64);
    }

    #[test]
    fn approval_is_refused_when_the_engine_says_it_fails() {
        let conn = crate::audit::open_in_memory().unwrap();
        let e = approve(&conn, &p1a(), SignConvention::AsExported, &request("Ing. Ana Quispe", true)).unwrap_err();
        assert!(e.contains("No se puede aprobar") && e.contains("2 de 90"), "{e}");
        assert!(crate::audit::list(&conn, 10).unwrap().is_empty());
    }

    #[test]
    fn approval_needs_a_name_and_the_sign_confirmation() {
        let conn = crate::audit::open_in_memory().unwrap();
        let p = p1a();
        assert!(approve(&conn, &p, SignConvention::Inverted, &request("  ", true)).unwrap_err().contains("nombre"));
        assert!(approve(&conn, &p, SignConvention::Inverted, &request("Ing. Ana Quispe", false)).unwrap_err().contains("signo"));
    }

    #[test]
    fn passing_design_is_recorded_with_its_sources() {
        let conn = crate::audit::open_in_memory().unwrap();
        let p = p1a();
        let r = approve(&conn, &p, SignConvention::Inverted, &request("Ing. Ana Quispe", true)).unwrap();
        assert_eq!((r.engineer.as_str(), r.sign.as_str(), r.passes, r.combinations), ("Ing. Ana Quispe", "inverted", true, 90));
        assert_eq!(r.cdb, p.sources.cdb);
        assert_eq!(r.hm, Some(37.25));
        assert_eq!(crate::audit::list(&conn, 10).unwrap(), vec![r]);
    }

    #[test]
    fn analysis_reproduces_the_sign_finding() {
        let p = p1a();
        let a = analyze(&p, SignConvention::AsExported);
        assert_eq!((a.summary.combinations, a.summary.failures, a.summary.passes), (90, 2, false));
        assert!(a.checks.iter().filter(|c| !c.passes).all(|c| c.story == "N1" && c.location == "Bottom"));
        let b = analyze(&p, SignConvention::Inverted);
        assert!(b.summary.passes && b.summary.max_demand_capacity < 0.85);
        assert!(!a.strong.design.is_empty() && !a.weak.design.is_empty());
    }

    const ETABS_SECTION: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/etabs_section");

    fn etabs_project() -> Project {
        load_project(&format!("{ETABS_SECTION}/rect.json"), &format!("{ETABS_SECTION}/forces.csv"), None).unwrap()
    }

    /// Copy of the fixture section with some text replaced, in the temp dir.
    fn edited_section(name: &str, from: &str, to: &str) -> String {
        let text = std::fs::read_to_string(format!("{ETABS_SECTION}/rect.json")).unwrap().replace(from, to);
        assert_ne!(text, std::fs::read_to_string(format!("{ETABS_SECTION}/rect.json")).unwrap(), "nothing replaced");
        let path = std::env::temp_dir().join(format!("placaia_service_{}_{name}", std::process::id()));
        std::fs::write(&path, text).unwrap();
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn opens_a_json_section_wherever_a_cdb_is_accepted() {
        let p = etabs_project();
        assert_eq!(p.wall.section.bars.len(), 6);
        assert_eq!(p.pier.as_deref(), Some("P1"));
        assert_eq!(p.name, "P1");
        assert_eq!(p.sources.cdb.name, "rect.json");
        assert_eq!(p.sources.etabs.name, "forces.csv");
        assert!(analyze(&p, SignConvention::AsExported).summary.steel_area > 9.0);
    }

    #[test]
    fn json_section_is_fingerprinted_like_a_cdb() {
        use sha2::{Digest, Sha256};
        let bytes = std::fs::read(format!("{ETABS_SECTION}/rect.json")).unwrap();
        let expected: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(etabs_project().sources.cdb.sha256, expected);
    }

    #[test]
    fn extension_dispatch_ignores_case_and_leaves_other_files_to_the_cdb_reader() {
        let upper = std::env::temp_dir().join(format!("placaia_service_{}_upper.JSON", std::process::id()));
        std::fs::copy(format!("{ETABS_SECTION}/rect.json"), &upper).unwrap();
        let p = load_project(upper.to_str().unwrap(), &format!("{ETABS_SECTION}/forces.csv"), None).unwrap();
        assert_eq!(p.wall.section.bars.len(), 6);
        let e = load_project(&format!("{ETABS_SECTION}/forces.csv"), &format!("{ETABS_SECTION}/forces.csv"), None).unwrap_err();
        assert!(e.contains("XSectionComposite"), "{e}");
    }

    #[test]
    fn other_json_files_are_refused_in_spanish() {
        let e = load_project(&format!("{SOURCE}/../section.json"), &format!("{ETABS_SECTION}/forces.csv"), None).unwrap_err();
        assert!(e.contains("no es una sección de PlacaIA"), "{e}");
    }

    #[test]
    fn forces_are_limited_to_the_story_group_of_the_section() {
        let p = etabs_project();
        assert_eq!(p.forces.len(), 3); // N1 Bottom, N1 Top, N2 Bottom; N3 is outside the group
        assert!(p.forces.iter().all(|f| f.pier == "P1" && f.story != "N3"));
        assert_eq!(analyze(&p, SignConvention::AsExported).summary.combinations, 3);
        let src = p.section_source.as_ref().unwrap();
        assert_eq!((src.etabs_model.as_str(), src.stories.clone()), ("Edificio.EDB", vec!["N1".to_string(), "N2".to_string()]));
    }

    #[test]
    fn a_section_whose_stories_are_not_in_the_table_is_reported() {
        let path = edited_section("far.json", "\"stories\": [\"N1\", \"N2\"]", "\"stories\": [\"N8\", \"N9\"]");
        let e = load_project(&path, &format!("{ETABS_SECTION}/forces.csv"), None).unwrap_err();
        assert!(e.contains("N8") && e.contains("N9") && e.contains("P1"), "{e}");
    }

    #[test]
    fn the_pier_of_the_section_is_the_default_pier() {
        let csv = std::env::temp_dir().join(format!("placaia_service_{}_p2first.csv", std::process::id()));
        std::fs::write(
            &csv,
            "Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3
N1,P2,C,Bottom,-60,6,0,0,0,25
N1,P1,C,Bottom,-50,5,0,0,0,20
",
        )
        .unwrap();
        let csv = csv.to_string_lossy().into_owned();
        let p = load_project(&format!("{ETABS_SECTION}/rect.json"), &csv, None).unwrap();
        assert_eq!(p.pier.as_deref(), Some("P1"));
        let other = load_project(&format!("{ETABS_SECTION}/rect.json"), &csv, Some("P2")).unwrap();
        assert_eq!(other.pier.as_deref(), Some("P2")); // the engineer can still pick another pier
    }

    #[test]
    fn cdb_projects_have_no_section_source() {
        let p = p1a();
        assert!(p.section_source.is_none());
        assert!(!serde_json::to_string(&p).unwrap().contains("section_source"));
        assert!(serde_json::to_string(&etabs_project()).unwrap().contains("\"section_source\""));
    }

    #[test]
    fn the_stated_web_drives_the_shear_design_and_cdb_results_do_not_change() {
        let params = WallShearParams { story: "N1".into(), hm: 30.0, r: 4.0, bar: "3/8\"".into(), layers: 2 };
        let derived = shear(&etabs_project(), SignConvention::AsExported, &params).unwrap();
        assert_eq!(derived.thickness, 30.0); // web 30 = rectangle width
        let path = edited_section("web.json", "\"web\": 30.0", "\"web\": 25.0");
        let thin = load_project(&path, &format!("{ETABS_SECTION}/forces.csv"), None).unwrap();
        assert_eq!(shear(&thin, SignConvention::AsExported, &params).unwrap().thickness, 25.0);
        let p = p1a();
        let w = shear(&p, SignConvention::AsExported, &WallShearParams { story: "N1".into(), hm: 37.25, r: 6.0, bar: "3/8\"".into(), layers: 2 }).unwrap();
        assert_eq!(w.thickness, 30.0);
    }

    #[test]
    fn approving_a_json_section_records_its_file_and_fingerprint() {
        let conn = crate::audit::open_in_memory().unwrap();
        let p = etabs_project();
        let sign = [SignConvention::AsExported, SignConvention::Inverted]
            .into_iter()
            .find(|s| analyze(&p, *s).summary.passes)
            .expect("the fixture wall passes its three combinations");
        let r = approve(&conn, &p, sign, &request("Ing. Ana Quispe", true)).unwrap();
        assert_eq!(r.cdb.name, "rect.json");
        assert_eq!(r.cdb.sha256, p.sources.cdb.sha256);
        assert_eq!(r.pier, "P1");
    }

    #[test]
    fn exports_the_dxf_of_a_json_section() {
        let out = std::env::temp_dir().join("placaia_service_json_test.dxf");
        export_dxf(&etabs_project(), out.to_str().unwrap()).unwrap();
        assert!(std::fs::read_to_string(&out).unwrap().contains("PLACA P1"));
    }
}
