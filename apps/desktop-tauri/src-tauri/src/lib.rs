// P2 Tauri 核心壳 → P5.1 完整桌面壳：Rust 命令层注册 + 窗口事件桥 + 多窗口/托盘/
// 单实例深链/Boss Key/boot 时序。
// 探针遗留（probe_http/probe_protocol/zplayerprobe 协议/ZPLAYER_PROBE_MEDIA）已按
// ADR 0004 红线全部移除——探针实现不得复用为生产接口。
// P4 运行时集成测试（tests/p4_runtime.rs）需直调命令层函数——tests/ 是独立 crate，
// 只能见 pub 项，故这些模块 pub。cdylib/staticlib 只导出 #[no_mangle] 符号，
// pub 模块不扩大产物导出面，生产行为零变化。
pub mod app_cmds;
pub mod cache_cmd;
pub mod cache_fs;
pub mod cache_protocol;
pub mod dlna_cmd;
pub mod doh_cmd;
pub mod ext_bridge_cmd;
pub mod http_cmd;
pub mod local_http;
pub mod media_cmd;
pub mod multiwindow_cmd;
pub mod proxy_probe;
pub mod tv_pairing_cmd;
pub mod tvbox_cmd;
mod shortcuts_cmd;
pub mod share_cmd;
mod share_page;
mod stream_protocol;
pub mod tts_cmd;

