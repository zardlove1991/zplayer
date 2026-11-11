// P3 媒体资源桥：zplayerstream 自定义协议（Windows 形态 http://zplayerstream.localhost）。
// hls.js/flv.js 的媒体请求（m3u8/分片）走 WebView 网络栈会被 CORS 拦截（源站无 ACAO，
// Tauri 无 Electron 的 session.webRequest 注入）——统一改写为本协议，由 Rust reqwest
// 代取并流式回传。Range 透传（seek/byte-range 分片）、Referer/UA 由 JS 侧按 host-policy
// 查询后经查询参数注入（策略单一事实源留在 desktop-ui，不建第三份策略表）。
use serde::Deserialize;
use std::sync::LazyLock;

const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;
/// 缺省 UA：对齐 http_cmd.rs 的口径（m.lrts.me 等上游对无 UA 请求 500/403 实测；
/// reqwest 缺省完全不发 UA 头，比非浏览器 UA 更糟）。显式 a 参数仍优先。
const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Deserialize)]
pub struct StreamQuery {
    /// 目标媒体 URL（http/https，encodeURIComponent 编码）
    #[serde(rename = "u")]
    pub target: String,
    /// 按 host-policy 注入的 Referer（可选）
    #[serde(default)]
    pub r: Option<String>,
    /// 按 host-policy 注入的 User-Agent（可选，缺省补 Chrome UA 对齐 Electron 渲染层身份）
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
        .request(reqwest::Method::GET, url.clone())
        .timeout(std::time::Duration::from_millis(30000));
    // UA 缺省补 Chrome UA：reqwest 缺省完全不发 UA 头（比非浏览器 UA 更糟），m.lrts.me
    // 等验 UA 的上游对无 UA 请求 500/403 实测；Electron 渲染层 fetch 自带 Chromium UA，
    // 双壳媒体请求身份对齐。显式 a 参数（host-policy 行配置）仍优先。
    let ua = query.a.clone().unwrap_or_else(|| DEFAULT_UA.to_string());
    let value = reqwest::header::HeaderValue::from_str(&ua)
        .map_err(|e| format!("无效 UA: {e}"))?;
    request = request.header(reqwest::header::USER_AGENT, value);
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
    let content_type = resp_headers
        .get(tauri::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    // m3u8 清单判定：content-type / 路径级 .m3u8（大小写不敏感、query 剥离）/ 首块
    // #EXTM3U 内容嗅探，三重兜底（审计 P1：ffzy share/<hex> 无后缀且 content-type
    // 不可信的清单形态靠嗅探兜住，勿只信 URL/头）。
    // 相对 URI 重写为绝对，base = 重定向后的最终 URL（审计 P1：签名 URL 302 到 CDN
    // 边缘节点是常态，用重定向前 URL 当 base 会把分片绝对化到错误 host → 404）。
    // 广告过滤改写后的相对 URI（url_N/xx）经 hls.js 相对解析落在代理自身上（自代理
    // 递归），必须在代理侧打平——所有 m3u8 代理的标配。
    let ct_lower = content_type.as_deref().unwrap_or("").to_ascii_lowercase();
    let path_is_m3u8 = url.path().to_ascii_lowercase().ends_with(".m3u8");
    let sniffed = sniff_extm3u(&bytes);
    let mut rewritten = false;
    if ct_lower.contains("mpegurl") || path_is_m3u8 || sniffed {
        let base = response.url().clone();
        let body = String::from_utf8_lossy(&bytes).into_owned();
        let absolutized = absolutize_m3u8(&body, &base);
        if absolutized.as_bytes() != bytes {
            bytes = absolutized.into_bytes();
            rewritten = true;
        }
    }
    let mut builder = tauri::http::Response::builder()
        .status(status.as_u16())
        .header(tauri::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(tauri::http::header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
        .header(tauri::http::header::ACCEPT_RANGES, "bytes");
    // 改写过的清单不透传上游 CONTENT_LENGTH/CONTENT_RANGE（审计 P1：绝对化只加长 body，
    // 按声明长度交付会被 WebView2 截断 → hls.js 拿到半截清单；未改写响应原样透传）。
    let header_keys: [tauri::http::HeaderName; 3] = [
        tauri::http::header::CONTENT_TYPE,
        tauri::http::header::CONTENT_RANGE,
        tauri::http::header::CONTENT_LENGTH,
    ];
    for key in header_keys {
        if rewritten && key != tauri::http::header::CONTENT_TYPE {
            continue;
        }
        if let Some(v) = resp_headers.get(&key) {
            if let Ok(v) = v.to_str() {
                builder = builder.header(key, v);
            }
        }
    }
    builder.body(bytes).map_err(|e| e.to_string())
}

/// 清单 tag 行（`#EXT-X-KEY`/`#EXT-X-MAP`/`#EXT-X-MEDIA`/`#EXT-X-I-FRAME-STREAM-INF` 等）
/// 的 `URI="..."` 属性相对地址 → 绝对地址（与分片行同语义：join 成功绝对化、失败原样、
/// 空 URI 原样）。手写扫描不引 regex 依赖；`URI` 是 HLS 属性清单里唯一带引号地址的
/// 常规属性名，对整行全局替换安全。AES-128 加密源 + 相对 key URI 在代理域下若不重写，
/// hls.js 会把 key 解析到 zplayerstream.localhost 错误路径。
fn absolutize_uri_attrs(line: &str, base: &url::Url) -> String {
    const MARK: &str = "URI=\"";
    if !line.contains(MARK) {
        return line.to_string();
    }
    let mut out = String::with_capacity(line.len() + 64);
    let mut rest = line;
    while let Some(idx) = rest.find(MARK) {
        let head_end = idx + MARK.len();
        out.push_str(&rest[..head_end]);
        let tail = &rest[head_end..];
        let end = match tail.find('"') {
            Some(e) => e,
            None => {
                // 引号不闭合：非正常清单形态，原样收尾
                out.push_str(tail);
                rest = "";
                break;
            }
        };
        let uri = &tail[..end];
        if uri.is_empty() {
            out.push_str(uri);
        } else {
            match base.join(uri) {
                Ok(abs) => out.push_str(abs.as_str()),
                Err(_) => out.push_str(uri),
            }
        }
        out.push('"');
        rest = &tail[end + 1..];
    }
    out.push_str(rest);
    out
}

/// m3u8 清单相对 URI → 绝对 URI（base = 真实上游清单 URL）。
/// 行级处理：`#` 开头 tag 行保留结构，仅把 `URI="..."` 属性内的相对地址绝对化
/// （绝对 URI 经 join 幂等原样）；其余非空行按 url join 解析。
fn absolutize_m3u8(body: &str, base: &url::Url) -> String {
    let mut out = String::with_capacity(body.len() + 512);
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push_str(line);
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            out.push_str(&absolutize_uri_attrs(line, base));
            out.push('\n');
            continue;
        }
        match base.join(trimmed) {
            Ok(abs) => {
                out.push_str(abs.as_str());
                out.push('\n');
            }
            Err(_) => {
                out.push_str(line);
                out.push('\n');
            }
        }
    }
    out
}

/// 首块 #EXTM3U 内容嗅探（剥 BOM、容忍前导空白，只看前 64 字节）。
/// TS 分片首字节 0x47、mp4 是 ftyp box，误判面为零。
fn sniff_extm3u(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(64)];
    let head = head.strip_prefix(&[0xEF_u8, 0xBB, 0xBF][..]).unwrap_or(head);
    match std::str::from_utf8(head) {
        Ok(s) => s.trim_start().starts_with("#EXTM3U"),
        Err(_) => false,
    }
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

