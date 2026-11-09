// P4 Task 3 Phase A：视频缓存 Tauri 命令层——16 通道等价 Electron `zplayer-cache:*` IPC。
// 语义唯一来源（先通读后对齐）：
// - cache-protocol-service.js L122-293（16 handler + payload/返回形态 + MIME/协议面在 Tauri 壳另接）
// - cache-fs.js 纯逻辑 → cache_fs.rs（路径守卫/Range/meta 扫描/导出）
// - cache-downloader.js（.part 断点续传下载器：空闲超时/416/200 丢 part/256KB 进度/取消/keepPart/SSRF）
// - cache-export-mp4.js（ffmpeg -c copy remux + stderr time= 进度 + cancel kill）
// 事件名与 payload 键名逐字对齐 Electron（渲染层 legacy.on 消费面）。
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tauri::Emitter;
use tauri::Manager;

use crate::app_cmds::write_atomic;
use crate::cache_fs::{self, CachePathResolver};
use crate::http_cmd::HTTP_CLIENT;

/// 下载默认 UA（cache-downloader.js buildResourceHeaders 的 Chrome/145 串逐字对齐；
/// Referer 不在 Rust 侧合成——headers 由渲染层 fs-adapter 按 host-policy 传入透传）。
const DEFAULT_DOWNLOAD_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";

const DOWNLOAD_PROGRESS_EVENT: &str = "zplayer-cache:download-progress";
const MP4_PROGRESS_EVENT: &str = "zplayer-cache:mp4:progress";
const MP4_DONE_EVENT: &str = "zplayer-cache:mp4:done";

// R: Runtime 泛型（tauri 官方支持的命令形态）：生产行为零变化（真实 app 的 R=Wry），
// 让 tests/p4_runtime.rs 能用 tauri::test::mock_app()（MockRuntime）直调命令层动态验证。
fn cache_root<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    // 独立数据目录红线（spec P2 门槛）：<appData>/zplayer-cache，与 Electron userData 拼法对齐
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("zplayer-cache"))
}

fn resolver_for<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<CachePathResolver, String> {
    Ok(CachePathResolver::new(cache_root(app)?))
}

// ─────────────────────── 基础文件 IO 通道 ───────────────────────

/// zplayer-cache:ensure-dir
#[tauri::command(async)]
pub fn cache_ensure_dir(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let abs = resolver_for(&app)?.resolve(&path)?;
    std::fs::create_dir_all(&abs).map_err(|e| e.to_string())
}

/// zplayer-cache:write-text——tmp + rename 原子写（防半截 _meta.json 变孤儿占盘）。
/// Electron 无大小上限；write_atomic 需显式上限，给 32MiB 兜底（meta/章节文本远小于此）。
#[tauri::command(async)]
pub fn cache_write_text<R: tauri::Runtime>(app: tauri::AppHandle<R>, path: String, content: Option<String>) -> Result<(), String> {
    let abs = resolver_for(&app)?.resolve(&path)?;
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    write_atomic(abs, content.unwrap_or_default().as_bytes(), 32 * 1024 * 1024)
}

/// zplayer-cache:read-text——不存在（含路径非法）返 null（Electron try/catch 同口径）。
#[tauri::command(async)]
pub fn cache_read_text<R: tauri::Runtime>(app: tauri::AppHandle<R>, path: String) -> Result<Option<String>, String> {
    let Ok(abs) = resolver_for(&app)?.resolve(&path) else {
        return Ok(None);
    };
    Ok(std::fs::read_to_string(&abs).ok())
}

/// zplayer-cache:exists——stat 失败（含路径非法）= false。
#[tauri::command(async)]
pub fn cache_exists<R: tauri::Runtime>(app: tauri::AppHandle<R>, path: String) -> Result<bool, String> {
    let exists = resolver_for(&app)?
        .resolve(&path)
        .ok()
        .and_then(|abs| std::fs::metadata(&abs).ok())
        .is_some();
    Ok(exists)
}

