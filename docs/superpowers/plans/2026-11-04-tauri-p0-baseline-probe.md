# Tauri P0 基线与风险探针 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改动现有 Electron 行为的前提下，建立可重复的桌面基线，并用最小 Tauri v2 应用验证网络、自定义请求头、HLS/FLV/MP4、Range 与存储可行性。

**Architecture:** 先记录 Electron 基线，再在 `apps/desktop-tauri` 建独立探针壳。探针使用最小 Rust HTTP 命令和仅读取 `ZPLAYER_PROBE_MEDIA` 指定小文件的自定义协议；探针代码不是正式平台桥，P1 不依赖其 UI，P2/P3 再按实测结论实现正式契约。

**Tech Stack:** pnpm workspace、Turbo、TypeScript、Vite、Tauri v2、Rust、reqwest、hls.js、flv.js、Vitest/cargo test。

---

## 文件地图

- 新建 `docs/desktop/tauri-p0-baseline.md`：Electron 功能、性能与真实样例基线。
- 新建 `docs/desktop/tauri-p0-probe-results.md`：macOS/Windows 探针结果与网络分流结论。
- 新建 `apps/desktop-tauri/`：独立探针应用，不引用 Electron。
- 修改 `package.json`、`turbo.json`、`pnpm-workspace.yaml`：接入独立开发命令与 Rust 构建允许项。
- 新建 `docs/adr/0004-tauri-desktop-network-resource-strategy.md`：固定 P0 得出的网络/资源分流决策。

## 前置条件

- [ ] 检查 Node、pnpm、Rust 与系统 WebView 工具链。

```bash
node --version
pnpm --version
rustc --version
cargo --version
```

预期：Node 为 20 或更高，pnpm 为 9.9.0，Rust 可正常编译。缺少 Rust 时先安装 stable 工具链；Windows 需已安装 WebView2 与 MSVC Build Tools，macOS 需 Xcode Command Line Tools（macOS 工具链仅在设备到位后需要——当前验证平台仅 Windows，见 spec「平台现状」）。

- [ ] 确认工作区只有本任务变更，并确认当前分支不是正在做无关功能的分支。

```bash
git status --short
git branch --show-current
```

预期：不覆盖用户未提交修改。代码提交步骤均需先经用户审核；若用户选择暂不提交，保留工作区并继续下一任务。

### Task 1: 固化 Electron 功能与性能基线

**Files:**
- Create: `docs/desktop/tauri-p0-baseline.md`
- Read: `apps/desktop/package.json`
- Read: `apps/desktop/electron/main.js`

- [ ] **Step 1: 创建功能矩阵和性能记录文档**

文件必须包含以下实际表格与测量口径，不使用“后续再测”等占位描述：

```markdown
# Electron 桌面基线

测量版本：记录 `apps/desktop/package.json` 的 version 与被测 commit。
测量设备：分别记录芯片/CPU、内存、macOS 或 Windows 完整版本。

## 功能样例

| 域 | 固定样例 | 验证动作 | 结果 | 证据 |
| --- | --- | --- | --- | --- |
| CMS | 用户自有的一个可用 CMS 源 | 分类、搜索、详情、选集 | 记录通过/失败 | 控制台或截图 |
| HLS | 用户自有的一个普通 HLS | 播放、暂停、seek、切集 | 记录通过/失败 | 控制台或截图 |
| HLS 广告 | 用户自有的 feifei/ffzy 样例 | 播放完整性与过滤日志 | 记录通过/失败 | 过滤前后 segment 数 |
| FLV | 用户自有的一个 FLV | 播放与停止 | 记录通过/失败 | 控制台或截图 |
| MP4 | 不超过 64 MiB 的 H.264/AAC 文件 | 播放与 seek | 记录通过/失败 | 控制台或截图 |
| IPTV | 用户自有的一个直播频道 | 播放、EPG 当前节目 | 记录通过/失败 | 控制台或截图 |
| 音乐 | 用户自有的一个可播音乐源 | 搜索、播放、歌词 | 记录通过/失败 | 控制台或截图 |
| 阅读 | 一部远程小说与漫画 | 阅读、章节切换、进度恢复 | 记录通过/失败 | 控制台或截图 |
| WebDAV | 用户自有的测试 WebDAV | 上传、下载、合并 | 记录通过/失败 | 同步日志 |

公开仓库不写真实源地址、凭据或签名 URL；证据文件保存到本机私有目录，文档只记录样例编号。

## 性能

冷启动定义为双击应用到主窗口可交互；内存定义为该应用全部进程 RSS 总和。
每个场景测 3 次并取中位数：安装包字节数、冷启动秒数、空闲 5 分钟内存、播放 5 分钟内存。
```

