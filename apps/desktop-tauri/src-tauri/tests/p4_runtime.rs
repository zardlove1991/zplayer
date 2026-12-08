// P4 动态运行时验证（tests/p4_runtime.rs）——前几轮审核全是静态读码，这轮真起服务实测核心逻辑。
// 手段：std::net::TcpListener 起 127.0.0.1:0 随机端口假 HTTP 服务器（手写最小 HTTP 响应，
// 支持 Range 探测 / 分批慢发 / 断连检测）+ 直调生产命令函数（http_cmd / cache_cmd）。
// 零外部依赖、零联网（只连 127.0.0.1 随机端口，不碰真实 DNS——127.0.0.1 是 IP 字面量，
// ToSocketAddrs 直解不出网）。
//
// 覆盖面（对应任务六条断言）：
// 1. 前缀模式跨阈值 chunk 截断（审核修复回归：先截再 break，防跨阈值 chunk 丢成空串）
// 2. 前缀断流验证（读够 64KB 即 drop response → 服务器侧观察到客户端断开，远小于全量）
// 3. 非前缀模式 maxBodyBytes 拦截（clamp 最低 1KB 拦 10KB 响应，Err 含「上限」）
// 4. channel_speed_test 对本地 server（{ok, latency, ipVersion:"IPv4"} + Range: bytes=0-1 + 缺省 UA；
//    404 → ok:false + error 含 "HTTP 404"）
// 5. cancel_key 取消竞态（20ms 后 http_fetch_cancel，~30ms 返回 Err("cancelled…") 而非等 10 批发完）
// 6. cache 命令层经 tauri::test::mock_app 直调：write→read→exists 往返 + 穿越拒绝 + remove 清理
//
// 只能真机（GUI/WebView2）覆盖的边界在文件尾注释登记。

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::Manager;
use zplayer_desktop_tauri_lib::cache_cmd as cache;
use zplayer_desktop_tauri_lib::cache_fs::now_millis;
use zplayer_desktop_tauri_lib::http_cmd::{channel_speed_test, http_fetch, http_fetch_cancel, HttpFetchInput};

// ─────────────────────── 假 HTTP 服务器（手写最小实现） ───────────────────────

/// 一条连接的处理回调：拿到流 + 已解析的请求头（键小写）。
type ConnHandler = Arc<dyn Fn(&mut TcpStream, &HashMap<String, String>) + Send + Sync>;

/// 绑 127.0.0.1:0 随机端口起服务器，每连接一线程跑 handler。端口由系统分配（不硬编码）。
fn spawn_fake_server(handler: ConnHandler) -> u16 {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind 127.0.0.1:0");
    let port = listener.local_addr().expect("local addr").port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let handler = handler.clone();
            std::thread::spawn(move || {
                let _ = stream.set_nodelay(true);
                if let Some(headers) = read_request_head(&mut stream) {
                    handler(&mut stream, &headers);
                    let _ = stream.shutdown(std::net::Shutdown::Both);
                }
            });
        }
    });
    port
}

/// 读请求头（读到 \r\n\r\n 为止；测试只用 GET 无 body，头后无内容需要消费）。
fn read_request_head(stream: &mut TcpStream) -> Option<HashMap<String, String>> {
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut tmp = [0u8; 1024];
    loop {
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..end]).into_owned();
            let mut headers = HashMap::new();
            for line in head.split("\r\n").skip(1) {
                if let Some((name, value)) = line.split_once(':') {
                    headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
                }
            }
            return Some(headers);
        }
        match stream.read(&mut tmp) {
            Ok(0) | Err(_) => return None,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
        }
        if buf.len() > 64 * 1024 {
            return None;
        }
    }
}

/// 写最小响应头（Connection: close；Content-Length 缺省不给——分批慢发配合已知长度语义由调用方传）。
fn write_head(stream: &mut TcpStream, status: u16, content_length: Option<usize>, extra: &[(&str, &str)]) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        206 => "Partial Content",
        404 => "Not Found",
        _ => "OK",
    };
    let mut head = format!("HTTP/1.1 {status} {reason}\r\n");
    if let Some(len) = content_length {
        head.push_str(&format!("Content-Length: {len}\r\n"));
    }
    for (k, v) in extra {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("Connection: close\r\n\r\n");
    stream.write_all(head.as_bytes())
}

