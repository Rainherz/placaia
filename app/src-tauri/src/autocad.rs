//! "Dibujar en AutoCAD": sends approved section files to the PlacaIA command line
//! (`placaia draw --approval … --section … --json`), which draws them in the open AutoCAD or, when it
//! is closed, writes a DXF. The app draws nothing itself and never approves: it only refuses early
//! (no name, no CIP, a section that changed since it was signed) and hands the signature over as a
//! file the command line verifies again on its own. Free of Tauri types so it is testable with a
//! fake CLI (no AutoCAD).

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::audit::{self, ApprovalRecord};
use crate::etabs::run_cli;

/// A signed approval and the section file it was given for.
#[derive(Debug, Clone, Deserialize)]
pub struct DrawItem {
    pub approval_id: i64,
    pub section: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct DrawnDetail {
    pub name: String,
    pub title: String,
    /// `None` for a draft: nobody signed it.
    pub approval_id: Option<i64>,
    pub engineer: Option<String>,
    pub cip: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct DrawOutcome {
    /// `autocad` (drawn in the open drawing) or `dxf` (AutoCAD was closed: a DXF was written).
    pub mode: String,
    pub drawn: usize,
    pub autocad_open: bool,
    pub drawing: Option<String>,
    pub dxf: Option<String>,
    pub warning: Option<String>,
    pub details: Vec<DrawnDetail>,
    pub skipped: Vec<Value>,
    /// `true` for a draft (`--borrador`): stamped as unapproved, with no engineer, CIP or approval id.
    pub draft: bool,
    pub engineer: Option<String>,
    pub cip: Option<String>,
    /// What the engineer reads, in Spanish.
    #[serde(skip_deserializing)]
    pub message: String,
}

fn noun(n: usize) -> &'static str {
    if n == 1 { "detalle" } else { "detalles" }
}

fn message_for(o: &DrawOutcome) -> String {
    if o.draft {
        return if o.mode == "dxf" {
            format!(
                "AutoCAD no está abierto: se generó el borrador DXF en {} ({} {}, sin aprobar).",
                o.dxf.as_deref().unwrap_or("la carpeta de PlacaIA"),
                o.drawn,
                noun(o.drawn)
            )
        } else {
            format!("Borrador dibujado en AutoCAD: {} {} (sin aprobar).", o.drawn, noun(o.drawn))
        };
    }
    if o.mode == "dxf" {
        format!(
            "AutoCAD no está abierto: se generó DXF en {} ({} {}).",
            o.dxf.as_deref().unwrap_or("la carpeta de PlacaIA"),
            o.drawn,
            noun(o.drawn)
        )
    } else {
        format!("Dibujado en AutoCAD: {} {}.", o.drawn, noun(o.drawn))
    }
}

/// Refuse anything that is not an engineer's signature over exactly this section file. This is a first
/// line of defence; the command line checks the same again from the file it receives.
pub fn verify(record: &ApprovalRecord, section: &str) -> Result<(), String> {
    let file = Path::new(section).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| section.into());
    if record.engineer.trim().is_empty() {
        return Err(format!("La aprobación {} no tiene el nombre del ingeniero: no se dibuja.", record.id));
    }
    if record.cip.as_deref().map(str::trim).unwrap_or("").is_empty() {
        return Err(format!("La aprobación {} no tiene CIP: sin CIP no se dibuja en AutoCAD.", record.id));
    }
    if !record.passes {
        return Err(format!("La aprobación {} es de una placa que no cumple: no se dibuja.", record.id));
    }
    let sha = audit::sha256_file(section)?;
    if sha != record.cdb.sha256 {
        return Err(format!(
            "La sección {file} cambió desde la aprobación {} ({}): vuelve a aprobarla.",
            record.id, record.cdb.name
        ));
    }
    Ok(())
}

/// The file the command line reads: who signed, and the fingerprint of every approved section.
pub fn approval_document(items: &[(ApprovalRecord, String)]) -> Value {
    let first = &items[0].0;
    let approvals: Vec<Value> = items
        .iter()
        .map(|(r, section)| {
            json!({
                "id": r.id,
                "pier": r.pier,
                "section_name": Path::new(section).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                "section_sha256": r.cdb.sha256,
                "passes": r.passes,
                "engineer": r.engineer,
                "cip": r.cip,
                "signed_at": r.created_at,
            })
        })
        .collect();
    json!({
        "engineer": first.engineer,
        "cip": first.cip,
        "signed_at": first.created_at,
        "approvals": approvals,
    })
}

