// DoH 配置面（对齐 Electron doh-service.js 的 get/set IPC）。
// Tauri 的 http_fetch 走 reqwest（无 undici dispatcher 装配点），因此 active 恒为 false——
// 配置本身持久化，供设置页与渲染层开关面读取；实际 DNS 解析行为不变，不假装生效。
use serde_json::{json, Value};
use tauri::Manager;

const DEFAULT_ENDPOINT: &str = "https://doh.pub/dns-query";
const FILE_NAME: &str = "doh.json";

fn config_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join(FILE_NAME))
}

fn parse_config(value: &Value) -> Value {
    let enabled = value.get("enabled").and_then(Value::as_bool).unwrap_or(true);
    let endpoint = value
        .get("endpoint")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| url::Url::parse(s).ok())
        .filter(|u| u.scheme() == "https")
        .map(|u| format!("{}{}", u.origin().ascii_serialization(), u.path()))
        .unwrap_or_else(|| DEFAULT_ENDPOINT.to_string());
    json!({ "enabled": enabled, "endpoint": endpoint })
}

#[tauri::command]
pub fn doh_get(app: tauri::AppHandle) -> Value {
    let mut config = json!({ "enabled": true, "endpoint": DEFAULT_ENDPOINT });
    if let Ok(path) = config_path(&app) {
        if let Ok(raw) = std::fs::read_to_string(path) {
            if let Ok(value) = serde_json::from_str::<Value>(&raw) {
                config = parse_config(&value);
            }
        }
    }
    config["active"] = json!(false);
    config
}

#[tauri::command]
pub fn doh_set(app: tauri::AppHandle, config: Value) -> Value {
    let next = parse_config(&config);
    let path = match config_path(&app) {
        Ok(p) => p,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    if let Some(parent) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return json!({ "ok": false, "error": e.to_string() });
        }
    }
    let raw = serde_json::to_string_pretty(&next).unwrap_or_default();
    if let Err(e) = std::fs::write(path, raw) {
        return json!({ "ok": false, "error": e.to_string() });
    }
    json!({ "ok": true, "config": next, "needsRestart": true })
}
