// 本地媒体 / WebDAV 媒体流服务（对齐 Electron local-media-service.js + webdav-media-service.js）。
//
// 渲染层 <video> 不能直接播 file://，也不能带 WebDAV Authorization 头——两个本机服务
// 监听 127.0.0.1，token 每次拉起随机（内存态，退出即失效），仅服务用户显式选择的路径 /
// 显式注册的账号。支持 Range（206），视频拖动才不会从头缓冲。
use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex, OnceLock};

use crate::http_cmd::{validate_http_url, HTTP_CLIENT};

const LOCAL_PORT_START: u16 = 29010;
const LOCAL_PORT_END: u16 = 29029;
const DAV_PORT_START: u16 = 29030;
const DAV_PORT_END: u16 = 29049;
const VIDEO_EXTENSIONS: [&str; 9] = ["mp4", "m4v", "webm", "mkv", "mov", "avi", "flv", "ts", "wmv"];
const CHUNK: usize = 64 * 1024;
const TOKEN_LEN: usize = 32;

struct LocalState {
    token: String,
    port: u16,
    listener: Option<Arc<TcpListener>>,
    allowed: HashSet<String>,
}

impl LocalState {
    fn new() -> Self {
        Self { token: String::new(), port: 0, listener: None, allowed: HashSet::new() }
    }
}

#[derive(Clone)]
struct DavAccount {
    base_url: String,
    auth: String,
}

struct DavState {
    token: String,
    port: u16,
    listener: Option<Arc<TcpListener>>,
    accounts: HashMap<String, DavAccount>,
}

impl DavState {
    fn new() -> Self {
        Self { token: String::new(), port: 0, listener: None, accounts: HashMap::new() }
    }
}

static LOCAL: OnceLock<Arc<Mutex<LocalState>>> = OnceLock::new();
static DAV: OnceLock<Arc<Mutex<DavState>>> = OnceLock::new();

fn local_state() -> &'static Arc<Mutex<LocalState>> {
    LOCAL.get_or_init(|| Arc::new(Mutex::new(LocalState::new())))
}
fn dav_state() -> &'static Arc<Mutex<DavState>> {
    DAV.get_or_init(|| Arc::new(Mutex::new(DavState::new())))
}

fn bind_window(start: u16, end: u16) -> Result<TcpListener, String> {
    for port in start..=end {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", port)) {
            return Ok(listener);
        }
    }
    Err(format!("端口窗口 {start}-{end} 均被占用"))
}

fn q(url: &url::Url, key: &str) -> String {
    url.query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default()
}

fn is_video(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| VIDEO_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn mime_for(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "flv" => "video/x-flv",
        "ts" => "video/mp2t",
        "wmv" => "video/x-ms-wmv",
        _ => "application/octet-stream",
    }
}

// ── 极简 HTTP 服务（本机，GET/HEAD，token 门控）──

struct Request {
    method: String,
    target: String,
    headers: HashMap<String, String>,
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            if buf.is_empty() {
                return None;
            }
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > 16384 {
            break;
        }
    }
    let text = String::from_utf8_lossy(&buf);
    let head = text.split("\r\n\r\n").next().unwrap_or("");
    let mut lines = head.split("\r\n");
    let mut parts = lines.next()?.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    Some(Request { method, target, headers })
}

