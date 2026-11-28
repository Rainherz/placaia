pub mod audit;
pub mod autocad;
mod commands;
pub mod etabs;
pub mod service;
#[cfg(test)]
mod testing;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::open_project,
            commands::analyze,
            commands::shear,
            commands::boundary,
            commands::check_biaxial,
            commands::export_dxf,
            commands::analyze_alternative,
            commands::approve,
            commands::approve_groups,
            commands::autocad_draw,
            commands::list_approvals,
            commands::etabs_cli_info,
            commands::etabs_cli_set,
            commands::etabs_status,
            commands::etabs_displacement,
            commands::etabs_design,
            commands::etabs_last_used_get,
            commands::etabs_last_used_set
        ])
        .setup(|app| {
            use tauri::Manager;
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let conn = audit::open(&dir.join("placaia.sqlite"))?;
            app.manage(commands::Db(std::sync::Mutex::new(conn)));
            if cfg!(debug_assertions) {
                app.handle()
                    .plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running PlacaIA");
}