/// 非阻塞探测对端是否已断开：FIN → Ok(0)；RST → Err；无数据 → WouldBlock（仍连接）。
/// 用于断流验证：服务器每批写之间探一次，客户端 drop response 关连接后被探到。
fn probe_disconnected(stream: &mut TcpStream) -> bool {
    if stream.set_nonblocking(true).is_err() {
        return false;
    }
    let mut probe = [0u8; 16];
    let result = stream.read(&mut probe);
    let _ = stream.set_nonblocking(false);
    match result {
        Ok(0) => true,
        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => false,
        Err(_) => true,
        Ok(_) => false, // 客户端不应再发应用数据
    }
}

/// HttpFetchInput 全字段构造器（测试里按需改个别字段）。
fn fetch_input(url: String) -> HttpFetchInput {
    HttpFetchInput {
        url,
        method: "GET".into(),
        headers: HashMap::new(),
        body: None,
        timeout_ms: 8000,
        response_type: None,
        user_agent: None,
        max_body_bytes: None,
        max_read_bytes: None,
        cancel_key: None,
        // 集成测试走直连（不探测本地代理，避免 CI 环境白扫端口）
        use_proxy: false,
    }
}

// ─────────────────────── 1. 前缀模式跨阈值 chunk 截断 ───────────────────────

/// 审核修复回归：上游忽略 Range 回 200 整包（200KB 单批），客户端 max_read_bytes=64KB
/// 必须把跨阈值 chunk「先截再 break」——data 恰好 64KB（不是空串不是 200KB），
/// bytes_read ≥ 阈值（含整 chunk 计数），final_url 回传。
#[tokio::test(flavor = "multi_thread")]
async fn prefix_mode_truncates_cross_threshold_chunk() {
    const TOTAL: usize = 200 * 1024;
    const LIMIT: u64 = 64 * 1024;
    let port = spawn_fake_server(Arc::new(|stream, _headers| {
        let body = vec![b'x'; TOTAL];
        let _ = write_head(stream, 200, Some(TOTAL), &[("Content-Type", "text/plain")]);
        let _ = stream.write_all(&body); // 单批整发；reqwest 收到的 chunk 粒度由 TCP 分帧决定
    }));

    let mut input = fetch_input(format!("http://127.0.0.1:{port}/prefix"));
    input.max_read_bytes = Some(LIMIT);
    let out = http_fetch(input).await.expect("prefix fetch 应成功");

    assert_eq!(out.status_code, 200);
    let text = out
        .data
        .as_str()
        .expect("前缀模式 data 必须是文本直通串（跳过 JSON 嗅探）");
    assert_eq!(text.len(), 64 * 1024, "截断到恰好 64KB：不是空串也不是 200KB 全量");
    assert!(text.chars().all(|c| c == 'x'), "内容必须是响应前缀本身");
    let bytes_read = out.bytes_read.expect("bytes_read 必须回传");
    assert!(bytes_read >= LIMIT, "bytes_read ≥ 阈值（跨阈值 chunk 整体计数后截断）: {bytes_read}");
    let final_url = out.final_url.expect("final_url 必须回传");
    assert!(final_url.contains(&format!("127.0.0.1:{port}")), "final_url: {final_url}");
    println!("[prefix-truncate] status=200 data_len={} bytes_read={bytes_read} final_url={final_url}", text.len());
}

// ─────────────────────── 2. 前缀断流验证 ───────────────────────