fn respond(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    headers: &[(&str, &str)],
    body: &[u8],
    head: bool,
) {
    let mut out = format!("HTTP/1.1 {status} {reason}\r\n");
    for (k, v) in headers {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str(&format!("Content-Length: {}\r\nConnection: close\r\n\r\n", body.len()));
    let _ = stream.write_all(out.as_bytes());
    if !head {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn json_response(stream: &mut TcpStream, status: u16, value: &Value, head: bool) {
    let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    respond(
        stream,
        status,
        if status == 200 { "OK" } else { "Error" },
        &[("Content-Type", "application/json; charset=utf-8")],
        &body,
        head,
    );
}

/// Range → (status, start, end)。支持 bytes=start-end / start- / -suffix。
fn parse_range(range: Option<&str>, total: u64) -> Result<(u16, u64, u64), ()> {
    let Some(range) = range else { return Ok((200, 0, total.saturating_sub(1))) };
    let Some(spec) = range.trim().strip_prefix("bytes=") else { return Ok((200, 0, total.saturating_sub(1))) };
    let (start, end) = if let Some((a, b)) = spec.split_once('-') {
        if a.is_empty() {
            let suffix = b.parse::<u64>().map_err(|_| ())?;
            if suffix == 0 || total == 0 {
                return Err(());
            }
            (total.saturating_sub(suffix), total - 1)
        } else {
            let s = a.parse::<u64>().map_err(|_| ())?;
            let e = if b.is_empty() {
                total.saturating_sub(1)
            } else {
                b.parse::<u64>().map_err(|_| ())?.min(total.saturating_sub(1))
            };
            (s, e)
        }
    } else {
        return Ok((200, 0, total.saturating_sub(1)));
    };
    if total == 0 || start > end || start >= total {
        return Err(());
    }
    Ok((206, start, end))
}

fn serve_local(
    stream: &mut TcpStream,
    token: &str,
    path_param: &str,
    range: Option<&str>,
    head: bool,
) {
    if path_param.is_empty() {
        json_response(stream, 400, &json!({ "error": "missing path" }), head);
        return;
    }
    let canon = match fs::canonicalize(path_param) {
        Ok(p) => p,
        Err(_) => {
            json_response(stream, 404, &json!({ "error": "bad path" }), head);
            return;
        }
    };
    let allowed = local_state().lock().ok().map(|g| g.allowed.contains(&canon.to_string_lossy().into_owned())).unwrap_or(false);
    if !allowed {
        json_response(stream, 404, &json!({ "error": "not allowed" }), head);
        return;
    }
    let meta = match fs::metadata(&canon) {
        Ok(m) if m.is_file() => m,
        _ => {
            json_response(stream, 404, &json!({ "error": "not a file" }), head);
            return;
        }
    };
    let total = meta.len();
    let (status, start, end) = match parse_range(range, total) {
        Ok(v) => v,
        Err(_) => {
            respond(
                stream,
                416,
                "Range Not Satisfiable",
                &[("Content-Range", &format!("bytes */{total}"))],
                b"",
                head,
            );
            return;
        }
    };
    let content_type = mime_for(&canon);
    let content_range = if status == 206 {
        format!("bytes {start}-{end}/{total}")
    } else {
        String::new()
    };
    let mut headers = vec![
        ("Content-Type", content_type.to_string()),
        ("Accept-Ranges", "bytes".to_string()),
    ];
    if status == 206 {
        headers.push(("Content-Range", content_range));
    }
    let header_refs: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (*k, v.as_str())).collect();
    // Content-Length 单独写进 respond 的参数里（借用 header_refs 生命周期外）
    let length = (end - start + 1).to_string();
    let mut all: Vec<(&str, &str)> = header_refs;
    all.push(("Content-Length", &length));
    let reason = if status == 206 { "Partial Content" } else { "OK" };
    let mut out = format!("HTTP/1.1 {status} {reason}\r\n");
    for (k, v) in &all {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str("Connection: close\r\n\r\n");
    if stream.write_all(out.as_bytes()).is_err() || head {
        let _ = stream.flush();
        return;
    }
    let mut file = match File::open(&canon) {
        Ok(f) => f,
        Err(_) => return,
    };
    if file.seek(SeekFrom::Start(start)).is_err() {
        return;
    }
    let mut remaining = end - start + 1;
    let mut buf = [0u8; CHUNK];
    while remaining > 0 {
        let want = remaining.min(CHUNK as u64) as usize;
        let n = match file.read(&mut buf[..want]) {
            Ok(n) => n,
            Err(_) => break,
        };
        if n == 0 {
            break;
        }
        if stream.write_all(&buf[..n]).is_err() {
            break;
        }
        remaining -= n as u64;
    }
    let _ = stream.flush();
    let _ = token;
}

/// 缓存策略：图片给 1h 新鲜期 + 必须重验证（配 ETag，重验证只回 304 不带体）；
/// 媒体流一律不缓存 —— Range 分片复用容易出问题，且视频体积大没必要落盘。
fn dav_cache_control(content_type: &str) -> &'static str {
    if content_type.trim_start().to_ascii_lowercase().starts_with("image/") {
        "private, max-age=3600, must-revalidate"
    } else {
        "private, no-store"
    }
}

fn serve_dav(
    stream: &mut TcpStream,
    token: &str,
    acc_id: &str,
    rel_path: &str,
    range: Option<&str>,
    if_none_match: Option<&str>,
    if_modified_since: Option<&str>,
    head: bool,
) {
    if rel_path.is_empty()
        || !rel_path.starts_with('/')
        || rel_path.split('/').any(|segment| segment == "..")
    {
        json_response(stream, 404, &json!({ "error": "bad path" }), head);
        return;
    }
    let account = dav_state()
        .lock()
        .ok()
        .and_then(|g| g.accounts.get(acc_id).cloned());
    let Some(account) = account else {
        json_response(stream, 404, &json!({ "error": "bad account" }), head);
        return;
    };
    let upstream_url = format!("{}{}", account.base_url, rel_path);
    if !upstream_url.starts_with(&account.base_url) {
        json_response(stream, 404, &json!({ "error": "path outside account base" }), head);
        return;
    }
    let response = tauri::async_runtime::block_on(async {
        let mut builder = HTTP_CLIENT
            .get(&upstream_url)
            .header("Authorization", format!("Basic {}", account.auth))
            .timeout(std::time::Duration::from_secs(60));
        if let Some(range) = range {
            builder = builder.header("Range", range);
        } else {
            // 条件请求透传：让上游判定 304，命中时整份字节都不用回
            if let Some(v) = if_none_match {
                builder = builder.header("If-None-Match", v);
            }
            if let Some(v) = if_modified_since {
                builder = builder.header("If-Modified-Since", v);
            }
        }
        builder.send().await
    });
    let response = match response {
        Ok(r) => r,
        Err(e) => {
            json_response(stream, 502, &json!({ "error": format!("上游请求失败: {e}") }), head);
            return;
        }
    };
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let content_range = response
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let content_length = response
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let last_modified = response
        .headers()
        .get(reqwest::header::LAST_MODIFIED)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let mut headers: Vec<(&str, String)> = vec![
        ("Content-Type", content_type.clone()),
        ("Accept-Ranges", "bytes".into()),
        // 抽帧要在 canvas 读像素；仅 127.0.0.1 + token + 路径前缀校验，风险受控
        ("Access-Control-Allow-Origin", "*".into()),
        ("Cache-Control", dav_cache_control(&content_type).into()),
    ];
    // 校验器原样回传：浏览器据此发 If-None-Match，重验证只回 304
    if let Some(v) = etag {
        headers.push(("ETag", v));
    }
    if let Some(v) = last_modified {
        headers.push(("Last-Modified", v));
    }
    if status == 304 {
        // 上游判定未变更：只回 304 头，不带体
        let header_refs: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let mut out = format!("HTTP/1.1 304 Not Modified\r\n");
        for (k, v) in &header_refs {
            out.push_str(&format!("{k}: {v}\r\n"));
        }
        out.push_str("Content-Length: 0\r\nConnection: close\r\n\r\n");
        let _ = stream.write_all(out.as_bytes());
        let _ = stream.flush();
        let _ = token;
        return;
    }
    if let Some(v) = content_range {
        headers.push(("Content-Range", v));
    }
    if let Some(v) = content_length {
        headers.push(("Content-Length", v));
    }
    let header_refs: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let reason = if status == 206 { "Partial Content" } else { "OK" };
    let mut out = format!("HTTP/1.1 {status} {reason}\r\n");
    for (k, v) in &header_refs {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str("Connection: close\r\n\r\n");
    if stream.write_all(out.as_bytes()).is_err() || head {
        let _ = stream.flush();
        return;
    }
    let bytes = tauri::async_runtime::block_on(response.bytes());
    match bytes {
        Ok(b) => {
            let _ = stream.write_all(&b);
        }
        Err(_) => return,
    }
    let _ = stream.flush();
    let _ = token;
}

fn handle_connection(mut stream: TcpStream, local: bool) {
    let Some(req) = read_request(&mut stream) else { return };
    let url = match url::Url::parse(&format!("http://127.0.0.1{}", req.target)) {
        Ok(u) => u,
        Err(_) => {
            json_response(&mut stream, 400, &json!({ "error": "bad request" }), false);
            return;
        }
    };
    let head = req.method.eq_ignore_ascii_case("HEAD");
    if req.method != "GET" && !head {
        json_response(&mut stream, 405, &json!({ "error": "method not allowed" }), head);
        return;
    }
    let expected = if local {
        local_state().lock().ok().map(|g| g.token.clone()).unwrap_or_default()
    } else {
        dav_state().lock().ok().map(|g| g.token.clone()).unwrap_or_default()
    };
    if expected.is_empty() || q(&url, "token") != expected {
        json_response(&mut stream, 403, &json!({ "error": "invalid token" }), head);
        return;
    }
    let range = req.headers.get("range").map(String::as_str);
    if local && url.path() == "/media" {
        serve_local(&mut stream, &expected, &q(&url, "path"), range, head);
    } else if !local && url.path() == "/dav" {
        serve_dav(
            &mut stream,
            &expected,
            &q(&url, "acc"),
            &q(&url, "path"),
            range,
            req.headers.get("if-none-match").map(String::as_str),
            req.headers.get("if-modified-since").map(String::as_str),
            head,
        );
    } else {
        json_response(&mut stream, 404, &json!({ "error": "Not Found" }), head);
    }
}

fn accept_loop(listener: Arc<TcpListener>, local: bool) {
    for stream in listener.incoming() {
        if let Ok(stream) = stream {
            let _ = std::thread::spawn(move || handle_connection(stream, local));
        } else {
            break;
        }
    }
}

fn ensure_local_server() -> Result<(String, u16), String> {
    let shared = local_state();
    let mut guard = shared.lock().map_err(|e| e.to_string())?;
    if guard.port == 0 {
        let listener = Arc::new(bind_window(LOCAL_PORT_START, LOCAL_PORT_END)?);
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        guard.port = port;
        guard.token = crate::share_cmd::random_hex(TOKEN_LEN / 2);
        guard.listener = Some(listener.clone());
        let _ = std::thread::spawn(move || accept_loop(listener, true));
    }
    Ok((guard.token.clone(), guard.port))
}

fn ensure_dav_server() -> Result<(String, u16), String> {
    let shared = dav_state();
    let mut guard = shared.lock().map_err(|e| e.to_string())?;
    if guard.port == 0 {
        let listener = Arc::new(bind_window(DAV_PORT_START, DAV_PORT_END)?);
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        guard.port = port;
        guard.token = crate::share_cmd::random_hex(TOKEN_LEN / 2);
        guard.listener = Some(listener.clone());
        let _ = std::thread::spawn(move || accept_loop(listener, false));
    }
    Ok((guard.token.clone(), guard.port))
}

// ── 命令面（对齐 Electron IPC 契约）──

#[tauri::command]
pub async fn local_pick(folder: Option<bool>) -> Value {
    let dialog_result = tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let picked_folder = folder.unwrap_or(false);
        let picked = if picked_folder {
            rfd::FileDialog::new().pick_folder().map(|p| vec![p])
        } else {
            rfd::FileDialog::new()
                .add_filter("视频", &VIDEO_EXTENSIONS)
                .pick_file()
                .map(|p| vec![p])
        };
        let Some(paths) = picked else { return Ok(json!({ "ok": true, "canceled": true })) };
        let mut files = Vec::new();
        let mut folder_path = String::new();
        if picked_folder {
            let dir = &paths[0];
            folder_path = dir.to_string_lossy().into_owned();
            let entries = fs::read_dir(dir).map_err(|e| format!("读取失败: {e}"))?;
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && is_video(&path) {
                    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                    files.push(json!({
                        "name": path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
                        "path": fs::canonicalize(&path).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| path.to_string_lossy().into_owned()),
                        "size": size,
                    }));
                }
            }
            files.sort_by(|a, b| {
                a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or(""))
            });
        } else {
            let path = &paths[0];
            let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
            files.push(json!({
                "name": path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
                "path": fs::canonicalize(path).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| path.to_string_lossy().into_owned()),
                "size": size,
            }));
        }
        if files.is_empty() {
            return Ok(json!({ "ok": false, "error": "该文件夹内没有视频文件" }));
        }
        Ok(json!({ "ok": true, "canceled": false, "files": files, "folder": folder_path }))
    })
    .await;

    let mut value = match dialog_result {
        Ok(Ok(v)) => v,
        Ok(Err(e)) => return json!({ "ok": false, "error": e }),
        Err(e) => return json!({ "ok": false, "error": format!("选择失败: {e}") }),
    };
    if value.get("canceled").and_then(Value::as_bool) == Some(true) {
        return value;
    }
    let (token, port) = match ensure_local_server() {
        Ok(v) => v,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    if let Some(files) = value.get_mut("files").and_then(Value::as_array_mut) {
        let mut guard = match local_state().lock() {
            Ok(g) => g,
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        };
        for file in files {
            if let Some(path) = file.get("path").and_then(Value::as_str) {
                guard.allowed.insert(path.to_string());
            }
        }
    }
    value["port"] = json!(port);
    value["token"] = json!(token);
    value
}