/// zplayer-cache:list-dir——不存在/路径非法返空数组（Electron catch 同口径）。
#[tauri::command(async)]
pub fn cache_list_dir(app: tauri::AppHandle, path: String) -> Result<Vec<String>, String> {
    let names = resolver_for(&app)?
        .resolve(&path)
        .ok()
        .and_then(|abs| std::fs::read_dir(&abs).ok())
        .map(|rd| {
            rd.flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    Ok(names)
}

/// zplayer-cache:remove-dir——幂等递归删（rm recursive force；文件也能删）。
#[tauri::command(async)]
pub fn cache_remove_dir<R: tauri::Runtime>(app: tauri::AppHandle<R>, path: String) -> Result<(), String> {
    let abs = resolver_for(&app)?.resolve(&path)?;
    let result = if abs.is_dir() {
        std::fs::remove_dir_all(&abs)
    } else if abs.exists() {
        std::fs::remove_file(&abs)
    } else {
        Ok(())
    };
    result.map_err(|e| e.to_string())
}

/// zplayer-cache:move——rename 优先，失败回退 copy + rm（跨盘安全）。
#[tauri::command(async)]
pub fn cache_move(app: tauri::AppHandle, from: String, to: String) -> Result<(), String> {
    let resolver = resolver_for(&app)?;
    let from_abs = resolver.resolve(&from)?;
    let to_abs = resolver.resolve(&to)?;
    if let Some(parent) = to_abs.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if std::fs::rename(&from_abs, &to_abs).is_ok() {
        return Ok(());
    }
    cache_fs::copy_any(&from_abs, &to_abs)?;
    let removed = if from_abs.is_dir() {
        std::fs::remove_dir_all(&from_abs)
    } else {
        std::fs::remove_file(&from_abs)
    };
    removed.map_err(|e| e.to_string())
}

/// zplayer-cache:open-path——打开缓存目录到系统文件管理器。
/// 返回 ''（成功）或错误串（Electron shell.openPath 返回 Promise<string> 同口径）。
/// 偏差登记：open crate 不等 shell 回执，启动后失败状态拿不到（Electron 可返回 OS 层错误串）。
#[tauri::command(async)]
pub fn cache_open_path<R: tauri::Runtime>(app: tauri::AppHandle<R>, path: String) -> Result<String, String> {
    let abs = resolver_for(&app)?.resolve(&path)?;
    let _ = std::fs::create_dir_all(&abs);
    // is_dir 门（red team 继承-1，安全项）：只放行目录——文件路径（渲染层先写
    // x.bat/x.url 再调 open-path）会被 open::that_detached 交给系统默认处理程序 =
    // OS 执行链。对齐 Electron mkdir 后 stat→isDirectory 的同批语义；拒绝以 Ok(错误串)
    // 形态返回（渲染层 openCachePath 契约是「成功空串/失败错误串」的 resolved 值，
    // 三处调用点均无 catch——Err 会变未处理拒绝且与 Electron 壳 payload 不一致）。
    if !abs.is_dir() {
        return Ok("仅支持打开缓存目录".into());
    }
    match open::that_detached(&abs) {
        Ok(()) => Ok(String::new()),
        Err(e) => Ok(e.to_string()),
    }
}

// ─────────────────────── 磁盘信息 / meta 扫描 / 导出 ───────────────────────

#[derive(Serialize)]
pub struct CacheDiskInfo {
    pub total: u64,
    pub free: u64,
}

/// zplayer-cache:disk-info——fs4 available/total space；任何失败 {total:0,free:0}。
#[tauri::command(async)]
pub fn cache_disk_info(app: tauri::AppHandle) -> CacheDiskInfo {
    let fallback = CacheDiskInfo { total: 0, free: 0 };
    let Ok(root) = cache_root(&app) else {
        return fallback;
    };
    if std::fs::create_dir_all(&root).is_err() {
        return fallback;
    }
    match (fs4::total_space(&root), fs4::available_space(&root)) {
        (Ok(total), Ok(free)) => CacheDiskInfo { total, free },
        _ => fallback,
    }
}

/// zplayer-cache:scan-metas——path 缺省 'zplayer-cache'（既有约定），坏 JSON 静默跳过。
#[tauri::command(async)]
pub fn cache_scan_metas(
    app: tauri::AppHandle,
    path: Option<String>,
    exclude_dirs: Option<Vec<String>>,
) -> Result<Vec<Value>, String> {
    let logical = path.filter(|p| !p.is_empty()).unwrap_or_else(|| "zplayer-cache".to_string());
    let abs = resolver_for(&app)?.resolve(&logical)?;
    let owned = exclude_dirs.unwrap_or_default();
    let exclude: Vec<&str> = owned.iter().map(|s| s.as_str()).collect();
    Ok(cache_fs::scan_cache_metas(&abs, &exclude))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheExportOutcome {
    pub canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

/// zplayer-cache:export——先确认缓存存在再弹目录选择框（拆分前同序），
/// staging → rename 原子落位在 cache_fs::export_cache_scope（单测直锁）。
#[tauri::command]
pub async fn cache_export(app: tauri::AppHandle, scope: Option<String>) -> Result<CacheExportOutcome, String> {
    let scope = scope.unwrap_or_else(|| "all".to_string());
    let root = cache_root(&app)?;
    let resolver = CachePathResolver::new(root.clone());
    let export_scope = cache_fs::export_scope_of(&scope);
    let logical = match export_scope.subdir {
        Some(sub) => format!("zplayer-cache/{sub}"),
        None => "zplayer-cache".to_string(),
    };
    let source = resolver.resolve(&logical)?;
    let meta = std::fs::metadata(&source).map_err(|_| "缓存不存在".to_string())?;
    if !meta.is_dir() {
        return Err("缓存目录无效".to_string());
    }

    let downloads = app.path().download_dir().unwrap_or_else(|_| app.path().home_dir().unwrap_or_default());
    let Some(picked) = rfd::AsyncFileDialog::new().set_directory(downloads).pick_folder().await else {
        return Ok(CacheExportOutcome { canceled: true, target: None });
    };
    let target = cache_fs::export_cache_scope(&root, &scope, picked.path())?;
    Ok(CacheExportOutcome { canceled: false, target: Some(target.to_string_lossy().into_owned()) })
}

// ─────────────────────── .part 断点续传下载器（cache-downloader.js 对齐） ───────────────────────

/// 进行中的下载 token → 取消信号（用户取消 / 空闲超时共用 abort 语义）。
struct CancelSignal {
    cancelled: AtomicBool,
    notify: tokio::sync::Notify,
}

impl CancelSignal {
    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn notified(&self) -> impl std::future::Future<Output = ()> + '_ {
        self.notify.notified()
    }
}

static CANCEL_DOWNLOADS: LazyLock<Mutex<HashMap<String, Arc<CancelSignal>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

const CANCELLED_MSG: &str = "下载已取消";
const IDLE_TIMEOUT_MSG: &str = "下载空闲超时（无数据进展）";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DownloadProgressPayload {
    token: String,
    received: u64,
    total: u64,
}

/// SSRF 内网/环回拒绝：域名黑名单形态 + IP 字面量语义判定（对齐 Electron 正则的覆盖面，
/// 并用 IpAddr 判定收窄 IPv6/172.16-31 的边界）。
fn host_is_denied(host: &str) -> bool {
    // IPv6 字面量在 Electron hostname 带 []、url crate 不带——统一剥括号再判
    let h = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if h == "localhost" {
        return true;
    }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        if ip_is_denied(&ip) {
            return true;
        }
        // 注意不在此提前 return：0.1.2.3 这类 0. 段地址语义判定不覆盖，
        // 仍需落到下面的字符串前缀检查（对齐 Electron `0\.` 正则）
    }
    if h.starts_with("127.") || h.starts_with("0.") || h.starts_with("10.") || h.starts_with("169.254.") || h.starts_with("192.168.") {
        return true;
    }
    // 172.16-31.*（Electron 正则 172\.(1[6-9]|2\d|3[01])\. 对齐）
    if let Some(rest) = h.strip_prefix("172.") {
        let octet: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(n) = octet.parse::<u8>() {
            if (16..=31).contains(&n) && rest[octet.len()..].starts_with('.') {
                return true;
            }
        }
    }
    // IPv6 ULA 字面量（Electron 匹配 [fc/[fd——仅对含 ':' 的字面量生效，
    // 防 fc2.com 这类 fc 开头公网域名误杀；环回 ::1 已由 IpAddr/等值分支覆盖）
    (h.starts_with("fc") || h.starts_with("fd")) && h.contains(':')
}

fn ip_is_denied(ip: &std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified(),
        std::net::IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                // fc00::/7 唯一本地 + fe80::/10 链路本地（分段判定，稳态 API 面）
                || (v6.segments()[0] & 0xffc0) == 0xfc00
                || (v6.segments()[0] & 0xfff0) == 0xfe80
        }
    }
}

