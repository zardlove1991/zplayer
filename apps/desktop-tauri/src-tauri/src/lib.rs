// P2 Tauri 核心壳：Rust 命令层注册 + 窗口事件桥。
// 探针遗留（probe_http/probe_protocol/zplayerprobe 协议/ZPLAYER_PROBE_MEDIA）已按
// ADR 0004 红线全部移除——探针实现不得复用为生产接口。
mod app_cmds;
mod http_cmd;
mod stream_protocol;

use tauri::Emitter;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("zplayerstream", |_ctx, request, responder| {
            // 媒体资源桥（P3）：hls.js/flv.js 的 m3u8/分片统一改写到本协议，
            // Rust reqwest 代取（Range 透传 + Referer/UA 按 host-policy 经查询参数注入）。
            // Windows 实际形态 http://zplayerstream.localhost/?u=...&r=...&a=...
            let uri = request.uri().to_string();
            let range = request
                .headers()
                .get("Range")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            tauri::async_runtime::spawn(async move {
                let response = match stream_protocol::parse_stream_request(&uri, range.as_deref()) {
                    Ok((query, range)) => {
                        stream_protocol::handle_stream(query, range).await.unwrap_or_else(|e| stream_protocol::text_response(502, format!("媒体桥: {e}")))
                    }
                    Err(e) => stream_protocol::text_response(400, format!("媒体桥: {e}")),
                };
                responder.respond(response);
            });
        })
        .invoke_handler(tauri::generate_handler![
            http_cmd::http_fetch,
            http_cmd::http_fetch_cancel,
            http_cmd::channel_speed_test,
            app_cmds::window_minimize,
            app_cmds::window_maximize_toggle,
            app_cmds::window_close,
            app_cmds::window_is_maximized,
            app_cmds::novel_local_pick,
            app_cmds::novel_local_read,
            app_cmds::novel_local_save,
            app_cmds::novel_local_delete,
            app_cmds::config_store_get,
            app_cmds::config_store_set,
            app_cmds::open_external,
            app_cmds::boot_done,
        ])
        .setup(|app| {
            // maximize 变更事件：Resized 时把 is_maximized 推给渲染层（窗口桥 onMaximizedChange 消费）。
            // 拖拽缩放期间 Resized 高频触发，去重后再 emit；持 AppHandle 而非窗口 clone 防保活环。
            let handle = app.handle().clone();
            if let Some(window) = app.get_webview_window("main") {
                let last = std::cell::Cell::new(None::<bool>);
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::Resized(_)) {
                        let maximized = handle
                            .get_webview_window("main")
                            .and_then(|w| w.is_maximized().ok())
                            .unwrap_or(false);
                        if last.get() != Some(maximized) {
                            last.set(Some(maximized));
                            let _ = handle.emit("zplayer:window:maximized-changed", maximized);
                        }
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
