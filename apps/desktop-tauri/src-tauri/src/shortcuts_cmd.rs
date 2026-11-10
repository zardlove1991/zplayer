//! 全局媒体快捷键（P4 Task 4，语义对齐 Electron shortcuts-service.js）：
//! 六动作（playPause/previous/next/volumeUp/volumeDown/togglePlayer）+ enabled 总开关，
//! 全量注册失败回滚旧配置，状态 registered/failed/disabled，持久化 appData/global-shortcuts.json，
//! 动作触发经 app.emit("global-shortcut:action", { action }) 推渲染层。
//!
//! 插件 API（tauri-plugin-global-shortcut 2.4.1 源码确认）：
//! - re-export：`Shortcut = global_hotkey::hotkey::HotKey`（derive Clone/Copy/PartialEq/Eq/Hash）、
//!   `Modifiers`/`Code`（keyboard-types 0.7）、`ShortcutEvent = GlobalHotKeyEvent`、
//!   `ShortcutState = HotKeyState`（Pressed/Released——Electron 只在 keydown 触发，
//!   handler 必须过滤 Released，否则每按一次触发两次）。
//! - 构造：`Shortcut::new(Option<Modifiers>, Code)`。
//! - 注册：`app.global_shortcut()`（GlobalShortcutExt，Manager 全实现）的
//!   `register` / `unregister` / `is_registered`；内部经 main thread 分派（macOS 要求），
//!   register 返回 Err 即注册失败。**刻意不用 unregister_all**（P5.1 P0-1：Boss Key 经
//!   同一插件独立注册，unregister_all 会误清它——对齐 Electron shortcuts-service.js
//!   文件头警告）。
//! - handler：`Builder::new().with_handler(Fn(&AppHandle, &Shortcut, ShortcutEvent)).build()`，
//!   对所有已注册 shortcut 的按下/松开都回调，按 event.state 过滤。

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

pub const SHORTCUT_ACTIONS: [&str; 6] = [
    "playPause",
    "previous",
    "next",
    "volumeUp",
    "volumeDown",
    "togglePlayer",
];

/// 动作触发事件名（渲染层 window.__TAURI__.event.listen 消费）。
pub const ACTION_EVENT: &str = "global-shortcut:action";

/// 旧版本曾使用非 Electron 键名；读取旧配置时自动迁移（对齐 Electron LEGACY_ACCELERATORS）。
const LEGACY_ACCELERATORS: [(&str, &str); 2] = [
    ("MediaPrevious", "MediaPreviousTrack"),
    ("MediaNext", "MediaNextTrack"),
];

/// 默认配置逐字对齐 Electron DEFAULT_GLOBAL_SHORTCUTS（shortcuts-service.js L16-24）。
pub fn default_config() -> Value {
    json!({
        "enabled": true,
        "playPause": "MediaPlayPause",
        "previous": "MediaPreviousTrack",
        "next": "MediaNextTrack",
        "volumeUp": "Alt+ArrowUp",
        "volumeDown": "Alt+ArrowDown",
        "togglePlayer": "Alt+L",
    })
}

/// Electron 加速键 token → 插件 Modifiers 的显式映射表（勿用 FromStr 猜格式）。
/// CommandOrControl 平台相关：macOS → SUPER，其余（Windows/Linux）→ CONTROL，
/// 对齐 Electron globalShortcut 的 CommandOrControl 语义。
fn command_or_ctrl_modifier() -> Modifiers {
    if cfg!(target_os = "macos") {
        Modifiers::SUPER
    } else {
        Modifiers::CONTROL
    }
}

fn modifier_token(token: &str) -> Option<Modifiers> {
    match token.to_ascii_lowercase().as_str() {
        "commandorcontrol" | "cmdorctrl" => Some(command_or_ctrl_modifier()),
        "command" | "cmd" | "meta" | "super" => Some(Modifiers::SUPER),
        "control" | "ctrl" => Some(Modifiers::CONTROL),
        "alt" | "option" => Some(Modifiers::ALT),
        "altgraph" => Some(Modifiers::ALT_GRAPH),
        "shift" => Some(Modifiers::SHIFT),
        _ => None,
    }
}

