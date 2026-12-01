// 局域网海报分享（Tauri 侧，对齐 Electron share-server.js 的核心契约）。
//
// 服务按需拉起：prepare → 在 29050-29069 窗口绑定 0.0.0.0 → 返回
// http://<局域网IP>:<端口>/watch/<id>?token=<32hex> 作为海报二维码 payload。
// 手机扫码进自包含选集页，点播经 /api/resolve 请求渲染层解析（Rust emit
// zplayer:share:resolve-request → JS resolver → invoke share_resolve_reply 回投），
// 媒体流经 /stream 代取并把 m3u8 的 URI 改写成同源相对代理路径。
//
// 安全边界（与 Electron 版一致）：
//   - 全部路由 token 门控（每次服务启动随机 32hex），无 ACAO 头，同源页面才能读；
//   - /stream 上游仅 http(s)，字面量 + DNS 解析结果双重门禁，拒绝本机/环回/私有/保留段；
//   - 条目只存内存 LRU ≤8，解析挂起 ≤16、超时 12s，绝不因手机端并发挂死请求。
use base64::Engine as _;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE, RANGE, REFERER, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use url::form_urlencoded;

use crate::http_cmd::HTTP_CLIENT;
use crate::share_page;

const PORT_START: u16 = 29050;
const PORT_END: u16 = 29069;
const MAX_SHARES: usize = 8;
const MAX_EPISODES: usize = 2000;
const MAX_PENDING: usize = 16;
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(12);
const STREAM_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_STREAM_BYTES: usize = 64 * 1024 * 1024;
const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HLS_JS: &[u8] = include_bytes!("../../../../node_modules/hls.js/dist/hls.min.js");

#[derive(Clone, Serialize, Deserialize)]
struct ShareItem {
    name: String,
    #[serde(default)]
    url: Option<String>,
}

#[derive(Clone, Serialize)]
struct Share {
    id: String,
    kind: String,
    title: String,
    #[serde(rename = "sourceName")]
    source_name: String,
    #[serde(rename = "coverUrl")]
    cover_url: String,
    #[serde(rename = "currentIndex")]
    current_index: usize,
    #[serde(rename = "totalItems")]
    total_items: usize,
    items: Vec<ShareItem>,
    content_key: String,
}

struct Inner {
    token: String,
    port: u16,
    lan_host: String,
    shares: VecDeque<Share>,
    pending: HashMap<String, mpsc::Sender<Value>>,
    listener: Option<Arc<TcpListener>>,
}

impl Inner {
    fn new() -> Self {
        Self {
            token: String::new(),
            port: 0,
            lan_host: String::new(),
            shares: VecDeque::new(),
            pending: HashMap::new(),
            listener: None,
        }
    }
}

static STATE: OnceLock<Arc<Mutex<Inner>>> = OnceLock::new();
fn state() -> &'static Arc<Mutex<Inner>> {
    STATE.get_or_init(|| Arc::new(Mutex::new(Inner::new())))
}

/// token/shareId 随机源：RandomState 每次构造都从 OS 取新种子（SipHash 密钥随机），
/// 不引入新的随机数依赖（本项目 Windows 工具链对额外 getrandom 特性的 DLL 导入敏感）。
pub(crate) fn random_hex(bytes: usize) -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hash, Hasher};
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let mut out = String::new();
    while out.len() < bytes * 2 {
        let mut hasher = RandomState::new().build_hasher();
        COUNTER.fetch_add(1, Ordering::Relaxed).hash(&mut hasher);
        out.push_str(&format!("{:016x}", hasher.finish()));
    }
    out.truncate(bytes * 2);
    out
}

fn capped(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn detect_lan() -> String {
    // UDP connect 不实际发包，只让 OS 选默认路由出口（家用 LAN 通常即手机同网段）。
    for target in ["8.8.8.8:80", "1.1.1.1:80", "10.255.255.255:80", "192.168.1.1:80"] {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(target).is_ok() {
                if let Ok(addr) = socket.local_addr() {
                    let ip = addr.ip();
                    if ip.is_ipv4() && !ip.is_loopback() && !ip.is_unspecified() {
                        return ip.to_string();
                    }
                }
            }
        }
    }
    "127.0.0.1".into()
}

// ── HostGate（对齐 share-server.js 的 isBlockedUpstreamHostname / isReservedIpv4|v6）──

