// P4 Task 3 Phase A：视频缓存纯逻辑层（零 tauri 依赖，cargo test 可直测）。
// 语义唯一来源 = apps/desktop/electron/cache-fs.js + cache-export-mp4.js 的纯函数面，
// 逐条对齐（含既有口径怪癖，见各注释）；通道等价命令层在 cache_cmd.rs。本文件禁引 tauri。
use serde::Serialize;
use serde_json::Value;
use std::ffi::OsString;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

// ─────────────────────── 路径守卫（cache-fs.js createCachePathResolver） ───────────────────────

/// 缓存逻辑路径 → 绝对路径的唯一守卫。渲染层传来的路径统一是相对
/// `<appData>/zplayer-cache` 的逻辑路径（可能带 `zplayer-cache/` 前缀——既有约定，
/// 见导出/扫描/mp4:list 各调用点）；绝对路径允许但必须落在 root 内，
/// 越界（`../` 逃逸 / 其他盘符绝对路径）报错。目录穿越校验是 spec P4 完成门槛。
pub struct CachePathResolver {
    root: PathBuf,
}

/// cache-fs.js `createCachePathResolver(root)` 同名入口。
pub fn create_cache_path_resolver(root: PathBuf) -> CachePathResolver {
    CachePathResolver { root }
}

impl CachePathResolver {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    /// 非法路径 → `Err("非法缓存路径: <raw>")`（与 Electron 抛错文案逐字对齐）。
    pub fn resolve(&self, logical_path: &str) -> Result<PathBuf, String> {
        let raw = logical_path;
        // JS: path.isAbsolute(raw) ? raw : path.resolve(root, raw)——
        // has_root 覆盖盘符绝对与「有根无盘符」形态（JS win32 isAbsolute 同口径）。
        let joined = if Path::new(raw).has_root() {
            PathBuf::from(raw)
        } else {
            self.root.join(raw)
        };
        let normalized = normalize_path(&joined).ok_or_else(|| format!("非法缓存路径: {raw}"))?;
        let root_normalized = normalize_path(&self.root).unwrap_or_else(|| self.root.clone());
        if !path_starts_with(&root_normalized, &normalized) {
            return Err(format!("非法缓存路径: {raw}"));
        }
        Ok(normalized)
    }
}

/// 词法归一化：展开 `.`/`..` 段。`..` 在根之上继续上跳 → None（= 逃逸，调用方拒绝）。
/// 等价 JS `path.resolve` 对中间段的清理语义（不触碰文件系统）。
fn normalize_path(path: &Path) -> Option<PathBuf> {
    let mut prefix: Option<OsString> = None;
    let mut rooted = false;
    let mut parts: Vec<OsString> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => prefix = Some(p.as_os_str().to_os_string()),
            Component::RootDir => rooted = true,
            Component::CurDir => {}
            Component::ParentDir => {
                if parts.is_empty() {
                    return None;
                }
                parts.pop();
            }
            Component::Normal(c) => parts.push(c.to_os_string()),
        }
    }
    let mut out = PathBuf::new();
    if let Some(p) = prefix {
        out.push(p);
    }
    if rooted {
        out.push(std::path::MAIN_SEPARATOR.to_string());
    }
    for p in parts {
        out.push(p);
    }
    Some(out)
}

/// `p` 是否落在 `base` 内或与 `base` 相等（组件级前缀比较；Windows 大小写不敏感，
/// 对齐 JS path.relative 在 win32 的比较口径）。
fn path_starts_with(base: &Path, p: &Path) -> bool {
    #[cfg(windows)]
    {
        let mut bi = base.components();
        let mut pi = p.components();
        loop {
            match (bi.next(), pi.next()) {
                (None, _) => return true,
                (Some(b), Some(c)) => {
                    if !b.as_os_str().eq_ignore_ascii_case(c.as_os_str()) {
                        return false;
                    }
                }
                (Some(_), None) => return false,
            }
        }
    }
    #[cfg(not(windows))]
    {
        p.starts_with(base)
    }
}