/// zplayer-cache:download——.part 断点续传下载（返回实际落盘字节数）。
/// headers（UA/Referer）由渲染层 fs-adapter 传入透传；缺 UA 补 Chrome UA；
/// 调用方传入的 Range 头一律忽略（续传 Range 由 .part offset 决定，防双头）。
#[tauri::command]
pub async fn cache_download(
    app: tauri::AppHandle,
    url: String,
    path: String,
    timeout: Option<u64>,
    token: Option<String>,
    keep_part: Option<bool>,
    headers: Option<HashMap<String, String>>,
) -> Result<u64, String> {
    let timeout_ms = timeout.unwrap_or(30_000);
    let keep_part = keep_part.unwrap_or(false);
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("下载 URL 仅支持 http/https".into());
    }
    let parsed = url::Url::parse(&url).map_err(|_| "下载 URL 非法".to_string())?;
    let host = parsed.host_str().ok_or_else(|| "下载 URL 非法".to_string())?;
    if host_is_denied(host) {
        return Err("下载 URL 不允许指向内网地址".into());
    }
    let abs = resolver_for(&app)?.resolve(&path)?;
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let token = match token {
        Some(t) if !t.is_empty() => t,
        _ => format!("dl-{}-{}", cache_fs::now_millis(), rand_suffix(6)),
    };
    download_with_fetch(app, url, abs, token, timeout_ms, keep_part, headers.unwrap_or_default()).await
}

