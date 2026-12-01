// 浏览器扩展源同步桥（对齐 Electron extension-bridge-service.js 的只读 HTTP 面）。
// 只绑 127.0.0.1：/health、/api/sites、/api/continue-watch 是缓存读取；
// /api/play 与 /api/collection 把插件请求 emit 给渲染层（深链播放 / store 合并）。
// DNS rebinding 防线：Host 非回环直接拒；PNA 同意头让 Chrome 扩展能访问 localhost。
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use url::Url;

use crate::local_http::{accept_loop, bind_window, respond, respond_json, Request};

const PORT_START: u16 = 29070;
const PORT_END: u16 = 29089;
const SERVICE_ID: &str = "zplayer-ext-bridge";

struct BridgeState {
    port: u16,
    sites: Value,
    continue_watch: Value,
}

impl BridgeState {
    fn new() -> Self {
        Self { port: 0, sites: json!([]), continue_watch: json!([]) }
    }
}

static STATE: OnceLock<Arc<Mutex<BridgeState>>> = OnceLock::new();
fn state() -> &'static Arc<Mutex<BridgeState>> {
    STATE.get_or_init(|| Arc::new(Mutex::new(BridgeState::new())))
}

fn cors_headers(req: &Request) -> Vec<(String, String)> {
    let mut out = vec![
        ("Access-Control-Allow-Private-Network".to_string(), "true".to_string()),
        ("Access-Control-Allow-Local-Network-Access".to_string(), "true".to_string()),
    ];
    if let Some(origin) = req.header("origin") {
        if origin.starts_with("chrome-extension://") {
            out.push(("Access-Control-Allow-Origin".to_string(), origin.to_string()));
        }
    }
    out
}

fn cors_refs<'a>(headers: &'a [(String, String)]) -> Vec<(&'a str, &'a str)> {
    headers.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect()
}

fn is_local_host(host: &str) -> bool {
    let name = host.split(':').next().unwrap_or("").trim().to_ascii_lowercase();
    name == "127.0.0.1" || name == "localhost" || name == "[::1]" || name == "::1"
}

fn ensure_server(app: &AppHandle) -> Result<u16, String> {
    let shared = state();
    let mut guard = shared.lock().map_err(|e| e.to_string())?;
    if guard.port != 0 {
        return Ok(guard.port);
    }
    let (listener, port) = bind_window(PORT_START, PORT_END, "127.0.0.1")?;
    guard.port = port;
    let app = app.clone();
    std::thread::spawn(move || {
        accept_loop(listener, move |req, stream| {
            let head = req.method.eq_ignore_ascii_case("HEAD");
            let cors = cors_headers(&req);
            let cors = cors_refs(&cors);

            if !is_local_host(req.header("host").unwrap_or("")) {
                respond_json(stream, 403, &json!({ "ok": false, "error": "forbidden host" }), head, &[]);
                return;
            }
            if req.method == "OPTIONS" {
                let mut extra = cors.to_vec();
                extra.push(("Access-Control-Allow-Methods", "GET, POST, OPTIONS"));
                extra.push(("Access-Control-Max-Age", "600"));
                respond(stream, 204, "No Content", "application/json; charset=utf-8", &extra, b"", head);
                return;
            }

            let path = req.path.as_str();
            if path == "/health" && req.method == "GET" {
                let sites = state().lock().ok().map(|g| g.sites.as_array().map(|a| a.len()).unwrap_or(0)).unwrap_or(0);
                respond_json(stream, 200, &json!({ "ok": true, "service": SERVICE_ID, "sites": sites }), head, &cors);
                return;
            }
            if path == "/api/sites" && req.method == "GET" {
                let sites = state().lock().ok().map(|g| g.sites.clone()).unwrap_or_else(|| json!([]));
                respond_json(stream, 200, &json!({ "ok": true, "sites": sites }), head, &cors);
                return;
            }
            if path == "/api/continue-watch" && req.method == "GET" {
                let items = state().lock().ok().map(|g| g.continue_watch.clone()).unwrap_or_else(|| json!([]));
                respond_json(stream, 200, &json!({ "ok": true, "items": items }), head, &cors);
                return;
            }
            if path == "/api/play" && req.method == "POST" {
                let body: Value = serde_json::from_str(&req.body).unwrap_or(json!({}));
                let url = body.get("url").and_then(Value::as_str).unwrap_or("");
                let valid = Url::parse(url)
                    .map(|u| matches!(u.scheme(), "http" | "https"))
                    .unwrap_or(false);
                if !valid {
                    respond_json(stream, 400, &json!({ "ok": false, "error": "无效播放地址" }), head, &cors);
                    return;
                }
                let _ = app.emit("deep-link:play", json!({
                    "url": url,
                    "name": body.get("name").and_then(Value::as_str).unwrap_or(""),
                }));
                respond_json(stream, 200, &json!({ "ok": true }), head, &cors);
                return;
            }
            if path == "/api/collection" && req.method == "POST" {
                let body: Value = serde_json::from_str(&req.body).unwrap_or(json!({}));
                let _ = app.emit("zplayer:ext-collection:merge", body);
                respond_json(stream, 200, &json!({ "ok": true }), head, &cors);
                return;
            }
            respond_json(stream, 404, &json!({ "ok": false, "error": "not found" }), head, &cors);
        });
    });
    Ok(port)
}

#[tauri::command]
pub fn ext_bridge_sites_set(app: AppHandle, sites: Value) -> Value {
    if let Err(e) = ensure_server(&app) {
        return json!({ "ok": false, "error": e });
    }
    if let Ok(mut guard) = state().lock() {
        guard.sites = sites;
    }
    json!({ "ok": true })
}

#[tauri::command]
pub fn ext_bridge_continue_watch_set(app: AppHandle, items: Value) -> Value {
    if let Err(e) = ensure_server(&app) {
        return json!({ "ok": false, "error": e });
    }
    if let Ok(mut guard) = state().lock() {
        guard.continue_watch = items;
    }
    json!({ "ok": true })
}

#[tauri::command]
pub fn ext_bridge_status(app: AppHandle) -> Value {
    let port = match ensure_server(&app) {
        Ok(p) => p,
        Err(_) => return json!({ "running": false, "url": "", "sites": 0 }),
    };
    let sites = state().lock().ok().map(|g| g.sites.as_array().map(|a| a.len()).unwrap_or(0)).unwrap_or(0);
    json!({ "running": true, "url": format!("http://127.0.0.1:{port}"), "sites": sites })
}
