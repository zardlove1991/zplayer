// 本地 drpy/TVBox 脚本目录服务（对齐 Electron tvbox-server.js）。
// 用户通过系统对话框选择目录 → 扫描 .js/.py → 在回环端口把 /tvbox/<相对路径> 暴露给
// 订阅同步链路。仅回环 + 目录穿越防护 + 扩展名白名单，凭据不出本机。
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use crate::local_http::{accept_loop, bind_window, respond};

const PORT_START: u16 = 28910;
const PORT_END: u16 = 28929;

struct TvboxState {
    dir: String,
    port: u16,
}

impl TvboxState {
    fn new() -> Self {
        Self { dir: String::new(), port: 0 }
    }
}

static STATE: OnceLock<Arc<Mutex<TvboxState>>> = OnceLock::new();
fn state() -> &'static Arc<Mutex<TvboxState>> {
    STATE.get_or_init(|| Arc::new(Mutex::new(TvboxState::new())))
}

fn server_info() -> Value {
    match state().lock() {
        Ok(g) if g.port != 0 => json!({
            "running": true,
            "dir": g.dir,
            "port": g.port,
            "baseUrl": format!("http://127.0.0.1:{}", g.port),
        }),
        _ => json!({ "running": false, "dir": "", "port": 0, "baseUrl": "" }),
    }
}

fn safe_resolve(root: &Path, request_path: &str) -> Option<PathBuf> {
    let rel = request_path.strip_prefix("/tvbox/")?;
    let rel = percent_decode(rel);
    if rel.is_empty() || rel.contains('\0') {
        return None;
    }
    let target = root.join(&rel);
    let canonical = fs::canonicalize(&target).ok()?;
    let root_canonical = fs::canonicalize(root).ok()?;
    if !canonical.starts_with(&root_canonical) {
        return None;
    }
    Some(canonical)
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(a), Some(b)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push(a * 16 + b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "js" => "application/javascript; charset=utf-8",
        "py" => "text/plain; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn start_server(dir: &str) -> Result<Value, String> {
    let root = PathBuf::from(dir);
    if !root.is_dir() {
        return Err("目录不存在或不可读".into());
    }
    let root = fs::canonicalize(&root).map_err(|e| e.to_string())?;
    let (listener, port) = bind_window(PORT_START, PORT_END, "127.0.0.1")?;
    let root_for_handler = root.clone();
    std::thread::spawn(move || {
        accept_loop(listener, move |req, stream| {
            let head = req.method.eq_ignore_ascii_case("HEAD");
            let extra = [
                ("Access-Control-Allow-Origin", "*"),
                ("Cache-Control", "no-store"),
            ];
            if !req.path.starts_with("/tvbox/") {
                respond(stream, 404, "Not Found", "text/plain", &extra, b"Not Found", head);
                return;
            }
            let Some(target) = safe_resolve(&root_for_handler, &req.path) else {
                respond(stream, 403, "Forbidden", "text/plain", &extra, b"Forbidden", head);
                return;
            };
            let ext = target
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !matches!(ext.as_str(), "js" | "py" | "json") || !target.is_file() {
                respond(stream, 404, "Not Found", "text/plain", &extra, b"Not Found", head);
                return;
            }
            match fs::read(&target) {
                Ok(bytes) => respond(stream, 200, "OK", mime_for(&target), &extra, &bytes, head),
                Err(_) => respond(stream, 500, "Internal Error", "text/plain", &extra, b"Internal Error", head),
            }
        });
    });
    let mut guard = state().lock().map_err(|e| e.to_string())?;
    guard.dir = root.to_string_lossy().into_owned();
    guard.port = port;
    // 实际 listener 由 accept_loop 线程持有，状态仅记录端口与目录。
    Ok(server_info_from(&guard))
}

fn server_info_from(guard: &TvboxState) -> Value {
    if guard.port == 0 {
        json!({ "running": false, "dir": "", "port": 0, "baseUrl": "" })
    } else {
        json!({
            "running": true,
            "dir": guard.dir,
            "port": guard.port,
            "baseUrl": format!("http://127.0.0.1:{}", guard.port),
        })
    }
}

#[tauri::command]
pub fn tvbox_select_directory() -> Value {
    match rfd::FileDialog::new().pick_folder() {
        Some(path) => json!({ "canceled": false, "path": path.to_string_lossy() }),
        None => json!({ "canceled": true, "path": "" }),
    }
}

#[tauri::command]
pub fn tvbox_scan_scripts(dir: String) -> Value {
    let root = PathBuf::from(&dir);
    if dir.is_empty() || !root.is_dir() {
        return json!({ "ok": false, "scripts": [], "error": "no dir" });
    }
    let mut scripts = Vec::new();
    walk(&root, Path::new(""), 0, 3, &mut scripts);
    json!({ "ok": true, "scripts": scripts, "dir": dir })
}

fn walk(root: &Path, relative: &Path, depth: usize, max_depth: usize, out: &mut Vec<Value>) {
    if depth > max_depth {
        return;
    }
    let dir = root.join(relative);
    let Ok(entries) = fs::read_dir(&dir) else { return };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let path = entry.path();
        let rel = relative.join(&name);
        if path.is_dir() {
            walk(root, &rel, depth + 1, max_depth, out);
        } else if path.is_file() {
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            if ext == "js" || ext == "py" {
                let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or(name);
                out.push(json!({
                    "name": stem,
                    "relativePath": rel.to_string_lossy().replace('\\', "/"),
                    "ext": format!(".{ext}"),
                }));
            }
        }
    }
}

#[tauri::command]
pub fn tvbox_start_server(dir: String) -> Value {
    match start_server(&dir) {
        Ok(info) => json!({ "ok": true, "info": info }),
        Err(e) => json!({ "ok": false, "error": e, "info": server_info() }),
    }
}

#[tauri::command]
pub fn tvbox_stop_server() -> Value {
    if let Ok(mut guard) = state().lock() {
        guard.dir.clear();
        guard.port = 0;
    }
    json!({ "ok": true, "info": server_info() })
}

#[tauri::command]
pub fn tvbox_server_status() -> Value {
    json!({ "ok": true, "info": server_info() })
}

// drpy 网关需要本地 JS 引擎执行脚本，Rust 侧尚未实现——诚实返回不可用，
// 让 .js 订阅按「未就绪」跳过而非假装成功。
#[tauri::command]
pub fn drpy_ensure() -> Value {
    json!({ "ok": false, "error": "Tauri 版 drpy 网关尚未开放" })
}

#[tauri::command]
pub fn drpy_status() -> Value {
    json!({ "running": false })
}