/// 取消在途下载（token → 信号置位 + notify；返回是否有此下载）。
#[tauri::command]
pub async fn cache_cancel_download(token: String) -> Result<bool, String> {
    let signal = CANCEL_DOWNLOADS.lock().unwrap().remove(&token);
    Ok(match signal {
        Some(sig) => {
            sig.cancelled.store(true, Ordering::SeqCst);
            sig.notify.notify_one();
            true
        }
        None => false,
    })
}

/// 下载失败信息：(文案, 是否无条件保留 .part)。取消/空闲超时（abort 语义）恒保留；
/// 其余失败按 keepPart 参数——保守删除防上游内容变化拼接坏文件。
type DownloadFailure = (String, bool);

async fn download_with_fetch(
    app: tauri::AppHandle,
    url: String,
    dest: PathBuf,
    token: String,
    timeout_ms: u64,
    keep_part: bool,
    extra_headers: HashMap<String, String>,
) -> Result<u64, String> {
    let signal = Arc::new(CancelSignal { cancelled: AtomicBool::new(false), notify: tokio::sync::Notify::new() });
    CANCEL_DOWNLOADS.lock().unwrap().insert(token.clone(), signal.clone());
    let tmp = PathBuf::from(format!("{}.part", dest.to_string_lossy()));
    let idle = Duration::from_millis(timeout_ms);

    let outcome = run_download(&app, &url, &dest, &tmp, &signal, idle, &token, &extra_headers).await;
    CANCEL_DOWNLOADS.lock().unwrap().remove(&token);
    match outcome {
        Ok(bytes) => Ok(bytes),
        Err((msg, keep_anyway)) => {
            // 用户取消（abort）恒保留 .part 供下次续传；其余失败仅 keepPart（视频 VOD opt-in）保留
            if !keep_anyway && !keep_part {
                let _ = std::fs::remove_file(&tmp);
            }
            Err(msg)
        }
    }
}

