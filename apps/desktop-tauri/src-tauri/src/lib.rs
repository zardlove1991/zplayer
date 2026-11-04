mod probe_http;
mod probe_protocol;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("zplayerprobe", |_app, request| {
            probe_protocol::serve_probe_media(request)
        })
        .invoke_handler(tauri::generate_handler![probe_http::probe_http])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
