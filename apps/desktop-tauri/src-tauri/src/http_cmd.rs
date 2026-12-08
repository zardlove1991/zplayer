// P2 Rust 命令层：平台桥的 Rust 侧实现（替代 P0 探针——按 ADR 0004 红线探针不复用）。
// http_fetch：与 Electron ipc-fetch 语义对齐的通用 HTTP（无 CORS 限制、可带任意头）。
// P4：max_read_bytes 前缀模式（探测桥下沉，读够即断流）+ cancel_key 取消面 +
// final_url/bytes_read 回传（重定向落点与实读字节，ChannelProbeResponse 消费）。
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use url::Url;

use crate::proxy_probe;

/// 全局复用连接池（不设总超时——按请求经 RequestBuilder::timeout 指定）；
/// 每请求新建 Client 会丢 TLS 会话复用（受限域名逐请求握手的实测浪费）。
/// pub(crate)：cache_cmd 下载器复用同一池（P4 Task 3 Phase A）。
pub(crate) static HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .expect("reqwest client build")
});

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpFetchInput {
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
    #[serde(default)]
    pub response_type: Option<String>,
    /// 显式 UA（mobile userAgent 通道）；缺省补 Chrome UA——Electron 渲染层 fetch
    /// 自带 Chromium UA，Tauri 全量分流后由这里补齐同等身份（m.lrts.me 犯过
    /// 非浏览器 UA 返回 500，端到端验收实测）。
    #[serde(default)]
    pub user_agent: Option<String>,
    /// 响应体上限（字节）。缺省 8MiB 防失控兜底（P4 发布门槛「64MiB 窄化」，ADR 0004
    /// 第 9 条：64MiB 是相对 Electron 无上限的刻意窄化）；EPG gz 等大载荷由调用方
    /// 显式放宽（HttpRequestOptions.maxBodyBytes 透传），硬顶 64MiB。
    #[serde(default)]
    pub max_body_bytes: Option<u64>,
    /// 前缀模式（探测桥下沉）：读够 N 字节即 drop response 断流——上游忽略 Range
    /// 回整包时止损（channel-probe/quality-probe 渲染层 readPrefix 同语义）。
    #[serde(default)]
    pub max_read_bytes: Option<u64>,
    /// 取消键：注册进 CANCEL_MAP，http_fetch_cancel 命令按 key abort 在途任务
    /// （探测批量取消 signal → key 映射在 tauri.ts 桥层完成）。
    #[serde(default)]
    pub cancel_key: Option<String>,
    /// 该 host 是否允许走本地代理（渲染层 host-policy.js 的 hostNeedsProxy 判定后传入）。
    /// true 时探测常见本地代理端口并挂上；探测不到则直连（与 Electron 主进程同语义）。
    /// Rust 侧不建第二份域名表。
    #[serde(default)]
    pub use_proxy: bool,
}

fn default_method() -> String { "GET".into() }
fn default_timeout() -> u64 { 12000 }

/// 生效上限：缺省 8MiB，clamp 到 [1KiB, 64MiB]（防调用方传 0/负值绕过兜底）。
pub fn effective_max_body_bytes(raw: Option<u64>) -> usize {
    const DEFAULT: u64 = 8 * 1024 * 1024;
    const HARD_CAP: u64 = 64 * 1024 * 1024;
    raw.unwrap_or(DEFAULT).clamp(1024, HARD_CAP) as usize
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpFetchOutput {
    pub status_code: u16,
    pub data: serde_json::Value,
    pub content_type: Option<String>,
    pub etag: Option<String>,
    pub date: Option<String>,
    /// 重定向落点（response.url()；无重定向 = 原 URL）——ChannelProbeResponse.finalUrl 消费
    pub final_url: Option<String>,
    /// 实读字节数（前缀模式 < 上限时 = 实际响应大小）——吞吐采样消费
    pub bytes_read: Option<u64>,
}

/// URL 校验：http/https only（渲染层不可借道 file/自定义 scheme），拒绝内嵌凭据。
pub fn validate_http_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|e| format!("无效 URL: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("仅允许 http/https".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URL 不允许内嵌用户名或密码".into());
    }
    if url.host_str().is_none() {
        return Err("URL 缺少 host".into());
    }
    Ok(url)
}