async fn run_download(
    app: &tauri::AppHandle,
    url: &str,
    dest: &Path,
    tmp: &Path,
    signal: &CancelSignal,
    idle: Duration,
    token: &str,
    extra_headers: &HashMap<String, String>,
) -> Result<u64, DownloadFailure> {
    if signal.cancelled() {
        return Err((CANCELLED_MSG.to_string(), true));
    }
    // 断点续传：.part 残留（上次取消/中断）则 Range 续传
    let mut base_offset = std::fs::metadata(tmp).ok().filter(|m| m.is_file()).map(|m| m.len()).unwrap_or(0);

    let mut request = HTTP_CLIENT.get(url);
    let mut has_ua = false;
    for (name, value) in extra_headers {
        // Range 去重（red team P2-4）：续传 Range 由 .part offset 决定（下方按 base_offset
        // 统一追加），调用方误传的 Range 头在这里跳过（大小写不敏感）——否则请求带两个
        // Range 头，语义未定义（部分上游直接 400）。
        if name.eq_ignore_ascii_case("range") {
            continue;
        }
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|e| (format!("无效请求头名称 {name}: {e}"), false))?;
        let header_value = reqwest::header::HeaderValue::from_str(value)
            .map_err(|e| (format!("无效请求头值 {name}: {e}"), false))?;
        if header_name == reqwest::header::USER_AGENT {
            has_ua = true;
        }
        request = request.header(header_name, header_value);
    }
    if !has_ua {
        request = request.header(reqwest::header::USER_AGENT, DEFAULT_DOWNLOAD_UA);
    }
    if base_offset > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={base_offset}-"));
    }

    // 空闲超时语义 = 「无数据进展的最长等待」：响应头阶段同样受约束
    // （Electron timer 先于 fetch 设定；abort → .part 保留）。
    let mut response = tokio::select! {
        res = request.send() => res.map_err(|e| (format!("下载失败: {e}"), signal.cancelled()))?,
        _ = signal.notified() => return Err((CANCELLED_MSG.to_string(), true)),
        _ = tokio::time::sleep(idle) => return Err((IDLE_TIMEOUT_MSG.to_string(), true)),
    };

    let status = response.status().as_u16();
    if status == 416 && base_offset > 0 {
        // part 已是完整文件（上次在 rename 前中断）→ 直接收尾。
        // rename 失败（目标被杀软/播放器锁住）必须走失败路径，静默吞掉会按成功计数但 dest 不存在。
        std::fs::rename(tmp, dest).map_err(|e| (format!("落盘失败: {e}"), signal.cancelled()))?;
        return Ok(base_offset);
    }
    if !(200..300).contains(&status) {
        return Err((format!("HTTP {status}"), signal.cancelled()));
    }
    // 上游不支持 Range（200 而非 206）→ 丢旧 part 从头下，避免新旧内容拼接成坏文件
    if base_offset > 0 && status != 206 {
        base_offset = 0;
    }
    let content_length = response.content_length().unwrap_or(0);
    let total = if content_length > 0 { base_offset + content_length } else { 0 };

    let mut file = if base_offset > 0 {
        std::fs::OpenOptions::new().append(true).open(tmp)
    } else {
        std::fs::File::create(tmp)
    }
    .map_err(|e| (format!("写入失败: {e}"), signal.cancelled()))?;

    let mut bytes = base_offset;
    let mut last_reported: i64 = -1;
    loop {
        if signal.cancelled() {
            return Err((CANCELLED_MSG.to_string(), true));
        }
        let chunk = tokio::select! {
            c = response.chunk() => match c {
                Ok(Some(c)) => c,
                Ok(None) => break,
                Err(e) => return Err((format!("下载失败: {e}"), signal.cancelled())),
            },
            _ = signal.notified() => return Err((CANCELLED_MSG.to_string(), true)),
            _ = tokio::time::sleep(idle) => return Err((IDLE_TIMEOUT_MSG.to_string(), true)),
        };
        bytes += chunk.len() as u64;
        file.write_all(&chunk).map_err(|e| (format!("写入失败: {e}"), signal.cancelled()))?;
        // 进度推送：每 ≥256KB 推一次，渲染层按 token 过滤
        if (bytes as i64) - last_reported >= 256 * 1024 {
            last_reported = bytes as i64;
            let _ = app.emit(
                DOWNLOAD_PROGRESS_EVENT,
                DownloadProgressPayload { token: token.to_string(), received: bytes, total },
            );
        }
    }
    drop(file);
    let _ = app.emit(DOWNLOAD_PROGRESS_EVENT, DownloadProgressPayload { token: token.to_string(), received: bytes, total: bytes });
    std::fs::rename(tmp, dest).map_err(|e| (format!("落盘失败: {e}"), signal.cancelled()))?;
    Ok(bytes)
}

