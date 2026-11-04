# Tauri 与 Electron 长期并存开发设计

- 日期：2026-11-04
- 状态：已确认设计，待实施计划
- 范围：zplayer 桌面端
- 目标平台：macOS、Windows

## 1. 背景

zplayer 当前桌面端由 Electron、Vue 3、Vite、Naive UI 与 Pinia 构成。`apps/desktop/electron/` 主进程不仅负责窗口，还承载网络改写、缓存协议、文件与下载、FFmpeg、DLNA、Torrent、drpy、观影室、TV 配对、分享、扩展桥、Edge TTS、updater 等能力。

现有可复用基础包括：

- `packages/shared`：业务 adapter、store、composable、解析器与纯算法。
- `packages/app-core`：跨端共享视图、组件、`uni.*` shim 与 `setAppPlatform` 注入缝。
- `apps/desktop/src/main.js`：`PlatformHttp`、`PlatformStorage`、`VideoCachePlatform`、本地小说与直播探活等平台注入。
- `apps/desktop/electron/preload.cjs`：受白名单约束的 `window.electronAPI` 桥。

Tauri 端不能被视为只替换窗口壳。Electron 的 Chromium 网络拦截、Node 主进程服务、自定义 Range 协议与发布元数据都属于迁移面。

## 2. 目标与非目标

### 2.1 目标

1. Electron 与 Tauri 长期并存，各自独立开发、构建、安装、升级与发布。
2. 双端共享 Vue 渲染层和现有业务层，不复制页面，不在业务代码中形成两套实现。
3. Tauri 核心链路先行，最终逐项对齐 Electron 桌面能力。
4. 两端本地数据隔离，通过现有 WebDAV 能力同步收藏、历史、书架等业务数据。
5. 每个阶段保持 Electron 可开发、可测试、可发布。
6. 桥接接口强类型、可取消、可测试，并保留现有安全语义。

### 2.2 非目标

- 不删除或降级 Electron。
- 不开发 Tauri Mobile，不新增 Linux 首发平台。
- 不让两端直接共用 localStorage、应用数据目录或缓存目录。
- 不把全部 Node 服务一次性改写为 Rust。
- 不在业务页面散写 `isTauri`、`isElectron` 或平台专用 API。
- 不把安装包体积或内存“必然优于 Electron”作为未经验证的承诺。

## 3. 总体架构

```text
packages/shared
  └─ 视频 / 音乐 / 小说 / 漫画 / 直播等业务与平台注入接口
                         ↑
packages/app-core
  └─ 现有共享视图、组件、uni shim；保持现有职责
                         ↑
packages/desktop-ui
  ├─ desktop 专属 Vue 页面、组件、App 与路由
  ├─ createDesktopApp(platform) 启动装配
  ├─ 强类型平台契约与 capability 声明
  └─ 禁止直接引用 Electron / Tauri API
             ↑                           ↑
apps/desktop                       apps/desktop-tauri
Electron 主进程 / preload           Tauri Rust 命令 / 官方插件
ElectronPlatform 实现               TauriPlatform 实现
```

### 3.1 包边界

- 新建 `packages/desktop-ui`，承接当前 `apps/desktop/src` 中桌面专属渲染代码。
- `packages/app-core` 保持现有共享职责，不合并进 `desktop-ui`，不重复抽象。
- `apps/desktop` 保留 Electron 主进程和 preload；渲染入口缩减为创建平台实现并调用 `createDesktopApp`。
- 新建 `apps/desktop-tauri`，包含独立 Vite 入口与 `src-tauri`，调用同一个 `createDesktopApp`。
- `createDesktopApp` 必须在任何 store 或 adapter 发起平台调用前完成 HTTP、storage、video-cache、novel、live 等注入。
- Vite 继续遵守现有 Vue/Pinia/Naive UI dedupe 与 app-core 源码预打包约束。

### 3.2 平台契约

按能力拆分接口，避免一个庞大的万能对象：