const LETTER_KEYS: [Code; 26] = [
    Code::KeyA,
    Code::KeyB,
    Code::KeyC,
    Code::KeyD,
    Code::KeyE,
    Code::KeyF,
    Code::KeyG,
    Code::KeyH,
    Code::KeyI,
    Code::KeyJ,
    Code::KeyK,
    Code::KeyL,
    Code::KeyM,
    Code::KeyN,
    Code::KeyO,
    Code::KeyP,
    Code::KeyQ,
    Code::KeyR,
    Code::KeyS,
    Code::KeyT,
    Code::KeyU,
    Code::KeyV,
    Code::KeyW,
    Code::KeyX,
    Code::KeyY,
    Code::KeyZ,
];

const DIGIT_KEYS: [Code; 10] = [
    Code::Digit0,
    Code::Digit1,
    Code::Digit2,
    Code::Digit3,
    Code::Digit4,
    Code::Digit5,
    Code::Digit6,
    Code::Digit7,
    Code::Digit8,
    Code::Digit9,
];

/// 裸字母/数字与显式 KeyX/DigitX 形态 → Code（Electron 单字符加速键语义）。
fn letter_or_digit_key(t: &str) -> Option<Code> {
    let rest = if let Some(rest) = t.strip_prefix("key") {
        rest
    } else if let Some(rest) = t.strip_prefix("digit") {
        rest
    } else {
        t
    };
    let bytes = rest.as_bytes();
    if bytes.len() != 1 {
        return None;
    }
    let c = bytes[0];
    if c.is_ascii_lowercase() {
        Some(LETTER_KEYS[(c - b'a') as usize])
    } else if c.is_ascii_digit() {
        Some(DIGIT_KEYS[(c - b'0') as usize])
    } else {
        None
    }
}

/// F1-F24 功能键。
fn function_key(t: &str) -> Option<Code> {
    let n: u32 = t.strip_prefix('f')?.parse().ok()?;
    if !(1..=24).contains(&n) {
        return None;
    }
    Some(match n {
        1 => Code::F1,
        2 => Code::F2,
        3 => Code::F3,
        4 => Code::F4,
        5 => Code::F5,
        6 => Code::F6,
        7 => Code::F7,
        8 => Code::F8,
        9 => Code::F9,
        10 => Code::F10,
        11 => Code::F11,
        12 => Code::F12,
        13 => Code::F13,
        14 => Code::F14,
        15 => Code::F15,
        16 => Code::F16,
        17 => Code::F17,
        18 => Code::F18,
        19 => Code::F19,
        20 => Code::F20,
        21 => Code::F21,
        22 => Code::F22,
        23 => Code::F23,
        24 => Code::F24,
        _ => return None,
    })
}

/// 主键 token → Code 的显式映射表。媒体键按 Electron 键名（MediaPreviousTrack 等）
/// 映射 keyboard-types 的 Code::MediaTrackPrevious 等；Volume 系按 spec 键名 AudioVolume*。
fn key_token(token: &str) -> Option<Code> {
    let t = token.to_ascii_lowercase();
    if let Some(code) = function_key(&t) {
        return Some(code);
    }
    if let Some(code) = letter_or_digit_key(&t) {
        return Some(code);
    }
    Some(match t.as_str() {
        // 媒体键（Electron 名 → keyboard-types spec 名）
        "mediaplaypause" => Code::MediaPlayPause,
        "mediaplay" => Code::MediaPlay,
        "mediapause" => Code::MediaPause,
        "mediastop" => Code::MediaStop,
        "mediaselect" => Code::MediaSelect,
        "mediaprevious" | "mediaprevioustrack" | "mediatrackprevious" => Code::MediaTrackPrevious,
        "medianext" | "medianexttrack" | "mediatracknext" => Code::MediaTrackNext,
        "volumeup" | "audiovolumeup" => Code::AudioVolumeUp,
        "volumedown" | "audiovolumedown" => Code::AudioVolumeDown,
        "volumemute" | "audiovolumemute" => Code::AudioVolumeMute,
        // 方向键（Electron 允许裸 Up/Down，Arrow 形态为主）
        "arrowup" | "up" => Code::ArrowUp,
        "arrowdown" | "down" => Code::ArrowDown,
        "arrowleft" | "left" => Code::ArrowLeft,
        "arrowright" | "right" => Code::ArrowRight,
        // 编辑/导航键
        "insert" => Code::Insert,
        "delete" => Code::Delete,
        "home" => Code::Home,
        "end" => Code::End,
        "pageup" => Code::PageUp,
        "pagedown" => Code::PageDown,
        "space" | "spacebar" => Code::Space,
        "enter" | "return" => Code::Enter,
        "tab" => Code::Tab,
        "escape" | "esc" => Code::Escape,
        "backspace" => Code::Backspace,
        "printscreen" => Code::PrintScreen,
        "scrolllock" | "scroll" => Code::ScrollLock,
        "pausebreak" | "pause" => Code::Pause,
        _ => return None,
    })
}