/// 短随机后缀（Math.random().toString(36) 等价物；token/exportId 唯一性够用）。
fn rand_suffix(len: usize) -> String {
    static COUNTER: AtomicU32 = AtomicU32::new(0);
    const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let mut x = cache_fs::now_millis() as u32
        ^ COUNTER.fetch_add(1, Ordering::Relaxed).wrapping_mul(2654435761);
    (0..len)
        .map(|_| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            CHARS[(x >> 16) as usize % CHARS.len()] as char
        })
        .collect()
}

// ─────────────────────── 缓存视频导出 mp4（cache-export-mp4.js 对齐） ───────────────────────

/// 活跃导出 exportId → ffmpeg 子进程句柄（cancel kill 用）。
static EXPORT_MAP: LazyLock<Mutex<HashMap<String, Arc<Mutex<Child>>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mp4ListResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<cache_fs::Mp4Exportable>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mp4ExportStart {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub export_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub canceled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct Mp4CancelResult {
    pub ok: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Mp4ProgressPayload {
    export_id: String,
    pct: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Mp4DonePayload {
    export_id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    out_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// zplayer-cache:mp4:list——递归找 manifest.m3u8（固定逻辑路径 'zplayer-cache' 既有约定）。
#[tauri::command(async)]
pub fn cache_mp4_list(app: tauri::AppHandle) -> Mp4ListResult {
    let resolved = resolver_for(&app).and_then(|r| r.resolve("zplayer-cache"));
    match resolved {
        Ok(dir) => Mp4ListResult { ok: true, items: Some(cache_fs::list_mp4_exportables(&dir)), error: None },
        Err(e) => Mp4ListResult { ok: false, items: None, error: Some(e) },
    }
}

/// zplayer-cache:mp4:export——保存对话框（默认文件名 <outName>.mp4 预填）→ 立即返回
/// exportId（渲染层据此映射进度），完成/失败经 zplayer-cache:mp4:done 推送。
#[tauri::command]
pub async fn cache_mp4_export(
    app: tauri::AppHandle,
    manifest_abs: String,
    out_name: Option<String>,
) -> Result<Mp4ExportStart, String> {
    let fail = |error: &str| Mp4ExportStart { ok: false, export_id: None, canceled: None, error: Some(error.to_string()) };
    if !manifest_abs.contains("manifest.m3u8") {
        return Ok(fail("manifest 路径非法"));
    }
    // manifestAbs 绑 resolver（red team P2-1）：resolve 必须成功 = 落在 cache root 内。
    // 渲染层传来的合法值是 cache_mp4_list 扫描出的绝对路径（恒在 root 内）——只靠
    // contains 子串检查可传任意路径读文件 + 借「manifest 不可读/目录无效」错误差异
    // 做存在性 oracle。Electron 侧同链是继承面本批不动（差异登记：Rust 收紧先行）。
    // 弹保存对话框之前先拒绝（fail fast，不让用户白选一次输出位置）。
    let resolved_manifest = match resolver_for(&app).and_then(|r| r.resolve(&manifest_abs)) {
        Ok(p) => p,
        Err(_) => return Ok(fail("manifest 路径非法")),
    };
    // ffmpeg 定位（Phase A）：①exe 同目录/资源目录 ②系统 PATH；不随包分发也暂不做下载兜底
    let Some(ffmpeg) = resolve_ffmpeg(&app) else {
        return Ok(fail("未找到 ffmpeg"));
    };
    // 输出位置：系统保存对话框（默认文件名按 剧-集 预填语义对齐）
    let suggested = format!("{}.mp4", cache_fs::sanitize_export_filename(out_name.as_deref().unwrap_or("export")));
    let videos = app.path().video_dir().unwrap_or_else(|_| app.path().home_dir().unwrap_or_default());
    let Some(picked) = rfd::AsyncFileDialog::new()
        .set_directory(videos)
        .add_filter("MP4", &["mp4"])
        .set_file_name(&suggested)
        .save_file()
        .await
    else {
        return Ok(Mp4ExportStart { ok: true, export_id: None, canceled: Some(true), error: None });
    };
    let out_path = picked.path().to_path_buf();

    let export_id = format!("exp_{}_{}", cache_fs::now_millis(), rand_suffix(6));
    // 对话框之后的失败走两阶段形态（对齐 Electron：{ok:true, exportId} + done(ok:false)）
    let two_phase_fail = |app: &tauri::AppHandle, export_id: &str, error: String| {
        let _ = app.emit(MP4_DONE_EVENT, Mp4DonePayload {
            export_id: export_id.to_string(),
            ok: false,
            out_path: None,
            error: Some(error),
        });
        Mp4ExportStart { ok: true, export_id: Some(export_id.to_string()), canceled: None, error: None }
    };

    let total_dur = extinf_total_duration(&resolved_manifest);
    if let Err(e) = std::fs::metadata(&resolved_manifest) {
        return Ok(two_phase_fail(&app, &export_id, format!("manifest 不可读: {e}")));
    }
    if let Some(parent) = out_path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return Ok(two_phase_fail(&app, &export_id, format!("创建输出目录失败: {e}")));
        }
    }

    // manifest 里的分片是相对路径（segments/00001.ts），ffmpeg 相对 manifest 所在目录解析
    let mut command = Command::new(&ffmpeg);
    command
        .arg("-y")
        .arg("-i")
        .arg(&resolved_manifest)
        .arg("-c")
        .arg("copy")
        .arg("-movflags")
        .arg("+faststart")
        .arg(&out_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW，对齐 Electron windowsHide
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => return Ok(two_phase_fail(&app, &export_id, format!("ffmpeg 启动失败：{e}"))),
    };
    let stderr = child.stderr.take();
    let handle = Arc::new(Mutex::new(child));
    EXPORT_MAP.lock().unwrap().insert(export_id.clone(), handle.clone());
    let app_for_thread = app.clone();
    let export_id_for_thread = export_id.clone();
    std::thread::spawn(move || {
        monitor_ffmpeg(app_for_thread, export_id_for_thread, stderr, handle, total_dur, out_path);
    });
    Ok(Mp4ExportStart { ok: true, export_id: Some(export_id), canceled: None, error: None })
}

/// zplayer-cache:mp4:cancel——kill（进程收尸由 stderr 监视线程的 wait 完成）。
#[tauri::command(async)]
pub fn cache_mp4_cancel(export_id: String) -> Result<Mp4CancelResult, String> {
    let handle = EXPORT_MAP.lock().unwrap().remove(&export_id);
    Ok(Mp4CancelResult {
        ok: match handle {
            Some(h) => {
                // Electron try{kill}catch 后仍返回 true——kill 失败不改变结果
                let _ = h.lock().unwrap().kill();
                true
            }
            None => false,
        },
    })
}

/// stderr 读到 EOF → wait 收尸 → 按退出码发 done（对齐 Electron exit/error 事件语义）。
fn monitor_ffmpeg(
    app: tauri::AppHandle,
    export_id: String,
    stderr: Option<ChildStderr>,
    handle: Arc<Mutex<Child>>,
    total_dur: f64,
    out_path: PathBuf,
) {
    let mut last_pct: i64 = -1;
    if let Some(mut reader) = stderr {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if total_dur <= 0.0 {
                        continue;
                    }
                    // time= 解析按 chunk 独立进行（与 Electron String(chunk).match 同口径）
                    let text = String::from_utf8_lossy(&buf[..n]);
                    if let Some(sec) = find_time_seconds(&text) {
                        let pct = (((sec / total_dur) * 100.0).round() as i64).min(99);
                        if pct != last_pct {
                            last_pct = pct;
                            let _ = app.emit(MP4_PROGRESS_EVENT, Mp4ProgressPayload { export_id: export_id.clone(), pct });
                        }
                    }
                }
            }
        }
    }
    let status = handle.lock().unwrap().wait();
    EXPORT_MAP.lock().unwrap().remove(&export_id);
    match status {
        Ok(s) if s.success() => {
            let _ = app.emit(MP4_PROGRESS_EVENT, Mp4ProgressPayload { export_id: export_id.clone(), pct: 100 });
            let _ = app.emit(MP4_DONE_EVENT, Mp4DonePayload {
                export_id,
                ok: true,
                out_path: Some(out_path.to_string_lossy().into_owned()),
                error: None,
            });
        }
        Ok(s) => {
            // 退出码 null（信号终止/被取消）文案对齐 Electron
            let error = match s.code() {
                Some(code) => format!("ffmpeg 退出码 {code}"),
                None => "ffmpeg 退出码 null（被取消）".to_string(),
            };
            let _ = app.emit(MP4_DONE_EVENT, Mp4DonePayload { export_id, ok: false, out_path: None, error: Some(error) });
        }
        Err(e) => {
            let _ = app.emit(MP4_DONE_EVENT, Mp4DonePayload { export_id, ok: false, out_path: None, error: Some(e.to_string()) });
        }
    }
}