/// 断流语义实测：服务器 2MB 分 128 批 × 16KB 慢发（批间 20ms），客户端读够 64KB 即 drop
/// response → 服务器侧必须观察到客户端断开（FIN/RST），实发字节数远小于全量
/// （reqwest 0.12 Response 无 Drop/drain 逻辑——drop 即关连接，本轮源码核对 + 此实测双确认）。
#[tokio::test(flavor = "multi_thread")]
async fn prefix_mode_cuts_server_stream() {
    const BATCH: usize = 16 * 1024;
    const BATCHES: usize = 128; // 2MB 全量
    const BATCH_DELAY_MS: u64 = 20;

    let bytes_sent = Arc::new(AtomicU64::new(0));
    let disconnected = Arc::new(AtomicBool::new(false));
    let done = Arc::new(AtomicBool::new(false));
    let (bs, dc, dn) = (bytes_sent.clone(), disconnected.clone(), done.clone());

    let port = spawn_fake_server(Arc::new(move |stream, _headers| {
        let total = BATCH * BATCHES;
        if write_head(stream, 200, Some(total), &[("Content-Type", "application/octet-stream")]).is_err() {
            dn.store(true, Ordering::SeqCst);
            return;
        }
        let batch = vec![b'y'; BATCH];
        let mut sent: u64 = 0;
        for _ in 0..BATCHES {
            if probe_disconnected(stream) {
                dc.store(true, Ordering::SeqCst);
                break;
            }
            if stream.write_all(&batch).is_err() {
                dc.store(true, Ordering::SeqCst);
                break;
            }
            sent += BATCH as u64;
            bs.store(sent, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(BATCH_DELAY_MS));
        }
        bs.store(sent, Ordering::SeqCst);
        dn.store(true, Ordering::SeqCst);
    }));

    let mut input = fetch_input(format!("http://127.0.0.1:{port}/big"));
    input.max_read_bytes = Some(64 * 1024);
    let out = http_fetch(input).await.expect("prefix fetch 应成功");
    assert_eq!(out.status_code, 200);
    assert_eq!(out.data.as_str().map(|s| s.len()), Some(64 * 1024), "截断正确性");

    // 等 server handler 收尾（检测到断开或写完全部）
    let deadline = Instant::now() + Duration::from_secs(8);
    while !done.load(Ordering::SeqCst) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(done.load(Ordering::SeqCst), "server handler 8s 内未收尾");
    assert!(
        disconnected.load(Ordering::SeqCst),
        "server 必须观察到客户端提前断开（断流语义）；若此断言失败，reqwest 可能在 drop 时未断连而是排空了响应体"
    );
    let sent = bytes_sent.load(Ordering::SeqCst);
    assert!(sent >= 64 * 1024, "server 至少推过 64KB 才可能触发截断: sent={sent}");
    assert!(
        sent < 1024 * 1024,
        "断流必须远小于 2MB 全量（实发 {sent} / 2097152）"
    );
    println!(
        "[prefix-cut] 实发 {sent} / {} 字节（{:.1}% 全量），server 观察到客户端断开: {}",
        BATCH * BATCHES,
        (sent as f64 / (BATCH * BATCHES) as f64) * 100.0,
        disconnected.load(Ordering::SeqCst)
    );
}

// ─────────────────────── 3. 非前缀模式 maxBodyBytes 拦截 ───────────────────────

/// max_body_bytes 传最低 clamp 值 1KB（Some(1024)），服务器回 10KB → Err 含「上限」。
#[tokio::test(flavor = "multi_thread")]
async fn max_body_bytes_intercepts_oversize_response() {
    const BODY: usize = 10 * 1024;
    let port = spawn_fake_server(Arc::new(|stream, _headers| {
        let body = vec![b'a'; BODY];
        let _ = write_head(stream, 200, Some(BODY), &[("Content-Type", "text/plain")]);
        let _ = stream.write_all(&body);
    }));

    let mut input = fetch_input(format!("http://127.0.0.1:{port}/ten-kb"));
    input.max_body_bytes = Some(1024); // 生效上限 clamp 到 [1024, 64MiB] 最低档
    let err = http_fetch(input)
        .await
        .expect_err("10KB 响应超过 1KB 上限必须返回 Err");
    assert!(err.contains("上限"), "错误文案须含「上限」: {err}");
}

// ─────────────────────── 4. channel_speed_test 对本地 server ───────────────────────

/// 200 + 2 字节 → {ok:true, latency, ipVersion:"IPv4"}（127.0.0.1 是 v4 字面量，
/// DNS 判族不出网）；同时实证探测请求带 Range: bytes=0-1（读一块即断流的语义前提）
/// 与缺省 Chrome UA（UA 门禁型 IPTV/CDN 防护，审核 P1 抓到的漏项）。
#[tokio::test(flavor = "multi_thread")]
async fn channel_speed_test_ok_against_local_server() {
    let saw_range = Arc::new(AtomicBool::new(false));
    let saw_ua = Arc::new(AtomicBool::new(false));
    let (sr, su) = (saw_range.clone(), saw_ua.clone());
    let port = spawn_fake_server(Arc::new(move |stream, headers| {
        if headers.get("range").map(|v| v.as_str()) == Some("bytes=0-1") {
            sr.store(true, Ordering::SeqCst);
        }
        if headers.contains_key("user-agent") {
            su.store(true, Ordering::SeqCst);
        }
        let _ = write_head(stream, 200, Some(2), &[("Content-Type", "video/mp2t")]);
        let _ = stream.write_all(b"TS");
    }));

    let result = channel_speed_test(format!("http://127.0.0.1:{port}/live.ts")).await;
    assert!(result.ok, "200 应判 ok；error={:?} latency={:?}", result.error, result.latency);
    let latency = result.latency.expect("ok 时必须带 latency");
    assert!(latency < 5000, "本环回延迟应远小于 5s 死线: {latency}ms");
    assert_eq!(result.ip_version.as_deref(), Some("IPv4"), "127.0.0.1 判 IPv4");
    assert_eq!(result.error, None);
    assert!(saw_range.load(Ordering::SeqCst), "测速请求必须带 Range: bytes=0-1");
    assert!(saw_ua.load(Ordering::SeqCst), "测速请求必须补缺省 Chrome UA（reqwest 不自发 UA 头）");
    println!("[speed-ok] ok=true latency={latency}ms ipVersion={:?}", result.ip_version);
}