/// 解析 Electron 加速键为插件 Shortcut。无法映射的 token（含空串/缺主键/双主键）
/// 返回 None——注册状态如实 failed，绝不静默丢弃或猜格式。
fn parse_electron_accelerator(accel: &str) -> Option<Shortcut> {
    let mut mods = Modifiers::empty();
    let mut key: Option<Code> = None;
    for token in accel.split('+').map(str::trim).filter(|t| !t.is_empty()) {
        if let Some(m) = modifier_token(token) {
            // 主键之后不得再出现修饰键（Electron 要求修饰键在前）
            if key.is_some() {
                return None;
            }
            mods |= m;
            continue;
        }
        if let Some(k) = key_token(token) {
            // 双主键非法
            if key.is_some() {
                return None;
            }
            key = Some(k);
            continue;
        }
        return None;
    }
    let key = key?;
    Some(Shortcut::new(if mods.is_empty() { None } else { Some(mods) }, key))
}

/// config JSON → Vec<(action, Option<Shortcut>)>：加速键缺失/空串 → None，
/// 无法映射的 token 也 → None（注册侧按失败处理）。
fn actions_from_config(config: &Value) -> Vec<(&'static str, Option<Shortcut>)> {
    SHORTCUT_ACTIONS
        .iter()
        .map(|action| {
            let accel = config
                .get(action)
                .and_then(Value::as_str)
                .unwrap_or_default();
            let shortcut = if accel.is_empty() {
                None
            } else {
                parse_electron_accelerator(accel)
            };
            (*action, shortcut)
        })
        .collect()
}

/// 注册状态：enabled=false → 全 disabled；成功注册集合里有 → registered；否则 failed。
/// 对齐 Electron registrationStatus()。
fn registration_status(config: &Value, registered: &HashMap<String, bool>) -> Value {
    let enabled = config
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let mut obj = Map::new();
    for action in SHORTCUT_ACTIONS {
        let status = if !enabled {
            "disabled"
        } else {
            let accel = config
                .get(action)
                .and_then(Value::as_str)
                .unwrap_or_default();
            if registered.get(accel).copied().unwrap_or(false) {
                "registered"
            } else {
                "failed"
            }
        };
        obj.insert(action.to_string(), Value::String(status.to_string()));
    }
    Value::Object(obj)
}

/// 对齐 Electron sanitizeConfig：
/// - enabled 只有显式 false 才 false（其余含缺失/字符串/数字一律 true）；
/// - 各动作空值/null/缺失回默认；布尔/数字原始值按 JS String() 字符串化；
///   对象/数组属垃圾输入，直接回默认（JS 的 "[object Object]" 必然注册失败，无意义）；
/// - trim 后做旧键名迁移；重复加速键 → Err("快捷键不能重复")。
fn sanitize_config(input: &Value) -> Result<Value, String> {
    let defaults = default_config();
    let enabled = match input.get("enabled") {
        // Electron: input?.enabled !== false —— 只有显式布尔 false 才关闭
        Some(Value::Bool(false)) => false,
        _ => true,
    };
    let mut out = Map::new();
    out.insert("enabled".to_string(), Value::Bool(enabled));
    let mut accelerators: Vec<String> = Vec::new();
    for action in SHORTCUT_ACTIONS {
        let default = defaults
            .get(action)
            .and_then(Value::as_str)
            .unwrap_or_default();
        let raw = match input.get(action) {
            Some(Value::String(s)) if !s.is_empty() => s.clone(),
            // JS String(3) = "3"；数字 0 在 JS 是 falsy（0 || default → default）
            Some(Value::Number(n)) if n.as_f64().map(|f| f != 0.0).unwrap_or(false) => n.to_string(),
            // JS String(true) = "true"；false 是 falsy → 回默认
            Some(Value::Bool(true)) => "true".to_string(),
            _ => default.to_string(),
        };
        let trimmed = raw.trim().to_string();
        let migrated = LEGACY_ACCELERATORS
            .iter()
            .find(|(legacy, _)| *legacy == trimmed)
            .map(|(_, current)| current.to_string())
            .unwrap_or(trimmed);
        if !migrated.is_empty() {
            accelerators.push(migrated.clone());
        }
        out.insert(action.to_string(), Value::String(migrated));
    }
    // Electron: new Set(accelerators).size !== accelerators.length → 快捷键不能重复
    let unique: std::collections::HashSet<&String> = accelerators.iter().collect();
    if unique.len() != accelerators.len() {
        return Err("快捷键不能重复".to_string());
    }
    Ok(Value::Object(out))
}