// 取消面：cancel_key → Notify 信号。http_fetch 与取消信号 select 竞速，取消侧
// notify_one 触发后 inner future 被 drop（reqwest response 随之断开连接）；notify_one
// 存 permit——cancel 落在 insert 与 select 注册之间的竞态窗口也能被迟到 notified() 收到（审核 P2）。
// 探测批量取消语义（spec §6.1 显式取消要求）。
type CancelSignal = std::sync::Arc<tokio::sync::Notify>;
static CANCEL_MAP: LazyLock<Mutex<HashMap<String, CancelSignal>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

#[tauri::command]
pub async fn http_fetch(input: HttpFetchInput) -> Result<HttpFetchOutput, String> {
    let cancel_key = input.cancel_key.clone();
    match &cancel_key {
        Some(key) => {
            let notify = std::sync::Arc::new(tokio::sync::Notify::new());
            CANCEL_MAP.lock().unwrap().insert(key.clone(), notify.clone());
            tokio::select! {
                result = do_http_fetch(input) => {
                    CANCEL_MAP.lock().unwrap().remove(key);
                    result
                }
                _ = notify.notified() => {
                    CANCEL_MAP.lock().unwrap().remove(key);
                    Err("cancelled: aborted via http_fetch_cancel".into())
                }
            }
        }
        None => do_http_fetch(input).await,
    }
}

/// 按 cancel_key 中止在途请求（探测批量取消、未来 SSE/长轮询共用）。
#[tauri::command]
pub async fn http_fetch_cancel(cancel_key: String) -> Result<bool, String> {
    let notify = CANCEL_MAP.lock().unwrap().remove(&cancel_key);
    Ok(notify.is_some_and(|n| {
        n.notify_one();
        true
    }))
}

async fn do_http_fetch(input: HttpFetchInput) -> Result<HttpFetchOutput, String> {
    let url = validate_http_url(&input.url)?;
    let method = input.method.to_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "DELETE" | "HEAD" | "OPTIONS" | "PROPFIND" | "PROPPATCH" | "MKCOL") {
        return Err("不允许的 HTTP 方法".into());
    }
    // 代理决策来自渲染层 host-policy（use_proxy）；探测不到本地代理就退回直连 client
    let client = if input.use_proxy {
        match proxy_probe::probe().await {
            Some(target) => proxy_probe::client_for(&target).unwrap_or_else(|_| HTTP_CLIENT.clone()),
            None => HTTP_CLIENT.clone(),
        }
    } else {
        HTTP_CLIENT.clone()
    };
    let mut request = client
        .request(
            reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?,
            url,
        )
        .timeout(std::time::Duration::from_millis(input.timeout_ms));
    let ua = input.user_agent.clone().unwrap_or_else(|| "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36".into());
    request = request.header(reqwest::header::USER_AGENT, reqwest::header::HeaderValue::from_str(&ua).map_err(|e| e.to_string())?);
    for (name, value) in &input.headers {
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|e| format!("无效请求头名称 {name}: {e}"))?;
        let header_value = reqwest::header::HeaderValue::from_str(value)
            .map_err(|e| format!("无效请求头值 {name}: {e}"))?;
        request = request.header(header_name, header_value);
    }
    if let Some(body) = &input.body {
        request = request.body(body.clone());
    }
    let mut response = request.send().await.map_err(|e| e.to_string())?;
    let status_code = response.status().as_u16();
    let etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let date = response
        .headers()
        .get(reqwest::header::DATE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let max_body = effective_max_body_bytes(input.max_body_bytes);
    let max_read = input.max_read_bytes.map(|n| n as usize);
    let mut bytes = Vec::new();
    let mut bytes_read: usize = 0;
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        bytes_read += chunk.len();
        bytes.extend_from_slice(&chunk);
        // 前缀模式：截到 maxReadBytes 即 break（response drop 断流）。跨阈值 chunk 截断
        // 保留——Electron 臂 readPrefix「先截再解码」同语义（审核 P1：break 先于 extend
        // 会丢跨阈值 chunk，上游忽略 Range 回整包时 bodyText 变空串，探测链误判）
        if let Some(n) = max_read {
            if bytes.len() >= n {
                bytes.truncate(n);
                break;
            }
        }
        if bytes.len() > max_body {
            return Err(format!("响应超过 {} MiB 上限", max_body / (1024 * 1024)));
        }
    }
    let final_url = response.url().to_string();
    // arraybuffer → base64（渲染层 base64ToBytes 还原）；文本/JSON → 对齐 Electron
    // ipc-fetch 的 decodeIpcFetchBody 语义：JSON 解析为对象、非 JSON 按 charset（含
    // HTML meta 嗅探）解码——adapter 层 `resp.list` 直接解构依赖 data 是对象。
    // 前缀模式（探测桥）跳过 JSON 嗅探直通文本：探测消费方只做 #EXTM3U/HTML/CT 判定，
    // `{` 开头文本被 parse 成对象会让 bodyText 变 "[object Object]"（审核 P2 卫生项）。
    let data = if input.response_type.as_deref() == Some("arraybuffer") {
        serde_json::Value::String(base64::engine::general_purpose::STANDARD.encode(&bytes))
    } else if max_read.is_some() {
        serde_json::Value::String(decode_text_by_charset(&bytes, content_type.as_deref().unwrap_or("")))
    } else {
        decode_body_like_ipc_fetch(&bytes, content_type.as_deref())
    };
    Ok(HttpFetchOutput { status_code, data, content_type, etag, date, final_url: Some(final_url), bytes_read: Some(bytes_read as u64) })
}

