//! P5.1 多窗口 / 托盘 / 单实例深链 / Boss Key / boot 时序（语义对齐 Electron main.js）。
//!
//! **语义对齐来源**：apps/desktop/electron/main.js —— boot 时序 L64-167、reader 窗 L710-789、
//! pet 窗 L1217-1431、托盘 L1327-1367、lyric 窗 L1490-1570、深链+单实例 L1650-1737、
//! Boss Key L1759-1786、window-all-closed L1849-1854；pet-bridge-service.js（BRIDGE_CALLS 表）。
//!
//! **API 结论（tauri 2.12.5 / wry 0.57.1 源码实证，2026-11）**：
//! - **Boss Key 静音面**：`tauri::WebviewWindow` 全文无 mute/unmute/setAudioMuted，wry 0.57.1
//!   （含 webview2 后端）同样没有音频静音暴露 → `AUDIO_MUTE_SUPPORTED = false`，Boss Key
//!   降级为「隐藏全部窗口 + 渲染层 pauseAll 兜底」（App.vue 的 boss-key:toggle → media-session
//!   pauseAll 链路已存在）。与 Electron 的差异（隐藏期间视频声音不静音）在此登记。
//! - **eval 返回值**：`WebviewWindow::eval_with_callback(js, Fn(String))`（webview_window.rs:2584）
//!   存在；Windows 走 WebView2 `ExecuteScriptWithResult`（wry webview2/mod.rs:1427），脚本返回
//!   Promise 时 WebView2 会等 resolve 并把结果序列化为 JSON 字符串回调（异常/失败回调空串）。
//!   → **pet-bridge 搜索类无需「Rust 中转两段式」协议**，单跳 eval_with_callback 即可拿到
//!   `window.__petBridge.<method>(arg)` 的 Promise 结果，主窗渲染层零改动。
//! - `Builder::on_page_load`（app 级，全部 webview 触发，按 label 过滤）承载静态配置主窗的
//!   「ready-to-show ≈ PageLoadEvent::Finished」；动态重建的主窗走 builder 级
//!   `WebviewWindowBuilder::on_page_load`。Tauri 无 did-fail-load 等价物，主窗加载失败的
//!   强制揭示由 SPLASH_MAX_MS watchdog 覆盖（Electron 另有 did-fail-load 分支，此处无对应）。
//! - `RunEvent::ExitRequested { code, api }`：`Builder::build(ctx).run(|app, event| ...)`
//!   两步形态；code:None（窗口全关）时 pet 窗存活则 `api.prevent_exit()` 常驻托盘，
//!   对齐 Electron window-all-closed 的宠物守卫。code:Some（app.exit）不拦。
//! - 托盘：`TrayIconBuilder` 的 `show_menu_on_left_click(false)` + `on_menu_event` +
//!   `on_tray_icon_event`（DoubleClick 仅 Windows）；菜单 `Menu::with_items` +
//!   `MenuItem::with_id`。Electron 的 `displayBalloon`（主窗关闭提示气泡）无对应 API，省略。
//! - reader 窗 target=_blank：Electron setWindowOpenHandler（http(s) 弹窗交系统浏览器）
//!   无 Tauri 对应消费面，新窗请求静默拒绝——与 displayBalloon 同待遇登记（见
//!   reader_window_open 文档），外开需求由渲染层 open_external 管线承担。
//! - `Monitor::work_area()`（tauri 2.12.5 新增）等价 Electron workArea；坐标体系为物理像素
//!   （Electron 是 DIP），pet-state.json 为本壳私有文件，全程存物理坐标自洽。

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

// ── 常量 ──────────────────────────────────────────────────────────────────────

pub const MAIN_LABEL: &str = "main";
pub const BOOT_LABEL: &str = "boot";
pub const PET_LABEL: &str = "pet";
pub const LYRIC_LABEL: &str = "lyric";
pub const READER_LABEL: &str = "reader";

/// 深链协议（tauri 壳独立 scheme；Electron 壳用 zplayer://，两壳互不抢占注册表）。
pub const DEEP_LINK_SCHEME: &str = "zplayer-tauri";

/// dev 态 CDP 端口参数——与 tauri.dev.json 的 additionalBrowserArgs **手工同步**
/// （AGENTS「两份必同改」的第三处）：WebView2 同进程所有窗共享 environment options，
/// 逐窗参数必须完全一致，运行期建窗缺参即 0x8007139F（真机探针实证）。
/// prod 下静态窗与运行期窗均无参数，天然一致，无需此常量。
#[cfg(debug_assertions)]
const DEV_BROWSER_ARGS: &str = "--remote-debugging-port=9333";

/// 启动画面兜底（对齐 Electron SPLASH_MAX_MS：8s 预算推导见 main.js L74-76）。
pub const SPLASH_MAX_MS: u64 = 8000;

/// Boss Key 静音面探测结论（tauri 2.12.5 / wry 0.57.1 无 setAudioMuted 等价面，
/// 见模块头注释）——false 时 Boss Key 靠渲染层 pauseAll 兜底，隐藏期间视频不静音。
pub const AUDIO_MUTE_SUPPORTED: bool = false;

/// pet 窗默认尺寸（对齐 Electron W=200 H=200×220）。
const PET_DEFAULT_W: f64 = 200.0;
const PET_DEFAULT_H: f64 = 220.0;

/// pet 位置贴边距（对齐 Electron defaultPetPosition 的 28px）。
const PET_EDGE_MARGIN: i32 = 28;

// ── 全局状态 ──────────────────────────────────────────────────────────────────

struct MultiWindowState {
    /// 宠物因视频全屏被本模块隐藏（对齐 Electron petHiddenForFullscreen）：
    /// 退出全屏只恢复这种情况，用户手动藏起的不复活。
    pet_hidden_for_fullscreen: bool,
    /// Boss Key 当前是否处于「全部隐藏」态。
    boss_key_hidden: bool,
    /// Boss Key 注册成功的 Shortcut（handler 反查；Alt+` 对齐 Electron）。
    boss_shortcut: Option<Shortcut>,
}

static STATE: LazyLock<Mutex<MultiWindowState>> = LazyLock::new(|| {
    Mutex::new(MultiWindowState {
        pet_hidden_for_fullscreen: false,
        boss_key_hidden: false,
        boss_shortcut: None,
    })
});

/// boot 时序状态机（对齐 Electron mainReady / splashDone / bootRevealed 三旗）。
/// main_ready 语义 = 当前主窗主框已加载完成（PageLoadEvent::Finished），主窗重建时复位。
pub struct BootState {
    main_ready: AtomicBool,
    splash_done: AtomicBool,
    revealed: AtomicBool,
}

static BOOT: BootState = BootState {
    main_ready: AtomicBool::new(false),
    splash_done: AtomicBool::new(false),
    revealed: AtomicBool::new(false),
};

/// 冷启动/未就绪期暂存的深链 URL（对齐 Electron pendingDeepLinkUrl）。
/// 渲染层 onMounted 经 deep_link_take 拉取（推模型在冷启动时序下丢消息，Electron 实测）。
static DEEP_LINK_PENDING: LazyLock<Mutex<Option<String>>> = LazyLock::new(|| Mutex::new(None));

/// 全局单实例回调（t2.5.5 签名 FnMut(&AppHandle, argv(含 exe), cwd)）。
pub fn handle_second_instance(app: &AppHandle, argv: Vec<String>, _cwd: String) {
    // 对齐 Electron second-instance：主窗在 → restore+show+focus；主窗已关（托盘常驻）
    // → 重建（此前缺该分支时关窗后点桌面图标毫无反应，main.js L1714-1724）。
    match app.get_webview_window(MAIN_LABEL) {
        Some(win) => {
            if win.is_minimized().unwrap_or(false) {
                let _ = win.unminimize();
            }
            let _ = win.show();
            let _ = win.set_focus();
        }
        None => {
            recreate_main_window(app);
        }
    }
    // 深链：插件（deep-link feature）已在本回调之前把「单参数形态」的 URL 转发给
    // deep-link 插件（触发 on_open_url 直推）；get_current 已含该 URL 时勿重复直推。
    for arg in &argv {
        if !arg.starts_with(DEEP_LINK_SCHEME) {
            continue;
        }
        let already_forwarded = app
            .deep_link()
            .get_current()
            .ok()
            .flatten()
            .map(|urls: Vec<url::Url>| urls.iter().any(|u| u.as_str() == arg.as_str()))
            .unwrap_or(false);
        if !already_forwarded {
            push_or_stash_deep_link(app, arg);
        }
    }
}

