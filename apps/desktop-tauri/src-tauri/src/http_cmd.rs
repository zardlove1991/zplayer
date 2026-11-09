// P2 Rust 命令层：平台桥的 Rust 侧实现（替代 P0 探针——按 ADR 0004 红线探针不复用）。
// http_fetch：与 Electron ipc-fetch 语义对齐的通用 HTTP（无 CORS 限制、可带任意头）。
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::LazyLock;
use url::Url;

/// 全局复用连接池（不设总超时——按请求经 RequestBuilder::timeout 指定）；
/// 每请求新建 Client 会丢 TLS 会话复用（受限域名逐请求握手的实测浪费）。
static HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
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

#[tauri::command]
pub async fn http_fetch(input: HttpFetchInput) -> Result<HttpFetchOutput, String> {
    let url = validate_http_url(&input.url)?;
    let method = input.method.to_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "DELETE" | "HEAD" | "OPTIONS" | "PROPFIND" | "PROPPATCH" | "MKCOL") {
        return Err("不允许的 HTTP 方法".into());
    }
    let mut request = HTTP_CLIENT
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
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > max_body {
            return Err(format!("响应超过 {} MiB 上限", max_body / (1024 * 1024)));
        }
        bytes.extend_from_slice(&chunk);
    }
    // arraybuffer → base64（渲染层 base64ToBytes 还原）；文本/JSON → 对齐 Electron
    // ipc-fetch 的 decodeIpcFetchBody 语义：JSON 解析为对象、非 JSON 按 charset（含
    // HTML meta 嗅探）解码——adapter 层 `resp.list` 直接解构依赖 data 是对象。
    let data = if input.response_type.as_deref() == Some("arraybuffer") {
        serde_json::Value::String(base64::engine::general_purpose::STANDARD.encode(&bytes))
    } else {
        decode_body_like_ipc_fetch(&bytes, content_type.as_deref())
    };
    Ok(HttpFetchOutput { status_code, data, content_type, etag, date })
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