- `DesktopHttpTransport`：普通请求、流式请求、取消、DoH/代理所需能力。
- `DesktopFileSystem`：文件选择、读写、目录、移动、删除、磁盘信息。
- `DesktopCachePlatform`：实现并扩展现有 `VideoCachePlatform`，覆盖下载、取消、扫描、导出。
- `DesktopMediaBridge`：本地媒体、缓存媒体、WebDAV 媒体、Range 206 与资源 token。
- `DesktopWindowBridge`：窗口、多窗口、托盘、深链、单实例与跨窗口事件。
- `DesktopShortcutBridge`：全局快捷键与冲突报告。
- `DesktopUpdaterBridge`：检查、下载、取消、安装与状态事件。
- `DesktopServiceBridge`：DLNA、Torrent、drpy、观影室、TV 配对、分享、扩展桥、TTS 等独立服务契约。
- `DesktopCredentialStore`：WebDAV、GitHub 等秘密字段的安全存取。

Electron 实现先包装现有 IPC，避免第一阶段同时重写主进程。Tauri 实现使用强类型 `invoke` 命令和事件。新增代码不再扩散通用 `invoke(channel, data): Promise<any>`。

### 3.3 能力检测与降级

每个平台实现声明 `capabilities`。页面只根据能力决定是否展示入口，不根据运行时名称分叉业务逻辑。

首版未实现的桌面扩展应隐藏或明确标记不可用，不返回假成功。最终对齐时逐步补齐能力并移除相应降级，不要求一次性开放全部入口。

### 3.4 数据与并存隔离

规划使用独立产品名 `ZPlayer Tauri`、应用标识 `com.zplayer.tauri`、安装目录、WebView 数据目录、缓存根目录和更新通道。

- Pinia/localStorage 数据由各自 WebView origin 持久化，必须验证重启与升级后的稳定性。
- 文件数据落在各自应用数据目录，不直接读取 Electron `userData`。
- WebDAV 是异步同步通道，不是实时共享数据库；沿用现有合并语义，不新增跨端锁。
- Tauri 使用独立深链 scheme `zplayer-tauri://`，避免与 Electron 的 `zplayer://` 争抢系统处理器。
- 本地 HTTP/局域网服务使用独立或动态端口，避免双端同时运行时冲突。
- 相同全局快捷键不能由两个进程同时占有；Tauri 默认不抢 Electron 已占用快捷键，注册失败必须可见且可恢复。

## 4. 网络与媒体策略

Electron 当前通过 `session.webRequest` 全局改写 Origin、Referer、UA、CORS 响应头、证书与 PAC 行为。Tauri 的 macOS WKWebView 与 Windows WebView2 不具备等价语义，因此按以下顺序处理：

1. P0 实测现有直连请求与媒体 URL，区分普通 API、图片、HLS 播放列表、分片、FLV、字幕和本地 Range。
2. 普通 API 优先通过统一 `DesktopHttpTransport` 进入 Tauri HTTP/Rust 命令，避免各 adapter 自己绕过。
3. `<img>`、`video`、hls.js 等浏览器资源请求若受 WebView 安全策略影响，使用受控资源桥或本地流代理，不假设 Rust HTTP 插件能自动接管这些请求。
4. HLS 广告过滤继续复用 `@zplayer/m3u8-strip` 与 app-core loader，不复制第三份算法。
5. 缓存、本地文件、Torrent 与 WebDAV 媒体必须支持流式响应、Range 206、Content-Range、取消与 token 门控，不能用一次性 `readFile` 替代。
6. 保留按业务场景区分的私网/SSRF 策略；TVBox、DLNA、观影室等 LAN 能力不能导致全局网络桥无限制放开。

## 5. 分阶段开发计划

> **平台现状（2026-11-05）**：当前仅有 Windows 真机可用。各阶段的 macOS 项一律按「CI 编译级验证 + 交互验收欠账」处理——macOS 不阻塞任何阶段推进，欠账登记在 `docs/desktop/tauri-p0-baseline.md`；拿到 macOS 设备或接入 CI macOS runner 后按同口径补测。**未完成 macOS 交互验收前不产出 Tauri macOS 发布包**（Windows 包不受影响）。

### P0：基线与风险探针（3～5 人日）

**任务**

