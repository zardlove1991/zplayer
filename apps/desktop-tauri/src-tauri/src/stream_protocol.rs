// P3 媒体资源桥：zplayerstream 自定义协议（Windows 形态 http://zplayerstream.localhost）。
// hls.js/flv.js 的媒体请求（m3u8/分片）走 WebView 网络栈会被 CORS 拦截（源站无 ACAO，
// Tauri 无 Electron 的 session.webRequest 注入）——统一改写为本协议，由 Rust reqwest
// 代取并流式回传。Range 透传（seek/byte-range 分片）、Referer/UA 由 JS 侧按 host-policy
// 查询后经查询参数注入（策略单一事实源留在 desktop-ui，不建第三份策略表）。
use serde::Deserialize;
use std::sync::LazyLock;

const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Deserialize)]
pub struct StreamQuery {
    /// 目标媒体 URL（http/https，encodeURIComponent 编码）
    #[serde(rename = "u")]
    pub target: String,
    /// 按 host-policy 注入的 Referer（可选）
    #[serde(default)]
    pub r: Option<String>,
    /// 按 host-policy 注入的 User-Agent（可选，缺省走 reqwest 无 UA）
    #[serde(default)]
    pub a: Option<String>,
}

fn validate_target(raw: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(raw).map_err(|e| format!("无效 URL: {e}"))?;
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

pub fn text_response(status: u16, body: String) -> tauri::http::Response<Vec<u8>> {    tauri::http::Response::builder()
        .status(status)
        .header(tauri::http::header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(tauri::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(body.into_bytes())
        .unwrap_or_else(|_| tauri::http::Response::builder().status(500).body(Vec::new()).unwrap())
}

/// 处理单次媒体代取：Range 透传、Referer/UA 注入、上游状态/头透传、全量缓冲回传。
/// 分片 0.5~10MB、seek 的 range 子块都是小响应，全量缓冲可接受（上限 64MiB 防失控）。
pub async fn handle_stream(query: StreamQuery, range: Option<String>) -> Result<tauri::http::Response<Vec<u8>>, String> {
    let url = validate_target(&query.target)?;
    let mut request = HTTP_CLIENT
        .request(reqwest::Method::GET, url)
        .timeout(std::time::Duration::from_millis(30000));
    if let Some(ua) = &query.a {
        let value = reqwest::header::HeaderValue::from_str(ua)
            .map_err(|e| format!("无效 UA: {e}"))?;
        request = request.header(reqwest::header::USER_AGENT, value);
    }
    if let Some(referer) = &query.r {
        let value = reqwest::header::HeaderValue::from_str(referer)
            .map_err(|e| format!("无效 Referer: {e}"))?;
        request = request.header(reqwest::header::REFERER, value);
    }
    if let Some(range) = &range {
        let value = reqwest::header::HeaderValue::from_str(range)
            .map_err(|e| format!("无效 Range: {e}"))?;
        request = request.header(reqwest::header::RANGE, value);
    }
    let mut response = request.send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    let resp_headers = response.headers().clone();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err("响应超过 64 MiB 上限".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let mut builder = tauri::http::Response::builder()
        .status(status.as_u16())
        .header(tauri::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(tauri::http::header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
        .header(tauri::http::header::ACCEPT_RANGES, "bytes");
    for key in [&tauri::http::header::CONTENT_TYPE, &tauri::http::header::CONTENT_RANGE, &tauri::http::header::CONTENT_LENGTH] {
        if let Some(v) = resp_headers.get(key) {
            if let Ok(v) = v.to_str() {
                builder = builder.header(key, v);
            }
        }
    }
    builder.body(bytes).map_err(|e| e.to_string())
}

static HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .expect("reqwest client build")
});

/// 从协议请求 URI 解析查询参数与 Range 头（协议入口薄封装，便于单测）。
pub fn parse_stream_request(uri: &str, range_header: Option<&str>) -> Result<(StreamQuery, Option<String>), String> {
    let url = url::Url::parse(uri).map_err(|e| format!("无效协议 URI: {e}"))?;
    let query = url.query().unwrap_or("");
    let parsed: StreamQuery = serde_urlencoded::from_str(query).map_err(|e| format!("无效查询参数: {e}"))?;
    Ok((parsed, range_header.map(|s| s.to_string())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_query_accepts_encoded_target() {
        let (q, range) = parse_stream_request(
            "http://zplayerstream.localhost/?u=https%3A%2F%2Fwww.ffzy.tv%2Fa.m3u8&r=https%3A%2F%2Fwww.ffzy.tv%2F&a=Mozilla%2F5.0",
            Some("bytes=0-1023"),
        ).unwrap();
        assert_eq!(q.target, "https://www.ffzy.tv/a.m3u8");
        assert_eq!(q.r.as_deref(), Some("https://www.ffzy.tv/"));
        assert_eq!(q.a.as_deref(), Some("Mozilla/5.0"));
        assert_eq!(range.as_deref(), Some("bytes=0-1023"));
    }

    #[test]
    fn parse_query_rejects_missing_target() {
        assert!(parse_stream_request("http://zplayerstream.localhost/?r=x", None).is_err());
    }

    #[test]
    fn validate_rejects_non_http() {
        assert!(validate_target("file:///etc/passwd").is_err());
    }
}