/// 路径相等（组件级；Windows 大小写不敏感）。
fn paths_equal(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        a.components()
            .map(|c| c.as_os_str().to_ascii_lowercase())
            .eq(b.components().map(|c| c.as_os_str().to_ascii_lowercase()))
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

// ─────────────────────── Range 解析（cache-fs.js parseRangeHeader） ───────────────────────

/// Range 头解析（协议 handler 的纯函数面）：`bytes=a-b` / `bytes=a-` / `bytes=-N`
/// （后缀取最后 N 字节）。返回 `(start, end, is_partial)`：缺省/畸形/不可满足 →
/// `(0, total-1, false)`，调用方回落 200 全量（对齐 Electron 返回 null 的语义）。
/// 注：`bytes=-`（两段皆空）按 JS else 分支 = 全量区间仍算 partial（206）。
/// 消费方 = zplayer-cache:// 文件服务层（本批 16 通道之外，先以单测锁定语义）。
#[allow(dead_code)]
pub fn parse_range_header(range: Option<&str>, total: u64) -> (u64, u64, bool) {
    let full = (0u64, total.saturating_sub(1), false);
    let Some(raw) = range else {
        return full;
    };
    // JS 正则 ^bytes=(\d*)-(\d*)$：前缀 + 两段纯数字（可空）+ 恰一个 '-'
    let Some(spec) = raw.strip_prefix("bytes=") else {
        return full;
    };
    let Some((a, b)) = spec.split_once('-') else {
        return full;
    };
    if !a.bytes().all(|c| c.is_ascii_digit()) || !b.bytes().all(|c| c.is_ascii_digit()) {
        return full;
    }
    let last = total.saturating_sub(1);
    let (start, end) = if !a.is_empty() {
        let start = parse_u64_saturating(a);
        let end = if b.is_empty() { last } else { parse_u64_saturating(b).min(last) };
        (start, end)
    } else if !b.is_empty() {
        // suffix range: bytes=-N → 取最后 N 字节（之前误返回前 N 字节的修复保持）
        let len = parse_u64_saturating(b);
        (total.saturating_sub(len), last)
    } else {
        (0, last)
    };
    if start < total && start <= end {
        (start, end, true)
    } else {
        full
    }
}

/// u64 解析；溢出 → u64::MAX（start 场景必然 ≥ total 判不可满足，end/suffix 场景被
/// min/saturating_sub 归约——对齐 JS parseInt 出大数后的 Math.min/max 行为）。
#[allow(dead_code)]
fn parse_u64_saturating(s: &str) -> u64 {
    s.parse::<u64>().unwrap_or(u64::MAX)
}

// ─────────────────────── meta 扫描（cache-fs.js scanCacheMetas） ───────────────────────

/// 递归找 `_meta.json`。顶层目录黑名单（depth=0 应用，子目录照常递归）语义对齐
/// cache-fs.js：video reconcile 扫整个 cacheRoot 时跳过 music/novel/comic 子树；
/// 坏 JSON 静默跳过；目录不可读静默返回。
pub fn scan_cache_metas(root: &Path, exclude_dirs: &[&str]) -> Vec<Value> {
    let mut out = Vec::new();
    walk_metas(root, 0, exclude_dirs, &mut out);
    out
}

fn walk_metas(dir: &Path, depth: usize, exclude_dirs: &[&str], out: &mut Vec<Value>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else { continue };
        let full = entry.path();
        let name = entry.file_name();
        if file_type.is_dir() {
            if depth == 0 && exclude_dirs.iter().any(|e| *e == name.to_string_lossy()) {
                continue;
            }
            walk_metas(&full, depth + 1, exclude_dirs, out);
        } else if file_type.is_file() && name == "_meta.json" {
            // 坏 JSON 静默跳过（损坏 _meta → 该剧集目录当孤儿，靠 reconcile 专项清理）
            if let Ok(text) = fs::read_to_string(&full) {
                if let Ok(value) = serde_json::from_str::<Value>(&text) {
                    out.push(value);
                }
            }
        }
    }
}

