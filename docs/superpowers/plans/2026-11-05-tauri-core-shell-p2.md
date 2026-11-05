# Tauri 核心壳 P2 Implementation Plan

> 前置：P0（探针结论 + ADR 0004）、P1（desktop-ui 契约包 + Electron 适配器）已完成。
> spec：docs/superpowers/specs/2026-11-04-tauri-desktop-coexistence-design.md §5 P2。
> 平台口径：Windows 真机验收（macOS 按 spec「平台现状」CI 编译级欠账）。

**Goal:** apps/desktop-tauri 从探针壳升级为真实应用壳：共享 UI（desktop-ui）+ TauriPlatform 适配器 + Rust 命令层，完成源管理、浏览、搜索、详情、收藏、历史与 WebDAV 基础同步，数据与 Electron 零交叉。

**关键决策（实现前定死）**
1. **删除 P0 探针遗留**：probe_http/probe_protocol/zplayerprobe 协议/ZPLAYER_PROBE_MEDIA 按红线不得变生产（ADR 0004）——P2 起全部移除，Rust 命令层全新实现。
2. **CSP 按 ADR 0004**：`media-src 'self' blob: https: http:`（F1）、connect-src 含 ipc（WebView2 invoke 通道）；单主窗（P5 再做启动画面/宠物/歌词窗）。
3. **自定义命令零权限猜测**：P0 实证 `core:default` 下应用命令可直接 invoke；窗口控制走自写 Rust 命令（minimize/maximize/close/is_maximized + maximize-changed 事件），不依赖 core:window 细分权限。
4. **HTTP 形态对齐**：Rust `http_fetch` 返回 `{statusCode, data, etag?, date?, contentType?}`——arraybuffer 走 base64 字符串（与 Electron ipc-fetch 语义逐字节对齐，desktop-ui 的 base64ToBytes 还原路径零改动）；etag/date 露出（webdav 条件请求消费）。
5. **凭据走领域桥而非 legacy**：新增 `DesktopCredentialBridge`（webdav/github 两键），webdav.ts 的 HTTP 主路径改走 `network.request`（Electron 上同通道同 payload 行为等价）——Tauri 以 `legacyServices:false` 保持 P5 功能隐藏，WebDAV 仍可用。
6. **能力面**：TauriPlatform capabilities = settingsNavigation/localNovel true，videoCache/updater/globalShortcuts/legacyServices false（P4/P5 对齐时开启）；stream 桥 P2 抛 unsupported（AI 对话延后）。
7. **数据隔离**：identifier `com.zplayer.tauri`（已定）——appData/WebView2 数据均独立于 Electron。

**任务**
- Task 1 契约演进：DesktopCredentialBridge + webdav.ts 换 network/credentialStore（Electron 行为等价，测试锁）。
- Task 2 Rust 命令层：http_fetch/window_*/novel_local_*/config_store/open_external + maximize 事件 + 删探针；cargo test。
- Task 3 TauriPlatform 适配器 + 前端接线：vite 全量渲染配置（alias/uno/vue/dedupe）、deps、src/main.ts 真入口、platform/tauri.ts、tauri.conf/capabilities 更新；dev 起真 UI + CDP 冒烟。
- Task 4 真实验收与文档：浏览/搜索/详情/收藏/历史/持久化重启/WebDAV roundtrip（CDP 驱动）；AGENTS/ADR 登记；Electron 回归确认命令原样。

**完成门槛（spec §5 P2 + 平台现状修正）**
- Windows dev 构建可启动、共享 UI 完整渲染。
- 核心数据重启后仍在，且与 Electron 数据目录无交叉。
- 浏览/搜索/详情/收藏/历史 + WebDAV roundtrip 实测通过。
- Electron 的 dev/build 命令与产物零影响。
