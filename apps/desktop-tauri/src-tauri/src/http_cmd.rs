// P2 Rust 命令层：平台桥的 Rust 侧实现（替代 P0 探针——按 ADR 0004 红线探针不复用）。
// http_fetch：与 Electron ipc-fetch 语义对齐的通用 HTTP（无 CORS 限制、可带任意头）。
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::LazyLock;
use url::Url;

const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;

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
}

fn default_method() -> String { "GET".into() }
fn default_timeout() -> u64 { 12000 }

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpFetchOutput {
    pub status_code: u16,
    pub data: String,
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
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > MAX_BODY_BYTES {
            return Err("响应超过 64 MiB 上限".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let data = if input.response_type.as_deref() == Some("arraybuffer") {
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    } else {
        String::from_utf8_lossy(&bytes).into_owned()
    };
    Ok(HttpFetchOutput { status_code, data, content_type, etag, date })
}

#[cfg(test)]
mod tests {
    use super::validate_http_url;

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
}