// ─────────────────────── 导出（cache-fs.js CACHE_EXPORT_SCOPES / exportCacheScope） ───────────────────────

/// 导出范围定义（zplayer-cache:export 的 scope → 源/目标映射，与 cache-fs.js 逐条对齐）。
pub struct ExportScope {
    pub target: &'static str,
    pub subdir: Option<&'static str>,
    pub exclude_dirs: &'static [&'static str],
}

pub fn export_scope_of(scope: &str) -> &'static ExportScope {
    const ALL: ExportScope = ExportScope { target: "zplayer-cache", subdir: None, exclude_dirs: &[] };
    match scope {
        "video" => &ExportScope {
            target: "zplayer-video-cache",
            subdir: None,
            // 与 Electron cache-fs.js CACHE_EXPORT_SCOPES 镜像红线：posters = 海报字节
            // 快照（poster-snapshot.ts），不是视频缓存，导出视频缓存不携带
            exclude_dirs: &["music", "novel", "comic", "posters"],
        },
        "music" => &ExportScope { target: "zplayer-music-cache", subdir: Some("music"), exclude_dirs: &[] },
        "novel" => &ExportScope { target: "zplayer-novel-cache", subdir: Some("novel"), exclude_dirs: &[] },
        "comic" => &ExportScope { target: "zplayer-comic-cache", subdir: Some("comic"), exclude_dirs: &[] },
        _ => &ALL,
    }
}

/// 把一段缓存范围复制到外部目录（staging 复制 → rename 原子落位，失败回滚清理）。
/// 对话框选目标目录的交互留在命令层；这里只做文件系统侧。返回 target 绝对路径。
/// 目标不能落在缓存根内（防缓存自复制，含「root 的直接父目录」——JS rel === '..' 口径）；
/// 目标已存在即拒绝（用户重来一次）。
pub fn export_cache_scope(root: &Path, scope: &str, destination_root: &Path) -> Result<PathBuf, String> {
    let export_scope = export_scope_of(scope);
    let resolver = create_cache_path_resolver(root.to_path_buf());
    let logical = match export_scope.subdir {
        Some(sub) => format!("zplayer-cache/{sub}"),
        None => "zplayer-cache".to_string(),
    };
    let source = resolver.resolve(&logical)?;
    let source_meta = fs::metadata(&source).map_err(|_| "缓存不存在".to_string())?;
    if !source_meta.is_dir() {
        return Err("缓存目录无效".to_string());
    }

    let destination = normalize_path(destination_root)
        .ok_or_else(|| "导出目录不能位于应用缓存目录内".to_string())?;
    let root_normalized = normalize_path(root).unwrap_or_else(|| root.to_path_buf());
    let inside_or_equal = path_starts_with(&root_normalized, &destination);
    let direct_parent = root_normalized
        .parent()
        .map(|p| paths_equal(p, &destination))
        .unwrap_or(false);
    if inside_or_equal || direct_parent {
        return Err("导出目录不能位于应用缓存目录内".to_string());
    }

    let target = destination.join(export_scope.target);
    fs::create_dir_all(&destination).map_err(|e| format!("创建导出目录失败: {e}"))?;
    if target.exists() {
        return Err("目标目录已存在，请换一个导出目录".to_string());
    }

    // staging 名对齐 JS `${target}.exporting-<pid>-<millis>`
    let staging = PathBuf::from(format!(
        "{}.exporting-{}-{}",
        target.to_string_lossy(),
        std::process::id(),
        now_millis()
    ));
    let result = (|| -> Result<(), String> {
        if export_scope.subdir.is_some() || export_scope.exclude_dirs.is_empty() {
            copy_dir_all(&source, &staging)?;
        } else {
            // video 范围：顶层剔除 music/novel/comic 子树后逐项复制
            let entries = fs::read_dir(&source).map_err(|e| format!("复制失败: {e}"))?;
            let kept: Vec<_> = entries
                .flatten()
                .filter(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    !export_scope.exclude_dirs.iter().any(|x| *x == name)
                })
                .collect();
            if kept.is_empty() {
                return Err("该类型暂无可导出缓存".to_string());
            }
            fs::create_dir_all(&staging).map_err(|e| format!("复制失败: {e}"))?;
            for entry in kept {
                copy_dir_all(&entry.path(), &staging.join(entry.file_name()))?;
            }
        }
        fs::rename(&staging, &target).map_err(|e| format!("导出落位失败: {e}"))?;
        Ok(())
    })();
    if let Err(err) = result {
        // 失败回滚：清 staging（rm recursive force catch noop 同语义）
        let _ = fs::remove_dir_all(&staging);
        let _ = fs::remove_file(&staging);
        return Err(err);
    }
    Ok(target)
}