// ── pet-state 持久化（对齐 main.js L1227-1255）────────────────────────────────

fn pet_state_file(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("pet-state.json"))
        .map_err(|e| format!("appData 目录不可用: {e}"))
}

/// {x,y} roundtrip：非对象/缺字段/非数字一律 None（对齐 Electron loadPetState 校验）。
/// 独立成 Path 参数形态供单测直调。
pub fn load_pet_state_from(path: &Path) -> Option<(i32, i32)> {
    let raw = std::fs::read_to_string(path).ok()?;
    let s: Value = serde_json::from_str(&raw).ok()?;
    let x = s.get("x")?.as_i64()?;
    let y = s.get("y")?.as_i64()?;
    // JSON 数字可能带小数（JS 端历史写入）；Electron typeof number 收敛后按整型窗口坐标用
    let x = i32::try_from(x).ok()?;
    let y = i32::try_from(y).ok()?;
    Some((x, y))
}

/// 写失败仅 warn（对齐 Electron savePetState 的 .catch(() => {}) 语义）。
pub fn write_pet_state_to(path: &Path, x: i32, y: i32) -> Result<(), String> {
    let body = serde_json::json!({ "x": x, "y": y }).to_string();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    std::fs::write(path, body).map_err(|e| format!("pet-state 写入失败: {e}"))
}

fn save_pet_state(app: &AppHandle, x: i32, y: i32) {
    let path = match pet_state_file(app) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[pet] {e}");
            return;
        }
    };
    if let Err(e) = write_pet_state_to(&path, x, y) {
        eprintln!("[pet] {e}");
    }
}

// ── isPublicHttpUrl 移植（对齐 main.js L718-742）──────────────────────────────

/// 新闻阅读器 SSRF 白名单：仅 http/https 公网地址；环回/私网/保留段/内嵌凭据/尾点域名拒绝。
/// 返回解析后的 Url（供 navigate/External 直用），非法返回 None。
pub fn validate_public_http_url(raw: &str) -> Option<url::Url> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    if !u.username().is_empty() || u.password().is_some() {
        return None;
    }
    // url crate 对 IPv6 host 保留方括号（与 WHATWG hostname 一致）；统一剥壳再比对。
    // 尾点域名（localhost./foo.localhost.）剥离后再比对——OS 解析仍指向环回。
    let host = u
        .host_str()?
        .to_ascii_lowercase()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let host = host.trim_end_matches('.').to_string();
    // IPv4-mapped IPv6（[::ffff:192.168.1.1] → 序列化 ::ffff:c0a8:101，点分正则抓不到）
    if host.starts_with("::ffff:") {
        return None;
    }
    let is_loopback = host == "localhost"
        || host.ends_with(".localhost")
        || host == "::1"
        || host == "0.0.0.0"
        || is_dotted_ipv4(&host, 127);
    let is_private_v4 = is_dotted_ipv4(&host, 10)
        || is_dotted_ipv4_prefix(&host, &[192, 168])
        || is_dotted_ipv4_prefix(&host, &[169, 254])
        || is_172_16_31(&host);
    let is_reserved_v6 = (host.starts_with("fc") || host.starts_with("fd"))
        || (host.starts_with("fe") && matches!(host.as_bytes().get(2), Some(b'8' | b'9' | b'a' | b'b')));
    if is_loopback || is_private_v4 || is_reserved_v6 {
        return None;
    }
    Some(u)
}

/// ^127(\.\d+){3}$ 形态且首段 == head（Electron 正则的等价实现）。
fn is_dotted_ipv4(host: &str, head: u8) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    let octets: Option<Vec<u8>> = parts.iter().map(|p| p.parse().ok()).collect();
    match octets {
        Some(o) => o[0] == head,
        None => false,
    }
}

/// 前缀段匹配（192.168.x.x / 169.254.x.x 形态）。
fn is_dotted_ipv4_prefix(host: &str, prefix: &[u8]) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 || parts.len() < prefix.len() {
        return false;
    }
    for (i, expect) in prefix.iter().enumerate() {
        match parts[i].parse::<u8>() {
            Ok(v) if v == *expect => {}
            _ => return false,
        }
    }
    true
}

/// 172.16-31.x.x（Electron /^172\.(1[6-9]|2\d|3[01])(\.\d+){2}$/）。
fn is_172_16_31(host: &str) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    let Ok(second) = parts[1].parse::<u8>() else {
        return false;
    };
    (16..=31).contains(&second) && parts[0] == "172"
}

// ── 深链（对齐 main.js L1650-1737 + zplayer:deep-link:take L828-841）──────────

/// 解析深链 URL：hostname ∈ play|search|open（大小写不敏感）。
/// 返回 (action, payload)：**已知动作一律 Some**——payload 为 None = 参数缺失或
/// play 内层 URL 非 http(s)，窗口照常拉起（show+focus）只是不 emit（对齐 Electron
/// handleDeepLink：参数校验只拦 send，不拦 ensureMainWindow+show）；None 仅留给
/// 坏 URL/未知动作。play 只放行 http/https 内层 URL（防 file:/javascript: 被播放器
/// 拉起，2026-09 审计 3.2）。
pub fn parse_deep_link(raw: &str) -> Option<(String, Option<Value>)> {
    let u = url::Url::parse(raw).ok()?;
    let action = u.host_str()?.to_ascii_lowercase();
    let pairs: Vec<(String, String)> = u
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let param = |name: &str| -> Option<String> {
        pairs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.clone())
            .filter(|v| !v.is_empty())
    };
    match action.as_str() {
        "play" => {
            let payload = param("url").and_then(|url| {
                let lower = url.to_ascii_lowercase();
                (lower.starts_with("http://") || lower.starts_with("https://"))
                    .then(|| json!({ "url": url, "name": param("name").unwrap_or_default() }))
            });
            Some((action, payload))
        }
        "search" => Some((action, param("q").map(|q| json!({ "keyword": q })))),
        "open" => Some((action, param("id").map(|id| json!({ "id": id })))),
        _ => None,
    }
}

/// 冷启动暂存（setup 调用）：argv 直扫（覆盖 dev 多参数形态）+ 插件 get_current 兜底
/// （单参数形态插件已在 setup 扫描，二者取其一即可，重复写同值无害）。
pub fn stash_cold_start_deep_link(app: &AppHandle) {
    let mut pending = DEEP_LINK_PENDING.lock().unwrap();
    if pending.is_none() {
        if let Some(arg) = std::env::args().skip(1).find(|a| a.starts_with(DEEP_LINK_SCHEME)) {
            *pending = Some(arg);
        }
    }
    if pending.is_none() {
        if let Ok(Some(urls)) = app.deep_link().get_current() {
            let urls: Vec<url::Url> = urls;
            if let Some(first) = urls.first() {
                *pending = Some(first.to_string());
            }
        }
    }
}

/// 运行期深链分发：主框已加载（监听器必然已挂载）→ 直推（show+focus+emit）；
/// 否则暂存给渲染层 deep_link_take 拉取（直推会撞监听器未挂载丢消息，对齐 Electron）。
pub fn push_or_stash_deep_link(app: &AppHandle, raw: &str) {
    let Some((action, payload)) = parse_deep_link(raw) else {
        eprintln!("[deep-link] failed to parse or unknown action: {raw}");
        return;
    };
    if !BOOT.main_ready.load(Ordering::SeqCst) {
        *DEEP_LINK_PENDING.lock().unwrap() = Some(raw.to_string());
        return;
    }
    dispatch_deep_link(app, &action, payload, raw);
}