- [ ] **Step 2: 构建并测量当前 Electron 安装包**

macOS 执行：

```bash
pnpm build:mac
find apps/desktop/release -maxdepth 1 -type f -name '*.dmg' -exec stat -f '%N %z bytes' {} \;
```

Windows PowerShell 执行：

```powershell
pnpm build:win
Get-ChildItem apps/desktop/release -Filter *.exe | Select-Object FullName,Length
```

预期：得到当前版本的真实安装包和字节数；若构建失败，记录完整错误并先修复或确认预存在问题，不将失败构建作为性能基线。

- [ ] **Step 3: 测量冷启动与内存**

macOS 使用以下命令定位进程，Windows 使用 `Get-Process ZPlayer*`；两种系统均按文档口径测 3 次：

```bash
ps -axo pid,rss,command | rg 'ZPlayer|zplayer-desktop'
```

预期：空闲和播放场景分别记录全部相关进程，避免只统计主进程。

- [ ] **Step 4: 运行 Electron 回归基线**

```bash
pnpm --filter zplayer-desktop check:electron
pnpm --filter zplayer-desktop test
pnpm --filter zplayer-desktop typecheck
pnpm --filter zplayer-desktop build
```

预期：`check:electron`、类型检查与构建通过。测试若出现失败，先与已知的 `cover.test.ts` 预失败区分；新增失败必须修复后才能把它当作通过基线。

- [ ] **Step 5: 提交基线文档**

```bash
git add docs/desktop/tauri-p0-baseline.md
git commit -m "docs: 记录 Electron 桌面功能与性能基线"
```

### Task 2: 建立最小 Tauri 探针壳

**Files:**
- Create: `apps/desktop-tauri/package.json`
- Create: `apps/desktop-tauri/vite.config.ts`
- Create: `apps/desktop-tauri/tsconfig.json`
- Create: `apps/desktop-tauri/index.html`
- Create: `apps/desktop-tauri/src/main.ts`
- Create: `apps/desktop-tauri/src-tauri/Cargo.toml`
- Create: `apps/desktop-tauri/src-tauri/build.rs`
- Create: `apps/desktop-tauri/src-tauri/src/main.rs`
- Create: `apps/desktop-tauri/src-tauri/src/lib.rs`
- Create: `apps/desktop-tauri/src-tauri/tauri.conf.json`
- Create: `apps/desktop-tauri/src-tauri/capabilities/default.json`
- Modify: `package.json`
- Modify: `turbo.json`
- Modify: `pnpm-workspace.yaml`

- [ ] **Step 1: 写入前端包与 Vite 配置**

`apps/desktop-tauri/package.json`：

```json
{
  "name": "zplayer-desktop-tauri",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "dev": "tauri dev",
    "dev:web": "vite",
    "build": "vite build",
    "build:tauri": "tauri build --no-bundle",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@tauri-apps/api": "^2",
    "flv.js": "^1.6.2",
    "hls.js": "^1.6.16"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2",
    "typescript": "catalog:",
    "vite": "^6.0.0"
  }
}
```

`vite.config.ts`：

```ts
import { defineConfig } from 'vite'

const host = process.env.TAURI_DEV_HOST

export default defineConfig({
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  server: {
    host: host || '127.0.0.1',
    port: 2011,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
})
```

`tsconfig.json`：

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
```

`index.html` 先只包含探针挂载点：

```html
<!doctype html>
<html lang="zh-CN">
  <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>ZPlayer Tauri Probe</title></head>
  <body><main id="app"></main><script type="module" src="/src/main.ts"></script></body>
</html>
```

`src/main.ts` 先写最小烟雾内容，后续任务替换为完整探针：

```ts
document.querySelector<HTMLDivElement>('#app')!.textContent = 'Tauri probe shell ready'
```

- [ ] **Step 2: 写入 Rust 与 Tauri 配置**

`src-tauri/Cargo.toml`：

```toml
[package]
name = "zplayer-desktop-tauri"
version = "0.0.0"
edition = "2021"

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = [] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
reqwest = { version = "0.12", default-features = false, features = ["rustls-tls", "charset"] }
url = "2"