/// 404 → ok:false + error 含 "HTTP 404"（只认 200/206/302 的判据对齐 Electron）。
#[tokio::test(flavor = "multi_thread")]
async fn channel_speed_test_404_reports_error() {
    let port = spawn_fake_server(Arc::new(|stream, _headers| {
        let _ = write_head(stream, 404, Some(0), &[]);
    }));

    let result = channel_speed_test(format!("http://127.0.0.1:{port}/missing.ts")).await;
    assert!(!result.ok, "404 不得判 ok");
    let error = result.error.expect("失败必须带 error");
    assert!(error.contains("HTTP 404"), "error 须含 HTTP 404: {error}");
    assert!(result.latency.is_some(), "失败也带首字节延迟");
}

// ─────────────────────── 5. cancel_key 取消竞态 ───────────────────────

/// 服务器 10 批 × 20KB 批间 50ms（完整送达 ~500ms），http_fetch 带 cancel_key；
/// 20ms 后另一任务调 http_fetch_cancel → fetch 在 ~30ms 返回 Err("cancelled…")，
/// 不等 10 批发完。notify_one 存 permit 的迟到取消竞态窗口（审核 P2）由注册先于
/// select 的实现语义覆盖——本测试 20ms 远晚于注册，测的是常规在途取消路径。
#[tokio::test(flavor = "multi_thread")]
async fn cancel_key_aborts_in_flight_fetch() {
    const BATCH: usize = 20 * 1024;
    const BATCHES: usize = 10;
    const BATCH_DELAY_MS: u64 = 50;

    let port = spawn_fake_server(Arc::new(|stream, _headers| {
        let _ = write_head(stream, 200, Some(BATCH * BATCHES), &[("Content-Type", "text/plain")]);
        let batch = vec![b's'; BATCH];
        for _ in 0..BATCHES {
            if stream.write_all(&batch).is_err() {
                return;
            }
            std::thread::sleep(Duration::from_millis(BATCH_DELAY_MS));
        }
    }));

    let key = "p4-cancel-race-1".to_string();
    let mut input = fetch_input(format!("http://127.0.0.1:{port}/slow"));
    input.cancel_key = Some(key.clone());
    let t0 = Instant::now();
    let fetch_task = tokio::spawn(http_fetch(input));
    tokio::time::sleep(Duration::from_millis(20)).await;
    let cancelled = http_fetch_cancel(key).await.expect("cancel 调用应成功");
    assert!(cancelled, "cancel 应命中在途请求（cancel_key 已注册）");
    let res = fetch_task.await.expect("task join").expect_err("取消后 fetch 必须返回 Err");
    assert!(res.contains("cancelled"), "错误须含 cancelled: {res}");
    let elapsed = t0.elapsed();
    assert!(
        elapsed < Duration::from_secs(1),
        "取消应立即生效而非等 10 批发完（~500ms）: {elapsed:?}"
    );
    println!("[cancel] cancel@20ms → Err(\"{res}\") 总耗时 {elapsed:?}（完整 10 批需 ~500ms）");
}

/// 未知 cancel_key → Ok(false)（取消面幂等语义）。
#[tokio::test(flavor = "multi_thread")]
async fn cancel_unknown_key_returns_false() {
    let result = http_fetch_cancel("p4-no-such-key".to_string()).await.expect("cancel 调用应成功");
    assert!(!result, "未知 key 必须返回 false");
}

// ─────────────────────── 6. cache 命令层（tauri::test::mock_app 直调） ───────────────────────

// 注意：mock context 的 identifier 为空 → app_data_dir() 解析到真实 %APPDATA%（join("") 等于目录本身），
// cache root = %APPDATA%\zplayer-cache。测试用独立子目录名（pid+毫秒）且测试尾部经生产命令
// cache_remove_dir 清理；穿越拒绝用例在 resolve 词法层失败、零盘副作用。