fn dispatch_deep_link(app: &AppHandle, action: &str, payload: Option<Value>, raw: &str) {
    let Some(win) = ensure_main_window(app) else {
        return;
    };
    // P5.1 审核 P1-2：主窗已关 → ensure_main_window 刚重建，recreate 已把 main_ready
    // 复位为 false——此时监听器未挂载，直推必丢。不提前 show，写回暂存交渲染层 take
    // （对齐 Electron second-instance 分支的 pendingDeepLinkUrl 兜底）。
    if !BOOT.main_ready.load(Ordering::SeqCst) {
        *DEEP_LINK_PENDING.lock().unwrap() = Some(raw.to_string());
        return;
    }
    let _ = win.show();
    let _ = win.set_focus();
    if let Some(payload) = payload {
        let _ = app.emit_to(MAIN_LABEL, &format!("deep-link:{action}"), payload);
    }
}

/// 冷启动深链拉取（渲染层 onMounted 主动 invoke）：取走即清，只认 play 动作
/// （Electron take 只认 play；Tauri 扩为**全动作返回**——P5.1 审核 B5 实证：主窗已关场景
/// search/open 深链被 stash 后又被 take 丢弃。返回 {action, url?, name?, keyword?, id?}，
/// 渲染层 App.vue 按形状分发），无暂存或坏 URL 返 null。
#[tauri::command(async)]
pub fn deep_link_take() -> Option<Value> {
    let raw = DEEP_LINK_PENDING.lock().unwrap().take()?;
    let (action, payload) = parse_deep_link(&raw)?;
    let mut out = serde_json::json!({ "action": action });
    if let Some(obj) = payload.as_ref().and_then(|p| p.as_object()) {
        for (k, v) in obj {
            out[k] = v.clone();
        }
    }
    Some(out)
}

// ── boot 时序（对齐 main.js L64-167）──────────────────────────────────────────

/// 双条件揭示判定（纯函数，单测锁 4 组合）：未揭示 && 主框加载完 && 启动画面回话。
pub fn boot_should_reveal(main_ready: bool, splash_done: bool, revealed: bool) -> bool {
    !revealed && main_ready && splash_done
}

/// app 级 Builder::on_page_load 入口：只认主窗 Finished（ready-to-show 的最近等价物）。
pub fn on_main_page_finished(app: &AppHandle) {
    BOOT.main_ready.store(true, Ordering::SeqCst);
    try_reveal_boot(app);
}

/// boot:done 命令委托（boot 页动画播完回话，幂等）。
pub fn on_boot_done(app: &AppHandle) {
    BOOT.splash_done.store(true, Ordering::SeqCst);
    try_reveal_boot(app);
}

fn try_reveal_boot(app: &AppHandle) {
    let main_ready = BOOT.main_ready.load(Ordering::SeqCst);
    let splash_done = BOOT.splash_done.load(Ordering::SeqCst);
    let revealed = BOOT.revealed.load(Ordering::SeqCst);
    if !boot_should_reveal(main_ready, splash_done, revealed) {
        return;
    }
    reveal_boot(app);
}

/// 兜底放行：无论启动画面有没有回话，都要把主窗交出去（watchdog / 加载失败路径）。
pub fn force_reveal_boot(app: &AppHandle, reason: &str) {
    if BOOT.revealed.load(Ordering::SeqCst) {
        return;
    }
    eprintln!("[boot] force reveal: {reason}");
    BOOT.main_ready.store(true, Ordering::SeqCst);
    reveal_boot(app);
}

fn reveal_boot(app: &AppHandle) {
    if BOOT
        .revealed
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    if let Some(win) = app.get_webview_window(MAIN_LABEL) {
        let _ = win.show();
        let _ = win.set_focus();
    }
    // destroy 而非 close：只想立刻收掉（对齐 Electron splashWindow.destroy 注释）
    if let Some(boot) = app.get_webview_window(BOOT_LABEL) {
        let _ = boot.destroy();
    }
}

/// SPLASH_MAX_MS watchdog（setup 里 spawn）：页面异常/加载失败也不能把主窗永远挡在门外。
pub fn spawn_boot_watchdog(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(SPLASH_MAX_MS));
        force_reveal_boot(&handle, "watchdog");
    });
}

// ── 主窗生命周期（对齐 ensureMainWindow L271-285 + createWindow 重建语义）──────

/// 主窗存在则返回；不存在（关闭后托盘常驻 / 启动期）按 conf 同参数重建。
pub fn ensure_main_window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(win) = app.get_webview_window(MAIN_LABEL) {
        return Some(win);
    }
    recreate_main_window(app);
    app.get_webview_window(MAIN_LABEL)
}

/// 按 conf 静态主窗同参数重建（1280×800 / min 900×600 / 无边框 / 先隐藏）。
/// 重建后 ready-to-show → 已揭示则直接 show+focus（对齐 Electron ready-to-show 的
/// bootRevealed 分支）；builder 级 on_page_load 承载该逻辑。
pub fn recreate_main_window(app: &AppHandle) -> Option<WebviewWindow> {
    BOOT.main_ready.store(false, Ordering::SeqCst);
    let builder = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::App("index.html".into()))
        .title("ZPlayer Tauri")
        .inner_size(1280.0, 800.0)
        .min_inner_size(900.0, 600.0)
        .decorations(false)
        .visible(false);
    // macOS 标题文字隐藏（对齐 conf hiddenTitle / Electron titleBarStyle:'hidden'）；
    // 独立于 styleMask，后续 apply_macos_main_titlebar 改掩码不会丢。
    #[cfg(target_os = "macos")]
    let builder = builder.hidden_title(true);
    // dev 态 CDP 端口（红线：重建窗与 conf 静态窗同待遇，漏了 dev 关窗重建后调不了试）
    #[cfg(debug_assertions)]
    let builder = builder.additional_browser_args(DEV_BROWSER_ARGS);
    let win = match builder
        .on_page_load(|window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                // 启动画面早已收场（托盘/单实例重开主窗）→ 直接显示
                if BOOT.revealed.load(Ordering::SeqCst) {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                on_main_page_finished(window.app_handle());
            }
        })
        .build()
    {
        Ok(w) => w,
        Err(e) => {
            eprintln!("[main] recreate main window failed: {e}");
            return None;
        }
    };
    attach_main_window_events(app, &win);
    #[cfg(target_os = "macos")]
    apply_macos_main_titlebar(&win);
    app.get_webview_window(MAIN_LABEL)
}

/// macOS 原生红绿灯补丁（语义对齐 Electron frame:false + titleBarStyle:'hidden'）：
/// conf/重建都是 decorations:false（Windows 走自绘 WindowControls，macOS 渲染层
/// v-if="!isMac" 不画），而 macOS 只有 Titled 掩码才给 traffic lights → 运行时补
/// decorations(true) + Overlay 透明标题栏（内容延伸到标题栏下，只留红绿灯）。
/// 标题文字由 hiddenTitle（conf）/ hidden_title（重建 builder）隐藏，不随掩码变更丢失。
/// 两条主窗路径同待遇：conf 静态窗在 lib.rs setup、重建窗在 recreate 末尾，均在首次
/// show 之前调用（窗口 visible:false，改掩码不闪）。侧栏 brand--mac 已留 36px 避让。
#[cfg(target_os = "macos")]
pub fn apply_macos_main_titlebar(win: &WebviewWindow) {
    if let Err(e) = win.set_decorations(true) {
        eprintln!("[macos] main set_decorations failed: {e}");
    }
    if let Err(e) = win.set_title_bar_style(tauri::TitleBarStyle::Overlay) {
        eprintln!("[macos] main set_title_bar_style failed: {e}");
    }
}

/// 主窗事件桥（conf 静态窗在 setup、重建窗在 recreate 后各挂一次）：
/// maximize 变更去重 emit（P2 原逻辑收编至此，重建不丢桥）。
pub fn attach_main_window_events(app: &AppHandle, window: &WebviewWindow) {
    let handle = app.clone();
    let last = std::cell::Cell::new(None::<bool>);
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Resized(_)) {
            let maximized = handle
                .get_webview_window(MAIN_LABEL)
                .and_then(|w| w.is_maximized().ok())
                .unwrap_or(false);
            if last.get() != Some(maximized) {
                last.set(Some(maximized));
                let _ = handle.emit("zplayer:window:maximized-changed", maximized);
            }
        }
    });
}

// ── 托盘（对齐 main.js createTray L1330-1367）─────────────────────────────────

const TRAY_PNG: &[u8] = include_bytes!("../icons/tray.png");