[lib]
name = "zplayer_desktop_tauri_lib"
crate-type = ["staticlib", "cdylib", "rlib"]
```

`build.rs`：

```rust
fn main() { tauri_build::build() }
```

`src/main.rs`：

```rust
fn main() { zplayer_desktop_tauri_lib::run() }
```

`src/lib.rs`：

```rust
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

`tauri.conf.json`：

```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "ZPlayer Tauri",
  "version": "0.0.0",
  "identifier": "com.zplayer.tauri",
  "build": {
    "beforeDevCommand": "pnpm dev:web",
    "devUrl": "http://127.0.0.1:2011",
    "beforeBuildCommand": "pnpm build",
    "frontendDist": "../dist"
  },
  "app": {
    "windows": [
      { "label": "main", "title": "ZPlayer Tauri Probe", "width": 1100, "height": 760 },
      { "label": "secondary", "title": "ZPlayer Tauri Storage Probe", "width": 720, "height": 560 }
    ],
    "security": { "csp": "default-src 'self'; img-src 'self' data: https: http:; media-src 'self' https: http: zplayerprobe:; connect-src 'self' https: http: ipc: http://ipc.localhost; style-src 'self' 'unsafe-inline'" }
  },
  "bundle": { "active": false, "icon": [] }
}
```

`capabilities/default.json`：

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "main-capability",
  "description": "P0 仅允许主窗口使用核心 API；探针命令由 Rust handler 显式暴露",
  "windows": ["main", "secondary"],
  "permissions": ["core:default"]
}
```

- [ ] **Step 3: 接入 workspace 命令**

根 `package.json` 的 scripts 增加：

```json
"dev:desktop:tauri": "turbo run dev --filter=zplayer-desktop-tauri",
"build:desktop:tauri": "turbo run build:tauri --filter=zplayer-desktop-tauri"
```

`turbo.json` 的 tasks 增加：

```json
"build:tauri": { "dependsOn": ["^build"], "cache": false }
```

`pnpm-workspace.yaml` 的 `onlyBuiltDependencies` 增加 `@tauri-apps/cli`，避免 pnpm 阻止 CLI 的安装脚本。

- [ ] **Step 4: 安装依赖并启动探针**

```bash
pnpm install
pnpm dev:desktop:tauri
```

预期：Vite 只监听 2011，Tauri 窗口显示 `Tauri probe shell ready`；Electron dev（2000）与 TV dev（2001）均不受影响——2011 是刻意避开两者的空闲端口（`apps/tv/vite.config.ts` 已占用 2001 作 TV dev），勿改回 2001。

- [ ] **Step 5: 验证前端与 Rust 构建**

```bash
pnpm --filter zplayer-desktop-tauri typecheck
pnpm --filter zplayer-desktop-tauri build
cargo test --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml
pnpm build:desktop:tauri
```

预期：全部通过；`build:tauri` 只编译应用，不生成安装包。若 Windows 编译期报 icon 缺失（tauri-build 会把图标嵌进 exe 资源，与 `--no-bundle` 无关），执行 `pnpm --filter zplayer-desktop-tauri exec tauri icon ../desktop/build/icon.png` 生成 `src-tauri/icons/`，把 `bundle.icon` 改为 `["icons/icon.ico"]` 后重试。

- [ ] **Step 6: 提交探针壳**

```bash
git add package.json turbo.json pnpm-workspace.yaml pnpm-lock.yaml apps/desktop-tauri
git commit -m "feat(desktop): 添加 Tauri v2 独立探针壳"
```

### Task 3: 实现受限 HTTP 探针命令

**Files:**
- Create: `apps/desktop-tauri/src-tauri/src/probe_http.rs`
- Modify: `apps/desktop-tauri/src-tauri/src/lib.rs`

- [ ] **Step 1: 先写 URL 校验失败测试**

在 `probe_http.rs` 先加入下列测试，此时生产函数尚未实现：

```rust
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
```

- [ ] **Step 2: 验证测试因功能缺失而失败**

```bash
cargo test --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml
```

预期：编译失败并指出 `validate_probe_url` 不存在。

- [ ] **Step 3: 实现 HTTP 探针**

将以下完整实现放入 `probe_http.rs`；保留上面的测试模块：

```rust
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
```

`lib.rs` 注册命令：

```rust
mod probe_http;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![probe_http::probe_http])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 4: 验证 Rust 测试与编译**