/// 递归复制目录（目标缺失则建；文件覆盖写）。缓存树常规无符号链接；链接按目标内容
/// 复制（Electron verbatimSymlinks 保留链接本体——差异已登记，属保守简化）。
pub fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("复制失败: {e}"))?;
    let entries = fs::read_dir(src).map_err(|e| format!("复制失败: {e}"))?;
    for entry in entries.flatten() {
        let file_type = entry.file_type().map_err(|e| format!("复制失败: {e}"))?;
        let to = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_all(&entry.path(), &to)?;
        } else {
            fs::copy(entry.path(), &to).map_err(|e| format!("复制失败: {e}"))?;
        }
    }
    Ok(())
}

/// 通用复制（文件或目录）——cache-move 的 rename 失败回退臂用（JS fsp.cp 文件目录通吃）。
pub fn copy_any(src: &Path, dst: &Path) -> Result<(), String> {
    let meta = fs::metadata(src).map_err(|e| format!("复制失败: {e}"))?;
    if meta.is_dir() {
        copy_dir_all(src, dst)
    } else {
        fs::copy(src, dst).map(|_| ()).map_err(|e| format!("复制失败: {e}"))
    }
}

// ─────────────────────── 文件名净化（cache-export-mp4.js） ───────────────────────

/// 非法字符段（`\\/:*?"<>|` 连续段）替换为单个 `_`（JS `/[\\/:*?"<>|]+/g → '_'` 对齐）。
pub fn sanitize_export_filename(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut in_run = false;
    for ch in name.chars() {
        if matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
            if !in_run {
                out.push('_');
                in_run = true;
            }
        } else {
            out.push(ch);
            in_run = false;
        }
    }
    out
}

/// 输出文件名净化（sanitizeOutName 对齐）：`show-ep` 拼接 → 非法字符替换 → 限长 120。
/// 消费方 = 渲染层导出面板/Phase B 文件服务层，先以单测锁定语义。
#[allow(dead_code)]
pub fn sanitize_out_name(show_name: &str, ep_name: &str) -> String {
    sanitize_export_filename(&format!("{show_name}-{ep_name}"))
        .chars()
        .take(120)
        .collect()
}

// ─────────────────────── mp4 可导出清单（cache-export-mp4.js listMp4Exportables） ───────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mp4Exportable {
    pub manifest_abs: String,
    pub show_name: String,
    pub ep_dir_name: String,
    pub ep_name: String,
    pub size_hint: u64,
}

/// 递归找所有 manifest.m3u8（cacheRoot/<剧>/<EPxx-集名>/manifest.m3u8，三层足够，
/// 深度闸与 JS `depth > 3` return 逐字对齐），并附 EP 目录直接子项体积估算。
pub fn list_mp4_exportables(cache_dir: &Path) -> Vec<Mp4Exportable> {
    let mut out = Vec::new();
    walk_manifests(cache_dir, 0, &mut out);
    for item in out.iter_mut() {
        let ep_dir = Path::new(&item.manifest_abs).parent().map(Path::to_path_buf).unwrap_or_default();
        item.size_hint = dir_size_hint(&ep_dir);
    }
    out
}