/// 托盘：菜单（显示主窗 / 宠物开关 / 退出）+ 左键不出菜单 + 双击唤主窗。
/// Electron 的 displayBalloon（主窗关闭提示气泡）Tauri 无对应 API——省略登记。
pub fn init_tray(app: &AppHandle) -> Result<(), String> {
    let show_main = MenuItem::with_id(app, "tray-show-main", "显示主窗口", true, None::<String>)
        .map_err(|e| e.to_string())?;
    let pet_toggle = MenuItem::with_id(
        app,
        "tray-pet-toggle",
        "显示 / 隐藏桌面宠物",
        true,
        None::<String>,
    )
    .map_err(|e| e.to_string())?;
    let sep = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let quit =
        MenuItem::with_id(app, "tray-quit", "退出 ZPlayer", true, None::<String>).map_err(|e| e.to_string())?;
    // 极简版（identifier 区分为 com.zplayer.lite）没有宠物窗口，菜单里不出宠物项。
    let is_minimal = app.config().identifier == "com.zplayer.lite";
    let menu = if is_minimal {
        Menu::with_items(app, &[&show_main, &sep, &quit]).map_err(|e| e.to_string())?
    } else {
        Menu::with_items(app, &[&show_main, &pet_toggle, &sep, &quit]).map_err(|e| e.to_string())?
    };

    let icon = tauri::image::Image::from_bytes(TRAY_PNG)
        .map_err(|e| format!("托盘图标解码失败: {e}"))?
        .to_owned();

    TrayIconBuilder::with_id("zplayer-tray")
        .icon(icon)
        // 双壳并存（Electron 壳 tooltip 是 "ZPlayer · Z宝 AI 助手"）托盘可区分
        .tooltip("ZPlayer Tauri · Z宝 AI 助手")
        .menu(&menu)
        // 左键不出菜单（对齐 Electron setContextMenu 交互形态）；菜单常驻右键
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            match event.id().as_ref() {
                "tray-show-main" => {
                    show_or_recreate_main(app);
                }
                "tray-pet-toggle" => {
                    let _ = pet_window_toggle_impl(app);
                }
                "tray-quit" => {
                    // code:Some 的 ExitRequested 不被宠物守卫拦截，直接退出
                    app.exit(0);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            // DoubleClick 仅 Windows 触发（tauri TrayIconEvent 文档标注）；macOS 无此
            // 事件，托盘唤主窗由菜单项承担——与 Electron tray.on('double-click') 同位。
            if matches!(event, TrayIconEvent::DoubleClick { .. }) {
                show_or_recreate_main(tray.app_handle());
            }
        })
        .build(app)
        .map_err(|e| format!("托盘构建失败: {e}"))?;
    Ok(())
}

fn show_or_recreate_main(app: &AppHandle) {
    match ensure_main_window(app) {
        Some(win) => {
            let _ = win.show();
            let _ = win.set_focus();
        }
        None => eprintln!("[tray] main window recreate failed"),
    }
}

// ── Boss Key（对齐 main.js L1759-1786）────────────────────────────────────────

/// Boss Key（默认 Alt+`）：一键隐藏所有窗口（+ 静音——Tauri 无静音面，降级见模块头），
/// 再按一次恢复。经 global-shortcut 插件独立注册；媒体快捷键侧 P5.1 P0-1 已保证
/// 不用 unregister_all（不会误清本键）。
pub fn init_boss_key(app: &AppHandle) -> Result<(), String> {
    // Electron 加速键 'Alt+`' → ALT + Backquote（keyboard-types Code）
    let shortcut = Shortcut::new(Some(Modifiers::ALT), Code::Backquote);
    app.global_shortcut()
        .register(shortcut)
        .map_err(|e| format!("Boss Key 注册失败: {e}"))?;
    STATE.lock().unwrap().boss_shortcut = Some(shortcut);
    Ok(())
}

/// 插件 handler 路由入口（lib.rs 里与 shortcuts_cmd::handle_shortcut_event 并列调用）。
/// 只认 Pressed（对齐 Electron 仅 keydown 触发，不滤 Released 会双发）。
pub fn handle_boss_key_event(app: &AppHandle, shortcut: &Shortcut, state: ShortcutState) {
    if !matches!(state, ShortcutState::Pressed) {
        return;
    }
    let is_boss = STATE
        .lock()
        .unwrap()
        .boss_shortcut
        .is_some_and(|s| s == *shortcut);
    if is_boss {
        toggle_boss_key(app);
    }
}

fn toggle_boss_key(app: &AppHandle) {
    let hidden = {
        let mut st = STATE.lock().unwrap();
        st.boss_key_hidden = !st.boss_key_hidden;
        st.boss_key_hidden
    };
    if hidden {
        // 隐藏所有窗口（+静音：AUDIO_MUTE_SUPPORTED=false 降级——渲染层 pauseAll 兜底）
        for (_label, win) in app.webview_windows() {
            let _ = win.hide();
        }
        let _ = app.emit_to(MAIN_LABEL, "boss-key:toggle", true);
    } else {
        for (_label, win) in app.webview_windows() {
            let _ = win.show();
        }
        if let Some(win) = app.get_webview_window(MAIN_LABEL) {
            let _ = win.set_focus();
        }
        let _ = app.emit_to(MAIN_LABEL, "boss-key:toggle", false);
    }
}

// ── pet 窗（对齐 main.js L1217-1431）──────────────────────────────────────────

fn load_pet_state(app: &AppHandle) -> Option<(i32, i32)> {
    let path = pet_state_file(app).ok()?;
    load_pet_state_from(&path)
}

/// 主屏工作区 + 逻辑尺寸 → 默认位置（物理）。
fn default_pet_position_from(app: &AppHandle) -> Option<(i32, i32)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let wa = monitor.work_area();
    let scale = monitor.scale_factor();
    let pet_w = (PET_DEFAULT_W * scale) as i32;
    let pet_h = (PET_DEFAULT_H * scale) as i32;
    Some((
        wa.position.x + wa.size.width as i32 - pet_w - PET_EDGE_MARGIN,
        wa.position.y + wa.size.height as i32 - pet_h - PET_EDGE_MARGIN,
    ))
}

/// 按需创建 pet 窗（对齐 createPetWindow）：已存在 → show+focus（按 show 参数）；
/// 不存在 → 读档/默认右下角贴边，创建后 Moved 落盘位置。
fn create_pet_window(app: &AppHandle, show: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(PET_LABEL) {
        if show {
            let _ = win.show();
            let _ = win.set_focus();
        }
        return Ok(());
    }
    let (x, y) = load_pet_state(app)
        .or_else(|| default_pet_position_from(app))
        .unwrap_or((-100, -100));
    let builder = WebviewWindowBuilder::new(app, PET_LABEL, WebviewUrl::App("pet.html".into()))
        .inner_size(PET_DEFAULT_W, PET_DEFAULT_H)
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .maximizable(false)
        .minimizable(false)
        .visible(false)
        .on_page_load(|window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) && window.label() == PET_LABEL {
                let _ = window.show();
            }
        });
    // macOS 透明窗 + Electron parity：显式 alpha=0 背景色（wry 在 transparent 或
    // background_color 任一生效时关 WKWebView drawsBackground）+ darwin 全 space 可见
    // （对齐 Electron setVisibleOnAllWorkspaces）。仅 macOS——Windows 的 background_color
    // 忽略 alpha，Color(0,0,0,0) 会变不透明黑。
    // 2026-11-20 更正排查结论：曾误判为「macOS 15 WKWebView 不透明、wry 上游限制」。
    // 真因是页面 CSS——Tauri 平台模块从 desktop-ui barrel 取值会经 createDesktopApp.ts
    // 引入 style.css，其 `body { background: var(--bg-base) }`（深色 token #0c0e12）铺满
    // 整窗，窗口/视图层面其实一直是透明的（截图四角 alpha 实测为 0）。修复见
    // apps/desktop-tauri/src/platform/tauri.ts::DesktopPlatformError 的深路径 import。
    #[cfg(target_os = "macos")]
    let builder = builder.background_color(tauri::window::Color(0, 0, 0, 0));
    #[cfg(target_os = "macos")]
    let builder = builder.visible_on_all_workspaces(true);
    #[cfg(debug_assertions)]
    let builder = builder.additional_browser_args(DEV_BROWSER_ARGS);
    let win = builder.build().map_err(|e| format!("pet 窗创建失败: {e}"))?;
    // 位置用物理坐标事后设置（builder.position 是逻辑像素，物理坐标跨缩放显示 bug 面）；
    // 窗口 visible:false 到 on_page_load Finished 才 show，跳位不可见
    let _ = win.set_position(PhysicalPosition::new(x, y));
    let app2 = app.clone();
    win.on_window_event(move |event| {
        if let tauri::WindowEvent::Moved(pos) = event {
            // fs 写离主线程（P5.1 审核 P2-4）：拖拽期间 Moved 高频触发，spawn_blocking
            // 丢阻塞池，主线程只做事件分发（Electron savePetState 本就是异步 writeFile）
            let app3 = app2.clone();
            let (x, y) = (pos.x, pos.y);
            tauri::async_runtime::spawn_blocking(move || save_pet_state(&app3, x, y));
        }
    });
    let _ = show; // show 语义由 on_page_load Finished 的 show 承载（ready-to-show 等价）
    Ok(())
}