```bash
cargo test --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml
pnpm build:desktop:tauri
```

预期：2 个 URL 测试通过，应用编译通过。

- [ ] **Step 5: 提交 HTTP 探针**

```bash
git add apps/desktop-tauri/src-tauri/src/probe_http.rs apps/desktop-tauri/src-tauri/src/lib.rs
git commit -m "test(desktop): 添加 Tauri 受限 HTTP 探针"
```

### Task 4: 实现固定文件的 Range 探针协议

**Files:**
- Create: `apps/desktop-tauri/src-tauri/src/probe_protocol.rs`
- Modify: `apps/desktop-tauri/src-tauri/src/lib.rs`

- [ ] **Step 1: 先写 Range 解析测试**

```rust
#[cfg(test)]
mod tests {
    use super::parse_byte_range;

    #[test]
    fn parses_open_and_suffix_ranges() {
        assert_eq!(parse_byte_range(Some("bytes=2-5"), 10), Some((2, 5)));
        assert_eq!(parse_byte_range(Some("bytes=6-"), 10), Some((6, 9)));
        assert_eq!(parse_byte_range(Some("bytes=-3"), 10), Some((7, 9)));
    }

    #[test]
    fn rejects_invalid_or_multiple_ranges() {
        assert_eq!(parse_byte_range(Some("bytes=8-3"), 10), None);
        assert_eq!(parse_byte_range(Some("bytes=0-1,3-4"), 10), None);
        assert_eq!(parse_byte_range(Some("bytes=10-"), 10), None);
    }
}
```

- [ ] **Step 2: 验证测试失败**

```bash
cargo test --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml
```

预期：编译失败并指出 `parse_byte_range` 不存在。

- [ ] **Step 3: 实现只服务一个明确文件的协议**

`probe_protocol.rs` 生产代码如下，保留上述测试模块：

```rust
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use tauri::http::{Request, Response, StatusCode, header};

const MAX_PROBE_FILE_BYTES: u64 = 64 * 1024 * 1024;

pub fn parse_byte_range(value: Option<&str>, len: u64) -> Option<(u64, u64)> {
    let spec = value?.strip_prefix("bytes=")?;
    if spec.contains(',') || len == 0 { return None; }
    if let Some(suffix) = spec.strip_prefix('-') {
        let count = suffix.parse::<u64>().ok()?;
        if count == 0 { return None; }
        let start = len.saturating_sub(count);
        return Some((start, len - 1));
    }
    let (start, end) = spec.split_once('-')?;
    let start = start.parse::<u64>().ok()?;
    if start >= len { return None; }
    let end = if end.is_empty() { len - 1 } else { end.parse::<u64>().ok()?.min(len - 1) };
    if end < start { return None; }
    Some((start, end))
}

fn response(status: StatusCode, len: u64, body: Vec<u8>, content_range: Option<String>) -> Response<Vec<u8>> {
    let mut builder = Response::builder()
        .status(status)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, len.to_string())
        .header(header::CONTENT_TYPE, "video/mp4")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store");
    if let Some(value) = content_range {
        builder = builder.header(header::CONTENT_RANGE, value);
    }
    builder.body(body).expect("valid probe response")
}

pub fn serve_probe_media(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    if request.uri().path() != "/media" {
        return response(StatusCode::NOT_FOUND, 0, Vec::new(), None);
    }
    if request.method() != tauri::http::Method::GET && request.method() != tauri::http::Method::HEAD {
        return response(StatusCode::METHOD_NOT_ALLOWED, 0, Vec::new(), None);
    }
    let path = match std::env::var("ZPLAYER_PROBE_MEDIA") {
        Ok(value) if !value.is_empty() => value,
        _ => return response(StatusCode::SERVICE_UNAVAILABLE, 0, Vec::new(), None),
    };
    let mut file = match File::open(&path) {
        Ok(file) => file,
        Err(_) => return response(StatusCode::NOT_FOUND, 0, Vec::new(), None),
    };
    let len = match file.metadata() {
        Ok(meta) if meta.len() <= MAX_PROBE_FILE_BYTES => meta.len(),
        Ok(_) => return response(StatusCode::PAYLOAD_TOO_LARGE, 0, Vec::new(), None),
        Err(_) => return response(StatusCode::INTERNAL_SERVER_ERROR, 0, Vec::new(), None),
    };
    let range_header = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok());
    let range = match range_header {
        Some(value) => match parse_byte_range(Some(value), len) {
            Some(range) => Some(range),
            None => return response(StatusCode::RANGE_NOT_SATISFIABLE, 0, Vec::new(), Some(format!("bytes */{len}"))),
        },
        None => None,
    };
    let (start, end) = range.unwrap_or((0, len.saturating_sub(1)));
    let body_len = if len == 0 { 0 } else { end - start + 1 };
    let mut body = Vec::new();
    if request.method() != tauri::http::Method::HEAD {
        if let Err(_) = file.seek(SeekFrom::Start(start)) {
            return response(StatusCode::INTERNAL_SERVER_ERROR, 0, Vec::new(), None);
        }
        body = vec![0; body_len as usize];
        if let Err(_) = file.read_exact(&mut body) {
            return response(StatusCode::INTERNAL_SERVER_ERROR, 0, Vec::new(), None);
        }
    }
    let status = if range.is_some() { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
    let content_range = range.map(|(s, e)| format!("bytes {s}-{e}/{len}"));
    response(status, body_len, body, content_range)
}
```