- 建立 Electron 功能矩阵与真实源/样例清单，覆盖视频、音乐、小说、漫画、直播及桌面扩展。
- 在同一机器记录安装包体积、冷启动到可交互时间、空闲 5 分钟与播放 5 分钟内存；每项测 3 次取中位数。
- 在 `apps/desktop-tauri` 建立最小 Tauri v2 探针壳，验证 macOS WKWebView 与 Windows WebView2：CORS、自定义请求头、HLS/FLV/MP4、Range 206、localStorage 与多窗口存储。
- 验证 Tauri HTTP 与自定义资源响应能否覆盖实际播放链路。
- 产出网络分流清单，明确直连、Rust HTTP、资源桥分别负责哪些请求。

**完成门槛**

- Windows 实测记录完整；macOS 按上方「平台现状」欠账登记，不阻塞。
- 至少一条 HLS、一条 MP4 和一条需要自定义请求头的链路有明确可行路径。
- 未知项有对应探针结果，不带着核心媒体不确定性进入大规模渲染层搬迁。

### P1：共享渲染层与强类型契约（8～10 人日）

**任务**

- 创建 `packages/desktop-ui`，迁移 desktop 专属渲染代码，保留 `app-core` 的现有消费方式。
- 抽出 `createDesktopApp(platform)`，统一 Pinia、router、Naive UI、uni shim 与平台注入顺序。
- 按能力定义 TypeScript 契约和错误模型。
- Electron 适配器包装现有 `electronAPI`，主进程通道与业务保持不变。
- 收编渲染层与 shared 中的直接 `window.electronAPI` 调用，包括 Edge TTS 与天气定位降级。
- 将 `__zpSitesProvider`、宠物和扩展桥等全局挂点纳入明确契约，不依赖 Tauri 模仿 Electron 全局对象。

**完成门槛**

- Electron 核心手工链路无行为变化。
- `pnpm --filter zplayer-desktop check:electron`、`test`、`typecheck`、`build` 通过。
- 同一 `desktop-ui` 可由模拟平台启动，核心 composable 测试不依赖真实 Electron。

### P2：Tauri 核心壳（5～8 人日）

**任务**

- 扩展 P0 的 `apps/desktop-tauri` 探针壳，固化 Tauri v2 配置、Rust 命令与最小 capability。
- 接入共享 UI、独立存储、窗口控制、HTTP、WebDAV 与凭据存储。
- 配置独立应用标识和数据目录。
- 增加根目录 `dev:desktop:tauri` 与 Tauri 构建命令，并接入 Turbo pipeline。
- 完成源管理、浏览、搜索、详情、收藏、历史及基础音乐/阅读页面接线。

**完成门槛**

- Windows 开发构建可启动；macOS 至少通过 CI `cargo test` + `tauri build --no-bundle` 编译级验证。
- 核心数据在重启后仍存在，且与 Electron 数据目录无交叉。
- 浏览、搜索、详情、收藏、历史与 WebDAV 基础同步通过真实应用验收。
- Electron 的开发与发布命令保持原样。

### P3：视频、直播与媒体资源（5～10 人日）

**任务**

- 完成 HLS、FLV、MP4、直播、本地媒体的网络与资源桥。
- 对齐 Referer、UA、SSE/流式取消、HLS 广告过滤、seek 与错误恢复。
- 验证系统 WebView 的 MSE、媒体事件、音量与播放生命周期，处理与 Chromium 的差异。
- 建立固定样例矩阵，覆盖普通视频、广告注入 m3u8、本地 Range 与 IPTV。

**完成门槛**

- 样例矩阵在 Windows 真实 Tauri 应用通过；macOS 交互矩阵欠账登记。
- 播放、暂停、seek、切集、退出后无残留音频或请求。
- 广告过滤样例仍满足现有 segment、DISC、ENDLIST 与双端 loader 一致性约束。

### P4：文件、缓存与导出（7～12 人日）

**任务**

- 实现文件/目录、磁盘信息、下载、取消、断点续传与异常清理。
- 实现缓存媒体协议、离线索引、扫描和恢复。
- 接入本地视频、字幕、本地小说与小说流式导出。
- FFmpeg 继续用于 HLS 到 MP4 remux，pansou 继续作为独立外部二进制；通过 Tauri sidecar 白名单管理。
- 验证 WebDAV 媒体 Range 与缓存配额/磁盘错误路径。

**完成门槛**

- 离线下载、断点续传、离线播放、缓存删除与 MP4 导出通过。
- 本地小说导入、保存、读取、删除与导出通过。
- 中途取消、磁盘不足、进程退出后不留不可恢复任务。
- 路径穿越、越权访问和无效 Range 有自动化测试。

