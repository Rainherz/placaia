//! IPC commands: thin adapters from the webview to `service`.

use std::sync::Mutex;

use placa_core::check::SignConvention;
use tauri::State;

use crate::service::{self, Analysis, BoundaryParams, Project, WallShear, WallShearParams};
use placa_core::boundary::EndCheck;

#[derive(Default)]
pub struct AppState(pub Mutex<Option<Project>>);

#[tauri::command]
pub fn open_project(
    state: State<'_, AppState>,
    cdb_path: String,
    etabs_path: String,
    pier: Option<String>,
) -> Result<Project, String> {
    let project = service::load_project(&cdb_path, &etabs_path, pier.as_deref())?;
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
pub fn export_dxf(state: State<'_, AppState>, path: String) -> Result<(), String> {
    with_project(&state, |p| service::export_dxf(p, &path))
}

#[tauri::command]
pub fn analyze_alternative(
    state: State<'_, AppState>,
    sign: SignConvention,
    replace: std::collections::BTreeMap<String, String>,
) -> Result<Analysis, String> {
    with_project(&state, |p| service::analyze_alternative(p, sign, &replace))
}
