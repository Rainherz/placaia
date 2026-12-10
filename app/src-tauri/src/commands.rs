//! IPC commands: thin adapters from the webview to `service`.

use std::sync::Mutex;

use placa_core::check::SignConvention;
use tauri::State;

use crate::audit::ApprovalRecord;
use crate::autocad;
use crate::etabs;
use crate::live;
use crate::zapatas;
use crate::service::{self, Analysis, ApprovalRequest, BiaxialReport, BoundaryParams, Project, SignRequest, WallShear, WallShearParams};
use placa_core::boundary::EndCheck;

#[derive(Default)]
pub struct AppState(pub Mutex<Option<Project>>);

/// Approval log, opened at start-up in the app's data folder.
pub struct Db(pub Mutex<rusqlite::Connection>);

#[tauri::command]
pub fn open_project(
    state: State<'_, AppState>,
    cdb_path: String,
    etabs_path: Option<String>,
    pier: Option<String>,
) -> Result<Project, String> {
    let project = service::load_project(&cdb_path, etabs_path.as_deref(), pier.as_deref())?;
    *state.0.lock().map_err(|e| e.to_string())? = Some(project.clone());
    Ok(project)
}

#[tauri::command]
pub fn analyze(state: State<'_, AppState>, sign: SignConvention) -> Result<Analysis, String> {
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    let project = guard.as_ref().ok_or("Primero abre la sección y la tabla de ETABS.")?;
    Ok(service::analyze(project, sign))
}

fn with_project<T>(state: &State<'_, AppState>, f: impl FnOnce(&Project) -> Result<T, String>) -> Result<T, String> {
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    f(guard.as_ref().ok_or("Primero abre la sección y la tabla de ETABS.")?)
}

#[tauri::command]
pub fn shear(state: State<'_, AppState>, sign: SignConvention, params: WallShearParams) -> Result<WallShear, String> {
    with_project(&state, |p| service::shear(p, sign, &params))
}

#[tauri::command]
pub fn boundary(state: State<'_, AppState>, sign: SignConvention, params: BoundaryParams) -> Result<Vec<EndCheck>, String> {
    with_project(&state, |p| service::boundary(p, sign, &params))
}

#[tauri::command]
pub fn check_biaxial(state: State<'_, AppState>, sign: SignRequest) -> Result<BiaxialReport, String> {
    with_project(&state, |p| Ok(service::biaxial(p, sign)))
}

/// Write a text file the user chose in the save dialog (the calculation report).
#[tauri::command]
pub fn save_text(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| format!("No se pudo guardar {path}: {e}"))
}

#[tauri::command]
pub fn export_dxf(state: State<'_, AppState>, path: String, required: Option<placa_io::dxf::Required>) -> Result<(), String> {
    let required = required.unwrap_or_default();
    with_project(&state, |p| service::export_dxf(p, &path, &required))
}

#[tauri::command]
pub fn analyze_alternative(
    state: State<'_, AppState>,
    sign: SignConvention,
    replace: std::collections::BTreeMap<String, String>,
) -> Result<Analysis, String> {
    with_project(&state, |p| service::analyze_alternative(p, sign, &replace))
}

#[tauri::command]
pub fn approve(
    state: State<'_, AppState>,
    db: State<'_, Db>,
    sign: SignConvention,
    request: ApprovalRequest,
) -> Result<ApprovalRecord, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    with_project(&state, |p| service::approve(&conn, p, sign, &request))
}

/// One signature over several story groups of a pier ("Aprobar y dibujar todas"): each group is
/// re-verified by the engine and recorded as its own approval, all or none.
#[tauri::command]
pub fn approve_groups(
    db: State<'_, Db>,
    sign: SignConvention,
    request: ApprovalRequest,
    sections: Vec<String>,
) -> Result<Vec<ApprovalRecord>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    service::approve_groups(&conn, &sections, sign, &request)
}

#[tauri::command]
pub fn list_approvals(db: State<'_, Db>) -> Result<Vec<ApprovalRecord>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    crate::audit::list(&conn, 50).map_err(|e| e.to_string())
}

// ---- "Desde ETABS": the PlacaIA command line, run as a child process ----------------------------

fn data_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// The slow calls block on a child process, so they run on the blocking pool, never on the UI thread.
async fn off_ui<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("La tarea de ETABS se interrumpió: {e}"))?
}

#[tauri::command]
pub fn etabs_cli_info(app: tauri::AppHandle) -> Result<etabs::CliInfo, String> {
    Ok(etabs::current_cli(&data_dir(&app)?))
}

