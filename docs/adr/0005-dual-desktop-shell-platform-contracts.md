# ADR 0005：桌面双壳平台契约（desktop-ui 共享渲染层）

- 日期：2026-11-05
- 状态：已接受（P1 实施随行记录）
- 关联：spec《Tauri 与 Electron 长期并存开发设计》§3、ADR 0004

## 背景

桌面渲染层原本只住在 `apps/desktop/src`，渲染代码直接读取 `window.electronAPI`（preload 白名单桥）。
要让 Tauri 壳复用同一套页面而不复制业务，需要一个「壳无关」的渲染层包 + 强类型平台注入面，
同时不能改动 Electron 主进程协议与用户行为。

## 决策

1. **新包 `packages/desktop-ui`**：desktop 专属渲染层整体迁入（229 文件改名），
   `packages/app-core` 保持现有共享职责不合并。四个 HTML 入口（main/pet/lyric/boot）缩为薄启动文件。
2. **平台契约**：能力拆接口（network/stream/window/novel/boot/updater/shortcuts/videoCache/legacy），
   `DesktopPlatform` 经 `setDesktopPlatform` 注入、`getDesktopPlatform()` 消费；
   注入顺序红线 `runDesktopBootstrap`（platform → http → storage）早于任何 store 平台调用。
3. **Electron 适配器**：`apps/desktop/src/platform/electron.ts` 是唯一允许读 `window.electronAPI` 的生产文件，
   包装现有 IPC（通道与 payload 零改动）；IPC 错误映射为稳定 `DesktopPlatformError`（code/retryable）。
4. **高级服务过渡面（legacy）**：P1 存量高级服务（Torrent/分享/TV 配对/网盘/扩展桥/观影室等）统一走
   `legacy.invoke/on`，通道名受联合类型白名单约束；**新功能禁止新增 legacy 通道**，必须定义领域接口。
   streamFetch 与 Edge TTS 已提升为专属桥（stream / EdgeTtsBridge）。
5. **边界防漂**：`pnpm verify:desktop-platform` 扫描 desktop-ui/shared/app-core 三条根，
   禁 `electronAPI` 与 `@tauri-apps/*`（测试文件与注释豁免）；已接入根 `test` 管道。
6. **共享层解耦**：shared 的天气定位统一走 `useHttpClient`；Edge TTS 走显式 `setEdgeTtsBridge` 注入
   （不再嗅探 electronAPI）；app-core 的 desktop 专属入口改 `settingsNavigation` capability 判定。

## 后果

- 正面：Tauri 壳（P2）只需新增平台实现，不需要再次搬迁页面或复制业务逻辑；Electron 主进程协议与用户数据零改动。
- 代价：legacy 面是显式的技术债清单（P5 逐项领域化）；desktop-ui 自有 typecheck 依赖边界收编完成。
- 风险登记：legacy 通道白名单必须与 preload 白名单同步（适配器是唯一映射点）；
  `additionalBrowserArgs`/CSP 等 WebView 差异已由 ADR 0004 记录。
