// P2 Tauri 核心壳：Rust 命令层注册 + 窗口事件桥。
// 探针遗留（probe_http/probe_protocol/zplayerprobe 协议/ZPLAYER_PROBE_MEDIA）已按
// ADR 0004 红线全部移除——探针实现不得复用为生产接口。
// P4 运行时集成测试（tests/p4_runtime.rs）需直调命令层函数——tests/ 是独立 crate，
// 只能见 pub 项，故这四个模块 pub。cdylib/staticlib 只导出 #[no_mangle] 符号，
// pub 模块不扩大产物导出面，生产行为零变化。
pub mod app_cmds;
pub mod cache_cmd;
pub mod cache_fs;
pub mod cache_protocol;
pub mod http_cmd;
mod shortcuts_cmd;
mod stream_protocol;

use tauri::Emitter;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            // 全局媒体快捷键（P4 Task 4，语义对齐 Electron shortcuts-service.js）：
            // Shortcut→action 反查表在 shortcuts_cmd::STATE（注册时记录），
            // handler 只做 Pressed 过滤 + 反查 + emit + togglePlayer 置前。
            // 插件 2.4.1 无 init() 入口，注册形态是 Builder::new().with_handler(...).build()。
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    shortcuts_cmd::handle_shortcut_event(app, shortcut, event.state);
                })
                .build(),
        )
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
        .register_asynchronous_uri_scheme_protocol("zplayercache", |ctx, request, responder| {
            // 缓存媒体协议（P4 Task 3B）：对齐 Electron zplayer-cache:// 协议
            // （MIME 表 / resolver 守卫 / Range 206/200 / 全响应 ACAO）。
            // Windows 实际形态 http://zplayercache.localhost/<percent-encoded 逻辑路径段>；
            // Range 头透传给 handle_cache_protocol，文件读取在其内走 spawn_blocking。
            let uri = request.uri().to_string();
            let range = request
                .headers()
                .get("Range")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                // root 拿不到（app 标识异常，实际不会发生）→ 500 兜底，不 panic 不落错误路径
                let root = match app.path().app_data_dir() {
                    Ok(dir) => dir.join("zplayer-cache"),
                    Err(e) => {
                        responder.respond(cache_protocol::text_response(500, &format!("cache root unavailable: {e}")));
                        return;
                    }
                };
                let response = cache_protocol::handle_cache_protocol(&root, &uri, range.as_deref()).await;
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
            shortcuts_cmd::shortcuts_get,
            shortcuts_cmd::shortcuts_set,
            // 视频缓存 16 通道（P4 Task 3 Phase A，通道清单对照 cache-protocol-service.js）
            cache_cmd::cache_ensure_dir,
            cache_cmd::cache_write_text,
            cache_cmd::cache_read_text,
            cache_cmd::cache_exists,
            cache_cmd::cache_list_dir,
            cache_cmd::cache_remove_dir,
            cache_cmd::cache_move,
            cache_cmd::cache_open_path,
            cache_cmd::cache_export,
            cache_cmd::cache_download,
            cache_cmd::cache_cancel_download,
            cache_cmd::cache_disk_info,
            cache_cmd::cache_scan_metas,
            cache_cmd::cache_mp4_list,
            cache_cmd::cache_mp4_export,
            cache_cmd::cache_mp4_cancel,
        ])
        .setup(|app| {
            // 全局媒体快捷键启动注册（对齐 Electron initGlobalShortcuts：读持久化配置、
            // 部分失败只告警）。插件 setup 先于 app setup，global_shortcut State 已就绪。
            shortcuts_cmd::init_global_shortcuts(app.handle());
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
