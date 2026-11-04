use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;
use url::Url;

const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Deserialize)]
pub struct ProbeHttpInput {
    pub url: String,
    pub method: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ProbeHttpOutput {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
}

pub fn validate_probe_url(raw: &str) -> Result<Url, String> {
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
pub async fn probe_http(input: ProbeHttpInput) -> Result<ProbeHttpOutput, String> {
    let url = validate_probe_url(&input.url)?;
    let method = input.method.unwrap_or_else(|| "GET".into()).to_uppercase();
    if !matches!(method.as_str(), "GET" | "HEAD" | "POST") {
        return Err("探针仅允许 GET/HEAD/POST".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.request(
        reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?,
        url,
    );
    for (name, value) in input.headers.unwrap_or_default() {
        if matches!(name.to_ascii_lowercase().as_str(), "host" | "content-length" | "connection" | "transfer-encoding" | "upgrade") {
            return Err(format!("探针禁止请求头: {name}"));
        }
        // reqwest header() 的 bound 是 HeaderName: TryFrom<K>，动态字符串必须显式解析，
        // 不能直接传 &String（顺带把非可见 ASCII 的值挡在校验层）。
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|e| format!("无效请求头名称 {name}: {e}"))?;
        let header_value = reqwest::header::HeaderValue::from_str(&value)
            .map_err(|e| format!("无效请求头值 {name}: {e}"))?;
        request = request.header(header_name, header_value);
    }
    if let Some(body) = input.body {
        request = request.body(body);
    }
    let mut response = request.send().await.map_err(|e| e.to_string())?;
    let status = response.status().as_u16();
    let headers = response.headers().iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("<binary>").to_string()))
        .collect();
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if body.len() + chunk.len() > MAX_BODY_BYTES {
            return Err("探针响应超过 2 MiB".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(ProbeHttpOutput { status, headers, body: String::from_utf8_lossy(&body).into_owned() })
}

#[cfg(test)]
mod tests {
    use super::validate_probe_url;

    #[test]
    fn accepts_https_url() {
        assert!(validate_probe_url("https://example.com/api").is_ok());
    }

    #[test]
    fn rejects_non_http_and_userinfo() {
        assert!(validate_probe_url("file:///etc/passwd").is_err());
        assert!(validate_probe_url("https://user:pass@example.com").is_err());
    }
}