/// Save the path of `placaia` (blank clears it). The PLACAIA_CLI variable still wins over it.
#[tauri::command]
pub fn etabs_cli_set(app: tauri::AppHandle, path: Option<String>) -> Result<etabs::CliInfo, String> {
    let dir = data_dir(&app)?;
    if let Some(p) = path.as_deref() {
        etabs::validate_cli_path(p)?;
    }
    etabs::write_setting(&dir, path.as_deref())?;
    Ok(etabs::current_cli(&dir))
}

#[tauri::command]
pub async fn etabs_status(app: tauri::AppHandle) -> Result<etabs::EtabsStatus, String> {
    let cli = etabs::current_cli(&data_dir(&app)?);
    off_ui(move || etabs::status(&cli.program)).await
}

#[tauri::command]
pub async fn etabs_displacement(app: tauri::AppHandle, pier: String, cases: Vec<String>) -> Result<etabs::EtabsDisplacement, String> {
    let cli = etabs::current_cli(&data_dir(&app)?);
    off_ui(move || etabs::displacement(&cli.program, &pier, &cases)).await
}

#[tauri::command]
pub async fn etabs_design(app: tauri::AppHandle, request: etabs::DesignRequest) -> Result<etabs::DesignOutcome, String> {
    let dir = data_dir(&app)?;
    let cli = etabs::current_cli(&dir);
    let whole_building = request.pier.as_deref().map(str::trim).is_none_or(str::is_empty);
    let out = off_ui(move || etabs::design(&cli.program, &request)).await?;
    if whole_building {
        let _ = etabs::write_last_design_dir(&dir, &out.out_dir); // best effort: the next start opens on it
    }
    Ok(out)
}

/// The last building design, read back from its folder: the remembered one, else `fallback`. `None` when there is
/// none. No ETABS and no engine run: it only parses `resultado_building.json`.
#[tauri::command]
pub async fn saved_design_load(app: tauri::AppHandle, fallback: Option<String>) -> Result<Option<etabs::SavedDesign>, String> {
    let dir = data_dir(&app)?;
    off_ui(move || etabs::load_saved_design(&dir, fallback.as_deref())).await
}

/// Unit prices of the budget card (the reference values until the engineer edits them).
#[tauri::command]
pub fn precios_get(app: tauri::AppHandle) -> Result<etabs::Precios, String> {
    Ok(etabs::read_precios(&data_dir(&app)?))
}

#[tauri::command]
pub fn precios_set(app: tauri::AppHandle, precios: etabs::Precios) -> Result<(), String> {
    etabs::write_precios(&data_dir(&app)?, &precios)
}

/// Open a file of the design folder (`.html`, `.dxf`, `.ifc`) with the system's default program, or show it selected
/// in the file manager (`reveal`). Anything else, or outside the folder, is refused.
#[tauri::command]
pub fn open_design_file(dir: String, path: String, reveal: Option<bool>) -> Result<(), String> {
    let file = etabs::checked_design_file(&dir, &path)?;
    zapatas::spawn_open(&file, reveal.unwrap_or(false))
}

fn with_project_mut<T>(state: &State<'_, AppState>, f: impl FnOnce(&mut Project) -> Result<T, String>) -> Result<T, String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    f(guard.as_mut().ok_or("Primero abre la sección y la tabla de ETABS.")?)
}

#[tauri::command]
pub fn propose_redesign(
    state: State<'_, AppState>,
    db: State<'_, Db>,
    sign: SignConvention,
    options: placa_core::redesign::RedesignOptions,
) -> Result<service::Proposal, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let opts = options;
    with_project(&state, |p| service::propose_redesign(&conn, p, sign, &opts))
}

#[tauri::command]
pub fn apply_revision(state: State<'_, AppState>, db: State<'_, Db>, id: i64) -> Result<Project, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    with_project_mut(&state, |p| service::apply_revision(&conn, p, id).map(|_| p.clone()))
}

/// Layout the engineer accepted earlier for this wall and sign, re-applied (None: none).
#[tauri::command]
pub fn restore_revision(
    state: State<'_, AppState>,
    db: State<'_, Db>,
    sign: SignConvention,
) -> Result<Option<(Project, crate::audit::Revision)>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    with_project_mut(&state, |p| Ok(service::restore_applied(&conn, p, sign)?.map(|r| (p.clone(), r))))
}

#[tauri::command]
pub fn revert_revision(state: State<'_, AppState>, db: State<'_, Db>, id: i64) -> Result<Project, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    with_project_mut(&state, |p| service::revert_revision(&conn, p, id).map(|_| p.clone()))
}

#[tauri::command]
pub fn list_revisions(state: State<'_, AppState>, db: State<'_, Db>) -> Result<Vec<crate::audit::Revision>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    with_project(&state, |p| crate::audit::list_revisions(&conn, &p.name, 30).map_err(|e| e.to_string()))
}