/// ffmpeg 定位（Phase A）：①exe 同目录 ②资源目录 ③系统 PATH（ffmpeg / ffmpeg.exe）。
fn resolve_ffmpeg(app: &tauri::AppHandle) -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) { &["ffmpeg.exe", "ffmpeg"] } else { &["ffmpeg"] };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        for name in names {
            let candidate = res_dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

/// manifest 里 EXTINF 行时长求和（进度分母；读不到 = 无进度百分比）。
fn extinf_total_duration(manifest: &Path) -> f64 {
    let Ok(text) = std::fs::read_to_string(manifest) else {
        return 0.0;
    };
    let mut total = 0.0;
    for line in text.lines() {
        if let Some(rest) = line.trim_start().strip_prefix("#EXTINF:") {
            let num: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
            if let Ok(v) = num.parse::<f64>() {
                total += v;
            }
        }
    }
    total
}

/// stderr `time=HH:MM:SS.mmm` 首个匹配解析为秒（JS /time=(\d+):(\d+):(\d+\.\d+)/ 等价物）。
fn find_time_seconds(text: &str) -> Option<f64> {
    let idx = text.find("time=")?;
    let rest = &text[idx + 5..];
    let token: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == ':' || *c == '.').collect();
    let mut parts = token.split(':');
    let h = parts.next()?.parse::<f64>().ok()?;
    let m = parts.next()?.parse::<f64>().ok()?;
    let s = parts.next()?.parse::<f64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(h * 3600.0 + m * 60.0 + s)
}