/// 全局单例：已注册 accelerator 集合 + 当前生效 config + Shortcut→action 反查表。
/// Mutex 保护——handler 回调与命令共享。
struct ShortcutsState {
    /// 当前生效配置（sanitize 后）。Null 表示尚未 init（理论不发生，setup 先行）。
    config: Value,
    /// accelerator → 是否注册成功（registration_status 计算依据，对齐 Electron registeredAccelerators）。
    registered: HashMap<String, bool>,
    /// 注册成功的 Shortcut → action 反查表（插件 handler 用）。
    action_by_shortcut: HashMap<Shortcut, String>,
}

static STATE: LazyLock<Mutex<ShortcutsState>> = LazyLock::new(|| {
    Mutex::new(ShortcutsState {
        config: Value::Null,
        registered: HashMap::new(),
        action_by_shortcut: HashMap::new(),
    })
});

/// 注册序列专用互斥（red team P2-2）：register_config（按旧 config 逐键 unregister + 逐键 register）
/// 在 STATE 锁外执行，并发双 set 交错会让后注册者的逐键卸载撤掉先注册者的键、
/// STATE 反查表与实际注册状态错位。刻意不复用 STATE 锁（注册是慢系统调用，持 STATE
/// 会阻塞 handler 回调读反查表）；锁序恒为 REGISTER_MUTEX → STATE（update_state 内层
/// 才拿 STATE），全仓无「持 STATE 再拿本锁」的反向路径，无死锁。
static REGISTER_MUTEX: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

/// 注册成功且未被他者占位的 Shortcut → action（首注册者占位）。
fn build_action_map(config: &Value, registered: &HashMap<String, bool>) -> HashMap<Shortcut, String> {
    let mut map = HashMap::new();
    for (action, shortcut) in actions_from_config(config) {
        let accel = config
            .get(action)
            .and_then(Value::as_str)
            .unwrap_or_default();
        if accel.is_empty() {
            continue;
        }
        if registered.get(accel).copied().unwrap_or(false) {
            if let Some(s) = shortcut {
                map.entry(s).or_insert_with(|| action.to_string());
            }
        }
    }
    map
}

/// 卸载指定 config 里全部可解析加速键（Boss Key 共存前置修复，P5.1 P0-1）：
/// 本壳不再用 unregister_all——媒体快捷键与 Boss Key 经同一插件注册，
/// unregister_all 会把 Boss Key（Alt+`）一并抹掉（Electron shortcuts-service.js
/// 文件头明确警告过此坑）。卸载不存在的键无害，故不做 is_registered 预检。
fn unregister_config_accelerators(app: &AppHandle, config: &Value) {
    let gs = app.global_shortcut();
    for (_action, shortcut) in actions_from_config(config) {
        if let Some(s) = shortcut {
            let _ = gs.unregister(s);
        }
    }
}

/// 全量注册（对齐 Electron registerAvailable）：先按旧 config 逐键卸载，再逐动作 register。
/// 返回 accelerator → 注册结果；enabled=false 不注册任何键（返回空表 → status 全 disabled）。
fn register_config(app: &AppHandle, config: &Value, previous: &Value) -> HashMap<String, bool> {
    unregister_config_accelerators(app, previous);
    let gs = app.global_shortcut();
    let mut registered: HashMap<String, bool> = HashMap::new();
    let enabled = config
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if !enabled {
        return registered;
    }
    for (action, shortcut) in actions_from_config(config) {
        let accel = config
            .get(action)
            .and_then(Value::as_str)
            .unwrap_or_default();
        if accel.is_empty() {
            continue;
        }
        let ok = match shortcut {
            Some(s) => gs.register(s).is_ok(),
            None => false,
        };
        registered.insert(accel.to_string(), ok);
    }
    registered
}