`lib.rs` 注册协议：

```rust
mod probe_http;
mod probe_protocol;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("zplayerprobe", |_app, request| {
            probe_protocol::serve_probe_media(request)
        })
        .invoke_handler(tauri::generate_handler![probe_http::probe_http])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 4: 运行 Range 测试**

```bash
cargo test --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml
```

预期：URL 与 Range 共 4 个测试通过。

- [ ] **Step 5: 提交 Range 探针**

```bash
git add apps/desktop-tauri/src-tauri/src/probe_protocol.rs apps/desktop-tauri/src-tauri/src/lib.rs
git commit -m "test(desktop): 添加 Tauri 本地媒体 Range 探针"
```

### Task 5: 接入 HTTP、HLS、FLV、MP4 与存储探针 UI

**Files:**
- Modify: `apps/desktop-tauri/src/main.ts`
- Create: `apps/desktop-tauri/src/vite-env.d.ts`

- [ ] **Step 1: 写入完整探针页面逻辑**

```ts
import { invoke } from '@tauri-apps/api/core'
import Hls from 'hls.js'
import flvjs from 'flv.js'

interface ProbeHttpOutput { status: number, headers: Record<string, string>, body: string }

const app = document.querySelector<HTMLDivElement>('#app')!
app.innerHTML = `
  <h1>Tauri P0 Probe</h1>
  <label>API URL <input id="api-url" size="80" value="https://example.com/"></label>
  <label>Headers（每行 Name: Value）<textarea id="headers" rows="4" cols="80"></textarea></label>
  <button id="api-run">Rust HTTP 请求</button><pre id="api-result"></pre>
  <label>远程媒体 URL <input id="media-url" size="80"></label>
  <button id="hls-run">HLS</button><button id="flv-run">FLV</button><button id="mp4-run">MP4</button>
  <button id="local-run">本地 Range MP4</button><button id="stop">停止</button>
  <video id="video" controls muted style="display:block;width:800px;max-width:100%;height:360px;background:#111"></video>
  <pre id="media-result"></pre>
  <button id="storage-write">写入时间戳</button><button id="storage-read">读取</button><pre id="storage-result"></pre>
`

const video = document.querySelector<HTMLVideoElement>('#video')!
const mediaResult = document.querySelector<HTMLPreElement>('#media-result')!
let hls: Hls | null = null
let flv: flvjs.Player | null = null

function stopMedia() {
  hls?.destroy(); hls = null
  flv?.destroy(); flv = null
  video.pause(); video.removeAttribute('src'); video.load()
}

function showMedia(message: string) { mediaResult.textContent = message }
video.addEventListener('loadedmetadata', () => showMedia(`loadedmetadata duration=${video.duration}`))
video.addEventListener('error', () => showMedia(`video error code=${video.error?.code}`))