/// 写→读→存在 往返 + 覆写（None → 空串）+ remove 清理（清理本身也是生产命令的一次真调用）。
#[tokio::test(flavor = "multi_thread")]
async fn cache_commands_write_read_exists_roundtrip() {
    let app = tauri::test::mock_app();
    let handle = app.handle().clone();

    let dir = format!("p4rt-{}-{}", std::process::id(), now_millis());
    let path = format!("{dir}/note.txt");

    cache::cache_write_text(handle.clone(), path.clone(), Some("hello p4 runtime".into())).expect("write");
    assert!(cache::cache_exists(handle.clone(), path.clone()).expect("exists"));
    assert_eq!(
        cache::cache_read_text(handle.clone(), path.clone()).expect("read"),
        Some("hello p4 runtime".into())
    );

    // 覆写：None 语义 = 空串（Electron unwrap_or_default 同口径）
    cache::cache_write_text(handle.clone(), path.clone(), None).expect("overwrite");
    assert_eq!(cache::cache_read_text(handle.clone(), path.clone()).expect("read"), Some(String::new()));

    cache::cache_remove_dir(handle.clone(), dir.clone()).expect("cleanup");
    assert!(!cache::cache_exists(handle.clone(), path).expect("exists after remove"));
    // 收尾卫生：mock root（%APPDATA%\zplayer-cache）若已被本测试清空则一并移除，
    // 留零足迹；非空（理论上不应有）则 remove_dir 失败即忽略，绝不递归误删
    if let Ok(root) = handle.path().app_data_dir() {
        let _ = std::fs::remove_dir(root.join("zplayer-cache"));
    }
}

/// 路径穿越拒绝：cache_write_text 词法守卫报「非法缓存路径」（在 create_dir_all 之前，零盘副作用）；
/// cache_read_text / cache_exists 对非法路径走静默失败臂（None / false，Electron try/catch 同口径）。
#[tokio::test(flavor = "multi_thread")]
async fn cache_commands_reject_path_traversal() {
    let app = tauri::test::mock_app();
    let handle = app.handle().clone();

    let err = cache::cache_write_text(handle.clone(), "../p4rt-escape.txt".into(), Some("x".into()))
        .expect_err("穿越必须被拒");
    assert!(err.contains("非法缓存路径"), "错误文案须含「非法缓存路径」: {err}");
    assert_eq!(
        cache::cache_read_text(handle.clone(), "../p4rt-escape.txt".into()).expect("read"),
        None,
        "非法路径读 = None（静默失败臂）"
    );
    assert!(
        !cache::cache_exists(handle, "../p4rt-escape.txt".into()).expect("exists"),
        "非法路径 exists = false"
    );
}

/// cache_cancel_download 对未知 token → Ok(false)（无 AppHandle 参数，可直调的生产取消面）。
#[tokio::test(flavor = "multi_thread")]
async fn cache_cancel_download_unknown_token_returns_false() {
    let result = cache::cache_cancel_download("p4-no-such-download".into()).await.expect("cancel");
    assert!(!result, "未知 token 必须返回 false");
}

// ─────────────────────── 只能真机（GUI/WebView2）覆盖的边界（本轮静态核对 + 登记） ───────────────────────
//
// 1. cache_download / download_with_fetch / run_download（缓存下载链）：AppHandle<Wry> 强类型耦合
//    （resolver 路径 + emit 进度事件）。mock_app 是 MockRuntime，AppHandle<MockRuntime> 与
//    AppHandle<Wry> 类型不兼容不可直调——本文件未 genericize 这条链（改动面大），SSRF 门禁
//    host_is_denied 已由存量单测覆盖（cache_cmd tests），「门禁先于路径解析/落盘」的次序与
//    真实下载落盘、断点续传、进度事件需真机或 E2E。
// 2. WebView2 实际经 http://zplayerstream.localhost / zplayercache.localhost 访问协议桥的
//    端到端形态（CSP、Range 穿透到 <video>）——协议桥纯逻辑已被存量单测覆盖，浏览器侧行为
//    需真机。
// 3. 窗口桥（maximize/Resized 事件）、全局媒体快捷键的 OS 层注册——真机。
// 4. channel_speed_test 对真实 IPTV 源的 UA 门禁/Range 行为——真机（本文件已用本地 server
//    实证了请求形态：Range: bytes=0-1 + Chrome UA 必发）。