/// 按 SHORTCUT_ACTIONS 顺序收集注册失败的动作加速键（对齐 Electron failures 消息格式）。
fn collect_failures(config: &Value, registered: &HashMap<String, bool>) -> Vec<String> {
    SHORTCUT_ACTIONS
        .iter()
        .filter_map(|action| {
            let accel = config
                .get(action)
                .and_then(Value::as_str)
                .unwrap_or_default();
            if accel.is_empty() {
                return None;
            }
            if registered.get(accel).copied().unwrap_or(false) {
                None
            } else {
                Some(accel.to_string())
            }
        })
        .collect()
}

/// 更新 STATE（config + registered + action 反查表）。
fn update_state(config: Value, registered: HashMap<String, bool>) {
    let action_by_shortcut = build_action_map(&config, &registered);
    *STATE.lock().unwrap() = ShortcutsState {
        config,
        registered,
        action_by_shortcut,
    };
}

/// 启动时读持久化配置并全量注册（对齐 Electron initGlobalShortcuts：部分失败只告警不阻断）。
/// 在 lib.rs setup 里调用（插件 setup 先于 app setup，global_shortcut State 已就绪）。
pub fn init_global_shortcuts(app: &AppHandle) {
    let config = load_config(app);
    // 注册段进互斥（启动期无并发，进锁只为与 shortcuts_set 共享同一锁序惯例）；
    // previous 传 null config（启动期无旧注册可卸，unregister_config_accelerators 对
    // null config 的 actions_from_config 为空迭代，no-op）
    let _registration = REGISTER_MUTEX.lock().unwrap();
    let registered = register_config(app, &config, &Value::Null);
    let failures = collect_failures(&config, &registered);
    if !failures.is_empty() {
        eprintln!(
            "[shortcuts] initial registration partially failed: {}",
            failures.join("、")
        );
    }
    update_state(config, registered);
}

/// 插件 handler 调用：把 ShortcutEvent 映射回 action 并 emit 推渲染层。
/// 只在 Pressed 动作（对齐 Electron 仅 keydown 触发；不滤 Released 会双发）。
/// togglePlayer 额外 show + set_focus 主窗（对齐 Electron sendAction）。
pub fn handle_shortcut_event(app: &AppHandle, shortcut: &Shortcut, state: ShortcutState) {
    if !matches!(state, ShortcutState::Pressed) {
        return;
    }
    let action = {
        let st = STATE.lock().unwrap();
        st.action_by_shortcut.get(shortcut).cloned()
    };
    let Some(action) = action else {
        return;
    };
    if action == "togglePlayer" {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
    let _ = app.emit(ACTION_EVENT, json!({ "action": action }));
}

/// appData/global-shortcuts.json 路径（对齐 Electron userData/global-shortcuts.json；
/// 不用 config-store——那是凭据信封格式）。
fn shortcuts_file(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("global-shortcuts.json"))
        .map_err(|e| format!("appData 目录不可用: {e}"))
}

/// 读持久化配置：读失败/坏 JSON/sanitize 失败 → 默认配置（对齐 Electron init 的 catch 分支）。
fn load_config(app: &AppHandle) -> Value {
    let path = match shortcuts_file(app) {
        Ok(p) => p,
        Err(_) => return default_config(),
    };
    match std::fs::read_to_string(&path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(config) => sanitize_config(&config).unwrap_or_else(|_| default_config()),
            Err(_) => default_config(),
        },
        Err(_) => default_config(),
    }
}