fn walk_manifests(dir: &Path, depth: usize, out: &mut Vec<Mp4Exportable>) {
    if depth > 3 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else { continue };
        let full = entry.path();
        if file_type.is_dir() {
            walk_manifests(&full, depth + 1, out);
        } else if file_type.is_file() && entry.file_name() == "manifest.m3u8" {
            let ep_dir_name = dir.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let show_name = dir
                .parent()
                .and_then(|p| p.file_name())
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let ep_name = strip_ep_prefix(&ep_dir_name);
            out.push(Mp4Exportable {
                manifest_abs: full.to_string_lossy().into_owned(),
                show_name,
                ep_dir_name,
                ep_name,
                size_hint: 0,
            });
        }
    }
}

/// `^EP\d+-` 前缀剥除（JS replace 对齐；无前缀原样返回）。
fn strip_ep_prefix(ep_dir_name: &str) -> String {
    if let Some(rest) = ep_dir_name.strip_prefix("EP") {
        let digits = rest.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits > 0 && rest[digits..].starts_with('-') {
            return rest[digits + 1..].to_string();
        }
    }
    ep_dir_name.to_string()
}

fn dir_size_hint(dir: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                total += meta.len();
            }
        }
    }
    total
}

// ─────────────────────── 小工具 ───────────────────────