/// Draw the approved sections. Slow when AutoCAD has to start answering: call off the UI thread.
pub fn draw(cli: &str, work_dir: &Path, items: &[(ApprovalRecord, String)]) -> Result<DrawOutcome, String> {
    if items.is_empty() {
        return Err("No hay grupos aprobados para dibujar.".into());
    }
    for (record, section) in items {
        verify(record, section)?;
    }
    let dir = work_dir.join("autocad");
    std::fs::create_dir_all(&dir).map_err(|e| format!("No se pudo preparar la carpeta {}: {e}", dir.display()))?;
    let ids = items.iter().map(|(r, _)| r.id.to_string()).collect::<Vec<_>>().join("-");
    let approval = dir.join(format!("aprobacion_{ids}.json"));
    let text = serde_json::to_string_pretty(&approval_document(items)).map_err(|e| e.to_string())?;
    std::fs::write(&approval, text).map_err(|e| format!("No se pudo guardar la aprobación para AutoCAD: {e}"))?;

    let mut args = vec!["draw".to_string(), format!("--approval={}", approval.display())];
    for (_, section) in items {
        args.push(format!("--section={section}"));
    }
    args.push(format!("--dxf-out={}", dir.join(format!("detalles_{ids}.dxf")).display()));
    args.push("--json".into());

    let doc = run_cli(cli, &args)?;
    let mut outcome: DrawOutcome =
        serde_json::from_value(doc).map_err(|e| format!("La respuesta de placaia no tiene el formato esperado: {e}"))?;
    outcome.message = message_for(&outcome);
    Ok(outcome)
}