fn pet_window_toggle_impl(app: &AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(PET_LABEL) {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
            return Ok(false);
        }
    }
    create_pet_window(app, true)?;
    Ok(true)
}

#[tauri::command(async)]
pub fn pet_window_show(app: AppHandle) -> Result<(), String> {
    create_pet_window(&app, true)
}

#[tauri::command(async)]
pub fn pet_window_hide(app: AppHandle) -> Result<(), String> {
    // 主动隐藏取消挂起的「全屏退出恢复」（对齐 Electron pet-window:hide）
    STATE.lock().unwrap().pet_hidden_for_fullscreen = false;
    if let Some(win) = app.get_webview_window(PET_LABEL) {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command(async)]
pub fn pet_window_toggle(app: AppHandle) -> Result<bool, String> {
    pet_window_toggle_impl(&app)
}

/// 设置开关关闭 → 销毁窗口（仅 hide 只省显示不省进程）。petEnabled 持久化在渲染层。
#[tauri::command(async)]
pub fn pet_window_close(app: AppHandle) -> Result<(), String> {
    STATE.lock().unwrap().pet_hidden_for_fullscreen = false;
    if let Some(win) = app.get_webview_window(PET_LABEL) {
        let _ = win.destroy();
    }
    Ok(())
}

/// 视频全屏暂避：进入全屏且宠物可见 → 隐藏并记住；退出全屏只恢复「因全屏藏起的」。
#[tauri::command(async)]
pub fn pet_window_set_fullscreen(app: AppHandle, hidden: bool) -> Result<(), String> {
    if hidden {
        if let Some(win) = app.get_webview_window(PET_LABEL) {
            if win.is_visible().unwrap_or(false) {
                let _ = win.hide();
                STATE.lock().unwrap().pet_hidden_for_fullscreen = true;
            }
        }
        return Ok(());
    }
    let should_show = {
        let mut st = STATE.lock().unwrap();
        let should = st.pet_hidden_for_fullscreen;
        st.pet_hidden_for_fullscreen = false;
        should
    };
    if should_show {
        if let Some(win) = app.get_webview_window(PET_LABEL) {
            let _ = win.show();
        }
    }
    Ok(())
}

/// 展开聊天时窗口可能超出屏幕（宠物默认贴右下角），拉回工作区内保证完整可见。
#[tauri::command(async)]
pub fn pet_window_set_size(app: AppHandle, width: Option<f64>, height: Option<f64>) -> Result<(), String> {
    let Some(win) = app.get_webview_window(PET_LABEL) else {
        return Ok(());
    };
    let w = width.map(|v| v.round()).unwrap_or(PET_DEFAULT_W).max(180.0);
    let h = height.map(|v| v.round()).unwrap_or(PET_DEFAULT_H).max(200.0);
    win.set_size(LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
    // 拉回工作区（对齐 Electron getDisplayNearestPoint({x+w/2,y+h/2}) 语义）
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let size = win.outer_size().map_err(|e| e.to_string())?;
    let cx = pos.x as f64 + size.width as f64 / 2.0;
    let cy = pos.y as f64 + size.height as f64 / 2.0;
    if let Ok(Some(monitor)) = app.monitor_from_point(cx, cy) {
        let wa = monitor.work_area();
        // min/max 组合复刻 Electron Math.min(Math.max(x, wa.x), wa.x + wa.width - w)：
        // 窗大于工作区时上界 < 下界，min 胜出贴回右界——i32::clamp 在该形态会 panic
        // （P5.1 审核 P2-3：clamp 要求 min <= max）
        let nx = std::cmp::min(
            std::cmp::max(pos.x, wa.position.x),
            wa.position.x + wa.size.width as i32 - size.width as i32,
        );
        let ny = std::cmp::min(
            std::cmp::max(pos.y, wa.position.y),
            wa.position.y + wa.size.height as i32 - size.height as i32,
        );
        if nx != pos.x || ny != pos.y {
            let _ = win.set_position(PhysicalPosition::new(nx, ny));
        }
        let final_pos = win.outer_position().unwrap_or(PhysicalPosition::new(nx, ny));
        save_pet_state(&app, final_pos.x, final_pos.y);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn pet_window_move_by(app: AppHandle, dx: Option<f64>, dy: Option<f64>) -> Result<(), String> {
    let Some(win) = app.get_webview_window(PET_LABEL) else {
        return Ok(());
    };
    // Electron dx/dy 是 DIP delta；Tauri 位置是物理 → 换算到逻辑空间施加 delta 再写回
    let scale = win.scale_factor().unwrap_or(1.0);
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let logical = pos.to_logical::<f64>(scale);
    let nx = logical.x + dx.unwrap_or(0.0).round();
    let ny = logical.y + dy.unwrap_or(0.0).round();
    win.set_position(LogicalPosition::new(nx, ny))
        .map_err(|e| e.to_string())?;
    let final_pos = win.outer_position().map_err(|e| e.to_string())?;
    save_pet_state(&app, final_pos.x, final_pos.y);
    Ok(())
}

/// 视线跟随：全局光标位置 + 宠物窗口边界（渲染层据此把瞳孔转向鼠标）。
/// 返回**逻辑坐标**（物理 ÷ scale_factor，含 bounds）——Electron
/// getCursorScreenPoint/getBounds 是 DIP，pet/main.js EYE_ANCHOR_Y 116.5 是逻辑 px，
/// 回逻辑坐标让渲染层零适配（P5.1 审核 P2-7；同屏异缩放显示器混布时以宠物窗
/// 所在屏 scale 为准，视线跟随只关心同屏相对位置，误差可忽略）。
#[tauri::command]
pub fn pet_window_get_cursor_position(app: AppHandle) -> Option<Value> {
    let win = app.get_webview_window(PET_LABEL)?;
    let cursor = app.cursor_position().ok()?;
    let pos = win.outer_position().ok()?;
    let size = win.outer_size().ok()?;
    let scale = win.scale_factor().unwrap_or(1.0);
    Some(json!({
        "x": cursor.x / scale,
        "y": cursor.y / scale,
        "bounds": {
            "x": pos.x as f64 / scale,
            "y": pos.y as f64 / scale,
            "width": size.width as f64 / scale,
            "height": size.height as f64 / scale,
        },
    }))
}

#[tauri::command(async)]
pub fn pet_window_open_main(app: AppHandle) -> Result<(), String> {
    if let Some(win) = ensure_main_window(&app) {
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

// ── lyric 窗（对齐 main.js L1490-1570）────────────────────────────────────────

fn create_lyric_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(LYRIC_LABEL) {
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }
    let builder = WebviewWindowBuilder::new(app, LYRIC_LABEL, WebviewUrl::App("lyric.html".into()))
        .inner_size(800.0, 100.0)
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .maximizable(false)
        .minimizable(false)
        .visible(false)
        .on_page_load(|window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) && window.label() == LYRIC_LABEL {
                let _ = window.show();
            }
        });
    // macOS 透明窗 + 全 space 可见（与 pet 窗同模式）。仅 macOS——Windows 忽略 alpha
    // 会变不透明黑。歌词窗黑底真因同 pet 页 CSS 泄漏，修复见 platform/tauri.ts 深路径 import。
    #[cfg(target_os = "macos")]
    let builder = builder.background_color(tauri::window::Color(0, 0, 0, 0));
    #[cfg(target_os = "macos")]
    let builder = builder.visible_on_all_workspaces(true);
    #[cfg(debug_assertions)]
    let builder = builder.additional_browser_args(DEV_BROWSER_ARGS);
    let win = builder
        .build()
        .map_err(|e| format!("lyric 窗创建失败: {e}"))?;
    // 底部居中（对齐 Electron workArea 换算，物理坐标事后设置）
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let wa = monitor.work_area();
        let size = win.outer_size().unwrap_or(tauri::PhysicalSize::new(800, 100));
        let x = wa.position.x + (wa.size.width as i32 - size.width as i32) / 2;
        let y = wa.position.y + wa.size.height as i32 - size.height as i32 - 60;
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
    Ok(())
}

#[tauri::command(async)]
pub fn lyric_window_toggle(app: AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(LYRIC_LABEL) {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
            return Ok(false);
        }
    }
    create_lyric_window(&app)?;
    Ok(true)
}

#[tauri::command(async)]
pub fn lyric_window_hide(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(LYRIC_LABEL) {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command(async)]
pub fn lyric_window_is_visible(app: AppHandle) -> bool {
    app.get_webview_window(LYRIC_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// 桌面歌词数据下发 → emit_to("lyric", "lyric:update", data)（lyric 渲染层 legacy.on 消费）。
#[tauri::command(async)]
pub fn lyric_window_send_lyric(app: AppHandle, data: Value) -> Result<(), String> {
    app.emit_to(LYRIC_LABEL, "lyric:update", data)
        .map_err(|e| e.to_string())
}

// ── 新闻阅读器窗（对齐 main.js L710-789）──────────────────────────────────────

/// 独立窗口直载文章页（不用 iframe：新闻站 X-Frame-Options 普遍拒绝嵌套）。
/// 单例复用 = navigate + show + focus；SSRF 白名单贯穿全程（on_navigation 守卫）。
/// **差异登记（P5.1 审核）**：Electron 的 setWindowOpenHandler（target=_blank 的
/// http(s) 弹窗交系统浏览器、其余拒绝）无 Tauri 对应面——WebView2 新窗请求在本壳
/// 被静默拒绝（无 on_new_window 消费面），与 displayBalloon 同待遇；文章内弹窗
/// 需要外开的场景由渲染层 <a> 中键/修饰键管线（window.open 统一走 open_external
/// 命令）承担，与主窗同口径。
#[tauri::command(async)]
pub fn reader_window_open(app: AppHandle, url: String) -> Result<bool, String> {
    let safe = validate_public_http_url(&url).ok_or("非法或非公网 URL")?;
    if let Some(win) = app.get_webview_window(READER_LABEL) {
        win.navigate(safe).map_err(|e| e.to_string())?;
        if win.is_minimized().unwrap_or(false) {
            let _ = win.unminimize();
        }
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(true);
    }
    let mut builder = WebviewWindowBuilder::new(
        &app,
        READER_LABEL,
        WebviewUrl::External(safe.clone()),
    )
    .title("正在加载…")
    .inner_size(1080.0, 820.0)
    .min_inner_size(560.0, 480.0)
    .visible(false)
    // 页内点击导航到非公网地址（环回/私网/伪协议）就地拦下，入口校验同标准贯穿全程
    .on_navigation(|nav| validate_public_http_url(nav.as_str()).is_some())
    .on_page_load(|window, payload| {
        if matches!(payload.event(), PageLoadEvent::Finished) && window.label() == READER_LABEL {
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
    // Electron parent: mainWindow（主窗存活时 owned；主窗已关则无 parent 同形态）
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        builder = builder.parent(&main).map_err(|e| e.to_string())?;
    }
    #[cfg(debug_assertions)]
    let builder = builder.additional_browser_args(DEV_BROWSER_ARGS);
    builder.build().map_err(|e| format!("阅读器窗创建失败: {e}"))?;
    Ok(true)
}

// ── pet-bridge（对齐 pet-bridge-service.js BRIDGE_CALLS 表）───────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum BridgeKind {
    /// 结果恒为数组（空参/bridge 未就绪/异常 → []）
    Search,
    /// 打开详情类，无返回值
    Fire,
    /// playMusic，恒为 boolean（result === true）
    Bool,
}

impl BridgeKind {
    fn fallback(self) -> Value {
        match self {
            BridgeKind::Search => json!([]),
            BridgeKind::Fire => Value::Null,
            BridgeKind::Bool => json!(false),
        }
    }
}

struct BridgeCall {
    method: &'static str,
    kind: BridgeKind,
    show_main: bool,
}

/// 新增桥接方法 = 表里加一行，勿再复制 handler（对齐 pet-bridge-service.js 注释）。
const BRIDGE_CALLS: [BridgeCall; 8] = [
    BridgeCall { method: "searchMovie", kind: BridgeKind::Search, show_main: false },
    BridgeCall { method: "searchNovel", kind: BridgeKind::Search, show_main: false },
    BridgeCall { method: "searchComic", kind: BridgeKind::Search, show_main: false },
    BridgeCall { method: "searchMusic", kind: BridgeKind::Search, show_main: false },
    BridgeCall { method: "openDetail", kind: BridgeKind::Fire, show_main: true },
    BridgeCall { method: "openNovelDetail", kind: BridgeKind::Fire, show_main: true },
    BridgeCall { method: "openComicDetail", kind: BridgeKind::Fire, show_main: true },
    BridgeCall { method: "playMusic", kind: BridgeKind::Bool, show_main: true },
];

/// argOf 移植：open-detail = String(p.id || p)（对象无 id 的 JS 退化形态产出
/// "[object Object]" 垃圾串，此处直接按缺参走 fallback——语义上等价防呆）；
/// open-novel/comic-detail = p.site && p.bookId；play-music = s.id。
fn bridge_arg(call: &BridgeCall, payload: Option<&Value>) -> Option<Value> {
    let payload = payload?;
    match call.method {
        "openDetail" => {
            let id = payload
                .get("id")
                .cloned()
                .unwrap_or_else(|| payload.clone());
            match id {
                Value::String(s) if !s.is_empty() => Some(Value::String(s)),
                Value::Number(n) => Some(Value::String(n.to_string())),
                _ => None,
            }
        }
        "openNovelDetail" | "openComicDetail" => {
            let ok = payload.get("site").is_some_and(|v| !v.is_null())
                && payload.get("bookId").is_some_and(|v| !v.is_null());
            ok.then(|| payload.clone())
        }
        "playMusic" => {
            let ok = payload.get("id").is_some_and(|v| !v.is_null());
            ok.then(|| payload.clone())
        }
        _ => Some(payload.clone()),
    }
}

/// eval_with_callback 结果 → 归一口径（对齐 runBridgeCall 尾部收敛）：
/// 空串（Windows WebView2 异常形态）/坏 JSON/__error → fallback；search 非数组 → []。
fn coerce_bridge_result(kind: BridgeKind, raw: &str) -> Value {
    let fallback = kind.fallback();
    if raw.is_empty() {
        return fallback;
    }
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return fallback;
    };
    let has_error = v
        .get("__error")
        .is_some_and(|e| !e.is_null() && e != &json!(false) && e != &json!(0) && e != &json!(""));
    if has_error {
        return fallback;
    }
    match kind {
        BridgeKind::Search => {
            if v.is_array() {
                v
            } else {
                fallback
            }
        }
        BridgeKind::Bool => json!(v == json!(true)),
        BridgeKind::Fire => Value::Null,
    }
}

/// 等主框加载完成（对齐 Electron ensureMainWindow 的 did-finish-load 等待：
/// pet 桥在主窗仍在加载时执行会撞 __petBridge 未定义）。15s 上界为刻意偏离——
/// Electron 无超时会无限等，这里到点放行让 eval 走 bridge-not-ready fallback。
async fn wait_main_ready() {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    while !BOOT.main_ready.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
}

/// 桌面宠物桥：pet 窗 invoke → 主窗 `window.__petBridge.<method>(arg)` 求值回传。
/// Electron 用 executeJavaScript 的 Promise 等待；Tauri 走 `eval_with_callback`
/// （WebView2 ExecuteScript 等待 Promise resolve，结果 JSON 字符串回调，见模块头）。
/// eval 无法拿到值之外的差异：异常回调空串 → 按 fallback 收敛（Electron 异常同 fallback）。
#[tauri::command(async)]
pub async fn pet_window_bridge(
    app: AppHandle,
    kind: String,
    method: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    let call = BRIDGE_CALLS
        .iter()
        .find(|c| c.method == method)
        .ok_or_else(|| format!("未知桥接方法: {method}"))?;
    // kind 防呆：调用方 kind 与表登记不一致时以表为准（表是唯一事实源）
    let _ = kind;
    let Some(arg) = bridge_arg(call, payload.as_ref()) else {
        return Ok(call.kind.fallback());
    };
    let Some(main) = ensure_main_window(&app) else {
        return Ok(call.kind.fallback());
    };
    // 主窗仍在加载（__petBridge 未挂）→ 等主框就绪再求值（ensureMainWindow 同语义）
    wait_main_ready().await;
    if call.show_main {
        let _ = main.show();
        let _ = main.set_focus();
    }
    let arg_json =
        serde_json::to_string(&arg).map_err(|e| format!("参数序列化失败: {e}"))?;
    // notReadyExpr 对齐：search/bool 类走 __error 语义，fire 类直接 null
    let not_ready = match call.kind {
        BridgeKind::Search | BridgeKind::Bool => "Promise.resolve({ __error: 'bridge-not-ready' })",
        BridgeKind::Fire => "null",
    };
    let script = format!(
        "window.__petBridge ? window.__petBridge.{method}({arg_json}) : {not_ready}"
    );

    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let slot = std::sync::Mutex::new(Some(tx));
    main.eval_with_callback(script, move |result| {
        if let Some(tx) = slot.lock().unwrap().take() {
            let _ = tx.send(result);
        }
    })
    .map_err(|e| format!("主窗脚本求值失败: {e}"))?;

    // 20s 死线：主窗导航中/销毁等形态回调可能永不到来，命令不能无限挂起拖死 pet UI
    let raw = tokio::time::timeout(std::time::Duration::from_secs(20), rx)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();
    Ok(coerce_bridge_result(call.kind, &raw))
}

// ── 单测 ──────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    // ── pet-state roundtrip ──

    #[test]
    fn pet_state_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "zp-pet-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pet-state.json");
        assert!(load_pet_state_from(&path).is_none(), "文件不存在 → None");
        write_pet_state_to(&path, 123, -45).unwrap();
        assert_eq!(load_pet_state_from(&path), Some((123, -45)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pet_state_rejects_bad_shapes() {
        let dir = std::env::temp_dir().join(format!(
            "zp-pet-bad-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pet-state.json");
        for bad in ["not json", r#"{"a":1}"#, r#"{"x":"1","y":2}"#, r#"{"x":1}"#, "[]"] {
            std::fs::write(&path, bad).unwrap();
            assert!(load_pet_state_from(&path).is_none(), "bad shape must be None: {bad}");
        }
        // 小数坐标：serde_json 的 as_i64 对浮点数返回 None → 视为脏档回默认位
        std::fs::write(&path, r#"{"x":12.5,"y":34.5}"#).unwrap();
        assert!(load_pet_state_from(&path).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pet_state_default_position_bottom_right() {
        // 模拟主屏工作区 (0,0) 1920×1080、缩放 1.0：默认位 = 右下角贴边 28px
        let wa_w = 1920i32;
        let wa_h = 1080i32;
        let pet_w = 200i32;
        let pet_h = 220i32;
        let x = 0 + wa_w - pet_w - PET_EDGE_MARGIN;
        let y = 0 + wa_h - pet_h - PET_EDGE_MARGIN;
        assert_eq!((x, y), (1692, 832));
        // 带偏移工作区（副屏在右侧 / 顶部任务栏）同样按 wa 原点推
        let (wx, wy) = (1920, 0);
        let x2 = wx + wa_w - pet_w - PET_EDGE_MARGIN;
        let y2 = wy + wa_h - pet_h - PET_EDGE_MARGIN;
        assert_eq!((x2, y2), (3612, 832));
    }

    // ── isPublicHttpUrl 白名单 ──

    #[test]
    fn public_url_allows_http_https() {
        assert!(validate_public_http_url("https://example.com/article").is_some());
        assert!(validate_public_http_url("http://news.example.com/a?b=1").is_some());
        // 大小写 scheme/主机归一
        assert!(validate_public_http_url("HTTPS://EXAMPLE.COM/x").is_some());
    }

    #[test]
    fn public_url_rejects_loopback() {
        for bad in [
            "http://localhost/a",
            "http://LOCALHOST:8080/a",
            "http://sub.localhost/a",
            "http://localhost./a",
            "http://127.0.0.1/a",
            "http://127.9.9.9/a",
            "http://[::1]/a",
            "http://0.0.0.0/a",
            "http://[::ffff:127.0.0.1]/a",
        ] {
            assert!(validate_public_http_url(bad).is_none(), "must reject {bad}");
        }
    }

    #[test]
    fn public_url_rejects_private_and_reserved() {
        for bad in [
            "http://10.0.0.1/a",
            "http://10.255.1.2/a",
            "http://192.168.1.1/a",
            "http://192.168.0.0/a",
            "http://172.16.0.1/a",
            "http://172.31.255.255/a",
            "http://169.254.1.1/a",
            // 172.15/172.32 不在私网段，放行（对齐 Electron 正则边界）
            "http://172.15.0.1/a",
            "http://172.32.0.1/a",
            "http://[fc00::1]/a",
            "http://[fd12::1]/a",
            "http://[fe80::1]/a",
            "http://[febb::1]/a",
        ] {
            let allowed = bad.contains("172.15") || bad.contains("172.32");
            assert_eq!(
                validate_public_http_url(bad).is_some(),
                allowed,
                "unexpected verdict for {bad}"
            );
        }
    }

    #[test]
    fn public_url_rejects_credentials_scheme_and_garbage() {
        for bad in [
            "ftp://example.com/a",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "http://user:pass@example.com/a",
            "http://user@example.com/a",
            "",
            "   ",
            "not a url",
            &format!("https://a.com/{}", "x".repeat(2100)),
        ] {
            assert!(validate_public_http_url(bad).is_none(), "must reject {bad:?}");
        }
    }

    #[test]
    fn public_url_rejects_mapped_ipv6_any_private() {
        assert!(validate_public_http_url("http://[::ffff:192.168.1.1]/a").is_none());
        assert!(validate_public_http_url("http://[::ffff:10.0.0.1]/a").is_none());
        // url crate 会把点分 mapped 形态序列化为 ::ffff:c0a8:101——同样命中前缀守卫
        assert!(validate_public_http_url("http://[::ffff:c0a8:101]/a").is_none());
    }

    // ── 深链解析 ──

    #[test]
    fn deep_link_parses_play_search_open() {
        let (action, payload) =
            parse_deep_link("zplayer-tauri://play?url=https%3A%2F%2Fcdn.example.com%2Fa.m3u8&name=%E5%89%A7")
                .expect("play must parse");
        assert_eq!(action, "play");
        assert_eq!(payload.unwrap()["url"], json!("https://cdn.example.com/a.m3u8"));

        let (action, payload) = parse_deep_link("zplayer-tauri://search?q=%E5%BA%86%E4%BD%99%E5%B9%B4").unwrap();
        assert_eq!(action, "search");
        assert_eq!(payload.unwrap()["keyword"], json!("庆余年"));

        let (action, payload) = parse_deep_link("zplayer-tauri://open?id=42").unwrap();
        assert_eq!(action, "open");
        assert_eq!(payload.unwrap()["id"], json!("42"));

        // PLAY 大小写不敏感（Electron hostname.toLowerCase()）
        let (action, _) = parse_deep_link("zplayer-tauri://PLAY?url=http://cdn.example.com/a.mp4").unwrap();
        assert_eq!(action, "play");
    }

    #[test]
    fn deep_link_rejects_bad() {
        // 未知动作（Electron 同样只 show 不 send；本壳从 parse 层拒绝，不开窗）
        assert!(parse_deep_link("zplayer-tauri://evil?id=1").is_none());
        // 非 zplayer-tauri 域
        assert!(parse_deep_link("https://example.com/play?url=x").is_none());
        // 坏 URL
        assert!(parse_deep_link("zplayer-tauri://").is_none());
    }

    #[test]
    fn deep_link_missing_param_still_known_action() {
        // P5.1 审核 P2-5：缺参/内层 URL 非法 ≠ 未知动作——窗口照常拉起（dispatch 的
        // show+focus 不吃 payload 门），只是不 emit（对齐 Electron handleDeepLink 的
        // if 链：参数校验只拦 webContents.send）。
        let (action, payload) = parse_deep_link("zplayer-tauri://play").unwrap();
        assert_eq!(action, "play");
        assert!(payload.is_none());
        // 非 http(s) 内层（防 file:/javascript: 被播放器拉起）→ 有 url 参数但不 emit
        for bad_inner in [
            "zplayer-tauri://play?url=file:///etc/passwd",
            "zplayer-tauri://play?url=javascript:alert(1)",
        ] {
            let (action, payload) = parse_deep_link(bad_inner).unwrap();
            assert_eq!(action, "play");
            assert!(payload.is_none(), "{bad_inner} must not emit");
        }
        // search 缺 q / open 缺 id
        assert_eq!(
            parse_deep_link("zplayer-tauri://search").unwrap(),
            ("search".to_string(), None)
        );
        assert_eq!(
            parse_deep_link("zplayer-tauri://open").unwrap(),
            ("open".to_string(), None)
        );
    }

    #[test]
    fn every_builder_chain_has_dev_browser_args() {
        // P5.1 审核 P1-1 回归锁：本文件每个建窗点（WebviewWindowBuilder 系）的建窗链
        // 都必须带 additional_browser_args（dev CDP 红线——conf 静态窗由 tauri.dev.json
        // 注入，这里管全部动态建窗点）。needle 拼接防「断言文本自匹配」
        // （include_str 含测试代码自身，文档注释也不得出现相邻字面量）。
        let builder_new = concat!("WebviewWindowBuilder", "::new");
        let needle = concat!("additional", "_browser_args(");
        let src = include_str!("multiwindow_cmd.rs");
        let lines: Vec<&str> = src.lines().collect();
        let mut checked = 0;
        for (i, line) in lines.iter().enumerate() {
            if line.contains(builder_new) {
                checked += 1;
                let end = (i + 30).min(lines.len());
                let window = lines[i..end].join("\n");
                assert!(
                    window.contains(needle),
                    "第 {} 行的建窗链缺 additional_browser_args（dev CDP 调试红线）",
                    i + 1
                );
            }
        }
        assert!(checked >= 4, "建窗点应 ≥4（主窗重建/pet/lyric/reader），实得 {checked}");
    }

    #[test]
    fn deep_link_scheme_prefix_matches_argv_scan() {
        // 单实例回调的 argv 扫描谓词与 scheme 常量一致
        let argv = vec![
            "exe".to_string(),
            format!("{}://play?url=https%3A%2F%2Fa.com%2F1.m3u8", DEEP_LINK_SCHEME),
        ];
        let found = argv
            .iter()
            .find(|a| a.starts_with(DEEP_LINK_SCHEME))
            .cloned()
            .unwrap();
        assert!(parse_deep_link(&found).is_some());
    }

    // ── boot 双条件状态机（true×4 组合） ──

    #[test]
    fn boot_state_machine_four_combinations() {
        // (main_ready, splash_done, revealed) → 应揭示与否
        assert!(!boot_should_reveal(false, false, false), "两条件都未满足");
        assert!(!boot_should_reveal(true, false, false), "主窗就绪但启动画面未回话");
        assert!(!boot_should_reveal(false, true, false), "启动画面回话但主窗未就绪");
        assert!(boot_should_reveal(true, true, false), "双条件满足 → 揭示");
        // 已揭示幂等（重复调用无副作用）
        assert!(!boot_should_reveal(true, true, true));
        assert!(!boot_should_reveal(false, false, true));
    }

    // ── pet-bridge 归一口径 ──

    #[test]
    fn bridge_coerce_search_kind() {
        assert_eq!(coerce_bridge_result(BridgeKind::Search, ""), json!([]));
        assert_eq!(coerce_bridge_result(BridgeKind::Search, "not json"), json!([]));
        assert_eq!(
            coerce_bridge_result(BridgeKind::Search, r#"{"__error":"bridge-not-ready"}"#),
            json!([])
        );
        assert_eq!(
            coerce_bridge_result(BridgeKind::Search, r#"{"__error":null}"#),
            json!([]) // __error 为 null 不算 error → 但非数组仍 → []
        );
        assert_eq!(coerce_bridge_result(BridgeKind::Search, r#"[{"id":1}]"#), json!([{"id":1}]));
        assert_eq!(coerce_bridge_result(BridgeKind::Search, r#"{"a":1}"#), json!([]));
    }

    #[test]
    fn bridge_coerce_bool_and_fire_kinds() {
        assert_eq!(coerce_bridge_result(BridgeKind::Bool, "true"), json!(true));
        assert_eq!(coerce_bridge_result(BridgeKind::Bool, "false"), json!(false));
        assert_eq!(coerce_bridge_result(BridgeKind::Bool, "1"), json!(false));
        assert_eq!(coerce_bridge_result(BridgeKind::Bool, ""), json!(false));
        assert_eq!(
            coerce_bridge_result(BridgeKind::Bool, r#"{"__error":"x"}"#),
            json!(false)
        );
        assert_eq!(coerce_bridge_result(BridgeKind::Fire, "null"), Value::Null);
        assert_eq!(coerce_bridge_result(BridgeKind::Fire, ""), Value::Null);
    }

    #[test]
    fn bridge_arg_of_transforms() {
        let detail = &BRIDGE_CALLS[4]; // openDetail
        assert_eq!(
            bridge_arg(detail, Some(&json!({"id": "vod-1"}))).unwrap(),
            json!("vod-1")
        );
        // payload 本身是 id 字符串（p.id || p 语义）
        assert_eq!(bridge_arg(detail, Some(&json!("vod-2"))).unwrap(), json!("vod-2"));
        assert_eq!(bridge_arg(detail, Some(&json!({"nope": 1}))), None);
        assert_eq!(bridge_arg(detail, None), None);

        let novel = &BRIDGE_CALLS[5]; // openNovelDetail
        let ok = json!({"site": "a", "bookId": "b"});
        assert_eq!(bridge_arg(novel, Some(&ok)).unwrap(), ok);
        assert_eq!(bridge_arg(novel, Some(&json!({"site": "a"}))), None);

        let music = &BRIDGE_CALLS[7]; // playMusic
        assert_eq!(bridge_arg(music, Some(&json!({"id": 9}))).unwrap(), json!({"id": 9}));
        assert_eq!(bridge_arg(music, Some(&json!({"title": "x"}))), None);

        // search 类透传
        let search = &BRIDGE_CALLS[0];
        assert_eq!(
            bridge_arg(search, Some(&json!("庆余年"))).unwrap(),
            json!("庆余年")
        );
    }

    #[test]
    fn bridge_method_whitelist() {
        // 表驱动 8 方法 + kind 恒定（与 Electron BRIDGE_CALLS 一致）
        let expect = [
            ("searchMovie", BridgeKind::Search),
            ("searchNovel", BridgeKind::Search),
            ("searchComic", BridgeKind::Search),
            ("searchMusic", BridgeKind::Search),
            ("openDetail", BridgeKind::Fire),
            ("openNovelDetail", BridgeKind::Fire),
            ("openComicDetail", BridgeKind::Fire),
            ("playMusic", BridgeKind::Bool),
        ];
        assert_eq!(BRIDGE_CALLS.len(), expect.len());
        for (call, (method, kind)) in BRIDGE_CALLS.iter().zip(expect) {
            assert_eq!(call.method, method);
            assert_eq!(call.kind, kind);
        }
        // eval 注入面：method 必须在白名单内才拼进脚本（pet_window_bridge 查表）
        assert!(BRIDGE_CALLS.iter().all(|c| c.method.chars().all(|ch| ch.is_ascii_alphanumeric())));
    }
}
