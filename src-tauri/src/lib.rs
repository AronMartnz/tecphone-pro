#[cfg(windows)]
fn start_session_diagnostic(app: &tauri::App) {
    use std::{fs::{self, OpenOptions}, io::Write, time::{Duration, SystemTime, UNIX_EPOCH}};
    use tauri::Manager;

    let handle = app.handle().clone();
    std::thread::spawn(move || {
        let Ok(directory) = handle.path().app_local_data_dir() else { return };
        if fs::create_dir_all(&directory).is_err() { return; }
        let path = directory.join("session-diagnostic.txt");
        if fs::metadata(&path).map(|m| m.len() > 65536).unwrap_or(false) {
            let _ = fs::write(&path, b"");
        }
        let run = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let Ok(url) = tauri::Url::parse("https://tecphone-pro.soportecorssen-26.workers.dev/") else { return };
        let mut previous = None;
        for sample in 0..60 {
            let Some(window) = handle.get_webview_window("main") else { break };
            // Cookie APIs must run off the Windows UI thread. Never serialize values.
            let state = match window.cookies_for_url(url.clone()) {
                Ok(cookies) => {
                    let session = cookies.iter().find(|c| c.name() == "tp_session");
                    (
                        false,
                        session.is_some(),
                        session.and_then(|c| c.expires_datetime()).is_some(),
                        session.and_then(|c| c.secure()).unwrap_or(false),
                        session.and_then(|c| c.http_only()).unwrap_or(false),
                    )
                }
                Err(_) => (true, false, false, false, false),
            };
            if previous != Some(state) {
                if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
                    let _ = writeln!(file, "run={} sample={} api_error={} session_present={} persistent={} secure={} http_only={}",
                        run, sample, state.0, state.1, state.2, state.3, state.4);
                }
                previous = Some(state);
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|_app| {
            #[cfg(windows)]
            start_session_diagnostic(_app);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("No se pudo iniciar ServiTec Pro");
}