pub fn now_millis() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn unique_temp_dir(tag: &str) -> PathBuf {
        static SEQ: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "zplayer-cachefs-{}-{}-{}-{}",
            tag,
            std::process::id(),
            now_millis(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_file(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    // ── 路径守卫：穿越形态是 spec P4 完成门槛，逐形态直锁 ──

    #[test]
    fn resolver_rejects_parent_escapes() {
        let root = unique_temp_dir("esc");
        let resolver = create_cache_path_resolver(root.clone());
        assert!(resolver.resolve("../steal").is_err());
        assert!(resolver.resolve("../../steal").is_err());
        assert!(resolver.resolve("video/../../steal").is_err());
        assert!(resolver.resolve("a/../../b").is_err());
        assert!(resolver.resolve("a/b/../../../c").is_err());
        assert!(resolver.resolve("video/..").is_ok(), "回落到 root 本身合法（JS rel='' 口径）");
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn resolver_rejects_other_drive_and_backslash_escapes() {
        let root = unique_temp_dir("drive");
        let resolver = create_cache_path_resolver(root.clone());
        // 其他盘符绝对路径（root 盘符之外的任选盘，纯词法判定不触 fs）
        let root_drive = root.to_string_lossy().chars().next().map(|c| c.to_ascii_uppercase()).unwrap_or('C');
        let other_drive = if root_drive == 'C' { 'D' } else { 'C' };
        assert!(resolver.resolve(&format!("{other_drive}:\\somewhere\\evil")).is_err());
        assert!(resolver.resolve(&format!("{other_drive}:/somewhere/evil")).is_err());
        // 反斜杠穿越形态
        assert!(resolver.resolve("..\\steal").is_err());
        assert!(resolver.resolve("video\\..\\..\\steal").is_err());
        assert!(resolver.resolve("a\\..\\..\\b").is_err());
        // UNC 绝对路径
        assert!(resolver.resolve("\\\\server\\share\\x").is_err());
        // 有根无盘符（\foo）
        assert!(resolver.resolve("\\foo").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolver_allows_legal_deep_paths_and_prefix_convention() {
        let root = unique_temp_dir("legal");
        let resolver = create_cache_path_resolver(root.clone());
        let deep = resolver.resolve("video/show01/EP01-第一集/segments/00001.ts").unwrap();
        assert_eq!(deep, root.join("video").join("show01").join("EP01-第一集").join("segments").join("00001.ts"));
        // `zplayer-cache/` 前缀既有约定 → root 之下再套一层 zplayer-cache
        let prefixed = resolver.resolve("zplayer-cache/music/a.txt").unwrap();
        assert_eq!(prefixed, root.join("zplayer-cache").join("music").join("a.txt"));
        // 空串 → root 本身；root 内绝对路径合法
        assert_eq!(resolver.resolve("").unwrap(), root);
        let inside_abs = root.join("video").join("a.ts");
        assert_eq!(resolver.resolve(&inside_abs.to_string_lossy()).unwrap(), inside_abs);
        let _ = fs::remove_dir_all(&root);
    }

    // ── Range 解析：三形态 + 畸形 ──

    #[test]
    fn range_parses_three_forms() {
        assert_eq!(parse_range_header(Some("bytes=0-99"), 1000), (0, 99, true));
        assert_eq!(parse_range_header(Some("bytes=100-"), 1000), (100, 999, true));
        assert_eq!(parse_range_header(Some("bytes=-50"), 1000), (950, 999, true), "suffix 取最后 N 字节");
        assert_eq!(parse_range_header(Some("bytes=-"), 1000), (0, 999, true), "双空段 = JS else 分支全量 partial");
    }

    #[test]
    fn range_clamps_and_rejects_unsatisfiable() {
        // end 超界钳到 size-1；suffix 超长取全文件
        assert_eq!(parse_range_header(Some("bytes=0-5000"), 1000), (0, 999, true));
        assert_eq!(parse_range_header(Some("bytes=-5000"), 1000), (0, 999, true));
        // start 越界 → 不可满足 → 200 全量
        assert_eq!(parse_range_header(Some("bytes=1000-"), 1000), (0, 999, false));
        assert_eq!(parse_range_header(Some("bytes=1001-1002"), 1000), (0, 999, false));
        // 空文件任何区间不可满足
        assert_eq!(parse_range_header(Some("bytes=0-"), 0), (0, 0, false));
        assert_eq!(parse_range_header(None, 0), (0, 0, false));
    }

    #[test]
    fn range_rejects_malformed() {
        for bad in [
            "bytes=",
            "bytes=1-2-3",
            "bytes=a-b",
            "bytes= 0-1",
            "bytes=0-1 ",
            "bytes=+0-1",
            "bytes=0x10-",
            "byt=0-1",
            "",
            "bytes=-x",
        ] {
            assert_eq!(parse_range_header(Some(bad), 1000), (0, 999, false), "畸形应回落 200 全量: {bad:?}");
        }
    }

    // ── meta 扫描：excludeDirs + 坏 JSON 跳过（tempdir 实测） ──

    #[test]
    fn scan_metas_excludes_top_dirs_and_skips_bad_json() {
        let root = unique_temp_dir("scan");
        write_file(&root.join("music/a/_meta.json"), r#"{"kind":"music","name":"m1"}"#);
        write_file(&root.join("novel/b/_meta.json"), r#"{"kind":"novel","name":"n1"}"#);
        write_file(&root.join("comic/c/_meta.json"), r#"{"kind":"comic","name":"c1"}"#);
        write_file(&root.join("video/show/EP01/_meta.json"), r#"{"kind":"video","name":"v1"}"#);
        write_file(&root.join("video/show/EP02/_meta.json"), "{broken json");
        write_file(&root.join("root-level.json"), r#"{"kind":"other"}"#);

        let excluded = scan_cache_metas(&root, &["music", "novel", "comic"]);
        assert_eq!(excluded.len(), 1, "黑名单三子树跳过 + 坏 JSON 静默: {excluded:?}");
        assert_eq!(excluded[0]["name"], "v1");

        let all = scan_cache_metas(&root, &[]);
        assert_eq!(all.len(), 4, "无黑名单时四份好 meta 全收（坏 JSON 仍跳过）: {all:?}");

        // 顶层黑名单只作用于 depth=0：子目录里叫 music 的目录不豁免
        write_file(&root.join("video/music/_meta.json"), r#"{"name":"nested-music"}"#);
        let excluded2 = scan_cache_metas(&root, &["music", "novel", "comic"]);
        assert_eq!(excluded2.len(), 2, "子目录 music 照常递归: {excluded2:?}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_metas_silent_on_missing_root() {
        let missing = std::env::temp_dir().join("zplayer-cachefs-definitely-missing-dir");
        assert!(scan_cache_metas(&missing, &[]).is_empty());
    }

    // ── 导出：staging → rename、目标拒绝、已存在拒绝、范围剔除 ──

    #[test]
    fn export_scope_all_copies_tree_to_target() {
        let root = unique_temp_dir("exp1");
        let dest = unique_temp_dir("exp1d");
        write_file(&root.join("zplayer-cache/video/show/EP01/_meta.json"), r#"{"name":"v"}"#);
        write_file(&root.join("zplayer-cache/music/a.mp3"), "audio");

        let target = export_cache_scope(&root, "all", &dest).unwrap();
        assert_eq!(target, dest.join("zplayer-cache"));
        assert!(target.join("video/show/EP01/_meta.json").is_file());
        assert!(target.join("music/a.mp3").is_file());
        // staging 已被 rename 走，dest 不留 .exporting-* 残留
        let leftovers: Vec<_> = fs::read_dir(&dest).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(leftovers.len(), 1, "无 staging 残留: {leftovers:?}");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&dest);
    }

    #[test]
    fn export_scope_video_excludes_other_kind_subtrees() {
        let root = unique_temp_dir("exp2");
        let dest = unique_temp_dir("exp2d");
        write_file(&root.join("zplayer-cache/video/show/_meta.json"), r#"{"name":"v"}"#);
        write_file(&root.join("zplayer-cache/music/a.mp3"), "audio");
        write_file(&root.join("zplayer-cache/novel/b.txt"), "text");
        write_file(&root.join("zplayer-cache/comic/c.png"), "img");
        write_file(&root.join("zplayer-cache/posters/h1/poster.jpg"), "img");

        let target = export_cache_scope(&root, "video", &dest).unwrap();
        assert_eq!(target, dest.join("zplayer-video-cache"));
        assert!(target.join("video/show/_meta.json").is_file());
        assert!(!target.join("music").exists());
        assert!(!target.join("novel").exists());
        assert!(!target.join("comic").exists());
        assert!(!target.join("posters").exists());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&dest);
    }

    #[test]
    fn export_scope_music_uses_subdir_source() {
        let root = unique_temp_dir("exp3");
        let dest = unique_temp_dir("exp3d");
        write_file(&root.join("zplayer-cache/music/abc/a.mp3"), "audio");
        write_file(&root.join("zplayer-cache/video/v.mp4"), "video");

        let target = export_cache_scope(&root, "music", &dest).unwrap();
        assert_eq!(target, dest.join("zplayer-music-cache"));
        assert!(target.join("abc/a.mp3").is_file(), "subdir 源的子项直接落在 target 顶层");
        assert!(!target.join("video").exists());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&dest);
    }

    #[test]
    fn export_scope_rejects_bad_destination_and_existing_target() {
        let root = unique_temp_dir("exp4");
        let dest = unique_temp_dir("exp4d");
        write_file(&root.join("zplayer-cache/video/v.mp4"), "video");

        // 目标在缓存根内 / 等于缓存根 / root 的直接父目录（JS rel==='..' 口径）→ 拒绝
        assert_eq!(export_cache_scope(&root, "all", &root.join("sub")).unwrap_err(), "导出目录不能位于应用缓存目录内");
        assert_eq!(export_cache_scope(&root, "all", &root).unwrap_err(), "导出目录不能位于应用缓存目录内");
        if let Some(parent) = root.parent() {
            assert_eq!(export_cache_scope(&root, "all", parent).unwrap_err(), "导出目录不能位于应用缓存目录内");
        }

        // 目标已存在 → 拒绝
        fs::create_dir_all(dest.join("zplayer-cache")).unwrap();
        assert_eq!(export_cache_scope(&root, "all", &dest).unwrap_err(), "目标目录已存在，请换一个导出目录");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&dest);
    }

    #[test]
    fn export_scope_video_empty_after_exclude_rejects() {
        let root = unique_temp_dir("exp5");
        let dest = unique_temp_dir("exp5d");
        write_file(&root.join("zplayer-cache/music/a.mp3"), "audio");
        assert_eq!(export_cache_scope(&root, "video", &dest).unwrap_err(), "该类型暂无可导出缓存");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&dest);
    }

    #[test]
    fn export_scope_missing_cache_rejects() {
        let root = unique_temp_dir("exp6");
        let dest = unique_temp_dir("exp6d");
        assert_eq!(export_cache_scope(&root, "all", &dest).unwrap_err(), "缓存不存在");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&dest);
    }

    // ── 复制 / 净化 / mp4 清单 ──

    #[test]
    fn copy_any_handles_file_and_dir() {
        let src = unique_temp_dir("cp1");
        let dst = unique_temp_dir("cp1d");
        write_file(&src.join("a.txt"), "aaa");
        write_file(&src.join("sub/b.txt"), "bbb");
        copy_any(&src.join("a.txt"), &dst.join("file-copy.txt")).unwrap();
        assert_eq!(fs::read_to_string(dst.join("file-copy.txt")).unwrap(), "aaa");
        copy_any(&src, &dst.join("dir-copy")).unwrap();
        assert_eq!(fs::read_to_string(dst.join("dir-copy/sub/b.txt")).unwrap(), "bbb");
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dst);
    }

    #[test]
    fn sanitize_replaces_illegal_runs_and_caps_length() {
        assert_eq!(sanitize_out_name("My:Show", "EP01/xx"), "My_Show-EP01_xx");
        assert_eq!(sanitize_out_name("剧名", "第一集"), "剧名-第一集");
        assert_eq!(sanitize_export_filename("a//b::c"), "a_b_c", "连续非法字符合并为单个下划线");
        assert_eq!(sanitize_export_filename("clean"), "clean");
        let long = sanitize_out_name(&"s".repeat(200), &"e".repeat(200));
        assert_eq!(long.chars().count(), 120);
    }

    #[test]
    fn list_mp4_exportables_walks_three_levels_and_strips_ep_prefix() {
        let root = unique_temp_dir("mp4");
        write_file(&root.join("showA/EP01-第一集/manifest.m3u8"), "#EXTM3U");
        write_file(&root.join("showA/EP01-第一集/seg1.ts"), "12345");
        write_file(&root.join("showA/EP02-第二集/manifest.m3u8"), "#EXTM3U");
        write_file(&root.join("plainDir/manifest.m3u8"), "#EXTM3U");
        // 深度闸：三层内可见、四层外不可见（JS depth>3 return 对齐）
        write_file(&root.join("a/b/c/manifest.m3u8"), "#EXTM3U");
        write_file(&root.join("a/b/c/d/manifest.m3u8"), "#EXTM3U");

        let items = list_mp4_exportables(&root);
        let paths: Vec<&str> = items.iter().map(|i| i.manifest_abs.as_str()).collect();
        assert_eq!(items.len(), 4, "深度闸内 4 份 manifest（a/b/c/d 第四层除外）: {paths:?}");

        let ep1 = items.iter().find(|i| i.ep_dir_name == "EP01-第一集").unwrap();
        assert_eq!(ep1.show_name, "showA");
        assert_eq!(ep1.ep_name, "第一集");
        assert_eq!(ep1.size_hint, 5 + 7, "EP 目录直接子项体积估算（manifest 7B + seg 5B）");

        let plain = items.iter().find(|i| i.ep_dir_name == "plainDir").unwrap();
        assert_eq!(plain.ep_name, "plainDir", "无 EP 前缀原样返回");
        assert_eq!(plain.show_name, root.file_name().unwrap().to_string_lossy());

        assert!(!paths.iter().any(|p| p.contains("a\\b\\c\\d") || p.ends_with("d/manifest.m3u8") || p.ends_with("d\\manifest.m3u8")), "第四层 manifest 不收: {paths:?}");
        let _ = fs::remove_dir_all(&root);
    }
}
