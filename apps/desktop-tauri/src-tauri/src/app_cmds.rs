// P2 Rust 命令层：窗口控制 / 本地小说 / 凭据配置存储 / 外链 / boot。
// 窗口控制刻意自写命令（P0 实证 core:default 下应用命令可直接 invoke），
// 不猜 core:window 细分权限；maximize 变更经 Rust emit 事件推给渲染层。
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;

// ── 窗口控制 ──

#[tauri::command]
pub fn window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

/// 与 Electron 主进程 window-maximize 语义对齐：有最大化则还原，否则最大化（toggle）。
#[tauri::command]
pub fn window_maximize_toggle(window: tauri::WebviewWindow) -> Result<bool, String> {
    let maximized = window.is_maximized().map_err(|e| e.to_string())?;
    if maximized {
        window.unmaximize().map_err(|e| e.to_string())?;
    } else {
        window.maximize().map_err(|e| e.to_string())?;
    }
    window.is_maximized().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_close(window: tauri::WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_is_maximized(window: tauri::WebviewWindow) -> Result<bool, String> {
    window.is_maximized().map_err(|e| e.to_string())
}

/// 应用退出（对齐 Electron ipcMain.handle('app:quit') → app.quit()）：
/// pet 窗右键「退出 ZPlayer」通道，主会话经 legacy 桥把 'app:quit' 映射到本命令。
/// app.exit(0) 走 code:Some 的 ExitRequested，不被宠物守卫拦截。
#[tauri::command]
pub fn app_quit(app: tauri::AppHandle) {
    app.exit(0);
}

// ── 本地小说（appData/local-novels/<bookId>.txt） ──

/// bookId 与 Electron 主进程 LOCAL_NOVEL_ID_RE 对齐（16 位 hex 指纹）——
/// 同时消除 Windows 保留名（con/nul）与路径分隔符风险。
pub fn sanitize_book_id(raw: &str) -> Result<String, String> {
    let ok = raw.len() == 16 && raw.chars().all(|c| c.is_ascii_hexdigit());
    if !ok {
        return Err("非法 bookId（应为 16 位 hex）".into());
    }
    Ok(raw.to_string())
}

fn local_novels_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(base.join("local-novels"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelPickResult {
    pub file_name: String,
    pub text: String,
}

#[tauri::command]
pub async fn novel_local_pick() -> Result<Option<NovelPickResult>, String> {
    // 对话框 + 整文件读取 + GBK 解码全部进 spawn_blocking（数 MB 文本的磁盘 IO
    // 不占 tokio worker——审核 H-P2-2）
    let picked = tauri::async_runtime::spawn_blocking(|| -> Result<Option<NovelPickResult>, String> {
        let Some(path) = rfd::FileDialog::new()
            .add_filter("文本文件", &["txt", "text"])
            .pick_file()
        else {
            return Ok(None)
        };
        let file_name = path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        // 与 Electron 主进程同语义：严格 UTF-8 失败回退 GBK（中文小说 TXT 常见编码）
        let bytes = std::fs::read(&path).map_err(|e| format!("读取失败: {e}"))?;
        let text = match String::from_utf8(bytes) {
            Ok(text) => text,
            Err(err) => {
                let (decoded, _, had_errors) = encoding_rs::GBK.decode(err.as_bytes());
                if had_errors {
                    return Err("读取失败: 文件既不是 UTF-8 也不是 GBK 编码".into());
                }
                decoded.into_owned()
            }
        };
        Ok(Some(NovelPickResult { file_name, text }))
    })
    .await
    .map_err(|e| e.to_string())?;
    picked
}

#[tauri::command(async)]
pub fn novel_local_read(app: tauri::AppHandle, book_id: String) -> Result<Option<String>, String> {
    let id = sanitize_book_id(&book_id)?;
    let path = local_novels_dir(&app)?.join(format!("{id}.txt"));
    if !path.exists() {
        return Ok(None);
    }
    Ok(Some(std::fs::read_to_string(&path).map_err(|e| format!("读取失败: {e}"))?))
}

#[tauri::command(async)]
pub fn novel_local_save(app: tauri::AppHandle, book_id: String, text: String) -> Result<(), String> {
    let id = sanitize_book_id(&book_id)?;
    let dir = local_novels_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // 上限与 Electron 对齐（32MiB；网文 TXT 常见 5-20MB，审核 H-P1-1）
    write_atomic(dir.join(format!("{id}.txt")), text.as_bytes(), 32 * 1024 * 1024)
}

#[tauri::command(async)]
pub fn novel_local_delete(app: tauri::AppHandle, book_id: String) -> Result<(), String> {
    let id = sanitize_book_id(&book_id)?;
    let path = local_novels_dir(&app)?.join(format!("{id}.txt"));
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("删除失败: {e}"))?;
    }
    Ok(())
}

// ── 凭据配置存储（appData/config-store/<key>.json；键白名单 webdav/github） ──

fn config_store_path(app: &tauri::AppHandle, key: &str) -> Result<PathBuf, String> {
    if !matches!(key, "webdav" | "github" | "dav-media") {
        return Err("非法配置键".into());
    }
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(base.join("config-store").join(format!("{key}.json")))
}

/// write_atomic 的 tmp 序号（进程内自增）：上轮修复只加了 pid——同进程内并发写同路径
/// 仍共用同名 tmp，第二个 rename NotFound 假报错（red team P2-3）。pid + 单调序号后
/// 同进程每次写拿到不同 tmp 名，跨进程由 pid 区分。
static WRITE_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// tmp + rename 原子写（对齐 Electron main.js「防半截文件」语义；rename 失败清 tmp）。
pub fn write_atomic(path: PathBuf, bytes: &[u8], max_bytes: usize) -> Result<(), String> {
    if bytes.len() > max_bytes {
        return Err("内容超过大小上限".into());
    }
    // tmp 名唯一：pid + 进程内自增序号，同进程严格唯一、跨进程按 pid 区分。
    // Electron cache-protocol-service 用 Date.now()+random——同为「同进程内实践唯一」
    // 语义（时间戳本身跨进程不保证唯一），这里用单调序号是同进程更强的确定性形态。
    let tmp = path.with_extension(format!(
        "{}-{}.tmp",
        std::process::id(),
        WRITE_TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::write(&tmp, bytes).map_err(|e| format!("写入失败: {e}"))?;
    if let Err(e) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("落盘失败: {e}"))
    }
    Ok(())
}

#[tauri::command(async)]
pub fn config_store_get(app: tauri::AppHandle, key: String) -> Result<Option<Value>, String> {
    let path = config_store_path(&app, &key)?;
    if !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取失败: {e}"))?;
    // 解密失败也返回 None：Electron 语义 = 让用户重新填写而非崩溃（下次 set 自动迁移加密）
    Ok(unseal(&raw))
}

#[tauri::command(async)]
pub fn config_store_set(app: tauri::AppHandle, key: String, value: Value) -> Result<(), String> {
    let path = config_store_path(&app, &key)?;
    // 空配置 = 删除语义，逐键对齐 Electron set handler 谓词（webdav: !config.url 即删
    // main.js L508-521；github: !config.token 即删 L541-544；dav-media: 空数组即删）
    // ——清空表单保存不留含密码/token 的加密残档（审核 P2：隐私残留面）
    let should_delete = match key.as_str() {
        "webdav" => value.get("url").and_then(|v| v.as_str()).map(|s| s.is_empty()).unwrap_or(true),
        "github" => value.get("token").and_then(|v| v.as_str()).map(|s| s.is_empty()).unwrap_or(true),
        // 媒体账号是一个数组：空数组 = 删除该文件
        "dav-media" => value.as_array().map(|items| items.is_empty()).unwrap_or(true),
        _ => !value.is_object(),
    };
    if should_delete {
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| format!("删除失败: {e}"))?;
        }
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // DPAPI 加密信封（Windows）；加密失败/非 Windows 自动明文降级 + warn
    let raw = seal(&value);
    write_atomic(path, raw.as_bytes(), 4 * 1024 * 1024)
}

// ── 凭据加密信封（对齐 Electron encryptConfigBlob / decryptConfigBlob） ──
// 格式 {v:1, enc:true, data:<base64>}：Windows DPAPI，DPAPI 失败或非 Windows 明文降级 + warn。
// 旧明文 JSON 读兼容；解密失败按「无配置」返 None 不崩，下次 set 自动迁移加密。

fn seal(value: &Value) -> String {
    #[cfg(windows)]
    {
        use base64::Engine;
        match dpapi_protect(serde_json::to_string(value).unwrap_or_default().as_bytes()) {
            Ok(cipher) => {
                let data = base64::engine::general_purpose::STANDARD.encode(&cipher);
                serde_json::json!({ "v": 1, "enc": true, "data": data }).to_string()
            }
            Err(err) => {
                eprintln!("[tauri] DPAPI encrypt failed, plaintext fallback: {err}");
                serde_json::to_string_pretty(value).unwrap_or_default()
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = value;
        eprintln!("[tauri] DPAPI unavailable, credentials saved in plain text");
        serde_json::to_string_pretty(value).unwrap_or_default()
    }
}

fn unseal(raw: &str) -> Option<Value> {
    let parsed: Value = serde_json::from_str(raw).ok()?;
    let is_envelope = parsed.get("enc") == Some(&serde_json::json!(true));
    if is_envelope {
        // 加密信封只有 Windows DPAPI 能解（dpapi_unprotect 是 #[cfg(windows)]）。
        // 非 Windows 的 seal 只写明文，这里的信封来自 Windows 侧同步/备份 → 无法解密，
        // 按「无配置」返 None 不崩，下次 set 会以本端格式（明文）重写迁移。
        #[cfg(windows)]
        {
            let Some(data) = parsed.get("data").and_then(|d| d.as_str()) else { return None };
            let plain = dpapi_unprotect(data).and_then(|b| String::from_utf8(b).ok())?;
            // Electron 语义：解密结果必须是对象/数组，否则视为无配置
            let inner: Value = serde_json::from_str(&plain).ok()?;
            return (inner.is_object() || inner.is_array()).then_some(inner);
        }
        #[cfg(not(windows))]
        {
            eprintln!("[tauri] encrypted credential envelope needs Windows DPAPI, ignored on this platform");
            return None;
        }
    } else {
        (parsed.is_object() || parsed.is_array()).then_some(parsed)
    }
}

// DPAPI（Windows 凭据保护 API）：同用户其他进程读不出明文。
// 无附加熵，对齐 Electron safeStorage 的 Windows 分支；分配出的 buffer 由调用方 LocalFree 释放。

#[cfg(windows)]
fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    
    use windows::core::PCWSTR;

    let input = CRYPT_INTEGER_BLOB {
        cbData: plain.len() as u32,
        pbData: plain.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // windows crate 0.62: CryptProtectData returns Result<(), Error> (not BOOL)
    let result = unsafe { CryptProtectData(&input, PCWSTR::null(), None, None, None, 0, &mut output) };
    if let Err(e) = result {
        return Err(format!("CryptProtectData: {e}"));
    }
    let vec = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe { LocalFree(Some(HLOCAL(output.pbData as *const _ as _))) };
    Ok(vec)
}

#[cfg(windows)]
fn dpapi_unprotect(cipher_b64: &str) -> Option<Vec<u8>> {
    use windows::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};
    use windows::Win32::Foundation::{LocalFree, HLOCAL};

    use base64::Engine;
    let cipher = base64::engine::general_purpose::STANDARD.decode(cipher_b64).ok()?;
    let input = CRYPT_INTEGER_BLOB {
        cbData: cipher.len() as u32,
        pbData: cipher.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // 6-param signature in windows 0.62 (no prompt-struct param)
    let result = unsafe { CryptUnprotectData(&input, None, None, None, None, 0, &mut output) };
    if let Err(e) = result {
        eprintln!("[tauri] DPAPI decrypt failed: {e}");
        return None;
    }
    let vec = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe { LocalFree(Some(HLOCAL(output.pbData as *const _ as _))) };
    Some(vec)
}

// ── 外链 / boot ──

#[tauri::command]
pub fn open_external(raw: String) -> Result<(), String> {
    let url = url::Url::parse(&raw).map_err(|e| format!("无效 URL: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("仅允许 http/https 外链".into());
    }
    open::that_detached(raw).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn boot_done(app: tauri::AppHandle) -> Result<(), String> {
    // P5.1 接入启动画面时序：boot 页动画播完回话 → 置 splash_done → 双条件揭示主窗
    // （语义对齐 Electron ipcMain.handle('boot:done')，幂等）
    crate::multiwindow_cmd::on_boot_done(&app);
    Ok(())
}

// ── 外挂字幕本地读取（对齐 Electron zplayer:subtitle:pick-and-read）──
// 渲染层无 Node fs：选文件 + 读字节在 spawn_blocking 完成，base64 过桥；≤5MB 上限对齐主进程。
#[tauri::command]
pub async fn subtitle_pick_and_read() -> Value {
    let picked = tauri::async_runtime::spawn_blocking(|| -> Result<Value, String> {
        let Some(path) = rfd::FileDialog::new()
            .add_filter("字幕文件", &["srt", "rt", "vtt"])
            .add_filter("所有文件", &["*"])
            .pick_file()
        else {
            return Ok(json!({ "canceled": true }));
        };
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let meta = std::fs::metadata(&path).map_err(|e| format!("读取失败: {e}"))?;
        if meta.len() > 5 * 1024 * 1024 {
            return Ok(json!({ "canceled": false, "error": "字幕文件超过 5MB 上限" }));
        }
        let bytes = std::fs::read(&path).map_err(|e| format!("读取失败: {e}"))?;
        use base64::Engine;
        let base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok(json!({
            "canceled": false,
            "name": name,
            "sizeBytes": meta.len(),
            "base64": base64,
        }))
    })
    .await;
    match picked {
        Ok(Ok(value)) => value,
        Ok(Err(e)) => json!({ "canceled": false, "error": e }),
        Err(e) => json!({ "canceled": false, "error": format!("读取失败: {e}") }),
    }
}

// ── 壁纸保存到本地（对齐 Electron wallpaper-download）──
// 原生保存对话框定路径，Rust reqwest 代取字节落盘（WebView <img> 无法写文件）。
#[tauri::command]
pub async fn wallpaper_download(app: tauri::AppHandle, url: String, title: Option<String>) -> Value {
    if url.is_empty() {
        return json!({ "error": "缺少图片 URL" });
    }
    let parsed = match crate::http_cmd::validate_http_url(&url) {
        Ok(u) => u,
        Err(e) => return json!({ "error": e }),
    };
    let ext = Path::new(parsed.path())
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("jpg")
        .to_ascii_lowercase();
    let safe_title: String = title
        .unwrap_or_else(|| "wallpaper".into())
        .chars()
        .map(|c| if "\\/:*?\"<>|\r\n".contains(c) { '_' } else { c })
        .collect();
    let default_name = format!(
        "{}-{}.{}",
        safe_title.chars().take(80).collect::<String>(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0),
        ext,
    );
    let default_dir = app.path().picture_dir().ok();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new();
        if let Some(dir) = default_dir {
            dialog = dialog.set_directory(dir);
        }
        dialog
            .set_file_name(&default_name)
            .add_filter("图片", &["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"])
            .save_file()
    })
    .await;
    let Some(path) = picked.ok().flatten() else {
        return json!({ "canceled": true });
    };
    let response = crate::http_cmd::HTTP_CLIENT
        .get(&url)
        .timeout(std::time::Duration::from_secs(60))
        .send()
        .await;
    let response = match response {
        Ok(r) => r,
        Err(e) => return json!({ "error": format!("下载失败: {e}") }),
    };
    if !response.status().is_success() {
        return json!({ "error": format!("下载失败 HTTP {}", response.status().as_u16()) });
    }
    let bytes = match response.bytes().await {
        Ok(b) => b,
        Err(e) => return json!({ "error": format!("下载失败: {e}") }),
    };
    match std::fs::write(&path, &bytes) {
        Ok(_) => json!({ "canceled": false, "filePath": path.to_string_lossy() }),
        Err(e) => json!({ "error": format!("保存失败: {e}") }),
    }
}

#[cfg(test)]
mod tests {
    use super::sanitize_book_id;

    #[test]
    fn sanitize_rejects_non_hex_and_wrong_length() {
        assert!(sanitize_book_id("../etc/passwd").is_err());
        assert!(sanitize_book_id("con").is_err());
        assert!(sanitize_book_id("").is_err());
        assert!(sanitize_book_id("小说-abc_123").is_err());
        assert!(sanitize_book_id("0123456789abcdefg").is_err());
    }

    #[test]
    fn sanitize_allows_16_hex_fingerprint() {
        assert_eq!(sanitize_book_id("0123456789abcdef").unwrap(), "0123456789abcdef");
    }

    #[test]
    fn write_atomic_concurrent_same_path_all_succeed() {
        use super::write_atomic;
        // red team P2-3 回归锁：上轮修复只加 pid——同进程并发写同路径仍共用同名 tmp，
        // 第二个 rename NotFound 假报错；pid+自增序号后每次写独立 tmp，8 路并发全部成功、
        // 无 tmp 残留、最终文件是其中一次写的内容。
        let dir = std::env::temp_dir().join(format!(
            "zp-wa-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("note.txt");
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let target = target.clone();
                std::thread::spawn(move || write_atomic(target, format!("payload-{i}").as_bytes(), 1024))
            })
            .collect();
        for handle in handles {
            handle.join().unwrap().expect("并发同路径写必须全部成功");
        }
        let final_text = std::fs::read_to_string(&target).unwrap();
        assert!(final_text.starts_with("payload-"), "最终内容必须是某一次写: {final_text}");
        let leftovers: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "成功写不应残留 tmp: {leftovers:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn credential_envelope_roundtrip() {
        use super::{seal, unseal};
        use serde_json::json;
        let value = json!({"url": "https://dav.example.com", "password": "secret123", "nested": {"a": 1}});
        let sealed = seal(&value);
        assert!(sealed.contains("\"enc\":true"), "seal must produce encrypted envelope: {sealed}");
        assert!(!sealed.contains("secret123"), "ciphertext must not leak plaintext: {sealed}");
        assert_eq!(unseal(&sealed), Some(value));
    }

    #[cfg(windows)]
    #[test]
    fn credential_envelope_rejects_corrupt() {
        use super::unseal;
        // Bad base64 and truncated ciphertext both map to "no config" (None), no panic
        for bad in [
            r#"{"v":1,"enc":true,"data":"!!!"}"#,
            r#"{"v":1,"enc":true,"data":"AAAA"}"#,
            r#"{"v":1,"enc":true}"#,
        ] {
            assert_eq!(unseal(bad), None, "corrupt envelope must be None: {bad}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn credential_plaintext_compat() {
        use super::unseal;
        use serde_json::json;
        // Legacy plaintext JSON still reads (object/array), non-JSON returns None
        assert_eq!(unseal(r#"{"password":"p"}"#), Some(json!({"password": "p"})));
        assert_eq!(unseal("[1,2,3]"), Some(json!([1, 2, 3])));
        assert_eq!(unseal("not json"), None);
    }

    #[cfg(not(windows))]
    #[test]
    fn credential_plaintext_roundtrip_on_non_windows() {
        use super::{seal, unseal};
        use serde_json::json;
        let value = json!({"password": "p"});
        assert_eq!(unseal(&seal(&value)), Some(value));
    }
}