#[tauri::command]
pub async fn webdav_media_register(input: Value) -> Value {
    let base_url = input
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim_end_matches('/')
        .to_string();
    if let Err(e) = validate_http_url(&base_url) {
        return json!({ "ok": false, "error": e });
    }
    let username = input.get("username").and_then(Value::as_str).unwrap_or("").to_string();
    let password = input.get("password").and_then(Value::as_str).unwrap_or("").to_string();
    // accId 稳定派生：同一账号（baseUrl + username）重注册复用同一 id
    let acc_id = {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        format!("{base_url}|{username}").hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    };
    let auth = base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"));
    let (token, port) = match ensure_dav_server() {
        Ok(v) => v,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    if let Ok(mut guard) = dav_state().lock() {
        guard.accounts.insert(acc_id.clone(), DavAccount { base_url, auth });
    }
    json!({ "ok": true, "accId": acc_id, "port": port, "token": token })
}

#[tauri::command(rename_all = "camelCase")]
pub fn webdav_media_remove(acc_id: String) -> bool {
    dav_state()
        .lock()
        .ok()
        .map(|mut g| g.accounts.remove(&acc_id).is_some())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::{dav_cache_control, parse_range};

    #[test]
    fn cache_control_only_caches_images() {
        assert_eq!(dav_cache_control("image/jpeg"), "private, max-age=3600, must-revalidate");
        assert_eq!(dav_cache_control("IMAGE/PNG"), "private, max-age=3600, must-revalidate");
        assert_eq!(dav_cache_control("video/mp4"), "private, no-store");
        assert_eq!(dav_cache_control("application/octet-stream"), "private, no-store");
    }

    #[test]
    fn range_parses_start_end_suffix_and_open_ended() {
        assert_eq!(parse_range(Some("bytes=0-99"), 1000), Ok((206, 0, 99)));
        assert_eq!(parse_range(Some("bytes=100-"), 1000), Ok((206, 100, 999)));
        assert_eq!(parse_range(Some("bytes=-50"), 1000), Ok((206, 950, 999)));
        assert_eq!(parse_range(None, 1000), Ok((200, 0, 999)));
    }

    #[test]
    fn range_rejects_out_of_bounds() {
        assert!(parse_range(Some("bytes=1000-"), 1000).is_err());
        assert!(parse_range(Some("bytes=50-20"), 1000).is_err());
    }
}
