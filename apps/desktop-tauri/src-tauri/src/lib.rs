// P2 Tauri 核心壳：Rust 命令层注册 + 窗口事件桥。
// 探针遗留（probe_http/probe_protocol/zplayerprobe 协议/ZPLAYER_PROBE_MEDIA）已按
// ADR 0004 红线全部移除——探针实现不得复用为生产接口。
mod app_cmds;
mod http_cmd;

use tauri::Emitter;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            http_cmd::http_fetch,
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
            // maximize 变更事件：Resized 时把 is_maximized 推给渲染层（窗口桥 onMaximizedChange 消费）
            if let Some(window) = app.get_webview_window("main") {
                let emitter = window.clone();
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::Resized(_)) {
                        let maximized = emitter.is_maximized().unwrap_or(false);
                        let _ = emitter.emit("zplayer:window:maximized-changed", maximized);
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