/// R and the δu factor the engineer last designed this model with, to offer them back (to confirm).
#[tauri::command]
pub fn etabs_last_used_get(app: tauri::AppHandle, model: String) -> Result<Option<etabs::LastUsed>, String> {
    Ok(etabs::read_last_used(&data_dir(&app)?, &model))
}

#[tauri::command]
pub fn etabs_last_used_set(app: tauri::AppHandle, model: String, used: etabs::LastUsed) -> Result<(), String> {
    etabs::write_last_used(&data_dir(&app)?, &model, &used)
}

// ---- "Modo en vivo": `placaia watch --jsonl` as a long-lived child, its lines relayed as events ----

/// The running live watcher, if any. At most one: starting again replaces it.
#[derive(Default)]
pub struct LiveState(pub Mutex<Option<live::Supervisor>>);

/// Name of the webview event that carries one watcher event (a JSON object with an `event` field).
pub const LIVE_EVENT: &str = "live-event";

pub fn stop_live(state: &LiveState) {
    if let Some(sup) = state.0.lock().ok().and_then(|mut s| s.take()) {
        sup.stop();
    }
}

/// Start (or restart with new values) the live watcher with the engineer's current form values.
#[tauri::command]
pub async fn live_start(app: tauri::AppHandle, request: live::LiveRequest) -> Result<live::LaunchInfo, String> {
    use tauri::{Emitter, Manager};
    let cli = etabs::current_cli(&data_dir(&app)?);
    let spec = off_ui(move || live::prepare(&request)).await?;
    let state = app.state::<LiveState>();
    stop_live(&state);
    let emitter = app.clone();
    let sink: live::Sink = std::sync::Arc::new(move |event| {
        let _ = emitter.emit(LIVE_EVENT, event);
    });
    let supervisor = live::Supervisor::start(cli.program, spec.args.clone(), live::RestartPolicy::default(), sink);
    *state.0.lock().map_err(|e| e.to_string())? = Some(supervisor);
    Ok(live::LaunchInfo { out_dir: spec.out_dir, config_path: spec.config_path })
}

#[tauri::command]
pub fn live_stop(state: State<'_, LiveState>) {
    stop_live(&state);
}

#[tauri::command]
pub fn live_running(state: State<'_, LiveState>) -> bool {
    state.0.lock().map(|s| s.as_ref().is_some_and(live::Supervisor::is_running)).unwrap_or(false)
}

/// Send approved groups to the open AutoCAD (a DXF when it is closed). The signature of every group is
/// checked here and again by the command line before anything is drawn.
#[tauri::command]
pub async fn autocad_draw(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    items: Vec<autocad::DrawItem>,
) -> Result<autocad::DrawOutcome, String> {
    let signed = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        items
            .into_iter()
            .map(|i| {
                let record = crate::audit::get(&conn, i.approval_id)
                    .map_err(|e| e.to_string())?
                    .ok_or_else(|| format!("No existe la aprobación {}: no se dibuja.", i.approval_id))?;
                Ok((record, i.section))
            })
            .collect::<Result<Vec<_>, String>>()?
    };
    let dir = data_dir(&app)?;
    let cli = etabs::current_cli(&dir);
    off_ui(move || autocad::draw(&cli.program, &dir, &signed)).await
}

/// Draw sections as an unsigned DRAFT (stamped "BORRADOR - SIN APROBAR"): no name, CIP or approval needed.
#[tauri::command]
pub async fn autocad_draw_draft(app: tauri::AppHandle, sections: Vec<String>) -> Result<autocad::DrawOutcome, String> {
    let dir = data_dir(&app)?;
    let cli = etabs::current_cli(&dir);
    off_ui(move || autocad::draw_draft(&cli.program, &dir, &sections)).await
}

/// The designed building placed in 3D, read from a design output folder (no ETABS needed).
#[tauri::command]
pub async fn model3d_load(app: tauri::AppHandle, dir: String) -> Result<serde_json::Value, String> {
    let cli = etabs::current_cli(&data_dir(&app)?);
    off_ui(move || etabs::model3d(&cli.program, &dir)).await
}

/// Interaction diagrams of a design folder: written with `placaia diagram`, returns the index page's path.
#[tauri::command]
pub async fn etabs_diagrams(app: tauri::AppHandle, dir: String) -> Result<String, String> {
    let cli = etabs::current_cli(&data_dir(&app)?);
    off_ui(move || etabs::diagrams(&cli.program, &dir)).await
}

/// Open a generated `.html` page (the diagrams) with the system's default program.
#[tauri::command]
pub fn open_report_page(path: String) -> Result<(), String> {
    zapatas::open_file(&path)
}

