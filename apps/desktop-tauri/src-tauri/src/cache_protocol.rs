// P4 Task 3B：zplayer-cache 媒体文件服务协议（Tauri 形态）。
// 对齐 Electron cache-protocol-service.js handleCacheProtocol（L51-112）：
// MIME 表逐字照抄、hostname 校验、create_cache_path_resolver 守卫、Range 206/200 全量、
// 全响应带 Access-Control-Allow-Origin: *（跨源 canvas 截图/<img> 依赖；离线播放时
// usePlayerCapture 的 video 源是本协议 origin，无 ACAO 会污染 canvas）。
// URL 形态：Windows WebView2 自定义协议实际为 http://zplayercache.localhost/<percent-encoded
// 逻辑路径段>（同 zplayerstream → zplayerstream.localhost 惯例）。
// 状态码与 Electron 的差异（Phase B prompt 指定）：错误 host / 目录 / 穿越路径 → 400
// （Electron 一律 404）；percent 解码失败 → 404（对齐 decodeURIComponent 抛错被外层
// catch 吃成 404）；文件缺失/读失败 → 404；超 64MiB → 400。
// 读取策略：spawn_blocking 内 std::fs::read 全量缓冲（tokio "fs" feature 未启用且本批
// 不动 Cargo.toml；缓存分片/封面 MB 级——对齐 stream_protocol.rs L49-50 的设计前提），
// metadata 先行预检防把超大文件读进内存。
use std::path::Path;

use url::Url;

/// 服务上限（字节）：与 stream_protocol.rs MAX_RESPONSE_BYTES 同口径（平台 64MiB 窄化）。
const MAX_SERVE_BYTES: u64 = 64 * 1024 * 1024;

/// 合法 host；大小写不敏感。三个形态全部实证（P4 真机验收探针 B 组）：
/// - "localhost"：**wry 0.57.1 Windows `revert_uri_work_around` 的实际落点**——WebView2
///   请求 `http://zplayercache.localhost/x`（toFileUrl 生产形态），wry 以
///   `http://zplayercache.*` 通配 filter 拦截后把 URI 还原成 `zplayercache://localhost/x`
///   再交 handler，host 恰为 `localhost`——真壳实测 canonical 形态全 400 后补；
/// - "zplayercache.localhost"：canonical 形态（部分 WebView2 版本可能直传不过 revert）；
/// - "zplayercache"：裸 host 形态。
const ALLOWED_HOSTS: [&str; 3] = ["localhost", "zplayercache.localhost", "zplayercache"];

/// 协议入口：URI 解析 → resolver 守卫 → 读文件 → MIME/Range 组装响应。
/// root 由调用方（lib.rs 经 ctx.app_handle().path().app_data_dir()/zplayer-cache）注入——
/// 显式参数让整条链路（解码 → 守卫 → 200/206/400/404）可 tempdir 直测。
pub async fn handle_cache_protocol(
    root: &Path,
    uri: &str,
    range_header: Option<&str>,
) -> tauri::http::Response<Vec<u8>> {
    let Ok(url) = Url::parse(uri) else {
        return text_response(400, "协议 URI 解析失败");
    };
    let Some(host) = url.host_str() else {
        return text_response(400, "协议 URI 缺少 host");
    };
    if !ALLOWED_HOSTS.iter().any(|h| host.eq_ignore_ascii_case(h)) {
        return text_response(400, "非本协议 host");
    }
    // 逐段 percent-decode 后以 / 拼回逻辑路径（可带或不带 zplayer-cache/ 前缀，resolver 两形态兼容）
    let Some(logical) = logical_path_from_url_path(url.path()) else {
        // decodeURIComponent 抛错（畸形 % 序列 / 非 UTF-8 字节）→ Electron 外层 catch → 404
        return text_response(404, "Not found");
    };
    let resolver = crate::cache_fs::create_cache_path_resolver(root.to_path_buf());
    let Ok(abs) = resolver.resolve(&logical) else {
        return text_response(400, "非法缓存路径");
    };
    let abs_for_mime = abs.clone();
    match tauri::async_runtime::spawn_blocking(move || load_file_bytes(&abs)).await {
        Ok(LoadOutcome::Loaded(bytes)) => serve_bytes(&abs_for_mime, bytes, range_header),
        Ok(LoadOutcome::Missing) => text_response(404, "Not found"),
        Ok(LoadOutcome::NotAFile) => text_response(400, "缓存路径指向目录"),
        Ok(LoadOutcome::TooLarge) => text_response(400, "文件超过 64MiB 服务上限"),
        Err(_) => text_response(500, "spawn_blocking 失败"),
    }
}

