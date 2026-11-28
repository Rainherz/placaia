//! IPC commands: thin adapters from the webview to `service`.

use std::sync::Mutex;

use placa_core::check::SignConvention;
use tauri::State;

use crate::service::{self, Analysis, Project};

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
    let project = guard.as_ref().ok_or("open a section and an ETABS table first")?;
    Ok(service::analyze(project, sign))
}