### P5：桌面扩展逐项对齐（10～20 人日起）

**任务顺序**

1. 多窗口、启动画面、新闻窗口、歌词、宠物、托盘、单实例、深链与跨窗口事件。
2. 全局快捷键、Boss Key、系统剪贴板与系统凭据。
3. DLNA、TV 配对与 LAN 服务端口隔离。
4. drpy、pansou、观影室、分享与浏览器扩展桥。
5. Torrent 与 Edge TTS。

**Node/Rust 决策**

- 文件、窗口、HTTP、updater 等通用平台能力优先 Rust 命令或成熟 Tauri 插件。
- WebTorrent、drpy、Socket.IO 等复杂 Node 服务先抽出版本化服务协议与独立宿主，再决定复用 Node sidecar 或逐步 Rust 重写。
- Node sidecar 只由需要它的功能触发，不进入 Tauri 核心版强制依赖。
- 每个服务记录进程启动/停止、取消、日志、端口、更新与安全边界。
- 每个高级服务作为独立子项目编写规格、估算与验收，不在一次提交中完成全部对齐。

**完成门槛**

- 每项能力有独立验收清单与真实设备/网络验证。
- 多窗口存储与事件符合现有宠物、歌词和扩展桥行为。
- 双端同时运行时不因固定端口、深链或快捷键产生静默冲突。
- 未完成能力通过 capability 隐藏，不影响已交付核心链路。

### P6：发布与长期双轨（4～7 人日）

**任务**

- 配置 Windows NSIS x64、macOS DMG arm64/x64，产物名称带 Tauri 标识。
- 使用独立 updater 公钥/私钥、签名更新产物、latest manifest 与 GitHub Release 通道。
- 新增 `desktop-tauri-v*` 发布标签；保留 Electron 现有 `v*` 流程与资产。
- CI 分别构建 Electron/Tauri，缓存 Rust 与前端依赖，任何一端失败不覆盖另一端产物。
- 平台代码签名维持项目实际证书策略；updater 产物签名始终启用，不将 ad-hoc 应用签名等同于更新签名。
- 更新 README、CLAUDE、CONTEXT 与 ADR，记录双壳边界及 Node/Rust 决策。
- 输出同机性能对比报告，包含 P0 的全部指标。

**完成门槛**

- 两端可同时安装、启动、升级和卸载。
- Tauri 更新只读取自己的 manifest，不下载 Electron 资产，反之亦然。
- 安装包、升级包、签名和回滚流程在 macOS、Windows 验证。
- Electron 现有 release workflow 无需依赖 Tauri 工具链。

## 6. 错误处理与安全

### 6.1 错误与生命周期

- 平台错误统一包含稳定 `code`、用户可读 `message` 与 `retryable`。
- 至少区分 `unsupported`、`cancelled`、`permission-denied`、`not-found`、`network`、`io`、`invalid-input`、`unknown`。
- 下载、SSE、TTS、Torrent、sidecar 与流式媒体均有显式取消/关闭语义。
- 事件订阅返回解绑函数；窗口关闭、页面卸载和进程退出必须清理监听器与子进程。
- 取消不当作未知错误弹出；用户可重试的错误保留诊断上下文，秘密字段不得进入日志。

### 6.2 Tauri 权限

- capability 只绑定实际需要的窗口和命令，不使用全局通配权限。
- 文件 scope 默认限制在应用数据、缓存与用户明确选择的目录。
- shell 仅允许登记的 sidecar 名称和参数形态，不开放任意命令执行。
- 自定义协议通过短期或会话 token 映射资源，不直接接受任意绝对路径。
- 用户可配置任意源，因此网络桥不能只依赖编译期固定域名白名单；必须执行协议、重定向、私网/SSRF 与请求头策略。
- WebDAV、GitHub 等秘密字段使用 macOS Keychain/Windows Credential Manager 等系统凭据存储；普通配置只保存非秘密字段与引用。

## 7. 测试与验收

### 7.1 自动化层次