#[cfg(test)]
mod tests {
    use super::{find_time_seconds, host_is_denied};

    #[test]
    fn ssrf_denies_private_loopback_and_link_local_hosts() {
        for host in [
            "localhost",
            "127.0.0.1",
            "127.254.1.2",
            "0.1.2.3",
            "0.0.0.0",
            "10.0.0.1",
            "10.255.1.1",
            "169.254.1.1",
            "192.168.1.1",
            "172.16.0.1",
            "172.20.1.1",
            "172.31.255.1",
            "::1",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "[::1]",
        ] {
            assert!(host_is_denied(host), "{host} 必须拒绝");
        }
    }

    #[test]
    fn ssrf_allows_public_hosts() {
        for host in [
            "example.com",
            "8.8.8.8",
            "1.2.3.4",
            "11.0.0.1",
            "172.32.0.1",
            "172.15.0.1",
            "notlocalhost",
            "192.169.1.1",
            "9.9.9.9",
            // fc/fd 开头的公网域名不得被 IPv6 ULA 前缀检查误杀（Electron 正则 [fc 带括号口径）
            "fc2.com",
            "fd-cache.example.com",
        ] {
            assert!(!host_is_denied(host), "{host} 必须放行");
        }
    }

    #[test]
    fn time_parser_reads_ffmpeg_progress_lines() {
        let line = "frame=  30 fps=0.0 q=-1.0 size=     256KiB time=00:00:01.25 bitrate=1677.7kbits/s speed=2.5x";
        let sec = find_time_seconds(line).unwrap();
        assert!((sec - 1.25).abs() < 1e-9);
        assert_eq!(find_time_seconds("frame= 12 time=N/A bitrate=N/A"), None);
        assert_eq!(find_time_seconds("no progress here"), None);
        assert_eq!(find_time_seconds("time=01:02:03.50"), Some(3723.5));
        // 分段 time（无小数）——JS 正则不匹配，这里宽松放行为进度近似，无碍
        assert!(find_time_seconds("time=00:01:00").is_some());
    }
}
