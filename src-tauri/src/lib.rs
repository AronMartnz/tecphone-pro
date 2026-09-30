use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let window_config = app
                .config()
                .app
                .windows
                .first()
                .expect("Falta la configuración de la ventana principal");

            let mut window =
                tauri::WebviewWindowBuilder::from_config(app.handle(), window_config)?;

            #[cfg(target_os = "windows")]
            {
                let profile_dir = app.path().app_local_data_dir()?.join("webview2");
                std::fs::create_dir_all(&profile_dir)?;
                window = window.data_directory(profile_dir);
            }

            window.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("No se pudo iniciar ServiTec Pro");
}
