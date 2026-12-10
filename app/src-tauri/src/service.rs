//! Application service: loads the office files and runs the engine. Free of Tauri types so it is
//! testable on its own; `commands.rs` only adapts it to IPC.

use placa_core::{
    articles::Article,
    biaxial::{check_biaxial, BiaxialCheck},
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
    /// The forces came from the section file itself (no separate ETABS table was given).
    pub forces_in_section: bool,
    /// Engine revision of the layout currently applied (None: the layout as read from the file).
    pub revision: Option<i64>,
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
    /// Strain state for M3 at this Pu (neutral axis, block, bars): what the section view draws.
    pub state: Option<placa_core::interaction::SectionState>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Analysis {
    pub sign: SignConvention,
    pub summary: Summary,
    pub strong: Diagram,
    pub weak: Diagram,
    pub checks: Vec<CheckRow>,
    /// Zone of each bar (end cores and web), as the engine reads the layout: for the detail drawing.
    pub zones: Vec<placa_core::redesign::Zone>,
    /// Confinement ties of each end core, designed as a special boundary element.
    pub ties: Vec<placa_core::ties::CoreTies>,
}

/// What a section file gives the app: the wall, where it was built (PlacaIA sections only) and the
/// pier forces stored inside it (PlacaIA sections written with their forces; empty otherwise).
struct SectionFile {
    wall: Wall,
    source: Option<SectionSource>,
    forces: Vec<PierForce>,
}

/// A section file the app can open: CSiCOL `.CDB`, or a PlacaIA section built from ETABS (`.json`).
fn read_section(path: &str) -> Result<SectionFile, String> {
    let is_json = std::path::Path::new(path).extension().is_some_and(|e| e.eq_ignore_ascii_case("json"));
    if is_json {
        let s = placa_io::etabs_section::read(path).map_err(|e| e.to_string())?;
        Ok(SectionFile { wall: s.wall, source: Some(s.source), forces: s.forces })
    } else {
        Ok(SectionFile { wall: placa_io::cdb::read(path).map_err(|e| e.to_string())?, source: None, forces: Vec::new() })
    }
}

/// Open a section (CSiCOL `.CDB` or PlacaIA `.json`) and its pier forces: an ETABS Pier Forces
/// table when given, otherwise the forces stored in the `.json` section (one file holds both).
/// A table always wins over stored forces. With no `pier`, the section's own pier is used when
/// the forces have it, otherwise the first one. A PlacaIA section is only valid for its story
/// group, so only those stories' forces are loaded.
pub fn load_project(section: &str, etabs: Option<&str>, pier: Option<&str>) -> Result<Project, String> {
    let SectionFile { wall, source: section_source, forces: stored } = read_section(section)?;
    let (all, forces_in_section, origin) = match etabs {
        Some(path) => (placa_io::etabs::read(path, None).map_err(|e| e.to_string())?, false, "la tabla de ETABS"),
        None if !stored.is_empty() => (stored, true, "las fuerzas de la sección"),
        None => {
            return Err("La sección no trae fuerzas de pier: elige también la tabla Pier Forces exportada de ETABS.".into());
        }
    };
    let mut piers: Vec<String> = Vec::new();
    for f in &all {
        if !piers.contains(&f.pier) {
            piers.push(f.pier.clone());
        }
    }
    let own_pier = section_source.as_ref().map(|s| s.pier.clone()).filter(|p| piers.contains(p));
    let pier = pier.map(str::to_string).or(own_pier).or_else(|| piers.first().cloned());
    if let Some(p) = &pier
        && !piers.contains(p)
    {
        return Err(format!("El pier {p} no está en {origin} (hay: {}).", piers.join(", ")));
    }
    let mut forces: Vec<PierForce> = all.into_iter().filter(|f| pier.as_ref().is_none_or(|p| &f.pier == p)).collect();
    if let Some(src) = section_source.as_ref().filter(|s| !s.stories.is_empty()) {
        forces.retain(|f| src.stories.contains(&f.story));
        if forces.is_empty() {
            return Err(format!(
                "{} no tiene fuerzas del pier {} en los pisos de la sección ({}).",
                if forces_in_section { "La sección" } else { "La tabla de ETABS" },
                pier.as_deref().unwrap_or("-"),
                src.stories.join(", ")
            ));
        }
    }
    let name = pier.clone().unwrap_or_else(|| file_stem(section));
    let source = |path: &str| -> Result<SourceFile, String> {
        let name = std::path::Path::new(path).file_name().map_or_else(|| path.to_string(), |n| n.to_string_lossy().into_owned());
        Ok(SourceFile { name, sha256: audit::sha256_file(path)? })
    };
    // Stored forces live in the section file, so its fingerprint covers them too.
    let cdb = source(section)?;
    let etabs = match etabs {
        Some(path) => source(path)?,
        None => cdb.clone(),
    };
    Ok(Project { name, sources: Sources { cdb, etabs }, wall, section_source, piers, pier, forces, forces_in_section, revision: None })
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
            state: placa_core::interaction::section_state(
                &w.section,
                &w.material,
                placa_core::interaction::Axis::Strong,
                placa_core::interaction::End::for_moment(c.strong.mu),
                c.pu,
            ),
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
        zones: placa_core::redesign::zones(&w.section),
        ties: placa_core::ties::core_ties(&w.section, &w.material, &placa_core::redesign::zones(&w.section)),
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

/// Ask the engine to correct (where loads stick out) and lighten (where there is margin) the
/// current layout. The proposal is stored as a revision; nothing changes until it is applied.
/// An engine proposal and the full analysis of its layout, to preview it before deciding.
#[derive(Debug, Clone, Serialize)]
pub struct Proposal {
    pub revision: audit::Revision,
    pub analysis_after: Analysis,
}

pub fn propose_redesign(
    conn: &rusqlite::Connection,
    project: &Project,
    sign: SignConvention,
    opts: &placa_core::redesign::RedesignOptions,
) -> Result<Proposal, String> {
    let w = &project.wall;
    let r = placa_core::redesign::redesign_with(&w.section, &w.material, &project.forces, sign, opts);
    let mut proposed = project.clone();
    proposed.wall.section = r.section.clone();
    let analysis_after = analyze(&proposed, sign);
    fn json<T: Serialize>(v: &T) -> serde_json::Value {
        serde_json::to_value(v).unwrap_or_default()
    }
    audit::insert_revision(
        conn,
        &audit::NewRevision {
            pier: &project.name,
            sign: match sign { SignConvention::AsExported => "as_exported", SignConvention::Inverted => "inverted" },
            cdb_sha256: &project.sources.cdb.sha256,
            before: json(&r.before),
            after: {
                let mut a = json(&r.after);
                a["zones"] = json(&r.zones); // which zone each bar belongs to, for the labelled drawing
                a
            },
            steps: serde_json::json!({
                "locked": opts.locked,
                "core_length_low": opts.core_length_low,
                "core_length_high": opts.core_length_high,
                "core_min_size": opts.core_min_size,
                "max_size": opts.max_size,
                "steps": r.steps,
            }),
            section_before: json(&w.section),
            section_after: json(&r.section),
        },
    )
    .map_err(|e| format!("No se pudo registrar la revisión: {e}"))
    .map(|revision| Proposal { revision, analysis_after })
}

fn swap_layout(conn: &rusqlite::Connection, project: &mut Project, id: i64, apply: bool) -> Result<(), String> {
    let rev = audit::get_revision(conn, id).map_err(|_| format!("No existe la revisión {id}."))?;
    let (expected, target) = if apply { (&rev.section_before, &rev.section_after) } else { (&rev.section_after, &rev.section_before) };
    let current = serde_json::to_value(&project.wall.section).map_err(|e| e.to_string())?;
    if rev.pier != project.name || &current != expected {
        return Err(format!("El armado actual cambió desde la revisión {id}: vuelve a proponer la optimización."));
    }
    project.wall.section = serde_json::from_value(target.clone()).map_err(|e| e.to_string())?;
    project.revision = apply.then_some(id);
    audit::set_applied(conn, id, apply).map_err(|e| e.to_string())
}

/// Use the engine's layout of revision `id`.
pub fn apply_revision(conn: &rusqlite::Connection, project: &mut Project, id: i64) -> Result<(), String> {
    swap_layout(conn, project, id, true)
}

/// When a wall is opened again: re-apply the layouts the engineer accepted for it (same section
/// file and sign), following the chain of accepted revisions. Returns the last one, if any.
pub fn restore_applied(conn: &rusqlite::Connection, project: &mut Project, sign: SignConvention) -> Result<Option<audit::Revision>, String> {
    let sign = match sign { SignConvention::AsExported => "as_exported", SignConvention::Inverted => "inverted" };
    let revs = audit::list_revisions(conn, &project.name, 200).map_err(|e| e.to_string())?;
    let mut last = None;
    for _ in 0..revs.len() {
        let current = serde_json::to_value(&project.wall.section).map_err(|e| e.to_string())?;
        let Some(r) = revs.iter().find(|r| {
            r.applied && r.sign == sign && r.cdb_sha256 == project.sources.cdb.sha256 && r.section_before == current
        }) else { break };
        project.wall.section = serde_json::from_value(r.section_after.clone()).map_err(|e| e.to_string())?;
        project.revision = Some(r.id);
        last = Some(r.clone());
    }
    Ok(last)
}

/// Go back to the layout the revision started from.
pub fn revert_revision(conn: &rusqlite::Connection, project: &mut Project, id: i64) -> Result<(), String> {
    swap_layout(conn, project, id, false)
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

/// Neutral-axis directions the biaxial check scans around the section.
pub const BIAXIAL_ANGLES: usize = 72;
/// Governing combinations reported per sign convention.
pub const BIAXIAL_GOVERNING: usize = 5;

/// Which sign conventions to evaluate. `Both` reports them side by side, for when the engineer
/// has not confirmed the convention yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignRequest {
    AsExported,
    Inverted,
    Both,
}

impl SignRequest {
    fn conventions(self) -> Vec<SignConvention> {
        match self {
            SignRequest::AsExported => vec![SignConvention::AsExported],
            SignRequest::Inverted => vec![SignConvention::Inverted],
            SignRequest::Both => vec![SignConvention::AsExported, SignConvention::Inverted],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BiaxialRow {
    pub story: String,
    pub combo: String,
    pub location: String,
    /// Compression positive (tonf).
    pub pu: f64,
    /// Demand moments in the section convention, after the sign choice (tonf·m).
    pub mu2: f64,
    pub mu3: f64,
    /// Design moment capacity along the demand direction at Pu; 0 when Pu is outside the design range.
    pub capacity: f64,
    /// |Mu| / |φMn|; null when Pu is outside the design range (no capacity, counted as failing).
    pub demand_capacity: Option<f64>,
    pub inside: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BiaxialSignResult {
    pub sign: SignConvention,
    pub passes: bool,
    pub combinations: usize,
    pub failures: usize,
    /// Null when some combination has no capacity at its Pu.
    pub max_demand_capacity: Option<f64>,
    /// The most demanded combinations, highest ratio first.
    pub governing: Vec<BiaxialRow>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BiaxialReport {
    pub angles: usize,
    pub signs: Vec<BiaxialSignResult>,
    /// Code articles the engine applied; every one reports its verification state.
    pub articles: Vec<Article>,
}

fn biaxial_row(c: &BiaxialCheck) -> BiaxialRow {
    BiaxialRow {
        story: c.force.story.clone(),
        combo: c.force.combo.clone(),
        location: c.force.location.clone(),
        pu: c.pu,
        mu2: c.mu2,
        mu3: c.mu3,
        capacity: c.capacity,
        demand_capacity: Some(c.demand_capacity).filter(|d| d.is_finite()),
        inside: c.inside,
    }
}

/// Biaxial flexo-compression check (strain compatibility, neutral axis at any angle) of every
/// combination of the loaded pier, for one sign convention or both side by side.
pub fn biaxial(project: &Project, request: SignRequest) -> BiaxialReport {
    let w = &project.wall;
    let mut articles = Vec::new();
    let signs = request
        .conventions()
        .into_iter()
        .map(|sign| {
            let v = check_biaxial(&w.section, &w.material, &project.forces, sign, BIAXIAL_ANGLES);
            articles = v.articles.clone();
            let mut ranked: Vec<&BiaxialCheck> = v.checks.iter().collect();
            // Stable and total: an infinite ratio (no capacity) ranks first, ties keep ETABS order.
            ranked.sort_by(|a, b| b.demand_capacity.total_cmp(&a.demand_capacity));
            BiaxialSignResult {
                sign,
                passes: v.passes,
                combinations: v.checks.len(),
                failures: v.checks.iter().filter(|c| !c.inside).count(),
                max_demand_capacity: Some(v.max_demand_capacity).filter(|d| d.is_finite()),
                governing: ranked.into_iter().take(BIAXIAL_GOVERNING).map(biaxial_row).collect(),
            }
        })
        .collect();
    BiaxialReport { angles: BIAXIAL_ANGLES, signs, articles }
}

/// Write the reinforcement detail as DXF R12.
/// `required` is the boundary length (cm) the engineer's last boundary check asked for at each end, to dimension
/// it next to the core; without it only the core lengths are drawn.
pub fn export_dxf(project: &Project, path: &str, required: &placa_io::dxf::Required) -> Result<(), String> {
    let text = placa_io::dxf::section_drawing_with(&project.wall, &project.name, required);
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

/// The approval of `project` under `sign`, ready to record. The verdict is recomputed here, so an
/// approval can only be stored for a design the engine says passes.
fn build_approval(project: &Project, sign: SignConvention, req: &ApprovalRequest) -> Result<NewApproval, String> {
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
    Ok(NewApproval {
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
        revision_id: project.revision,
    })
}

/// Record the engineer's approval.
pub fn approve(
    conn: &rusqlite::Connection,
    project: &Project,
    sign: SignConvention,
    req: &ApprovalRequest,
) -> Result<ApprovalRecord, String> {
    audit::insert(conn, &build_approval(project, sign, req)?)
        .map_err(|e| format!("No se pudo registrar la aprobación: {e}"))
}

/// One signature over several story groups ("Aprobar y dibujar todas"): each group's section file is
/// opened, re-verified by the engine and recorded as its own approval row, all or none. Drawing needs the
/// engineer's CIP (project rule 5), so unlike a plain approval it cannot be blank here.
pub fn approve_groups(
    conn: &rusqlite::Connection,
    sections: &[String],
    sign: SignConvention,
    req: &ApprovalRequest,
) -> Result<Vec<ApprovalRecord>, String> {
    if sections.is_empty() {
        return Err("No hay grupos con armado para aprobar.".into());
    }
    if req.cip.as_deref().map(str::trim).unwrap_or("").is_empty() {
        return Err("Ingresa el CIP del ingeniero: es obligatorio para dibujar en AutoCAD.".into());
    }
    let mut unique: Vec<&String> = Vec::new();
    for s in sections {
        if !unique.contains(&s) {
            unique.push(s);
        }
    }
    let note = if unique.len() > 1 { format!("Firma conjunta de {} grupos", unique.len()) } else { String::new() };
    let mut items = Vec::new();
    for section in unique {
        let name = std::path::Path::new(section).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let project = load_project(section, None, None).map_err(|e| format!("{name}: {e}"))?;
        let mut item = build_approval(&project, sign, req).map_err(|e| format!("{name}: {e}"))?;
        item.notes = [item.notes.trim(), note.as_str()].iter().filter(|t| !t.is_empty()).copied().collect::<Vec<_>>().join(" · ");
        items.push(item);
    }
    audit::insert_all(conn, &items).map_err(|e| format!("No se pudo registrar la aprobación: {e}"))
}

fn file_stem(path: &str) -> String {
    std::path::Path::new(path).file_stem().map_or_else(|| "placa".into(), |s| s.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/source");

    fn p1a() -> Project {
        load_project(&format!("{SOURCE}/P1A.CDB"), Some(&format!("{SOURCE}/diseno_P1A.xlsx")), None).unwrap()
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
        let e = load_project(&format!("{SOURCE}/P1A.CDB"), Some(&format!("{SOURCE}/diseno_P1A.xlsx")), Some("P9")).unwrap_err();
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
        export_dxf(&p, out.to_str().unwrap(), &Default::default()).unwrap();
        let text = std::fs::read_to_string(&out).unwrap();
        assert!(text.contains("PLACA P1a") && text.trim_end().ends_with("EOF"));
        assert!(text.contains("\nACERO_1\n"), "bars go on a layer per diameter");
        assert!(!text.contains("Lb req"), "no requirement was given");
    }

    #[test]
    fn the_required_boundary_length_reaches_the_drawing() {
        let p = p1a();
        let out = std::env::temp_dir().join("placaia_service_required_test.dxf");
        let required = placa_io::dxf::Required { low: Some(52.0), high: Some(48.0) };
        export_dxf(&p, out.to_str().unwrap(), &required).unwrap();
        let text = std::fs::read_to_string(&out).unwrap();
        assert!(text.contains("Lb req = 52 cm") && text.contains("Lb req = 48 cm"));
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
    fn an_accepted_layout_comes_back_when_the_wall_is_opened_again() {
        let conn = crate::audit::open_in_memory().unwrap();
        let s = SignConvention::AsExported;
        let mut p = p1a();
        let prop = propose_redesign(&conn, &p, s, &placa_core::redesign::RedesignOptions::default()).unwrap();
        apply_revision(&conn, &mut p, prop.revision.id).unwrap();

        let mut reopened = p1a(); // read from the files again
        let back = restore_applied(&conn, &mut reopened, s).unwrap().expect("the accepted revision");
        assert_eq!(back.id, prop.revision.id);
        assert_eq!(reopened.revision, Some(prop.revision.id));
        assert_eq!(serde_json::to_value(&reopened.wall.section).unwrap(), back.section_after);

        // only for the sign it was made with, and not once undone
        assert!(restore_applied(&conn, &mut p1a(), SignConvention::Inverted).unwrap().is_none());
        revert_revision(&conn, &mut p, prop.revision.id).unwrap();
        assert!(restore_applied(&conn, &mut p1a(), s).unwrap().is_none());
    }

    #[test]
    fn analysis_names_the_zone_of_every_bar_for_the_detail_drawing() {
        use placa_core::redesign::Zone;
        let p = p1a();
        for sign in [SignConvention::AsExported, SignConvention::Inverted] {
            let a = analyze(&p, sign);
            assert_eq!(a.zones.len(), p.wall.section.bars.len());
            assert!(a.zones.contains(&Zone::LowEnd) && a.zones.contains(&Zone::HighEnd) && a.zones.contains(&Zone::Web));
            assert_eq!(a.ties.iter().map(|t| t.zone).collect::<Vec<_>>(), vec![Zone::LowEnd, Zone::HighEnd]);
            assert!(a.ties.iter().all(|t| t.legs_fit && t.s > 0.0));
        }
    }

    #[test]
    fn every_combination_carries_the_section_state_it_draws() {
        let p = p1a();
        let a = analyze(&p, SignConvention::AsExported);
        let bars = p.wall.section.bars.len();
        for c in &a.checks {
            let st = c.state.as_ref().expect("Pu inside the diagram range");
            assert_eq!(st.bars.len(), bars);
            let high = c.m3 >= 0.0;
            assert_eq!(st.end == placa_core::interaction::End::High, high, "compressed end follows the sign of M3");
        }
        // the failing N1 combination is in tension: most bars pulled
        let worst = a.checks.iter().find(|c| !c.passes).unwrap();
        let st = worst.state.as_ref().unwrap();
        assert!(st.bars.iter().filter(|b| b.strain < 0.0).count() > bars / 2);
    }

    #[test]
    fn redesign_is_proposed_applied_approved_and_reverted_with_its_trace() {
        let conn = crate::audit::open_in_memory().unwrap();
        let mut p = p1a();
        let original = p.wall.section.clone();
        let rev = propose_redesign(&conn, &p, SignConvention::AsExported, &Default::default()).unwrap().revision;
        assert_eq!((rev.before["failures"].as_u64(), rev.after["failures"].as_u64()), (Some(2), Some(0)));
        assert!(!rev.applied && rev.steps["steps"].as_array().is_some_and(|s| !s.is_empty()));
        assert_eq!(p.wall.section, original, "proposing changes nothing");

        apply_revision(&conn, &mut p, rev.id).unwrap();
        assert_eq!(p.revision, Some(rev.id));
        assert!(analyze(&p, SignConvention::AsExported).summary.passes);
        assert!(crate::audit::get_revision(&conn, rev.id).unwrap().applied);

        let a = approve(&conn, &p, SignConvention::AsExported, &request("Ing. Ana Quispe", true)).unwrap();
        assert_eq!(a.revision_id, Some(rev.id), "the approval names the layout version it approved");

        revert_revision(&conn, &mut p, rev.id).unwrap();
        assert_eq!((p.wall.section.clone(), p.revision), (original, None));
        assert_eq!(crate::audit::list_revisions(&conn, &p.name, 10).unwrap().len(), 1);
    }

    #[test]
    fn a_revision_only_applies_to_the_layout_it_was_made_for() {
        let conn = crate::audit::open_in_memory().unwrap();
        let mut p = p1a();
        let rev = propose_redesign(&conn, &p, SignConvention::AsExported, &Default::default()).unwrap().revision;
        p.wall.section.bars[0].area += 1.0; // the layout changed meanwhile
        assert!(apply_revision(&conn, &mut p, rev.id).unwrap_err().contains("cambió"));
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
        load_project(&format!("{ETABS_SECTION}/rect.json"), Some(&format!("{ETABS_SECTION}/forces.csv")), None).unwrap()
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
        let p = load_project(upper.to_str().unwrap(), Some(&format!("{ETABS_SECTION}/forces.csv")), None).unwrap();
        assert_eq!(p.wall.section.bars.len(), 6);
        let e = load_project(&format!("{ETABS_SECTION}/forces.csv"), Some(&format!("{ETABS_SECTION}/forces.csv")), None).unwrap_err();
        assert!(e.contains("XSectionComposite"), "{e}");
    }

    #[test]
    fn other_json_files_are_refused_in_spanish() {
        let e = load_project(&format!("{SOURCE}/../section.json"), Some(&format!("{ETABS_SECTION}/forces.csv")), None).unwrap_err();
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
        let e = load_project(&path, Some(&format!("{ETABS_SECTION}/forces.csv")), None).unwrap_err();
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
        let p = load_project(&format!("{ETABS_SECTION}/rect.json"), Some(&csv), None).unwrap();
        assert_eq!(p.pier.as_deref(), Some("P1"));
        let other = load_project(&format!("{ETABS_SECTION}/rect.json"), Some(&csv), Some("P2")).unwrap();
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
        let thin = load_project(&path, Some(&format!("{ETABS_SECTION}/forces.csv")), None).unwrap();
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
        export_dxf(&etabs_project(), out.to_str().unwrap(), &Default::default()).unwrap();
        assert!(std::fs::read_to_string(&out).unwrap().contains("PLACA P1"));
    }

    // ---- one signature over several groups ----

    fn group_copy(name: &str, pier: &str) -> String {
        let text = std::fs::read_to_string(format!("{ETABS_SECTION}/rect_with_forces.json")).unwrap().replace("\"pier\": \"P1\"", &format!("\"pier\": \"{pier}\""));
        let path = std::env::temp_dir().join(format!("placaia_service_{}_{name}", std::process::id()));
        std::fs::write(&path, text).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn passing_sign(section: &str) -> SignConvention {
        let p = load_project(section, None, None).unwrap();
        [SignConvention::AsExported, SignConvention::Inverted].into_iter().find(|s| analyze(&p, *s).summary.passes).expect("fixture passes under one sign")
    }

    fn signed(cip: Option<&str>) -> ApprovalRequest {
        ApprovalRequest { engineer: "Ing. Ana Quispe".into(), cip: cip.map(str::to_string), notes: "Revisado".into(), sign_confirmed: true, hm: Some(24.3), delta_u: Some(5.1) }
    }

    #[test]
    fn one_signature_is_recorded_per_group_with_each_files_fingerprint() {
        let conn = crate::audit::open_in_memory().unwrap();
        let (a, b) = (group_copy("g_a.json", "P1"), group_copy("g_b.json", "P2"));
        let sign = passing_sign(&a);
        let rs = approve_groups(&conn, &[a.clone(), b.clone(), a.clone()], sign, &signed(Some("123456"))).unwrap();
        assert_eq!(rs.len(), 2, "a group listed twice is recorded once");
        assert_eq!(rs.iter().map(|r| r.pier.as_str()).collect::<Vec<_>>(), ["P1", "P2"]);
        assert_eq!(rs[0].cdb.sha256, crate::audit::sha256_file(&a).unwrap());
        assert_eq!(rs[1].cdb.sha256, crate::audit::sha256_file(&b).unwrap());
        assert!(rs.iter().all(|r| r.engineer == "Ing. Ana Quispe" && r.cip.as_deref() == Some("123456")));
        assert!(rs[0].notes.contains("Revisado") && rs[0].notes.contains("Firma conjunta de 2 grupos"), "{}", rs[0].notes);
        assert_eq!(crate::audit::list(&conn, 10).unwrap().len(), 2);
    }

    #[test]
    fn a_group_approval_needs_name_cip_sign_confirmation_and_groups() {
        let conn = crate::audit::open_in_memory().unwrap();
        let a = group_copy("g_c.json", "P1");
        let sign = passing_sign(&a);
        let sections = [a];
        for cip in [None, Some(""), Some("   ")] {
            assert!(approve_groups(&conn, &sections, sign, &signed(cip)).unwrap_err().contains("CIP"));
        }
        let mut blank = signed(Some("1"));
        blank.engineer = "  ".into();
        assert!(approve_groups(&conn, &sections, sign, &blank).unwrap_err().contains("nombre"));
        let mut unconfirmed = signed(Some("1"));
        unconfirmed.sign_confirmed = false;
        assert!(approve_groups(&conn, &sections, sign, &unconfirmed).unwrap_err().contains("signo"));
        assert!(approve_groups(&conn, &[], sign, &signed(Some("1"))).unwrap_err().contains("No hay grupos"));
        assert!(crate::audit::list(&conn, 10).unwrap().is_empty());
    }

    #[test]
    fn a_group_that_fails_the_engine_stops_the_whole_signature() {
        let conn = crate::audit::open_in_memory().unwrap();
        let a = group_copy("g_d.json", "P1");
        let text = std::fs::read_to_string(&a).unwrap();
        assert!(text.contains("\"m3\": 20.0"), "fixture moment changed");
        let bad = std::env::temp_dir().join(format!("placaia_service_{}_g_weak.json", std::process::id()));
        std::fs::write(&bad, text.replace("\"m3\": 20.0", "\"m3\": 20000.0")).unwrap();
        let bad = bad.to_string_lossy().into_owned();
        let sign = passing_sign(&a);
        let e = approve_groups(&conn, &[a, bad], sign, &signed(Some("1"))).unwrap_err();
        assert!(e.contains("g_weak.json") && e.contains("No se puede aprobar"), "{e}");
        assert!(crate::audit::list(&conn, 10).unwrap().is_empty(), "no group is recorded when one fails");
    }

    // ---- one file: section + forces ----

    fn one_file() -> String {
        format!("{ETABS_SECTION}/rect_with_forces.json")
    }

    #[test]
    fn a_section_with_stored_forces_opens_alone() {
        let p = load_project(&one_file(), None, None).unwrap();
        assert!(p.forces_in_section);
        assert_eq!((p.pier.as_deref(), p.name.as_str(), p.piers.clone()), (Some("P1"), "P1", vec!["P1".to_string()]));
        assert_eq!(p.forces.len(), 3);
        // the stored rows are the same as the table's for this story group, so the engine agrees
        let two = etabs_project();
        assert!(!two.forces_in_section);
        assert_eq!(p.forces, two.forces);
        assert_eq!(
            analyze(&p, SignConvention::AsExported).summary.max_demand_capacity,
            analyze(&two, SignConvention::AsExported).summary.max_demand_capacity
        );
    }

    #[test]
    fn the_stored_forces_are_covered_by_the_section_fingerprint() {
        let p = load_project(&one_file(), None, None).unwrap();
        assert_eq!(p.sources.cdb.name, "rect_with_forces.json");
        assert_eq!(p.sources.etabs, p.sources.cdb);
        assert_eq!(p.sources.cdb.sha256.len(), 64);
    }

    #[test]
    fn a_table_still_wins_over_stored_forces() {
        let csv = std::env::temp_dir().join(format!("placaia_service_{}_table_wins.csv", std::process::id()));
        std::fs::write(&csv, "Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\nN1,P1,Other,Bottom,-70,7,0,0,0,30\n").unwrap();
        let p = load_project(&one_file(), Some(csv.to_str().unwrap()), None).unwrap();
        assert!(!p.forces_in_section);
        assert_eq!(p.forces.len(), 1);
        assert_eq!(p.forces[0].combo, "Other");
        assert_eq!(p.sources.etabs.name, csv.file_name().unwrap().to_string_lossy());
    }

    #[test]
    fn without_forces_anywhere_the_engineer_is_asked_for_the_table() {
        for section in [format!("{ETABS_SECTION}/rect.json"), format!("{SOURCE}/P1A.CDB")] {
            let e = load_project(&section, None, None).unwrap_err();
            assert!(e.contains("no trae fuerzas") && e.contains("Pier Forces"), "{e}");
        }
    }

    #[test]
    fn stored_forces_respect_the_pier_and_the_story_group() {
        let e = load_project(&one_file(), None, Some("P9")).unwrap_err();
        assert!(e.contains("P9") && e.contains("P1") && e.contains("de la sección"), "{e}");
        let text = std::fs::read_to_string(one_file()).unwrap().replace("\"stories\": [\"N1\", \"N2\"]", "\"stories\": [\"N8\"]");
        let path = std::env::temp_dir().join(format!("placaia_service_{}_stored_far.json", std::process::id()));
        std::fs::write(&path, text).unwrap();
        let e = load_project(path.to_str().unwrap(), None, None).unwrap_err();
        assert!(e.contains("N8") && e.contains("P1"), "{e}");
    }

    // ---- biaxial ----

    fn biaxial_of(p: &Project, sign: SignConvention) -> BiaxialSignResult {
        let request = match sign {
            SignConvention::AsExported => SignRequest::AsExported,
            SignConvention::Inverted => SignRequest::Inverted,
        };
        biaxial(p, request).signs.remove(0)
    }

    #[test]
    fn biaxial_reports_both_signs_side_by_side_from_the_engine() {
        let p = p1a();
        let both = biaxial(&p, SignRequest::Both);
        assert_eq!(both.angles, BIAXIAL_ANGLES);
        assert_eq!(both.signs.iter().map(|s| s.sign).collect::<Vec<_>>(), vec![SignConvention::AsExported, SignConvention::Inverted]);
        let w = &p.wall;
        for s in &both.signs {
            let direct = placa_core::biaxial::check_biaxial(&w.section, &w.material, &p.forces, s.sign, BIAXIAL_ANGLES);
            assert_eq!((s.combinations, s.passes), (90, direct.passes));
            assert_eq!(s.max_demand_capacity, Some(direct.max_demand_capacity));
            assert_eq!(s.failures, direct.checks.iter().filter(|c| !c.inside).count());
        }
    }

    #[test]
    fn the_two_signs_are_different_questions_for_the_asymmetric_p1a() {
        let both = biaxial(&p1a(), SignRequest::Both);
        assert_ne!(both.signs[0].max_demand_capacity, both.signs[1].max_demand_capacity);
    }

    #[test]
    fn a_single_sign_request_evaluates_only_that_sign() {
        let p = p1a();
        let one = biaxial(&p, SignRequest::Inverted);
        assert_eq!(one.signs.len(), 1);
        assert_eq!(one.signs[0], biaxial(&p, SignRequest::Both).signs[1]);
    }

    #[test]
    fn the_five_governing_rows_are_the_highest_ratios_first() {
        let p = p1a();
        for s in biaxial(&p, SignRequest::Both).signs {
            assert_eq!(s.governing.len(), 5);
            let dcs: Vec<f64> = s.governing.iter().map(|r| r.demand_capacity.unwrap()).collect();
            assert!(dcs.windows(2).all(|w| w[0] >= w[1]), "{dcs:?}");
            assert_eq!(Some(dcs[0]), s.max_demand_capacity);
            let r = &s.governing[0];
            assert!(!r.story.is_empty() && !r.combo.is_empty() && !r.location.is_empty());
            assert_eq!(r.inside, dcs[0] <= 1.0);
        }
    }

    #[test]
    fn biaxial_with_fewer_rows_than_five_lists_them_all() {
        let r = biaxial_of(&etabs_project(), SignConvention::AsExported);
        assert_eq!((r.combinations, r.governing.len()), (3, 3));
    }

    #[test]
    fn biaxial_applies_unverified_articles_of_the_engine() {
        let r = biaxial(&p1a(), SignRequest::AsExported);
        assert_eq!(r.articles, placa_core::articles::for_module("biaxial"));
        assert!(!r.articles.is_empty() && r.articles.iter().all(|a| !a.verified && !a.reference.is_empty()));
        let json = serde_json::to_value(&r).unwrap();
        assert_eq!(json["articles"][0]["verified"], false);
        assert!(json["articles"][0]["code"].as_str().unwrap().starts_with("E060"));
    }

    #[test]
    fn a_pu_beyond_the_design_range_has_no_ratio_and_fails_instead_of_breaking_the_json() {
        let mut p = etabs_project();
        p.forces[0].p = -1.0e6; // far above the axial capacity
        let r = biaxial_of(&p, SignConvention::AsExported);
        assert!(!r.passes && r.failures >= 1);
        assert_eq!(r.max_demand_capacity, None);
        assert_eq!(r.governing[0].demand_capacity, None); // ranks first
        assert!(!r.governing[0].inside);
        let json = serde_json::to_value(&r).unwrap();
        assert!(json["max_demand_capacity"].is_null() && json["governing"][0]["demand_capacity"].is_null());
        assert!(r.governing[1].demand_capacity.is_some());
    }

    #[test]
    fn biaxial_works_on_a_single_file_project() {
        let p = load_project(&one_file(), None, None).unwrap();
        let r = biaxial(&p, SignRequest::Both);
        assert!(r.signs.iter().all(|s| s.combinations == 3));
    }

    #[test]
    fn sign_request_is_read_from_the_ipc_names() {
        for (text, want) in [("as_exported", SignRequest::AsExported), ("inverted", SignRequest::Inverted), ("both", SignRequest::Both)] {
            assert_eq!(serde_json::from_str::<SignRequest>(&format!("\"{text}\"")).unwrap(), want);
        }
        assert!(serde_json::from_str::<SignRequest>("\"neither\"").is_err());
    }
}