/// Draw sections as an unsigned DRAFT (`placaia draw --borrador`): no engineer, no CIP and no approval
/// file. The command line stamps every detail "BORRADOR - SIN APROBAR - NO VALIDO PARA CONSTRUCCION".
/// Slow when AutoCAD has to start answering: call off the UI thread.
pub fn draw_draft(cli: &str, work_dir: &Path, sections: &[String]) -> Result<DrawOutcome, String> {
    if sections.is_empty() {
        return Err("No hay secciones para dibujar el borrador.".into());
    }
    for section in sections {
        if !Path::new(section).is_file() {
            return Err(format!("No se encontró el archivo de sección {section}: no se dibuja el borrador."));
        }
    }
    // The draft DXF goes into the design folder (<design>/<pier>/<group>.json → <design>), where the
    // app's "Abrir DXF" may open it; the app data folder is the fallback for loose sections.
    let design = Path::new(&sections[0]).parent().and_then(Path::parent).filter(|d| d.join("resultado_building.json").is_file() || d.join("resultado_design.json").is_file());
    let dir = design.map(Path::to_path_buf).unwrap_or_else(|| work_dir.join("autocad"));
    std::fs::create_dir_all(&dir).map_err(|e| format!("No se pudo preparar la carpeta {}: {e}", dir.display()))?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);

    let mut args = vec!["draw".to_string(), "--borrador".to_string()];
    for section in sections {
        args.push(format!("--section={section}"));
    }
    args.push(format!("--dxf-out={}", dir.join(format!("borrador_{stamp}.dxf")).display()));
    args.push("--json".into());

    let doc = run_cli(cli, &args)?;
    let mut outcome: DrawOutcome =
        serde_json::from_value(doc).map_err(|e| format!("La respuesta de placaia no tiene el formato esperado: {e}"))?;
    outcome.draft = true;
    outcome.message = message_for(&outcome);
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audit::{NewApproval, SourceFile};
    use crate::testing::FakeCli;

    /// A section file in the temp dir and the approval recorded for it.
    struct Signed {
        record: ApprovalRecord,
        section: String,
        _guard: std::path::PathBuf,
    }

    fn signed_with(name: &str, engineer: &str, cip: Option<&str>, passes: bool) -> Signed {
        let path = std::env::temp_dir().join(format!("placaia_autocad_{}_{name}.json", std::process::id()));
        std::fs::write(&path, format!("{{\"format\":\"placaia-section/1\",\"n\":\"{name}\"}}")).unwrap();
        let section = path.to_string_lossy().into_owned();
        let conn = audit::open_in_memory().unwrap();
        let record = audit::insert(
            &conn,
            &NewApproval {
                pier: "P1".into(),
                sign: "inverted".into(),
                passes,
                max_demand_capacity: 0.8,
                failures: 0,
                combinations: 3,
                steel_area: 10.0,
                engineer: engineer.into(),
                cip: cip.map(str::to_string),
                notes: String::new(),
                cdb: SourceFile { name: format!("{name}.json"), sha256: audit::sha256_file(&section).unwrap() },
                etabs: SourceFile { name: format!("{name}.json"), sha256: audit::sha256_file(&section).unwrap() },
                hm: None,
                delta_u: None,
                revision_id: None,
            },
        )
        .unwrap();
        Signed { record, section, _guard: path }
    }

    fn signed(name: &str) -> Signed {
        signed_with(name, "Ing. Ana Quispe", Some("123456"), true)
    }

    fn items(s: &[&Signed]) -> Vec<(ApprovalRecord, String)> {
        s.iter().enumerate().map(|(i, x)| (ApprovalRecord { id: i as i64 + 1, ..x.record.clone() }, x.section.clone())).collect()
    }

    fn work_dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("placaia_autocad_work_{}_{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    const DRAWN: &str = r#"{"mode":"autocad","autocad_open":true,"drawing":"C:/planos/e.dwg","dxf":null,"drawn":2,
        "details":[{"name":"P1","title":"PLACA P1 (1er @ 2do NIVEL)","approval_id":1},{"name":"P2","title":"PLACA P2","approval_id":2}],
        "skipped":[],"warning":null,"engineer":"Ing. Ana Quispe","cip":"123456"}"#;

    #[test]
    fn approved_groups_are_drawn_through_the_command_line_with_a_signature_file() {
        let (a, b) = (signed("draw_a"), signed("draw_b"));
        let cli = FakeCli::ok("draw_ok", DRAWN);
        let work = work_dir("ok");
        let out = draw(&cli.program, &work, &items(&[&a, &b])).unwrap();
        assert_eq!((out.mode.as_str(), out.drawn, out.autocad_open), ("autocad", 2, true));
        assert_eq!(out.message, "Dibujado en AutoCAD: 2 detalles.");
        assert_eq!(out.details[0].title, "PLACA P1 (1er @ 2do NIVEL)");
        let calls = cli.calls();
        for want in ["draw", "--approval=", "aprobacion_1-2.json", &format!("--section={}", a.section), &format!("--section={}", b.section), "--dxf-out=", "detalles_1-2.dxf", "--json"] {
            assert!(calls.contains(want), "falta {want} en {calls}");
        }
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(work.join("autocad/aprobacion_1-2.json")).unwrap()).unwrap();
        assert_eq!((doc["engineer"].as_str(), doc["cip"].as_str()), (Some("Ing. Ana Quispe"), Some("123456")));
        assert_eq!(doc["approvals"].as_array().unwrap().len(), 2);
        assert_eq!(doc["approvals"][0]["section_sha256"].as_str(), Some(a.record.cdb.sha256.as_str()));
        assert_eq!(doc["approvals"][1]["section_sha256"].as_str(), Some(b.record.cdb.sha256.as_str()));
        assert_eq!(doc["approvals"][0]["section_name"].as_str().unwrap(), format!("placaia_autocad_{}_draw_a.json", std::process::id()));
        let _ = std::fs::remove_dir_all(work);
    }

    #[test]
    fn a_single_detail_reads_in_the_singular() {
        let a = signed("draw_one");
        let cli = FakeCli::ok("draw_one", r#"{"mode":"autocad","autocad_open":true,"drawn":1,"details":[]}"#);
        let out = draw(&cli.program, &work_dir("one"), &items(&[&a])).unwrap();
        assert_eq!(out.message, "Dibujado en AutoCAD: 1 detalle.");
    }

    #[test]
    fn with_autocad_closed_the_dxf_is_reported_clearly() {
        let a = signed("draw_dxf");
        let cli = FakeCli::ok("draw_dxf", r#"{"mode":"dxf","autocad_open":false,"drawing":null,"dxf":"C:/o/detalles_1.dxf","drawn":1,"details":[]}"#);
        let out = draw(&cli.program, &work_dir("dxf"), &items(&[&a])).unwrap();
        assert_eq!((out.mode.as_str(), out.autocad_open, out.dxf.as_deref()), ("dxf", false, Some("C:/o/detalles_1.dxf")));
        assert_eq!(out.message, "AutoCAD no está abierto: se generó DXF en C:/o/detalles_1.dxf (1 detalle).");
    }

    fn refused(s: Signed, why: &str) {
        let cli = FakeCli::ok("draw_never", DRAWN);
        let e = draw(&cli.program, &work_dir("never"), &items(&[&s])).unwrap_err();
        assert!(e.contains(why), "{e}");
        assert_eq!(cli.calls(), "", "the CLI must not run for an invalid approval");
        assert!(!work_dir("never").exists(), "nothing is written for an invalid approval");
    }

    #[test]
    fn nothing_is_drawn_without_a_valid_signature() {
        refused(signed_with("r_cip_none", "Ing. Ana Quispe", None, true), "CIP");
        refused(signed_with("r_cip_blank", "Ing. Ana Quispe", Some("  "), true), "CIP");
        refused(signed_with("r_fail", "Ing. Ana Quispe", Some("1"), false), "no cumple");
        let mut nameless = signed("r_name");
        nameless.record.engineer = "  ".into();
        refused(nameless, "nombre");
        let edited = signed("r_edit");
        std::fs::write(&edited.section, "{\"changed\":true}").unwrap();
        refused(edited, "cambió");
        let mut gone = signed("r_gone");
        std::fs::remove_file(&gone.section).unwrap();
        gone.section = format!("{}.missing", gone.section);
        refused(gone, "No se pudo leer");
    }

    #[test]
    fn one_unsigned_group_stops_the_whole_batch() {
        let (ok, bad) = (signed("draw_batch_ok"), signed_with("draw_batch_bad", "Ing. Ana Quispe", None, true));
        let cli = FakeCli::ok("draw_batch", DRAWN);
        assert!(draw(&cli.program, &work_dir("batch"), &items(&[&ok, &bad])).unwrap_err().contains("CIP"));
        assert_eq!(cli.calls(), "");
        assert!(draw(&cli.program, &work_dir("batch"), &[]).unwrap_err().contains("No hay grupos"));
    }

    #[test]
    fn a_refusal_from_the_command_line_is_explained() {
        let a = signed("draw_refused");
        let cli = FakeCli::new("draw_refused", r#"{"error":"la sección x cambió","kind":"approval_refused"}"#, "", 2);
        let e = draw(&cli.program, &work_dir("refused"), &items(&[&a])).unwrap_err();
        assert!(e.contains("aprobación no válida") && e.contains("cambió"), "{e}");
    }

    const DRAFT: &str = r#"{"mode":"autocad","draft":true,"autocad_open":true,"drawing":"C:/planos/e.dwg","dxf":null,"drawn":2,
        "details":[{"name":"P1","title":"BORRADOR - SIN APROBAR - NO VALIDO PARA CONSTRUCCION | PLACA P1","approval_id":null,"engineer":null,"cip":null},
                   {"name":"P2","title":"BORRADOR - SIN APROBAR - NO VALIDO PARA CONSTRUCCION | PLACA P2","approval_id":null,"engineer":null,"cip":null}],
        "skipped":[],"warning":null,"engineer":null,"cip":null}"#;

    fn section_file(name: &str) -> String {
        let path = std::env::temp_dir().join(format!("placaia_draft_{}_{name}.json", std::process::id()));
        std::fs::write(&path, r#"{"format":"placaia-section/1"}"#).unwrap();
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn a_draft_is_drawn_without_any_approval_and_says_so() {
        let (a, b) = (section_file("a"), section_file("b"));
        let cli = FakeCli::ok("draft_ok", DRAFT);
        let work = work_dir("draft_ok");
        let out = draw_draft(&cli.program, &work, &[a.clone(), b.clone()]).unwrap();
        assert_eq!((out.mode.as_str(), out.drawn, out.draft), ("autocad", 2, true));
        assert_eq!(out.message, "Borrador dibujado en AutoCAD: 2 detalles (sin aprobar).");
        assert_eq!((out.details[0].approval_id, out.details[0].engineer.as_deref(), out.details[0].cip.as_deref()), (None, None, None));
        assert!(out.details[0].title.starts_with("BORRADOR - SIN APROBAR"));
        let calls = cli.calls();
        for want in ["draw", "--borrador", &format!("--section={a}"), &format!("--section={b}"), "--dxf-out=", "borrador_", ".dxf", "--json"] {
            assert!(calls.contains(want), "falta {want} en {calls}");
        }
        assert!(!calls.contains("--approval"), "a draft never carries an approval: {calls}");
        let _ = std::fs::remove_dir_all(work);
    }

    #[test]
    fn a_draft_with_autocad_closed_reports_the_dxf() {
        let a = section_file("dxf");
        let cli = FakeCli::ok(
            "draft_dxf",
            r#"{"mode":"dxf","draft":true,"autocad_open":false,"drawing":null,"dxf":"C:/o/borrador_1.dxf","drawn":1,"details":[],"engineer":null,"cip":null}"#,
        );
        let work = work_dir("draft_dxf");
        let out = draw_draft(&cli.program, &work, &[a]).unwrap();
        assert_eq!(out.message, "AutoCAD no está abierto: se generó el borrador DXF en C:/o/borrador_1.dxf (1 detalle, sin aprobar).");
        let _ = std::fs::remove_dir_all(work);
    }

    #[test]
    fn a_draft_needs_existing_sections() {
        let cli = FakeCli::ok("draft_never", DRAFT);
        assert!(draw_draft(&cli.program, &work_dir("draft_never"), &[]).unwrap_err().contains("No hay secciones"));
        let e = draw_draft(&cli.program, &work_dir("draft_never"), &["C:/no/existe_borrador.json".into()]).unwrap_err();
        assert!(e.contains("existe_borrador.json"), "{e}");
        assert_eq!(cli.calls(), "", "the CLI must not run without a valid section");
    }

    #[test]
    fn a_missing_cli_is_explained() {
        let a = signed("draw_nocli");
        let e = draw("placaia-que-no-existe-en-este-equipo", &work_dir("nocli"), &items(&[&a])).unwrap_err();
        assert!(e.contains("No se encontró"), "{e}");
    }
}