// ── 频道测速（P4：语义对齐 Electron main.js zplayer:channel-speed-test） ──
// {ok, latency, ipVersion: 'IPv4'|'IPv6'|'unknown', error?}：DNS 判 IP 族 →
// GET Range bytes=0-1、5s 超时量首字节延迟 → 2xx 判 ok；读到第一块即断流
// （2026-09 审计 3.6：IPTV 上游忽略 Range 时防持续拉整段）。

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelSpeedResult {
    pub ok: bool,
    pub latency: Option<u64>,
    pub ip_version: Option<String>,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn channel_speed_test(url: String) -> ChannelSpeedResult {
    let t0 = std::time::Instant::now();
    let fail = |error: String, latency: Option<u64>| ChannelSpeedResult {
        ok: false,
        latency,
        ip_version: None,
        error: Some(error),
    };
    let Ok(url) = Url::parse(&url) else {
        return fail("invalid url".into(), None);
    };
    if !matches!(url.scheme(), "http" | "https") {
        return fail("invalid url".into(), None);
    }
    let host = url.host_str().unwrap_or("").to_string();
    let port = if url.scheme() == "https" { 443u16 } else { 80u16 };
    // DNS 判 IP 族：spawn_blocking（std ToSocketAddrs 是阻塞调用，不占 tokio worker）
    let dns_host = host.clone();
    let dns = tauri::async_runtime::spawn_blocking(move || -> (bool, bool) {
        use std::net::ToSocketAddrs;
        match (dns_host.as_str(), port).to_socket_addrs() {
            Ok(addrs) => addrs.fold((false, false), |acc, a| {
                (acc.0 || a.is_ipv4(), acc.1 || a.is_ipv6())
            }),
            Err(_) => (false, false),
        }
    })
    .await
    .unwrap_or((false, false));
    // 双栈口径对齐 Electron main.js L1462（双栈 → IPv4；仅 v6 → IPv6）
    let ip_version = match dns {
        (false, true) => "IPv6",
        _ => "IPv4",
    }
    .to_string();
    let request = HTTP_CLIENT
        .get(url)
        // 缺省 Chrome UA（reqwest 不发 UA 头；UA 门禁型 IPTV/CDN 无 UA 必 403/500——
        // Electron 基准经 buildResourceHeaders 恒注入，审核 P1 抓到漏项）
        .header(reqwest::header::USER_AGENT, reqwest::header::HeaderValue::from_static("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"))
        .header(reqwest::header::RANGE, "bytes=0-1")
        .timeout(std::time::Duration::from_secs(5));
    match request.send().await {
        Ok(mut resp) => {
            let latency = t0.elapsed().as_millis() as u64;
            // 读一块即断流（IPTV 忽略 Range 防护）；Range 0-1 正常只回 2 字节
            let _ = resp.chunk().await;
            // ok 判据对齐 Electron main.js L1477：只认 200/206/302（reqwest 已跟随重定向，
            // 302 不可达；不收窄会把 204/202 误判 ok）
            let status = resp.status().as_u16();
            let ok = status == 200 || status == 206 || status == 302;
            if ok {
                ChannelSpeedResult { ok: true, latency: Some(latency), ip_version: Some(ip_version), error: None }
            } else {
                fail(format!("HTTP {}", resp.status().as_u16()), Some(latency))
            }
        }
        Err(e) => fail(e.to_string(), Some(t0.elapsed().as_millis() as u64)),
    }
}

/// 与 Electron 渲染层 web fetch（http.ts fetchRequest 的响应处理）同语义的解码：
/// ① Content-Type 含 json → JSON.parse；② 否则按 charset（含 HTML meta 嗅探）解码文本，
/// 且文本 trimmed 后以 { / [ 开头时同样 JSON.parse（ffzy 等 JSON-in-text/html 源的
/// 实际依赖路径——adapter 层 `resp.list` 直接解构依赖 data 是对象）。
fn decode_body_like_ipc_fetch(bytes: &[u8], content_type: Option<&str>) -> serde_json::Value {
    let ct = content_type.unwrap_or("").to_ascii_lowercase();
    if ct.contains("application/json") || ct.contains("+json") {
        return serde_json::from_slice(bytes)
            .unwrap_or(serde_json::Value::String(String::from_utf8_lossy(bytes).into_owned()));
    }
    let text = decode_text_by_charset(bytes, &ct);
    let trimmed = text.trim();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        return serde_json::from_str(trimmed)
            .unwrap_or(serde_json::Value::String(text));
    }
    serde_json::Value::String(text)
}