fn reserved_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    let (a, b, c) = (o[0], o[1], o[2]);
    a == 0
        || a == 10
        || a == 127
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 192 && b == 0 && (c == 0 || c == 2))
        || (a == 198 && (b == 18 || b == 19))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113)
        || a >= 224
}

fn reserved_v6(ip: Ipv6Addr) -> bool {
    if ip.is_unspecified() || ip.is_loopback() {
        return true;
    }
    // fe80::/10 链路本地 + fc00::/7 ULA + IPv4-mapped 由调用方复判
    let s = ip.to_string().to_ascii_lowercase();
    s.starts_with("fe") || s.starts_with("fc") || s.starts_with("fd")
}

fn clean_host(host: &str) -> String {
    host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase()
}

fn blocked_hostname(host: &str) -> bool {
    let h = clean_host(host);
    if h.is_empty() || h == "localhost" || h.ends_with(".localhost") {
        return true;
    }
    if let Ok(ip) = h.parse::<Ipv4Addr>() {
        return reserved_v4(ip);
    }
    if h.contains(':') {
        if let Ok(ip) = h.parse::<Ipv6Addr>() {
            return reserved_v6(ip);
        }
    }
    false
}

fn upstream_guard(target: &str) -> Result<(), String> {
    let url = url::Url::parse(target).map_err(|_| "URL 无效")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("仅允许 http/https".into());
    }
    let host = url.host_str().ok_or_else(|| "URL 缺少 host")?;
    if blocked_hostname(host) {
        return Err("不允许访问本机或内网地址".into());
    }
    // 域名解析后逐地址复判（挡 DNS 指向内网 / rebinding 的常见形态）。
    if host.parse::<IpAddr>().is_err() {
        let addrs = (host, 443)
            .to_socket_addrs()
            .map_err(|_| "域名解析失败")?;
        if addrs.into_iter().any(|a| match a.ip() {
            IpAddr::V4(v4) => reserved_v4(v4),
            IpAddr::V6(v6) => reserved_v6(v6),
        }) {
            return Err("不允许访问本机或内网地址".into());
        }
    }
    Ok(())
}

// ── 分享登记 ──

fn normalize(payload: &Value) -> Result<Value, String> {
    let kind = payload.get("kind").and_then(Value::as_str).unwrap_or("video");
    if !["video", "music", "novel", "comic"].contains(&kind) {
        return Err("分享类型无效".into());
    }
    let unit = match kind {
        "music" => "首",
        "novel" => "章",
        "comic" => "话",
        _ => "集",
    };
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .map(|s| capped(s.trim(), 300))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "zplayer".into());
    let source_name = payload
        .get("sourceName")
        .and_then(Value::as_str)
        .map(|s| capped(s.trim(), 100))
        .unwrap_or_default();
    let cover_url = payload
        .get("coverUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .filter(|s| s.len() <= 4096)
        .unwrap_or("")
        .to_string();

    let raw_items = payload
        .get("items")
        .or_else(|| payload.get("episodes"))
        .and_then(Value::as_array)
        .ok_or_else(|| "分享数据无效".to_string())?;
    let mut items = Vec::new();
    for raw in raw_items.iter().take(MAX_EPISODES) {
        let name = raw
            .get("name")
            .and_then(Value::as_str)
            .map(|s| capped(s.trim(), 200))
            .unwrap_or_default();
        let url = raw
            .get("url")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(ref u) = url {
            if u.len() > 4096 {
                return Err(format!("第 {} {}的地址过长", items.len() + 1, unit));
            }
            if u.starts_with("http://") || u.starts_with("https://") {
                let host = url::Url::parse(u)
                    .map_err(|_| format!("第 {} {}的地址无效", items.len() + 1, unit))?
                    .host_str()
                    .unwrap_or("")
                    .to_string();
                if blocked_hostname(&host) {
                    return Err(format!("第 {} {}指向本机或内网地址，无法通过分享页播放", items.len() + 1, unit));
                }
            } else if kind == "video" || kind == "music" {
                return Err(format!("第 {} {}的地址无效", items.len() + 1, unit));
            }
        } else if kind == "video" {
            return Err(format!("第 {} 集的播放地址无效", items.len() + 1));
        }
        items.push(ShareItem { name, url });
    }
    if items.is_empty() {
        return Err(format!("没有可分享的{}", unit));
    }
    let current = payload
        .get("currentIndex")
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;
    Ok(json!({
        "kind": kind,
        "title": title,
        "sourceName": source_name,
        "coverUrl": cover_url,
        "currentIndex": current.min(items.len() - 1),
        "totalItems": raw_items.len(),
        "items": items,
    }))
}