/// One IFC4 file for the whole building, for Revit.
#[tauri::command]
pub async fn model3d_export_ifc(
    app: tauri::AppHandle,
    dir: String,
    out: String,
    with_context: Option<bool>,
) -> Result<etabs::IfcExport, String> {
    let cli = etabs::current_cli(&data_dir(&app)?);
    off_ui(move || etabs::model3d_ifc(&cli.program, &dir, &out, with_context.unwrap_or(false))).await
}

/// `.ifc` files the engineer chose in the file dialog of this session: the only ones outside the design folder
/// that `model3d_read_ifc` reads.
static PICKED_IFC: std::sync::Mutex<Vec<std::path::PathBuf>> = std::sync::Mutex::new(Vec::new());

/// Ask for an `.ifc` file (dialog opened here, so the choice is known to the backend). `None` when cancelled.
#[tauri::command]
pub async fn model3d_pick_ifc(app: tauri::AppHandle, dir: Option<String>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    off_ui(move || {
        let mut dialog = app.dialog().file().set_title("Elegir IFC").add_filter("IFC", &["ifc"]);
        if let Some(d) = dir.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            dialog = dialog.set_directory(d);
        }
        let Some(file) = dialog.blocking_pick_file() else { return Ok(None) };
        let path = file.into_path().map_err(|e| e.to_string())?;
        let shown = path.display().to_string();
        let mut picked = PICKED_IFC.lock().map_err(|e| e.to_string())?;
        if !picked.contains(&path) {
            picked.push(path);
        }
        Ok(Some(shown))
    })
    .await
}

/// The text of an IFC for the 3D view: `path` (default `<dir>/edificio_completo.ifc`) must be an `.ifc` of the design
/// folder or one picked with `model3d_pick_ifc`; at most 50 MB.
#[tauri::command]
pub async fn model3d_read_ifc(dir: String, path: Option<String>) -> Result<etabs::IfcText, String> {
    off_ui(move || {
        let picked = PICKED_IFC.lock().map_err(|e| e.to_string())?.clone();
        etabs::read_ifc(&dir, path.as_deref(), &picked)
    })
    .await
}

/// Read the geometry of the whole open ETABS model into the design folder (`modelo_etabs.json`). Read-only on the
/// model; the 3D view uses it as context. Off the UI thread: it talks to ETABS.
#[tauri::command]
pub async fn model3d_load_context(
    app: tauri::AppHandle,
    dir: String,
    drift_factor: Option<f64>,
) -> Result<etabs::ContextInfo, String> {
    let cli = etabs::current_cli(&data_dir(&app)?);
    off_ui(move || etabs::load_context(&cli.program, &dir, drift_factor)).await
}

/// Alternatives to a designed pier, evaluated by the engine. Slow (minutes): off the UI thread. Nothing is
/// applied to ETABS or approved.
#[tauri::command]
pub async fn etabs_improve(app: tauri::AppHandle, request: etabs::ImproveRequest) -> Result<etabs::ImproveOutcome, String> {
    let cli = etabs::current_cli(&data_dir(&app)?);
    off_ui(move || etabs::improve(&cli.program, &request)).await
}

// ---- "Zapatas": a separate program shown in an iframe; PlacaIA only checks, starts and stops it ----

#[tauri::command]
pub fn zapatas_config_get(app: tauri::AppHandle) -> Result<zapatas::ZapatasSettings, String> {
    Ok(zapatas::read_settings(&data_dir(&app)?))
}

/// Save the address and the folder of the footing program (blank clears either).
#[tauri::command]
pub fn zapatas_config_set(app: tauri::AppHandle, url: String, dir: String) -> Result<zapatas::ZapatasSettings, String> {
    zapatas::write_settings(&data_dir(&app)?, &url, &dir)
}

/// Whether something answers HTTP at `url`.
#[tauri::command]
pub async fn zapatas_status(url: String) -> Result<bool, String> {
    off_ui(move || zapatas::is_reachable(&url)).await
}

/// Start the program from the saved folder and wait (up to 30 s) until it answers.
#[tauri::command]
pub async fn zapatas_start(app: tauri::AppHandle) -> Result<(), String> {
    let settings = zapatas::read_settings(&data_dir(&app)?);
    off_ui(move || {
        use tauri::Manager;
        app.state::<zapatas::Runner>().start(&settings.url, &settings.dir, zapatas::START_TIMEOUT)
    })
    .await
}

/// Stop the program if PlacaIA started it; one started by someone else is left alone.
#[tauri::command]
pub fn zapatas_stop(runner: State<'_, zapatas::Runner>) {
    runner.stop();
}

#[tauri::command]
pub fn zapatas_open_browser(url: String) -> Result<(), String> {
    zapatas::open_in_browser(&url)
}
