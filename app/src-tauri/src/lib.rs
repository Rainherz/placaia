pub mod audit;
pub mod autocad;
mod commands;
pub mod etabs;
pub mod live;
pub mod service;
pub mod zapatas;
#[cfg(test)]
mod testing;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::AppState::default())
        .manage(commands::LiveState::default())
        .manage(zapatas::Runner::default())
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
            commands::autocad_draw_draft,
            commands::list_approvals,
            commands::propose_redesign,
            commands::apply_revision,
            commands::restore_revision,
            commands::save_text,
            commands::revert_revision,
            commands::list_revisions,
            commands::etabs_cli_info,
            commands::etabs_cli_set,
            commands::etabs_status,
            commands::etabs_displacement,
            commands::etabs_design,
            commands::etabs_last_used_get,
            commands::etabs_last_used_set,
            commands::live_start,
            commands::live_stop,
            commands::live_running,
            commands::model3d_load,
            commands::model3d_export_ifc,
            commands::model3d_pick_ifc,
            commands::model3d_read_ifc,
            commands::etabs_diagrams,
            commands::open_report_page,
            commands::saved_design_load,
            commands::open_design_file,
            commands::precios_get,
            commands::precios_set,
            commands::etabs_improve,
            commands::model3d_load_context,
            commands::zapatas_config_get,
            commands::zapatas_config_set,
            commands::zapatas_status,
            commands::zapatas_start,
            commands::zapatas_stop,
            commands::zapatas_open_browser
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
        .build(tauri::generate_context!())
        .expect("error while building PlacaIA")
        .run(|app, event| {
            // The live watcher is a child process: it must not outlive the app.
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                if let Some(live) = app.try_state::<commands::LiveState>() {
                    commands::stop_live(&live);
                }
                // So is the footing program, when this app was the one that started it.
                if let Some(runner) = app.try_state::<zapatas::Runner>() {
                    runner.stop();
                }
            }
        });
}