fn decode_text_by_charset(bytes: &[u8], ct: &str) -> String {
    let mut charset = String::new();
    if let Some(idx) = ct.find("charset=") {
        let tail = ct[idx + 8..].trim_start();
        let end = tail.find(|c: char| c == ';' || c == '"' || c == '\'').unwrap_or(tail.len());
        charset = tail[..end].trim_matches('"').trim_matches('\'').to_string();
    }
    if charset.is_empty() || charset == "utf-8" || charset == "utf8" {
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]);
        if let Some(meta_idx) = head.find("<meta") {
            if let Some(rel) = head[meta_idx..].find("charset=") {
                let tail = head[meta_idx + rel + 8..].trim_start();
                let end = tail.find(|c: char| c == '"' || c == '\'' || c == '>' || c.is_whitespace()).unwrap_or(tail.len());
                let cand = tail[..end].to_ascii_lowercase();
                if !cand.is_empty() && cand != "utf-8" && cand != "utf8" {
                    charset = cand;
                }
            }
        }
    }
    if charset.is_empty() || charset == "utf-8" || charset == "utf8" {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    match encoding_rs::Encoding::for_label(charset.as_bytes()) {
        Some(enc) => {
            let (decoded, _, had_errors) = enc.decode(bytes);
            if had_errors {
                String::from_utf8_lossy(bytes).into_owned()
            } else {
                decoded.into_owned()
            }
        }
        None => String::from_utf8_lossy(bytes).into_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::validate_http_url;
    use super::effective_max_body_bytes;

    #[test]
    fn accepts_http_and_https() {
        assert!(validate_http_url("https://example.com/api").is_ok());
        assert!(validate_http_url("http://192.168.1.2:5212/dav").is_ok());
    }

    #[test]
    fn rejects_non_http_and_userinfo() {
        assert!(validate_http_url("file:///etc/passwd").is_err());
        assert!(validate_http_url("https://user:pass@example.com").is_err());
        assert!(validate_http_url("notaurl").is_err());
    }

    #[test]
    fn body_limit_defaults_and_clamps() {
        // 缺省 8MiB（防失控兜底）；显式 64MiB（EPG opt-in）放行；越界 clamp
        assert_eq!(effective_max_body_bytes(None), 8 * 1024 * 1024);
        assert_eq!(effective_max_body_bytes(Some(64 * 1024 * 1024)), 64 * 1024 * 1024);
        assert_eq!(effective_max_body_bytes(Some(0)), 1024);
        assert_eq!(effective_max_body_bytes(Some((70 * 1024 * 1024) as u64)), 64 * 1024 * 1024);
    }
}