1. **现有业务测试**：继续运行 shared、m3u8-strip 与 desktop 现有 Vitest，保持算法与业务行为。
2. **共享 UI 测试**：`desktop-ui` 使用模拟平台运行组件、store 与 composable 测试。
3. **双端契约测试**：同一套测试分别驱动 Electron 与 Tauri 适配器，覆盖参数、返回值、错误、取消与事件解绑。
4. **Rust 测试**：对命令输入、路径、Range、资源 token、错误映射与 sidecar 生命周期运行 `cargo test`。
5. **Renderer 烟雾测试**：用浏览器和模拟桥覆盖启动、核心导航与错误态；不把它当作 WKWebView/WebView2 的等价验证。
6. **构建检查**：保留 Electron `check:electron/test/typecheck/build`，新增 desktop-ui 与 desktop-tauri 的测试、类型检查、Rust `fmt/clippy` 和构建任务。

### 7.2 真实应用验收矩阵

Windows 发布候选必须完整验证；macOS 在有设备前不产出发布候选（欠账登记）：

- 首次启动、重启、数据持久化与 WebDAV 同步。
- 源管理、搜索、详情、收藏、历史。
- MP4、HLS、FLV、直播、本地媒体、seek 与切集。
- 缓存下载、断点续传、离线播放、导出与删除。
- 本地小说与导出；音乐播放与歌词。
- 已实现的多窗口、快捷键、DLNA、Torrent、观影室等扩展。
- 安装、检查更新、下载、取消、安装更新与卸载。

没有 GUI 自动化覆盖的项目必须保留人工验收记录，不能仅凭 Vite 构建成功判定完成。现有 `cover.test.ts` 预失败单独记录，不作为本工作引入的回归依据。

## 8. 发布与维护治理

- 每个阶段拆成小 PR：契约、Electron 适配、Tauri 适配、业务接线分别可审查。
- 平台接口变更必须同时更新契约测试、双端实现与 capability 声明。
- 新桌面业务默认写入 shared 或 desktop-ui，不允许先在一端复制后再补另一端。
- 新平台能力先定义契约与错误语义，再接具体 Electron/Tauri API。
- 每个高级 Node 服务通过 ADR 记录保留 sidecar 或 Rust 重写的理由、包体积与维护成本。
- 核心版与携带高级 Node sidecar 的完整能力版分别报告体积，不混淆性能结论。

## 9. 工作量与交付节奏

P0～P6 初步规划约 **45～80 人日**，以一名熟悉仓库的开发者连续投入、复杂 Node 服务优先复用 sidecar 为前提。P5 的高级服务需在各自子项目中细化估算；若选择大规模 Rust 重写，应重新评估总量，不沿用该区间。

推荐交付顺序：

1. 先交付“可验证网络与媒体可行性”的 P0 报告。
2. 再交付“Electron 行为不变的共享渲染层”。
3. 推出仅含核心能力的 Tauri 预览版。
4. 按媒体、缓存、桌面扩展、发布的顺序扩大 capability。
5. 高级服务逐项进入 Tauri 稳定能力清单，Electron 全程保留独立发布。

## 10. 主要风险与应对

| 风险 | 应对 |
|---|---|
| 系统 WebView 与 Chromium 网络/媒体行为不同 | P0 真机探针；API 与浏览器资源分流；固定跨平台媒体样例 |
| 暂无 macOS 设备，WKWebView 差异无法真机暴露 | CI macOS runner 编译级验证；交互矩阵欠账登记，拿到设备后补测；补测完成前不发布 macOS 包 |
| Node 服务重写成本失控 | 先抽服务协议；优先 sidecar 复用；逐服务 ADR 决策 |
| 抽共享渲染层导致 Electron 大范围回归 | Electron 适配器先包现有 IPC；阶段内不改主进程业务；每步运行现有回归 |
| Range/缓存协议只能读整文件导致播放与续传失效 | 将 206、Content-Range、取消与 token 作为契约和测试的一等能力 |
| 双端同时运行争抢深链、快捷键与端口 | 独立 scheme、可见快捷键冲突、独立或动态端口 |
| Tauri 权限过大形成任意文件/命令/网络入口 | 最小 capability、sidecar 白名单、资源 token、分场景网络策略 |
| updater 混用 Electron/Tauri 资产 | 独立应用标识、标签、manifest、密钥与发布作业 |
| 为追求体积强行移除高级功能 | 核心版与完整能力版分开评估，功能对齐由 capability 和真实验收驱动 |