    #[test]
    fn absolutize_resolves_relative_uris_against_final_base() {
        let base = url::Url::parse("http://cdn-edge.example/x/live.m3u8").unwrap();
        let body = "#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST\n";
        let out = absolutize_m3u8(body, &base);
        assert!(out.contains("http://cdn-edge.example/x/seg0.ts"));
        assert!(out.contains("#EXTINF:6.0,"));
        assert!(out.contains("#EXT-X-ENDLIST"));
    }

    #[test]
    fn absolutize_preserves_absolute_and_join_failures() {
        let base = url::Url::parse("http://cdn.example/a/b.m3u8").unwrap();
        let body = "#EXTM3U\nhttps://other.example/s.ts\n:not%20a%url\n";
        let out = absolutize_m3u8 (body, &base);
        assert!(out.contains("https://other.example/s.ts"));
        assert!(out.contains(":not%20a%url"));
    }

    #[test]
    fn absolutize_rewrites_relative_key_uri_and_keeps_siblings() {
        let base = url::Url::parse("http://cdn.example/a/b.m3u8").unwrap();
        let body = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\",IV=0x9C7DB87785CBD0B632AD549B44BC47E9\nseg0.ts\n#EXT-X-ENDLIST\n";
        let out = absolutize_m3u8(body, &base);
        assert!(out.contains("URI=\"http://cdn.example/a/key.bin\""), "relative key URI resolved against manifest base");
        assert!(out.contains("IV=0x9C7DB87785CBD0B632AD549B44BC47E9"), "attributes after URI untouched");
        assert!(out.contains("#EXT-X-ENDLIST"));
    }

    #[test]
    fn absolutize_preserves_absolute_and_empty_key_uri() {
        let base = url::Url::parse("http://cdn.example/a/b.m3u8").unwrap();
        let body = "#EXT-X-KEY:METHOD=NONE\n#EXT-X-MAP:URI=\"https://other.example/init.mp4\"\n#EXT-X-KEY:METHOD=AES-128,URI=\"\"\n#EXT-X-KEY:URI=\":not%20a%url\"\n";
        let out = absolutize_m3u8(body, &base);
        assert!(out.contains("URI=\"https://other.example/init.mp4\""), "absolute URI untouched");
        assert!(out.contains("URI=\"\""), "empty URI untouched");
        // url crate 对 `:x` 形态的 join 实际可成功（绝对化后仍含原文）——只断言
        // 异常值不 panic 且行结构保留，不硬编码 join 结果。
        assert!(out.contains("not%20a%url"), "weird URI handled without panic");
        assert!(out.contains("#EXT-X-KEY"), "tag structure kept");
    }

    #[test]
    fn sniff_accepts_bom_and_indent_and_rejects_ts_and_html() {
        let bom = [0xEF_u8, 0xBB, 0xBF];
        let m = b"#EXTM3U\nseg0.ts\n".to_vec();
        let mut with_bom = bom.to_vec();
        with_bom.extend_from_slice(&m);
        assert!(sniff_extm3u(&with_bom));
        assert!(sniff_extm3u(b"\n\n#EXTM3U\n"));
        assert!(!sniff_extm3u(b"\x47\x40\x00\x10 rest-of-ts-packet"));
        assert!(!sniff_extm3u(b"<html><body>403</body></html>"));
    }

    #[test]
    fn path_check_strips_query_and_case_insensitive() {
        let u = url::Url::parse("https://h/x/live.M3U8?sign=abc").unwrap();
        assert!(u.path().to_ascii_lowercase().ends_with(".m3u8"));
        let u2 = url::Url::parse("https://h/share/abc123def4").unwrap();
        assert!(!u2.path().to_ascii_lowercase().ends_with(".m3u8"));
    }
}