/// 错误响应（对齐 stream_protocol::text_response：text/plain + ACAO；lib.rs root 兜底也用它）。
pub fn text_response(status: u16, body: &str) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header(tauri::http::header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(tauri::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(body.as_bytes().to_vec())
        .unwrap_or_else(|_| tauri::http::Response::builder().status(500).body(Vec::new()).unwrap())
}

/// 组装 206/200：两组都带 Content-Type/Accept-Ranges/ACAO（Electron 头一次构建、
/// Range 分支只追加 Content-Range/Content-Length 同口径）。
fn serve_bytes(abs: &Path, bytes: Vec<u8>, range_header: Option<&str>) -> tauri::http::Response<Vec<u8>> {
    let size = bytes.len() as u64;
    let content_type = mime_from_path(abs);
    // Electron：空串 Range 头按无 Range 处理（'' falsy）→ 200 全量
    let range = range_header.filter(|r| !r.is_empty());
    let (start, end, is_partial) = crate::cache_fs::parse_range_header(range, size);
    if is_partial {
        let slice = bytes[(start as usize)..=(end as usize)].to_vec();
        tauri::http::Response::builder()
            .status(206)
            .header(tauri::http::header::CONTENT_TYPE, content_type)
            .header(tauri::http::header::ACCEPT_RANGES, "bytes")
            .header(tauri::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(tauri::http::header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"))
            .header(tauri::http::header::CONTENT_LENGTH, end - start + 1)
            .body(slice)
            .unwrap_or_else(|_| text_response(500, "响应构建失败"))
    } else {
        tauri::http::Response::builder()
            .status(200)
            .header(tauri::http::header::CONTENT_TYPE, content_type)
            .header(tauri::http::header::ACCEPT_RANGES, "bytes")
            .header(tauri::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(tauri::http::header::CONTENT_LENGTH, size)
            .body(bytes)
            .unwrap_or_else(|_| text_response(500, "响应构建失败"))
    }
}

enum LoadOutcome {
    Loaded(Vec<u8>),
    /// 不存在 / 读失败（Electron 外层 catch 一律 404；读失败按不可服务处理）
    Missing,
    /// stat 通过但指向目录（prompt 指定 400；Electron !isFile → 404）
    NotAFile,
    TooLarge,
}

fn load_file_bytes(abs: &Path) -> LoadOutcome {
    let Ok(meta) = std::fs::metadata(abs) else {
        return LoadOutcome::Missing;
    };
    if !meta.is_file() {
        return LoadOutcome::NotAFile;
    }
    // metadata 预检：防把 >64MiB 文件整读进内存（读后再复核防读期间被追加）
    if meta.len() > MAX_SERVE_BYTES {
        return LoadOutcome::TooLarge;
    }
    let Ok(bytes) = std::fs::read(abs) else {
        return LoadOutcome::Missing;
    };
    if bytes.len() as u64 > MAX_SERVE_BYTES {
        return LoadOutcome::TooLarge;
    }
    LoadOutcome::Loaded(bytes)
}

/// URL path → 逻辑路径：剥空段（前导/重复斜杠，空段对 path.resolve 是无操作，与
/// JS replace(/^\/+/, '') 同效），逐段 percent-decode 后以 / 拼回。
/// 任意一段解码失败（畸形 % / 非 UTF-8）→ None（调用方 404）。
fn logical_path_from_url_path(path: &str) -> Option<String> {
    let mut decoded: Vec<String> = Vec::new();
    for segment in path.split('/').filter(|s| !s.is_empty()) {
        decoded.push(percent_decode_segment(segment)?);
    }
    Some(decoded.join("/"))
}

/// 逐段 percent-decode（decodeURIComponent 同语义：畸形 % 序列 / 非 UTF-8 → None；
/// '+' 不解码为空格——那是 application/x-www-form-urlencoded 的规则）。
fn percent_decode_segment(segment: &str) -> Option<String> {
    let bytes = segment.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hi = hex_val(*bytes.get(i + 1)?)?;
            let lo = hex_val(*bytes.get(i + 2)?)?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// MIME 表照抄 cache-protocol-service.js CACHE_MIME（扩展名小写匹配；未知 → octet-stream；
/// 注意 .mp3 不在 Electron 表内 → 同样 octet-stream，勿凭空加行）。
fn mime_from_path(path: &Path) -> &'static str {
    let ext = path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "m3u8" => "application/vnd.apple.mpegurl",
        "ts" => "video/mp2t",
        "html" | "htm" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::{handle_cache_protocol, logical_path_from_url_path, mime_from_path, percent_decode_segment, MAX_SERVE_BYTES};
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU32, Ordering};

    fn unique_temp_dir(tag: &str) -> PathBuf {
        static SEQ: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "zplayer-cacheproto-{}-{}-{}-{}",
            tag,
            std::process::id(),
            crate::cache_fs::now_millis(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_file(path: &Path, content: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn test_bytes(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    fn header<'r>(resp: &'r tauri::http::Response<Vec<u8>>, name: &str) -> String {
        resp.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string()
    }

    fn serve(root: &Path, path_in_uri: &str, range: Option<&str>) -> tauri::http::Response<Vec<u8>> {
        let uri = format!("http://zplayercache.localhost{path_in_uri}");
        tauri::async_runtime::block_on(handle_cache_protocol(root, &uri, range))
    }

    /// wry 0.57.1 Windows revert 后 handler 实际收到的形态（真机探针 B 组实证）：
    /// `http://zplayercache.localhost/x` → `zplayercache://localhost/x`。
    fn serve_reverted(root: &Path, path_in_uri: &str, range: Option<&str>) -> tauri::http::Response<Vec<u8>> {
        let uri = format!("zplayercache://localhost{path_in_uri}");
        tauri::async_runtime::block_on(handle_cache_protocol(root, &uri, range))
    }

    // ── MIME 表 ──

    #[test]
    fn mime_table_matches_electron() {
        let cases: &[(&str, &str)] = &[
            ("seg.m3u8", "application/vnd.apple.mpegurl"),
            ("seg.ts", "video/mp2t"),
            ("seg.TS", "video/mp2t"),
            ("a.mp4", "video/mp4"),
            ("a.webm", "video/webm"),
            ("poster.jpg", "image/jpeg"),
            ("poster.jpeg", "image/jpeg"),
            ("poster.png", "image/png"),
            ("i.webp", "image/webp"),
            ("i.gif", "image/gif"),
            ("i.svg", "image/svg+xml"),
            ("page.html", "text/html; charset=utf-8"),
            ("page.htm", "text/html; charset=utf-8"),
            ("app.js", "text/javascript; charset=utf-8"),
            ("s.css", "text/css; charset=utf-8"),
            ("d.json", "application/json; charset=utf-8"),
            ("f.woff2", "font/woff2"),
            ("f.woff", "font/woff"),
            ("f.ttf", "font/ttf"),
            // .mp3 不在 Electron 表内 → octet-stream（勿凭空加行）
            ("a.mp3", "application/octet-stream"),
            ("no-ext", "application/octet-stream"),
            ("unknown.xyz", "application/octet-stream"),
        ];
        for (file, expected) in cases {
            assert_eq!(mime_from_path(Path::new(file)), *expected, "{file}");
        }
    }

    // ── percent 解码 / 逻辑路径拼装 ──

    #[test]
    fn percent_decode_handles_ascii_utf8_and_rejects_malformed() {
        assert_eq!(percent_decode_segment("video").as_deref(), Some("video"));
        assert_eq!(percent_decode_segment("%E7%AC%AC%E4%B8%80%E9%9B%86").as_deref(), Some("第一集"));
        assert_eq!(percent_decode_segment("a%20b").as_deref(), Some("a b"));
        // '+' 不按表单规则解码
        assert_eq!(percent_decode_segment("a+b").as_deref(), Some("a+b"));
        // %2F 解码为 '/'（与 Electron 先整串 decode 后按分隔符切的最终串等价）
        assert_eq!(percent_decode_segment("a%2Fb").as_deref(), Some("a/b"));
        // 畸形序列 / 非 UTF-8 → None（调用方 404，对齐 decodeURIComponent 抛错）
        assert_eq!(percent_decode_segment("a%G1"), None);
        assert_eq!(percent_decode_segment("trailing%"), None);
        assert_eq!(percent_decode_segment("cut%2"), None);
        assert_eq!(percent_decode_segment("%FF"), None);
    }

    #[test]
    fn logical_path_strips_leading_and_empty_segments() {
        assert_eq!(logical_path_from_url_path("/video/seg.ts").as_deref(), Some("video/seg.ts"));
        assert_eq!(logical_path_from_url_path("//video//seg.ts").as_deref(), Some("video/seg.ts"));
        assert_eq!(logical_path_from_url_path("/video/a%20b/c.png").as_deref(), Some("video/a b/c.png"));
        // 畸形编码逐段失败 → None
        assert_eq!(logical_path_from_url_path("/video/%zz/x.ts"), None);
    }

    // ── 整链：解码 → resolver → 读文件 → Range ──

    #[test]
    fn serve_full_file_200() {
        let root = unique_temp_dir("full");
        let data = test_bytes(1000);
        make_file(&root.join("video").join("seg.ts"), &data);
        let resp = serve(&root, "/video/seg.ts", None);
        assert_eq!(resp.status(), 200);
        assert_eq!(header(&resp, "content-type"), "video/mp2t");
        assert_eq!(header(&resp, "accept-ranges"), "bytes");
        assert_eq!(header(&resp, "access-control-allow-origin"), "*");
        assert_eq!(header(&resp, "content-length"), "1000");
        assert_eq!(*resp.body(), data);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn serve_range_206_suffix_and_malformed_fallback() {
        let root = unique_temp_dir("range");
        let data = test_bytes(1000);
        make_file(&root.join("video").join("seg.ts"), &data);
        // bytes=10-19
        let resp = serve(&root, "/video/seg.ts", Some("bytes=10-19"));
        assert_eq!(resp.status(), 206);
        assert_eq!(header(&resp, "content-range"), "bytes 10-19/1000");
        assert_eq!(header(&resp, "content-length"), "10");
        assert_eq!(*resp.body(), data[10..20]);
        // suffix bytes=-100 → 最后 100 字节
        let resp = serve(&root, "/video/seg.ts", Some("bytes=-100"));
        assert_eq!(resp.status(), 206);
        assert_eq!(header(&resp, "content-range"), "bytes 900-999/1000");
        assert_eq!(*resp.body(), data[900..]);
        // suffix 超长 → 全文件仍 206
        let resp = serve(&root, "/video/seg.ts", Some("bytes=-5000"));
        assert_eq!(resp.status(), 206);
        assert_eq!(header(&resp, "content-range"), "bytes 0-999/1000");
        // start 越界 / 畸形 → 200 全量（parse_range_header false 臂）
        let resp = serve(&root, "/video/seg.ts", Some("bytes=2000-"));
        assert_eq!(resp.status(), 200);
        assert_eq!(resp.body().len(), 1000);
        let resp = serve(&root, "/video/seg.ts", Some("bytes=zz"));
        assert_eq!(resp.status(), 200);
        // 空串 Range 头按无 Range 处理（Electron '' falsy 口径）
        let resp = serve(&root, "/video/seg.ts", Some(""));
        assert_eq!(resp.status(), 200);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn serve_prefix_convention_and_non_ascii_filename() {
        let root = unique_temp_dir("prefix");
        let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A];
        // 逻辑路径带 zplayer-cache/ 前缀（既有约定，磁盘上多套一层）
        make_file(&root.join("zplayer-cache").join("music").join("cover.png"), &png);
        let resp = serve(&root, "/zplayer-cache/music/cover.png", None);
        assert_eq!(resp.status(), 200);
        assert_eq!(header(&resp, "content-type"), "image/png");
        assert_eq!(*resp.body(), png);
        // 非 ASCII 文件名（percent-encoded UTF-8 段）
        let seg = test_bytes(64);
        make_file(&root.join("video").join("第一集.png"), &seg);
        let resp = serve(&root, "/video/%E7%AC%AC%E4%B8%80%E9%9B%86.png", None);
        assert_eq!(resp.status(), 200);
        assert_eq!(*resp.body(), seg);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn serve_host_check() {
        let root = unique_temp_dir("host");
        let data = b"ok";
        make_file(&root.join("video").join("a.ts"), data);
        // 错误 host → 400（prompt 指定；Electron 是 404）
        let uri = "http://evil.localhost/video/a.ts";
        let resp = tauri::async_runtime::block_on(handle_cache_protocol(&root, uri, None));
        assert_eq!(resp.status(), 400);
        // 裸 zplayercache host 放行
        let uri = "http://zplayercache/video/a.ts";
        let resp = tauri::async_runtime::block_on(handle_cache_protocol(&root, uri, None));
        assert_eq!(resp.status(), 200);
        assert_eq!(*resp.body(), data);
        // wry revert 后实际形态（真机探针 B 组实证）：zplayercache://localhost/x 必须 200
        let resp = serve_reverted(&root, "/video/a.ts", None);
        assert_eq!(resp.status(), 200, "reverted host=localhost form must be allowed");
        assert_eq!(*resp.body(), data);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn serve_missing_directory_and_traversal() {
        let root = unique_temp_dir("guard");
        let data = test_bytes(100);
        make_file(&root.join("video").join("seg.ts"), &data);
        // 缺失 → 404
        assert_eq!(serve(&root, "/video/nope.ts", None).status(), 404);
        // 目录 → 400（prompt 指定；Electron !isFile → 404）
        fs::create_dir_all(root.join("video").join("subdir")).unwrap();
        assert_eq!(serve(&root, "/video/subdir", None).status(), 400);
        // 编码穿越（%2e%2e）：WHATWG URL 解析器把单/双点路径段（含 %2e 形态）一并归一化吃掉，
        // 落回 root 内路径 → 不存在即 404；resolver 对 `..` 逃逸的拒绝（400 臂）由
        // cache_fs 单测直锁——URL 归一化 + resolver 守卫构成双层防线（第二层防未来
        // 调用方绕过 URL 解析直接传逻辑路径）。
        assert_eq!(serve(&root, "/video/%2e%2e/%2e%2e/steal.txt", None).status(), 404);
        // 裸 .. 段同样在 URL 解析层归一化 → 落回 root 内文件（穿越在 URL 层即被中和）
        let resp = serve(&root, "/../video/seg.ts", None);
        assert_eq!(resp.status(), 200);
        assert_eq!(*resp.body(), data);
        // URI 整体解析失败 → 400
        let resp = tauri::async_runtime::block_on(handle_cache_protocol(&root, "not a uri at all", None));
        assert_eq!(resp.status(), 400);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn serve_decode_failure_404() {
        let root = unique_temp_dir("decode");
        // %zz 畸形编码 → 404（对齐 decodeURIComponent 抛错 → catch 404）
        assert_eq!(serve(&root, "/video/%zz.ts", None).status(), 404);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn serve_empty_file_and_range_falls_back_full() {
        let root = unique_temp_dir("empty");
        make_file(&root.join("video").join("empty.ts"), b"");
        let resp = serve(&root, "/video/empty.ts", None);
        assert_eq!(resp.status(), 200);
        assert_eq!(header(&resp, "content-length"), "0");
        assert!(resp.body().is_empty());
        // 空文件任何 Range 不可满足 → 200 全量（非 206）
        let resp = serve(&root, "/video/empty.ts", Some("bytes=0-"));
        assert_eq!(resp.status(), 200);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn load_file_bytes_enforces_size_limit_without_reading() {
        // 64MiB+1（set_len 稀疏文件）：metadata 预检先于 read，TooLarge 且不实际分配 64MiB 内存
        let root = unique_temp_dir("limit");
        let big = root.join("big.ts");
        let file = fs::File::create(&big).unwrap();
        file.set_len(MAX_SERVE_BYTES + 1).unwrap();
        drop(file);
        assert!(matches!(super::load_file_bytes(&big), super::LoadOutcome::TooLarge));
        // 边界内正常读出
        let small = root.join("small.ts");
        make_file(&small, b"abc");
        assert!(matches!(super::load_file_bytes(&small), super::LoadOutcome::Loaded(ref b) if b == b"abc"));
        let _ = fs::remove_dir_all(&root);
    }
}