fn ensure_server<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<(String, u16, String), String> {
    let shared = state();
    let mut guard = shared.lock().map_err(|e| e.to_string())?;
    if guard.port == 0 {
        let mut listener = None;
        for port in PORT_START..=PORT_END {
            if let Ok(l) = TcpListener::bind(("0.0.0.0", port)) {
                listener = Some(l);
                break;
            }
        }
        let listener = listener
            .ok_or_else(|| format!("端口窗口 {}-{} 均被占用", PORT_START, PORT_END))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let token = random_hex(16);
        let lan = detect_lan();
        let arc = Arc::new(listener);
        guard.token = token.clone();
        guard.port = port;
        guard.lan_host = lan.clone();
        guard.listener = Some(arc.clone());
        let st = shared.clone();
        let app2 = app.clone();
        std::thread::spawn(move || accept_loop(arc, app2, st));
    }
    Ok((guard.token.clone(), guard.port, guard.lan_host.clone()))
}

fn page_of(kind: &str) -> &'static str {
    match kind {
        "music" => "music",
        "novel" => "read",
        "comic" => "comic",
        _ => "watch",
    }
}

#[tauri::command]
pub fn share_prepare(app: AppHandle, payload: Value) -> Value {
    match prepare_inner(&app, &payload) {
        Ok(v) => v,
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

fn prepare_inner<R: tauri::Runtime>(app: &AppHandle<R>, payload: &Value) -> Result<Value, String> {
    let (token, port, lan) = ensure_server(app)?;
    let value = normalize(payload)?;
    let items: Vec<ShareItem> = serde_json::from_value(value["items"].clone()).map_err(|e| e.to_string())?;
    let content_key = format!(
        "{}|{}|{}",
        value["kind"].as_str().unwrap_or(""),
        value["title"].as_str().unwrap_or(""),
        items
            .iter()
            .map(|i| i.url.clone().unwrap_or_else(|| i.name.clone()))
            .collect::<Vec<_>>()
            .join("|")
    );
    let mut guard = state().lock().map_err(|e| e.to_string())?;
    let existing = guard.shares.iter().position(|s| s.content_key == content_key);
    let id = if let Some(pos) = existing {
        let share = guard.shares.remove(pos).unwrap();
        let id = share.id.clone();
        let current = value["currentIndex"].as_u64().unwrap_or(0) as usize;
        guard.shares.push_back(Share {
            current_index: current,
            ..share
        });
        id
    } else {
        let id = loop {
            let candidate = random_hex(4);
            if !guard.shares.iter().any(|s| s.id == candidate) {
                break candidate;
            }
        };
        let share = Share {
            id: id.clone(),
            kind: value["kind"].as_str().unwrap_or("video").to_string(),
            title: value["title"].as_str().unwrap_or("zplayer").to_string(),
            source_name: value["sourceName"].as_str().unwrap_or("").to_string(),
            cover_url: value["coverUrl"].as_str().unwrap_or("").to_string(),
            current_index: value["currentIndex"].as_u64().unwrap_or(0) as usize,
            total_items: value["totalItems"].as_u64().unwrap_or(items.len() as u64) as usize,
            items,
            content_key: content_key.clone(),
        };
        guard.shares.push_back(share);
        while guard.shares.len() > MAX_SHARES {
            guard.shares.pop_front();
        }
        id
    };
    let kind = guard
        .shares
        .iter()
        .find(|s| s.id == id)
        .map(|s| s.kind.clone())
        .unwrap_or_else(|| "video".into());
    Ok(json!({
        "ok": true,
        "id": id,
        "url": format!("http://{}:{}/{}/{}?token={}", lan, port, page_of(&kind), id, token),
        "lanHost": lan,
    }))
}

#[tauri::command]
pub fn share_resolve_reply(payload: Value) {
    let req_id = payload.get("reqId").and_then(Value::as_str).unwrap_or("");
    if req_id.is_empty() {
        return;
    }
    let tx = state()
        .lock()
        .ok()
        .and_then(|mut g| g.pending.remove(req_id));
    if let Some(tx) = tx {
        let mut out = json!({});
        for key in ["url", "lyric", "content", "pages", "state", "error"] {
            if let Some(v) = payload.get(key) {
                out[key] = v.clone();
            }
        }
        let _ = tx.send(out);
    }
}

#[tauri::command]
pub fn share_list() -> Vec<Value> {
    let guard = match state().lock() {
        Ok(g) => g,
        Err(_) => return Vec::new(),
    };
    guard
        .shares
        .iter()
        .map(|s| {
            json!({
                "id": s.id,
                "kind": s.kind,
                "title": s.title,
                "createdAt": 0,
                "url": format!("http://{}:{}/{}/{}?token={}", guard.lan_host, guard.port, page_of(&s.kind), s.id, guard.token),
            })
        })
        .collect()
}

#[tauri::command]
pub fn share_revoke(id: String) -> bool {
    if let Ok(mut guard) = state().lock() {
        if let Some(pos) = guard.shares.iter().position(|s| s.id == id) {
            guard.shares.remove(pos);
            return true;
        }
    }
    false
}

#[tauri::command(rename_all = "camelCase")]
pub fn share_save_file(
    app: AppHandle,
    data_url: Option<String>,
    bytes: Option<Vec<u8>>,
    filename: Option<String>,
) -> Value {
    let data = if let Some(raw) = bytes.filter(|b| !b.is_empty()) {
        raw
    } else if let Some(url) = data_url.as_deref() {
        match url.strip_prefix("data:image/png;base64,") {
            Some(b64) => match base64::engine::general_purpose::STANDARD.decode(b64) {
                Ok(b) => b,
                Err(e) => return json!({ "ok": false, "error": format!("图片数据无效: {e}") }),
            },
            None => return json!({ "ok": false, "error": "仅支持 PNG dataURL" }),
        }
    } else {
        return json!({ "ok": false, "error": "无可保存的数据" });
    };
    let name = filename
        .map(|n| {
            n.chars()
                .map(|c| if "\\/:*?\"<>|\r\n".contains(c) { '_' } else { c })
                .collect::<String>()
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "zplayer-share.png".into());
    let name: String = name.chars().take(120).collect();
    let dir = match app.path().download_dir() {
        Ok(d) => d,
        Err(e) => return json!({ "ok": false, "error": format!("下载目录不可用: {e}") }),
    };
    let path = dir.join(name);
    match std::fs::write(&path, data) {
        Ok(_) => json!({ "ok": true, "path": path.to_string_lossy() }),
        Err(e) => json!({ "ok": false, "error": format!("保存失败: {e}") }),
    }
}

// ── 极简 HTTP/1.1 服务 ──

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
    content_type: &str,
    body: &[u8],
    head: bool,
    extra: Option<(&str, &str)>,
) {
    let mut out = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        status,
        reason,
        content_type,
        body.len()
    );
    if let Some((k, v)) = extra {
        out.push_str(&format!("{}: {}\r\n", k, v));
    }
    out.push_str("\r\n");
    let _ = stream.write_all(out.as_bytes());
    if !head {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn json_response(stream: &mut TcpStream, status: u16, value: &Value, head: bool) {
    let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    respond(stream, status, if status == 200 { "OK" } else { "Error" }, "application/json; charset=utf-8", &body, head, None);
}

fn text_response(stream: &mut TcpStream, status: u16, text: &str, head: bool) {
    respond(stream, status, if status == 200 { "OK" } else { "Error" }, "text/plain; charset=utf-8", text.as_bytes(), head, None);
}

fn q(url: &url::Url, key: &str) -> String {
    url.query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default()
}

fn proxy_url(url: &str, token: &str) -> String {
    format!(
        "/stream?token={}&u={}",
        token,
        form_urlencoded::byte_serialize(url.as_bytes()).collect::<String>()
    )
}

fn looks_like_direct(url: &str) -> bool {
    let path = url::Url::parse(url)
        .map(|u| u.path().to_ascii_lowercase())
        .unwrap_or_default();
    [".m3u8", ".mpd", ".mp4", ".flv", ".mkv", ".webm"]
        .iter()
        .any(|ext| path.ends_with(ext))
}

fn resolve_http(uri: &str, base: &str) -> Option<String> {
    let parsed = url::Url::parse(uri).ok();
    let abs = match parsed {
        Some(u) => u,
        None => url::Url::parse(base).ok()?.join(uri).ok()?,
    };
    if matches!(abs.scheme(), "http" | "https") {
        Some(abs.to_string())
    } else {
        None
    }
}

fn rewrite_m3u8(text: &str, base: &str, token: &str) -> String {
    text.split('\n')
        .map(|line| {
            if line.trim().is_empty() {
                return line.to_string();
            }
            if line.trim_start().starts_with('#') {
                let mut out = line.to_string();
                let mut from = 0usize;
                loop {
                    let rel = match out[from..].find("URI=\"") {
                        Some(p) => p,
                        None => break,
                    };
                    let start = from + rel + 5;
                    let end = match out[start..].find('"') {
                        Some(p) => start + p,
                        None => break,
                    };
                    let uri = out[start..end].to_string();
                    let replacement = resolve_http(&uri, base).map(|abs| proxy_url(&abs, token));
                    match replacement {
                        Some(p) => {
                            out.replace_range(start..end, &p);
                            from = start + p.len() + 1;
                        }
                        None => from = end + 1,
                    }
                }
                return out;
            }
            resolve_http(line.trim(), base)
                .map(|abs| proxy_url(&abs, token))
                .unwrap_or_else(|| line.to_string())
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn build_headers(target: &str, range: Option<&str>) -> HeaderMap {
    let mut headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(DEFAULT_UA) {
        headers.insert(USER_AGENT, v);
    }
    let (scheme, host) = url::Url::parse(target)
        .ok()
        .and_then(|u| Some((u.scheme().to_string(), u.host_str().unwrap_or("").to_string())))
        .unwrap_or_else(|| ("https".into(), String::new()));
    // 与 desktop-ui/platform/host-policy.js 的三条特殊注入行保持一致（其余域名回源站 origin）。
    let referer = if host.contains("doubanio.com") {
        "https://www.douban.com/".to_string()
    } else if host.contains("bilivideo")
        || host.contains("akamaized.net")
        || target.contains("/upgcxcode/")
    {
        "https://www.bilibili.com".to_string()
    } else if host.contains("quark.cn") {
        "https://vt.quark.cn/".to_string()
    } else {
        format!("{}://{}/", scheme, host)
    };
    if let Ok(v) = HeaderValue::from_str(&referer) {
        headers.insert(REFERER, v);
    }
    if let Some(range) = range {
        if let Ok(v) = HeaderValue::from_str(range) {
            headers.insert(RANGE, v);
        }
    }
    headers
}

fn handle_stream(stream: &mut TcpStream, token: &str, target: &str, range: Option<&str>, head: bool) {
    if let Err(e) = upstream_guard(target) {
        text_response(stream, 400, &e, head);
        return;
    }
    let result = tauri::async_runtime::block_on(async {
        let builder = HTTP_CLIENT
            .get(target)
            .timeout(STREAM_TIMEOUT)
            .headers(build_headers(target, range));
        let response = builder.send().await.map_err(|e| e.to_string())?;
        let final_url = response.url().to_string();
        if final_url != target {
            upstream_guard(&final_url)?;
        }
        let status = response.status().as_u16();
        let content_type = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let bytes = response.bytes().await.map_err(|e| e.to_string())?;
        if bytes.len() > MAX_STREAM_BYTES {
            return Err("响应超过 64 MiB 上限".into());
        }
        Ok::<(u16, String, Vec<u8>, String), String>((status, content_type, bytes.to_vec(), final_url))
    });
    let (status, content_type, mut body, final_url) = match result {
        Ok(v) => v,
        Err(e) => {
            text_response(stream, 502, &format!("上游请求失败: {e}"), head);
            return;
        }
    };
    let sniff = body.starts_with(b"#EXTM");
    let is_playlist = content_type.to_ascii_lowercase().contains("mpegurl")
        || looks_like_direct(target) && target.to_ascii_lowercase().ends_with(".m3u8")
        || sniff;
    if is_playlist {
        let text = String::from_utf8_lossy(&body);
        body = rewrite_m3u8(&text, if final_url.is_empty() { target } else { &final_url }, token)
            .into_bytes();
        respond(stream, status, "OK", "application/vnd.apple.mpegurl", &body, head, None);
    } else {
        respond(stream, status, "OK", &content_type, &body, head, None);
    }
}

fn wait_request<R: tauri::Runtime>(
    shared: &Arc<Mutex<Inner>>,
    app: &AppHandle<R>,
    mut request: Value,
    hint: &str,
) -> Value {
    let (tx, rx) = mpsc::channel();
    let req_id = random_hex(8);
    {
        let mut guard = match shared.lock() {
            Ok(g) => g,
            Err(_) => return json!({ "error": "服务内部错误" }),
        };
        if guard.pending.len() >= MAX_PENDING {
            return json!({ "error": "解析请求过多，请稍后再试" });
        }
        guard.pending.insert(req_id.clone(), tx);
    }
    request["reqId"] = json!(req_id);
    let _ = app.emit("zplayer:share:resolve-request", request);
    match rx.recv_timeout(RESOLVE_TIMEOUT) {
        Ok(v) => v,
        Err(_) => {
            if let Ok(mut guard) = shared.lock() {
                guard.pending.remove(&req_id);
            }
            json!({ "error": format!("解析超时：{hint}") })
        }
    }
}

fn share_snapshot(shared: &Arc<Mutex<Inner>>, id: &str) -> Option<Share> {
    shared.lock().ok()?.shares.iter().find(|s| s.id == id).cloned()
}

fn handle_connection<R: tauri::Runtime>(mut stream: TcpStream, app: AppHandle<R>, shared: Arc<Mutex<Inner>>) {
    let Some(req) = read_request(&mut stream) else { return };
    let url = match url::Url::parse(&format!("http://localhost{}", req.target)) {
        Ok(u) => u,
        Err(_) => {
            text_response(&mut stream, 400, "bad request", false);
            return;
        }
    };
    let expected = shared.lock().ok().map(|g| g.token.clone()).unwrap_or_default();
    if expected.is_empty() || q(&url, "token") != expected {
        text_response(&mut stream, 403, "token 无效", false);
        return;
    }
    let head = req.method.eq_ignore_ascii_case("HEAD");
    if req.method != "GET" && !head {
        json_response(&mut stream, 405, &json!({ "error": "method not allowed" }), head);
        return;
    }
    let token = expected.clone();
    let path = url.path().to_string();
    match path.as_str() {
        "/health" => json_response(&mut stream, 200, &json!({ "ok": true, "service": "zplayer-share" }), head),
        "/api/shares" => {
            let list = share_list();
            json_response(&mut stream, 200, &json!({ "shares": list }), head);
        }
        "/api/shares/revoke" => {
            let ok = share_revoke(q(&url, "id"));
            json_response(&mut stream, 200, &json!({ "ok": ok }), head);
        }
        "/icon.svg" => {
            let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#0d0d12"/><path d="M150 150h180a92 92 0 0 1 0 184h-52l86 62v46H150v-60h148l-92-66a92 92 0 0 1 34-166z" fill="#5b8cff"/></svg>"##;
            respond(&mut stream, 200, "OK", "image/svg+xml", svg.as_bytes(), head, None);
        }
        "/hls.min.js" => respond(&mut stream, 200, "OK", "application/javascript; charset=utf-8", HLS_JS, head, None),
        "/stream" => {
            let target = q(&url, "u");
            if !target.starts_with("http://") && !target.starts_with("https://") {
                text_response(&mut stream, 400, "无效的媒体地址", head);
                return;
            }
            handle_stream(&mut stream, &token, &target, req.headers.get("range").map(String::as_str), head);
        }
        "/api/resolve" => {
            let id = q(&url, "share");
            let ep = q(&url, "ep").parse::<usize>().unwrap_or(0);
            let share = share_snapshot(&shared, &id);
            match share {
                None => json_response(&mut stream, 404, &json!({ "error": "分享不存在或已过期" }), head),
                Some(s) if s.kind == "novel" || s.kind == "comic" => {
                    json_response(&mut stream, 400, &json!({ "error": "该类型请走内容/图片接口" }), head)
                }
                Some(s) => {
                    let raw = s.items.get(ep).and_then(|i| i.url.clone()).unwrap_or_default();
                    if !raw.is_empty() && looks_like_direct(&raw) {
                        let kind = if raw.to_ascii_lowercase().contains(".m3u8") { "hls" } else { "direct" };
                        json_response(&mut stream, 200, &json!({ "url": proxy_url(&raw, &token), "type": kind }), head);
                        return;
                    }
                    let result = wait_request(&shared, &app, json!({ "shareId": id, "epIndex": ep }), "请确认电脑端停留在播放页");
                    match result.get("url").and_then(Value::as_str) {
                        Some(resolved) if resolved.starts_with("http://") || resolved.starts_with("https://") => {
                            let kind = if resolved.to_ascii_lowercase().contains(".m3u8") { "hls" } else { "direct" };
                            let mut out = json!({ "url": proxy_url(resolved, &token), "type": kind });
                            if let Some(lyric) = result.get("lyric") {
                                out["lyric"] = lyric.clone();
                            }
                            json_response(&mut stream, 200, &out, head);
                        }
                        _ => json_response(
                            &mut stream,
                            502,
                            &json!({ "error": result.get("error").and_then(Value::as_str).unwrap_or("播放地址解析失败") }),
                            head,
                        ),
                    }
                }
            }
        }
        "/api/content" | "/api/pages" => {
            let id = q(&url, "share");
            let ep = q(&url, "ep").parse::<usize>().unwrap_or(0);
            let Some(share) = share_snapshot(&shared, &id) else {
                json_response(&mut stream, 404, &json!({ "error": "分享不存在或已过期" }), head);
                return;
            };
            let is_content = path == "/api/content";
            if (is_content && share.kind != "novel") || (!is_content && share.kind != "comic") {
                json_response(&mut stream, 400, &json!({ "error": "该分享类型不提供此接口" }), head);
                return;
            }
            let hint = if is_content { "请确认电脑端停留在阅读页" } else { "请确认电脑端停留在漫画页" };
            let result = wait_request(&shared, &app, json!({ "shareId": id, "epIndex": ep }), hint);
            if is_content {
                match result.get("content").and_then(Value::as_str) {
                    Some(content) => json_response(&mut stream, 200, &json!({ "content": content.chars().take(512 * 1024).collect::<String>() }), head),
                    None => json_response(&mut stream, 502, &json!({ "error": result.get("error").and_then(Value::as_str).unwrap_or("正文解析失败") }), head),
                }
            } else {
                let pages = result
                    .get("pages")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
                            .filter(|u| {
                                url::Url::parse(u)
                                    .ok()
                                    .and_then(|x| x.host_str().map(str::to_string))
                                    .map(|h| !blocked_hostname(&h))
                                    .unwrap_or(false)
                            })
                            .map(|u| proxy_url(u, &token))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                if pages.is_empty() {
                    json_response(&mut stream, 502, &json!({ "error": result.get("error").and_then(Value::as_str).unwrap_or("图片解析失败") }), head)
                } else {
                    json_response(&mut stream, 200, &json!({ "pages": pages }), head)
                }
            }
        }
        "/api/remote" => {
            let id = q(&url, "share");
            let Some(share) = share_snapshot(&shared, &id) else {
                json_response(&mut stream, 404, &json!({ "error": "分享不存在或已过期" }), head);
                return;
            };
            if share.kind != "video" {
                json_response(&mut stream, 400, &json!({ "error": "仅视频分享支持遥控" }), head);
                return;
            }
            let cmd: Value = serde_json::from_str(&q(&url, "cmd")).unwrap_or(json!({}));
            let allowed = ["state", "toggle", "seek", "seekBy", "volume", "episode", "progress", "dlna-search", "dlna-cast"];
            let cmd_type = cmd.get("type").and_then(Value::as_str).unwrap_or("");
            if !allowed.contains(&cmd_type) {
                json_response(&mut stream, 400, &json!({ "error": "命令无效" }), head);
                return;
            }
            if cmd_type == "progress" {
                let ok_num = |v: Option<&Value>| v.and_then(Value::as_u64).is_some();
                if !ok_num(cmd.get("ep")) || !ok_num(cmd.get("t")) {
                    json_response(&mut stream, 400, &json!({ "error": "进度数据无效" }), head);
                    return;
                }
                let _ = app.emit("zplayer:share:resolve-request", json!({
                    "reqId": random_hex(8), "shareId": id, "cmd": cmd,
                }));
                json_response(&mut stream, 200, &json!({ "state": null }), head);
                return;
            }
            let result = wait_request(&shared, &app, json!({ "shareId": id, "cmd": cmd }), "请确认电脑端停留在播放页");
            if let Some(error) = result.get("error").and_then(Value::as_str) {
                json_response(&mut stream, 502, &json!({ "error": error }), head)
            } else {
                json_response(&mut stream, 200, &json!({ "state": result.get("state").cloned().unwrap_or(Value::Null) }), head)
            }
        }
        "/" => {
            let latest = share_list().pop();
            match latest {
                Some(s) => {
                    let location = s["url"].as_str().unwrap_or("").to_string();
                    respond(&mut stream, 302, "Found", "text/plain", b"", head, Some(("Location", &location)));
                }
                None => respond(
                    &mut stream,
                    200,
                    "OK",
                    "text/html; charset=utf-8",
                    r#"<meta charset="utf-8"><title>zplayer 分享</title><body style="background:#0d0d12;color:#aaa;font:14px sans-serif;text-align:center;padding-top:40vh">还没有活跃的分享。<br>请在电脑上的 zplayer 生成分享海报后扫码。"#.as_bytes(),
                    head,
                    None,
                ),
            }
        }
        "/manifest.webmanifest" => {
            let manifest = json!({
                "name": "zplayer 分享",
                "short_name": "zplayer",
                "start_url": format!("/?token={}", token),
                "scope": "/",
                "display": "standalone",
                "background_color": "#0d0d12",
                "theme_color": "#0d0d12",
            });
            json_response(&mut stream, 200, &manifest, head);
        }
        _ => {
            let segs: Vec<&str> = path.trim_start_matches('/').split('/').collect();
            let (share_id, want_json) = if segs.first() == Some(&"api") && segs.get(1) == Some(&"episodes") {
                (segs.get(2).copied(), true)
            } else if ["watch", "music", "read", "comic", "remote"].contains(&segs.first().copied().unwrap_or("")) {
                (segs.get(1).copied(), false)
            } else {
                (None, false)
            };
            let id = match share_id {
                Some(id) if id.len() == 8 && id.chars().all(|c| c.is_ascii_hexdigit()) => id.to_string(),
                _ => {
                    if want_json {
                        json_response(&mut stream, 404, &json!({ "error": "share not found" }), head)
                    } else {
                        text_response(&mut stream, 404, "分享不存在或已过期", head)
                    }
                    return;
                }
            };
            match share_snapshot(&shared, &id) {
                None => {
                    if want_json {
                        json_response(&mut stream, 404, &json!({ "error": "share not found" }), head)
                    } else {
                        text_response(&mut stream, 404, "分享不存在或已过期", head)
                    }
                }
                Some(s) if want_json => json_response(
                    &mut stream,
                    200,
                    &json!({
                        "title": s.title,
                        "sourceName": s.source_name,
                        "currentIndex": s.current_index,
                        "totalItems": s.total_items,
                        "episodes": s.items.iter().enumerate().map(|(i, item)| json!({ "index": i, "name": item.name })).collect::<Vec<_>>(),
                    }),
                    head,
                ),
                Some(_) => {
                    let html = share_page::page_html(&id, &token);
                    respond(&mut stream, 200, "OK", "text/html; charset=utf-8", html.as_bytes(), head, None);
                }
            }
        }
    }
}

fn accept_loop<R: tauri::Runtime>(listener: Arc<TcpListener>, app: AppHandle<R>, shared: Arc<Mutex<Inner>>) {
    for stream in listener.incoming() {
        match stream {
            Ok(stream) => {
                let app = app.clone();
                let shared = shared.clone();
                std::thread::spawn(move || handle_connection(stream, app, shared));
            }
            Err(_) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_rejects_private_upstream_and_keeps_public_items() {
        let bad = json!({
            "kind": "video",
            "items": [{ "name": "私网", "url": "http://192.168.1.1/v.mp4" }]
        });
        assert!(normalize(&bad).is_err());
        let good = json!({
            "kind": "video",
            "items": [{ "name": "公网", "url": "https://example.com/v.mp4" }]
        });
        let out = normalize(&good).unwrap();
        assert_eq!(out["items"][0]["name"], "公网");
        assert_eq!(out["currentIndex"], 0);
    }

    #[test]
    fn rewrite_m3u8_absolute_and_uri_attributes() {
        let text = "#EXTM3U\nseg1.ts\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n";
        let out = rewrite_m3u8(text, "https://cdn.example.com/live/index.m3u8", "abc123");
        assert!(out.contains("/stream?token=abc123&u=https%3A%2F%2Fcdn.example.com%2Flive%2Fseg1.ts"));
        assert!(out.contains("URI=\"/stream?token=abc123&u=https%3A%2F%2Fcdn.example.com%2Flive%2Fkey.bin\""));
    }

}
