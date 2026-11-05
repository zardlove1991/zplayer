# ADR 0004：Tauri 桌面网络与资源分流

- 日期：2026-11-05
- 状态：已接受（基于 P0 Windows 实测，见 docs/desktop/tauri-p0-probe-results.md）
- 关联：spec《Tauri 与 Electron 长期并存开发设计》§4/§6.2

## 背景

Electron 桌面靠 `session.webRequest` 全局改写 Origin/Referer/UA/CORS，渲染层 fetch 无 CORS、可伪造头。
Tauri 的 WebView2/WKWebView 没有等价物：探针实测 WebView fetch **无法伪造 UA/Referer**（forbidden headers，
httpbin 回显确认），hls.js/flv.js 走完整 CORS（ACAO + OPTIONS 预检），`<video>` 直链不受 CORS 但也不改头。

## 决策

1. **API 分流**：需要自定义 UA/Referer 的请求（防盗链源、B 站 CDN 等）必须走 `DesktopHttpTransport`
   （P2 的 Rust HTTP 命令）；CORS-clean 的普通 API 保留渲染层 fetch 直连。与 Electron 现有
   `shouldUseIpc`/host-policy 分流同构——按 host 分流面保持单一事实源，Tauri 端实现同表异实现。
2. **浏览器资源**：MSE/编解码面完整（mp4/avc、vp9 isTypeSupported 全 true），hls.js/flv.js 直连可行的前提是
   **源带 CORS（ACAO + 预检）**；无 CORS 源与需改头源走资源桥。资源桥必须实现：`ACAO:*`、OPTIONS 预检应答
   （`Access-Control-Allow-Headers`）、Range 206/Content-Range/416/HEAD——探针协议已验证全语义集。
3. **CSP**：`media-src` 必须含 `blob:`（缺失时 hls.js 拉到 variant 后死亡、video err=4，perf 条目无 .ts——
   实测复现+修复确认）。正式壳 CSP 以探针 conf 为基线复核。
4. **本地/缓存媒体**：走自定义协议，语义集 = 200/206/416/HEAD + Content-Length/Content-Range + 取消 + token +
   路径白名单。P0 的 `zplayerprobe` 单文件 env-var 协议**不得原样上生产**（红线照旧）；正式实现按
   spec §6.2（短期 token 映射资源，不接受任意绝对路径）。
5. **多窗口**：WebView2 `additionalBrowserArgs` 必须全窗口一致（不一致即 0x8007139F 拒启，实测）；
   探针 conf 已统一，正式壳沿用。
6. **数据与端口隔离**：独立 origin（`tauri.localhost` vs `file://`）、独立数据目录
   （`%LOCALAPPDATA%\com.zplayer.tauri`）、独立 dev 端口（2011 vs 2000/2001）。双端并存无端口/目录冲突。
7. **macOS**：全部分流决策标注「Windows 实测」；WKWebView 差异（尤其 blob:/CSP/ATS 对明文 http 的差异）
   在拿到设备或 CI macOS runner 后补测，未补测前不发 macOS 包。
8. **探针壳红线（P1 审核 F 落实）**：`--remote-debugging-port=9333` 仅限 P0 探针 dev 使用，
   **P2 起必须用 `cfg!(debug_assertions)` 门控或从 conf 移除**，不得流入任何可发布构建（开放 CDP 端口
   允许本地进程附着 WebView）；`probe_http` 无 HostGate（私网/localhost 门禁）是探针 by-design
   （本就要探用户配置的源），未来若复用为通用桥必须先移植 share-server 的 HostGate 语义。
9. **P2 发布门槛（第二轮审核 R2 落实，2026-11-06）**：① Tauri `config_store` 当前明文落盘
   WebDAV 密码/GitHub token——发布前必须加密（Windows DPAPI 等，对齐 Electron safeStorage
   基线，main.js 2026-09 审计 2.4.4 同款）；② http_fetch 的 64MiB 响应上限是相对 Electron
   （无上限）的刻意窄化，超限硬报错；③ SettingsNav 六组 P5 死 section（磁力/TVBox/分享/网络/插件/缓存）
   在 Tauri 可见但功能未接线，P5 逐项对齐时按 capability 过滤。

## 后果

- 正面：分流面清晰（API/浏览器资源/本地媒体三条路），每条路的「可行性前提」都有实测背书。
- 代价：无 CORS/需改头源多一跳本地桥；资源桥必须实现预检+Range 全语义（P3 任务）。
- 风险登记：WKWebView 未实测（欠账）；资源桥实现若漏预检/Range 即复现 P0 期间的失败形态（err=4 / NetworkError）。
