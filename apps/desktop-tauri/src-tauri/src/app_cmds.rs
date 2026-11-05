// P2 Rust 命令层：窗口控制 / 本地小说 / 凭据配置存储 / 外链 / boot。
// 窗口控制刻意自写命令（P0 实证 core:default 下应用命令可直接 invoke），
// 不猜 core:window 细分权限；maximize 变更经 Rust emit 事件推给渲染层。
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use tauri::Emitter;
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

// ── 本地小说（appData/local-novels/<bookId>.txt） ──

/// bookId 严格校验：仅字母数字/连字符/下划线/CJK；含任何其他字符（含路径分隔符）即拒绝。
pub fn sanitize_book_id(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.len() > 120 {
        return Err("bookId 为空或过长".into());
    }
    let ok = raw.chars().all(|c| {
        c.is_alphanumeric() || c == '-' || c == '_' || ('\u{4e00}'..='\u{9fff}').contains(&c)
    });
    if !ok {
        return Err("非法 bookId".into());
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
    let picked = tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .add_filter("文本文件", &["txt"])
        .pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(path) = picked else { return Ok(None) };
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let text = std::fs::read_to_string(&path).map_err(|e| format!("读取失败: {e}"))?;
    Ok(Some(NovelPickResult { file_name, text }))
}

#[tauri::command]
pub fn novel_local_read(app: tauri::AppHandle, book_id: String) -> Result<Option<String>, String> {
    let id = sanitize_book_id(&book_id)?;
    let path = local_novels_dir(&app)?.join(format!("{id}.txt"));
    if !path.exists() {
        return Ok(None);
    }
    Ok(Some(std::fs::read_to_string(&path).map_err(|e| format!("读取失败: {e}"))?))
}

#[tauri::command]
pub fn novel_local_save(app: tauri::AppHandle, book_id: String, text: String) -> Result<(), String> {
    let id = sanitize_book_id(&book_id)?;
    let dir = local_novels_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{id}.txt")), text).map_err(|e| format!("写入失败: {e}"))
}

#[tauri::command]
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
    if !matches!(key, "webdav" | "github") {
        return Err("非法配置键".into());
    }
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(base.join("config-store").join(format!("{key}.json")))
}

#[tauri::command]
pub fn config_store_get(app: tauri::AppHandle, key: String) -> Result<Option<Value>, String> {
    let path = config_store_path(&app, &key)?;
    if !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取失败: {e}"))?;
    serde_json::from_str(&raw).map(Some).map_err(|e| format!("解析失败: {e}"))
}

#[tauri::command]
pub fn config_store_set(app: tauri::AppHandle, key: String, value: Value) -> Result<(), String> {
    let path = config_store_path(&app, &key)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let raw = serde_json::to_string(&value).map_err(|e| e.to_string())?;
    std::fs::write(&path, raw).map_err(|e| format!("写入失败: {e}"))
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
pub fn boot_done() -> Result<(), String> {
    // P2 单窗口无启动画面；boot 桥为契约完备保留 no-op（P5 接入启动画面时实现真实收场）
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::sanitize_book_id;

    #[test]
    fn sanitize_rejects_traversal_and_separators() {
        assert!(sanitize_book_id("../etc/passwd").is_err());
        assert!(sanitize_book_id("a/b\\c").is_err());
        assert!(sanitize_book_id("").is_err());
    }

    #[test]
    fn sanitize_allows_alnum_cjk_dash_underscore() {
        assert_eq!(sanitize_book_id("小说-abc_123").unwrap(), "小说-abc_123");
    }
}