document.querySelector('#stop')!.addEventListener('click', stopMedia)
document.querySelector('#api-run')!.addEventListener('click', async () => {
  const headers: Record<string, string> = {}
  for (const line of document.querySelector<HTMLTextAreaElement>('#headers')!.value.split('\n')) {
    const index = line.indexOf(':')
    if (index > 0) headers[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  try {
    const result = await invoke<ProbeHttpOutput>('probe_http', { input: {
      url: document.querySelector<HTMLInputElement>('#api-url')!.value,
      method: 'GET', headers,
    } })
    document.querySelector('#api-result')!.textContent = JSON.stringify(result, null, 2)
  } catch (error) {
    document.querySelector('#api-result')!.textContent = String(error)
  }
})

document.querySelector('#hls-run')!.addEventListener('click', () => {
  stopMedia()
  const url = document.querySelector<HTMLInputElement>('#media-url')!.value
  if (Hls.isSupported()) {
    hls = new Hls()
    hls.on(Hls.Events.ERROR, (_event, data) => showMedia(JSON.stringify(data)))
    hls.loadSource(url); hls.attachMedia(video)
  } else {
    video.src = url
  }
  void video.play().catch(error => showMedia(String(error)))
})

document.querySelector('#flv-run')!.addEventListener('click', () => {
  stopMedia()
  if (!flvjs.isSupported()) { showMedia('FLV MSE unsupported'); return }
  flv = flvjs.createPlayer({ type: 'flv', url: document.querySelector<HTMLInputElement>('#media-url')!.value })
  flv.on(flvjs.Events.ERROR, error => showMedia(String(error)))
  flv.attachMediaElement(video); flv.load()
  void video.play().catch(error => showMedia(String(error)))
})

document.querySelector('#mp4-run')!.addEventListener('click', () => {
  stopMedia(); video.src = document.querySelector<HTMLInputElement>('#media-url')!.value
  void video.play().catch(error => showMedia(String(error)))
})

document.querySelector('#local-run')!.addEventListener('click', () => {
  stopMedia()
  const base = navigator.userAgent.includes('Windows') ? 'http://zplayerprobe.localhost' : 'zplayerprobe://localhost'
  video.src = `${base}/media`
  void video.play().catch(error => showMedia(String(error)))
})

document.querySelector('#storage-write')!.addEventListener('click', () => {
  localStorage.setItem('tauri-p0-probe', String(Date.now()))
  document.querySelector('#storage-result')!.textContent = 'written'
})
document.querySelector('#storage-read')!.addEventListener('click', () => {
  document.querySelector('#storage-result')!.textContent = localStorage.getItem('tauri-p0-probe') || 'missing'
})
```

- [ ] **Step 2: 验证前端构建并补最小类型声明**

```bash
pnpm --filter zplayer-desktop-tauri typecheck
pnpm --filter zplayer-desktop-tauri build
```

预期：TypeScript 与 Vite 构建通过。在新建的 `src/vite-env.d.ts` 为 P0 实际使用的 FLV API 添加最小声明：

```ts
declare module 'flv.js' {
  namespace flvjs {
    interface Player {
      on(event: string, callback: (error: unknown) => void): void
      attachMediaElement(element: HTMLVideoElement): void
      load(): void
      destroy(): void
    }
  }
  const flvjs: {
    isSupported(): boolean
    createPlayer(config: { type: 'flv', url: string }): flvjs.Player
    Events: { ERROR: string }
  }
  export default flvjs
}
```

该声明只覆盖探针实际调用面；P1/P3 正式渲染层沿用项目现有媒体类型，不把探针声明复制到 shared。CSP 已在 Task 2 的 `tauri.conf.json` 配好（`media-src` 含 `zplayerprobe:`，`http:` 覆盖 Windows 的 `http://zplayerprobe.localhost` 主机形式），本任务不再改动。

- [ ] **Step 3: 提交探针 UI**

```bash
git add apps/desktop-tauri/src
git commit -m "test(desktop): 接入 Tauri 网络与媒体探针页面"
```

### Task 6: 执行双平台矩阵并固定网络决策

**Files:**
- Create: `docs/desktop/tauri-p0-probe-results.md`
- Create: `docs/adr/0004-tauri-desktop-network-resource-strategy.md`

- [ ] **Step 1: 启动带本地媒体路径的探针**

选择 Task 1 中不超过 64 MiB 的 H.264/AAC MP4。macOS：

```bash
ZPLAYER_PROBE_MEDIA=/absolute/path/to/probe.mp4 pnpm dev:desktop:tauri
```

Windows PowerShell：

```powershell
$env:ZPLAYER_PROBE_MEDIA='C:\absolute\path\to\probe.mp4'
pnpm dev:desktop:tauri
```

预期：本地 Range MP4 可播放，拖动进度条产生 206；无 Range 请求返回 200，HEAD 不返回正文。

- [ ] **Step 2: 逐项执行并记录结果**

结果文档固定包含以下行，每行填写实际状态、日志摘要和样例编号：

```markdown
# Tauri P0 探针结果

| 项目 | macOS WKWebView | Windows WebView2 | 结论 |
| --- | --- | --- | --- |
| Rust HTTP GET/HEAD/POST | 记录状态与响应头 | 记录状态与响应头 | API 是否可走 Rust |
| 自定义 Referer/UA | 记录上游回显 | 记录上游回显 | 头是否完整到达 |
| 浏览器 HLS | 记录播放/seek/CORS | 记录播放/seek/CORS | 直连或资源桥 |
| 浏览器 FLV | 记录 MSE/播放结果 | 记录 MSE/播放结果 | 直连或资源桥 |
| 浏览器 MP4 | 记录播放/Range | 记录播放/Range | 直连或资源桥 |
| 自定义协议 MP4 | 记录 200/206/416 | 记录 200/206/416 | 本地媒体是否可行 |
| localStorage 重启 | 记录值是否保留 | 记录值是否保留 | 存储是否稳定 |
| 多窗口同源存储 | 记录是否共享 | 记录是否共享 | 宠物/歌词是否可复用 |
| 双端同时运行 | 记录端口与数据目录 | 记录端口与数据目录 | 是否隔离 |

每行必须给“通过”或“失败”的事实，不把失败探针改写成通过。
```

多窗口测试按固定顺序执行：在 main 写入时间戳 → 在 secondary 读取并核对同值 → 关闭两个窗口并重启 → 再次读取。浏览器直连媒体与 Rust HTTP 必须分行记录，不能用 Rust 请求成功替代 WebView 媒体成功。

无 macOS 设备期间（spec「平台现状」）：macOS 列统一填「未测（无设备）」，Windows 列必须逐行有实测值；表尾显式登记 macOS 欠账——不把未测写成通过，也不因缺列阻塞 P0 收口。

- [ ] **Step 3: 用 curl 交叉验证 Range 服务之外的测试 URL**

对远程 MP4 执行：

```bash
curl -I '<用户自有的测试 MP4 URL>'
curl -H 'Range: bytes=0-1023' -o /dev/null -s -w '%{http_code} %{size_download}\n' '<用户自有的测试 MP4 URL>'
```

预期：记录上游是否原生支持 206；若上游本身不支持，不把该结果误判为 Tauri 自定义协议失败。

- [ ] **Step 4: 写 ADR 固定分流决策**

ADR 必须包含：

```markdown
# ADR 0004：Tauri 桌面网络与资源分流

- API：根据探针结果明确 renderer fetch 与 Rust HTTP 各自负责的请求类别。
- 浏览器资源：根据 HLS/FLV/MP4 结果明确直连与资源桥边界。
- 本地媒体：正式实现必须保留 Range、取消、token 与路径限制；P0 环境变量单文件协议不得原样成为生产接口。
- 数据：Tauri 与 Electron 使用独立 origin、应用数据目录与更新通道。
- 验证：macOS 与 Windows 各保留一份真实结果；Chromium 测试不能替代系统 WebView 验证。
```

- [ ] **Step 5: 运行 P0 总验收**

```bash
pnpm --filter zplayer-desktop check:electron
pnpm --filter zplayer-desktop test
pnpm --filter zplayer-desktop typecheck
pnpm --filter zplayer-desktop build
pnpm --filter zplayer-desktop-tauri typecheck
pnpm --filter zplayer-desktop-tauri build
cargo test --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml
pnpm build:desktop:tauri
```

预期：Electron 基线无新增失败；Tauri 探针编译与 Rust 测试通过；结果文档 **Windows 列全覆盖 + macOS 欠账显式登记**（无设备期间不阻塞 P0 收口）。

- [ ] **Step 6: 提交 P0 结论**

```bash
git add docs/desktop/tauri-p0-probe-results.md docs/adr/0004-tauri-desktop-network-resource-strategy.md
git commit -m "docs: 固化 Tauri 网络与媒体探针结论"
```

## P0 交付物

- 可重复的 Electron 功能/性能基线。
- 独立 Tauri v2 探针应用与 Rust 单元测试。
- macOS/Windows 真实网络、媒体、Range、存储结果。
- P1 可以安全依赖的包边界，以及 P2/P3 必须遵守的网络资源 ADR。