/// 持久化配置（JSON pretty 2 空格，对齐 Electron JSON.stringify(config, null, 2)）。
fn persist_config(app: &AppHandle, config: &Value) -> Result<(), String> {
    let path = shortcuts_file(app)?;
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    std::fs::write(&path, body).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn shortcuts_get(app: AppHandle) -> Result<Value, String> {
    // 不注册（对齐 Electron get 不触发注册）；config 取 STATE 当前值，未 init 时兜底读文件。
    let (config, registered) = {
        let st = STATE.lock().unwrap();
        if st.config.is_null() {
            (load_config(&app), st.registered.clone())
        } else {
            (st.config.clone(), st.registered.clone())
        }
    };
    Ok(json!({
        "config": config,
        "status": registration_status(&config, &registered),
    }))
}

#[tauri::command(async)]
pub fn shortcuts_set(app: AppHandle, config: Value) -> Result<Value, String> {
    // sanitize 失败（快捷键不能重复）→ Err，对齐 Electron sanitizeConfig 在 try 外抛出
    let next = sanitize_config(&config)?;
    // STATE 只读快照（锁内取、锁外用）——注册段统一在 REGISTER_MUTEX 下串行，
    // 不存在「持 STATE 再拿 REGISTER_MUTEX」的反向锁序（防死锁，见 REGISTER_MUTEX 注释）
    let previous = {
        let st = STATE.lock().unwrap();
        if st.config.is_null() {
            load_config(&app)
        } else {
            st.config.clone()
        }
    };

    // 注册互斥段：注册 → 失败回滚 → 持久化 → STATE 更新整段串行——并发双 set 不再
    // 交错（persist 也在锁内：保证 global-shortcuts.json 与 STATE 的先后一致）。
    let _registration = REGISTER_MUTEX.lock().unwrap();
    // 全量注册：按 STATE 旧 config 逐键卸载（Boss Key 独立注册不受影响），再逐个 register
    let registered_new = register_config(&app, &next, &previous);
    let failures = collect_failures(&next, &registered_new);
    if !failures.is_empty() {
        // 回滚重注册旧配置（尽力而为，回滚失败也以旧配置状态如实返回）：
        // 先卸掉失败新 config 已部分注册成功的键，再重注册旧 config
        unregister_config_accelerators(&app, &next);
        let registered_prev = register_config(&app, &previous, &next);
        let status = registration_status(&previous, &registered_prev);
        update_state(previous.clone(), registered_prev);
        return Ok(json!({
            "ok": false,
            "error": format!("快捷键注册失败：{}", failures.join("、")),
            "config": previous,
            "status": status,
        }));
    }

    let status = registration_status(&next, &registered_new);
    if let Err(err) = persist_config(&app, &next) {
        eprintln!("[shortcuts] persist failed: {err}");
    }
    update_state(next.clone(), registered_new);
    Ok(json!({
        "ok": true,
        "config": next,
        "status": status,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn no_unregister_all_in_source() {
        // P5.1 P0-1 回归锁：本模块不得调用 unregister_all（会误清 Boss Key）。
        // needle 动态拼接防「断言文本自匹配」（include_str 含测试代码自身）。
        let needle = concat!("unregister", "_all(");
        let src = include_str!("shortcuts_cmd.rs");
        assert!(
            !src.contains(needle),
            "shortcuts_cmd must not call unregister_all (Boss Key would be wiped)"
        );
    }

    #[test]
    fn null_config_yields_no_parseable_shortcut() {
        // init_global_shortcuts 的 previous=Value::Null 路径：六动作全 None（空卸载面，no-op 不 panic）
        assert!(actions_from_config(&Value::Null)
            .iter()
            .all(|(_, s)| s.is_none()));
    }

    #[test]
    fn unregister_set_covers_all_config_accelerators() {
        let cfg = default_config();
        let set = actions_from_config(&cfg);
        assert_eq!(set.len(), 6, "六个动作全部可解析（默认配置）");
        // 卸载面必须恰好覆盖注册面（逐键 unregister 的正确性前提）
        let registered_accels: Vec<&str> = cfg
            .as_object()
            .unwrap()
            .keys()
            .filter(|k| k.as_str() != "enabled")
            .map(|s| s.as_str())
            .collect();
        assert_eq!(set.len(), registered_accels.len());
    }

    #[test]
    fn default_config_matches_electron() {
        let cfg = default_config();
        assert_eq!(cfg["enabled"], json!(true));
        assert_eq!(cfg["playPause"], json!("MediaPlayPause"));
        assert_eq!(cfg["previous"], json!("MediaPreviousTrack"));
        assert_eq!(cfg["next"], json!("MediaNextTrack"));
        assert_eq!(cfg["volumeUp"], json!("Alt+ArrowUp"));
        assert_eq!(cfg["volumeDown"], json!("Alt+ArrowDown"));
        assert_eq!(cfg["togglePlayer"], json!("Alt+L"));
    }

    #[test]
    fn default_accelerators_all_parse() {
        let defaults = default_config();
        for action in SHORTCUT_ACTIONS {
            let accel = defaults
                .get(action)
                .and_then(Value::as_str)
                .expect("默认配置动作必须是字符串加速键");
            assert!(
                parse_electron_accelerator(accel).is_some(),
                "默认加速键 {accel} 必须可映射"
            );
        }
    }

    #[test]
    fn six_default_accelerators_map_to_expected_shortcuts() {
        let expect = [
            ("MediaPlayPause", Shortcut::new(None, Code::MediaPlayPause)),
            (
                "MediaPreviousTrack",
                Shortcut::new(None, Code::MediaTrackPrevious),
            ),
            ("MediaNextTrack", Shortcut::new(None, Code::MediaTrackNext)),
            (
                "Alt+ArrowUp",
                Shortcut::new(Some(Modifiers::ALT), Code::ArrowUp),
            ),
            (
                "Alt+ArrowDown",
                Shortcut::new(Some(Modifiers::ALT), Code::ArrowDown),
            ),
            ("Alt+L", Shortcut::new(Some(Modifiers::ALT), Code::KeyL)),
        ];
        for (accel, shortcut) in expect {
            assert_eq!(parse_electron_accelerator(accel), Some(shortcut));
        }
    }

    #[test]
    fn unmappable_tokens_return_none() {
        // 未知主键 / 未知修饰键 / 空串 / 双主键 / 缺主键
        assert_eq!(parse_electron_accelerator("Ctrl+Shift+NoSuchKey"), None);
        assert_eq!(parse_electron_accelerator("Home+L"), None);
        assert_eq!(parse_electron_accelerator(""), None);
        assert_eq!(parse_electron_accelerator("L+L"), None);
        assert_eq!(parse_electron_accelerator("Alt+Control"), None);
    }

    #[test]
    fn duplicate_accelerators_rejected() {
        let mut cfg = default_config();
        cfg["next"] = json!("MediaPlayPause");
        assert_eq!(sanitize_config(&cfg).unwrap_err(), "快捷键不能重复");
    }

    #[test]
    fn sanitize_defaults_and_legacy_migration() {
        let cfg = sanitize_config(&json!({ "enabled": false, "previous": "MediaPrevious" }))
            .expect("合法输入不应失败");
        assert_eq!(cfg["enabled"], json!(false));
        assert_eq!(cfg["previous"], json!("MediaPreviousTrack"));
        // 缺省动作回默认
        assert_eq!(cfg["playPause"], json!("MediaPlayPause"));
        // enabled 非显式 false 一律 true（对齐 input?.enabled !== false）
        let cfg2 = sanitize_config(&json!({ "enabled": "false" })).expect("合法输入");
        assert_eq!(cfg2["enabled"], json!(true));
        // 空串回默认
        let cfg3 = sanitize_config(&json!({ "volumeUp": "" })).expect("合法输入");
        assert_eq!(cfg3["volumeUp"], json!("Alt+ArrowUp"));
    }

    #[test]
    fn registration_status_states() {
        let mut cfg = default_config();
        let mut registered = HashMap::new();
        registered.insert("MediaPlayPause".to_string(), true);
        let status = registration_status(&cfg, &registered);
        assert_eq!(status["playPause"], json!("registered"));
        assert_eq!(status["previous"], json!("failed"));
        assert_eq!(status["togglePlayer"], json!("failed"));
        cfg["enabled"] = json!(false);
        let status_disabled = registration_status(&cfg, &registered);
        assert_eq!(status_disabled["playPause"], json!("disabled"));
        assert_eq!(status_disabled["previous"], json!("disabled"));
    }

    #[test]
    fn command_or_control_maps_platform_modifier() {
        let expected = if cfg!(target_os = "macos") {
            Modifiers::SUPER
        } else {
            Modifiers::CONTROL
        };
        assert_eq!(
            parse_electron_accelerator("CommandOrControl+Shift+L"),
            Some(Shortcut::new(
                Some(expected | Modifiers::SHIFT),
                Code::KeyL
            ))
        );
    }
}