use tauri::Manager;
use tauri::webview::PageLoadEvent;
use tauri_plugin_deep_link::DeepLinkExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            // 单实例锁（P5.1，语义对齐 Electron requestSingleInstanceLock L1710-1737）。
            // 必须最先注册：deep-link feature 让第二实例 argv 先转发给 deep-link 插件
            // （单参数形态触发 deep-link://new-url 直推），再进本回调（回调内按
            // get_current 去重防双推，见 multiwindow_cmd::handle_second_instance）。
            tauri_plugin_single_instance::init(|app, argv, cwd| {
                multiwindow_cmd::handle_second_instance(app, argv, cwd);
            }),
        )
        .plugin(
            // 系统深链（P5.1，语义对齐 Electron setAsDefaultProtocolClient zplayer://）。
            // scheme 独立为 zplayer-tauri（conf plugins.deep-link.desktop.schemes，与
            // Electron 壳互不抢占注册表）；on_open_url = 运行期直推入口（暂存/直推按
            // 主框加载态分流）。dev 态额外 register 写注册表（发布壳无 bundler，注册
            // 时机登记在 multiwindow_cmd::stash_cold_start_deep_link 注释）。
            tauri_plugin_deep_link::init(),
        )
        .plugin(
            // 全局媒体快捷键（P4 Task 4，语义对齐 Electron shortcuts-service.js）：
            // Shortcut→action 反查表在 shortcuts_cmd::STATE（注册时记录），
            // handler 只做 Pressed 过滤 + 反查 + emit + togglePlayer 置前。
            // 插件 2.4.1 无 init() 入口，注册形态是 Builder::new().with_handler(...).build()。
            // P5.1：Boss Key（Alt+`）经同一插件独立注册，handler 双路由——
            // 反查命中媒体动作出 shortcuts_cmd，命中 Boss Key 出 multiwindow_cmd。
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    shortcuts_cmd::handle_shortcut_event(app, shortcut, event.state);
                    multiwindow_cmd::handle_boss_key_event(app, shortcut, event.state);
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
            app_cmds::app_quit,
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
            // P5.1 多窗口 / 托盘 / Boss Key / 深链（通道名清单对照 Electron main.js）
            multiwindow_cmd::deep_link_take,
            multiwindow_cmd::pet_window_show,
            multiwindow_cmd::pet_window_close,
            multiwindow_cmd::pet_window_toggle,
            multiwindow_cmd::pet_window_hide,
            multiwindow_cmd::pet_window_set_fullscreen,
            multiwindow_cmd::pet_window_set_size,
            multiwindow_cmd::pet_window_move_by,
            multiwindow_cmd::pet_window_get_cursor_position,
            multiwindow_cmd::pet_window_open_main,
            multiwindow_cmd::pet_window_bridge,
            multiwindow_cmd::lyric_window_toggle,
            multiwindow_cmd::lyric_window_hide,
            multiwindow_cmd::lyric_window_is_visible,
            multiwindow_cmd::lyric_window_send_lyric,
            multiwindow_cmd::reader_window_open,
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
            // 局域网海报分享（Rust share-server + resolve-request 事件桥）
            share_cmd::share_prepare,
            share_cmd::share_resolve_reply,
            share_cmd::share_list,
            share_cmd::share_revoke,
            share_cmd::share_save_file,
            // 原生文件对话框能力（Electron legacyServices 之外的两处缺口）
            app_cmds::subtitle_pick_and_read,
            app_cmds::wallpaper_download,
            // 本地媒体 / WebDAV 流服务（/local 页面）
            media_cmd::local_pick,
            media_cmd::webdav_media_register,
            media_cmd::webdav_media_remove,
            // 服务型：TVBox 本地脚本 / 浏览器扩展桥 / TV 配对
            tvbox_cmd::tvbox_select_directory,
            tvbox_cmd::tvbox_scan_scripts,
            tvbox_cmd::tvbox_start_server,
            tvbox_cmd::tvbox_stop_server,
            tvbox_cmd::tvbox_server_status,
            tvbox_cmd::drpy_ensure,
            tvbox_cmd::drpy_status,
            ext_bridge_cmd::ext_bridge_sites_set,
            ext_bridge_cmd::ext_bridge_continue_watch_set,
            ext_bridge_cmd::ext_bridge_status,
            tv_pairing_cmd::tv_pairing_start,
            tv_pairing_cmd::tv_pairing_stop,
            tv_pairing_cmd::tv_pairing_status,
            // DLNA 投屏 + Edge TTS 哑管道
            dlna_cmd::dlna_search,
            dlna_cmd::dlna_cast,
            dlna_cmd::dlna_control,
            tts_cmd::tts_open,
            tts_cmd::tts_send,
            tts_cmd::tts_close,
            doh_cmd::doh_get,
            doh_cmd::doh_set,
        ])
        // app 级 on_page_load：静态配置主窗（conf windows）没有 builder 钩子，在此按
        // label 过滤挂「ready-to-show ≈ PageLoadEvent::Finished」→ boot 双条件揭示；
        // 动态重建的主窗在 multiwindow_cmd::recreate_main_window 走 builder 级钩子。
        .on_page_load(|webview, payload| {
            if webview.label() != multiwindow_cmd::MAIN_LABEL {
                return;
            }
            if matches!(payload.event(), PageLoadEvent::Finished) {
                multiwindow_cmd::on_main_page_finished(webview.app_handle());
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            // 托盘（对齐 Electron createTray：菜单 + 双击唤主窗；balloon 无对应面已登记）
            if let Err(e) = multiwindow_cmd::init_tray(&handle) {
                eprintln!("[tray] {e}");
            }
            // Boss Key（Alt+`）：先于媒体快捷键注册，与 Electron app.ready 顺序一致
            if let Err(e) = multiwindow_cmd::init_boss_key(&handle) {
                eprintln!("[boss-key] {e}");
            }
            // 全局媒体快捷键启动注册（对齐 Electron initGlobalShortcuts：读持久化配置、
            // 部分失败只告警）。插件 setup 先于 app setup，global_shortcut State 已就绪。
            shortcuts_cmd::init_global_shortcuts(&handle);
            // 深链：冷启动暂存（argv 直扫 + 插件 get_current 兜底）+ 运行期直推订阅 +
            // 发布态 scheme 注册随 bundle（tauri.conf.json bundle.active + Info.plist
            // CFBundleURLTypes，ZPlayer Tauri.app 已验证）；dev 态走显式 register 兜底。
            multiwindow_cmd::stash_cold_start_deep_link(&handle);
            {
                let h = handle.clone();
                handle.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        multiwindow_cmd::push_or_stash_deep_link(&h, url.as_str());
                    }
                });
            }
            #[cfg(debug_assertions)]
            if let Err(e) = handle.deep_link().register(multiwindow_cmd::DEEP_LINK_SCHEME) {
                eprintln!("[deep-link] dev register failed: {e}");
            }
            // 启动画面 watchdog：页面异常/加载失败也不能把主窗永远挡在门外
            multiwindow_cmd::spawn_boot_watchdog(&handle);
            // maximize 变更事件：Resized 时把 is_maximized 推给渲染层（窗口桥 onMaximizedChange 消费）。
            // 拖拽缩放期间 Resized 高频触发，去重后再 emit；持 AppHandle 而非窗口 clone 防保活环。
            if let Some(window) = app.get_webview_window("main") {
                multiwindow_cmd::attach_main_window_events(&handle, &window);
            }
            // 极简构建主窗标题（Windows 任务栏可见；macOS 由 hiddenTitle 隐藏标题文字）。
            if app.config().identifier == "com.zplayer.lite" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_title("ZPlayer Lite");
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            // 窗口全关（code:None = 用户交互触发）：宠物窗存活则常驻托盘不退出
            // （对齐 Electron window-all-closed 的宠物守卫）；code:Some（app.exit 菜单
            // 退出/重启）不拦。
            // 窗口全关（code:None = 用户交互触发）：宠物窗存活则常驻托盘不退出
            // （对齐 Electron window-all-closed 的宠物守卫）；code:Some（app.exit 菜单
            // 退出/重启）不拦。
            tauri::RunEvent::ExitRequested { code: None, api, .. } => {
                // 对齐 Electron window-all-closed（main.js L1849-1854）：darwin 全窗关后
                // 保持 dock 驻留不退出；Windows/Linux 仅宠物窗存活（托盘常驻）才防退出。
                // code:Some（app.exit 菜单退出/重启）不拦。
                let keep_alive = cfg!(target_os = "macos")
                    || app.get_webview_window(multiwindow_cmd::PET_LABEL).is_some();
                if keep_alive {
                    api.prevent_exit();
                }
            }
            _ => {}
        });
}
