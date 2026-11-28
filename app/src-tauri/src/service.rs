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
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Project {
    pub name: String,
    /// Input files with their SHA-256, recorded with every approval.
    pub sources: Sources,
    pub wall: Wall,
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

/// Open a CSiCOL section and an ETABS Pier Forces table. With no `pier`, the first one is used.
pub fn load_project(cdb: &str, etabs: &str, pier: Option<&str>) -> Result<Project, String> {
    let wall = placa_io::cdb::read(cdb).map_err(|e| e.to_string())?;
    let piers = placa_io::etabs::piers(etabs).map_err(|e| e.to_string())?;
    let pier = pier.map(str::to_string).or_else(|| piers.first().cloned());
    if let Some(p) = &pier
        && !piers.contains(p)
    {
        return Err(format!("El pier {p} no está en la tabla de ETABS (hay: {}).", piers.join(", ")));
    }
    let forces = placa_io::etabs::read(etabs, pier.as_deref()).map_err(|e| e.to_string())?;
    let name = pier.clone().unwrap_or_else(|| file_stem(cdb));
    let source = |path: &str| -> Result<SourceFile, String> {
        let name = std::path::Path::new(path).file_name().map_or_else(|| path.to_string(), |n| n.to_string_lossy().into_owned());
        Ok(SourceFile { name, sha256: audit::sha256_file(path)? })
    };
    let sources = Sources { cdb: source(cdb)?, etabs: source(etabs)? };
    Ok(Project { name, sources, wall, piers, pier, forces })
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
}
