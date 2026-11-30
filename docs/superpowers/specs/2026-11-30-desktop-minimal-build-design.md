# DESKTOP-MINIMAL-BUILD-SPEC — 桌面极简构建（Electron + Tauri 双壳）

> 状态：设计待批准（2026-11-30）
> 决策：方案 B（构建期裁剪 + 独立极简壳）
> 范围：渲染层构建变体 + 双壳打包配置 + 两端托盘菜单的条件分支；不改主进程/Rust 的功能实现
> 验收红线：全量构建的行为与产物结构不因本变体发生改变

## 1. Context

要产出一个可发给别人、也能自己日常使用的 zplayer 桌面极简构建：只保留「源 → 首页 → 详情 → 播放 → 收藏/历史」这一条视频播放链路。没有直播、音乐、小说、漫画、听书、观影室、本地播放、磁力、网盘、视频缓存、聚合插件、浏览器插件桥、MusicFree 插件引擎、WebDAV/同步/配置二维码/TV 配对、AI、壁纸、Emby、天气、日历、宠物、歌词窗口，也不做自动更新。

渲染层 `packages/desktop-ui` 由 Electron（`apps/desktop`）和 Tauri（`apps/desktop-tauri`）两个壳共用，变体必须做在这一层；两个壳的 Vite 配置共用同一份裁剪表，否则 Tauri 端会漂。

用户已确认的关键取舍：

- 不内置视频源。对方首次打开是空首页，通过导入 JSON 获得源；完整版增加「导出源配置」，极简版复用现有「JSON 导入」（文件 + 粘贴）。
- 首页只留当前源的分类与更新，不做豆瓣发现/TMDB 增强。
- 播放相关能力一个不砍：换源、线路切换、弹幕、画质、倍速、跳片头尾、记忆进度、m3u8 广告过滤。
- 不做自动更新；发新安装包覆盖安装。
- 产品身份独立：`ZPlayer Lite`、独立 appId/identifier，配置与源列表与全量版不互通（独立 userData）。

## 2. 现状与约束（2026-11-30 验证）

| # | 事实 | 证据 |
|---|------|------|
| 1 | 视图基本全懒加载，只有 Home 静态 import | `packages/desktop-ui/src/router/index.js:8-67` |
| 2 | `App.vue` 静态 import novel/music/comic/live/audio/aggregate-plugin 并挂全局播放器 | `packages/desktop-ui/src/App.vue:29-47` |
| 3 | 启动文件静态 import novel/comic/music + emby，并注册 uni-shim 搜索桥、宠物桥 | `packages/desktop-ui/src/bootstrap/createDesktopApp.ts:6-8,26` |
| 4 | 设置页静态 import `MusicSettings` / `CacheManager` 等 | `packages/desktop-ui/src/views/Settings.vue:14-17` |
| 5 | 设置 hub 注册表含聚合插件、音乐、小说、磁力、浏览器插件 | `packages/desktop-ui/src/views/settings-sections.ts:36+` |
| 6 | 侧栏导航为硬编码分组表 | `packages/desktop-ui/src/components/Sidebar.vue:117` |
| 7 | Player 硬依赖 video-cache / emby / danmaku（静态 import） | `packages/desktop-ui/src/views/Player.vue:26,30,67-68` |
| 8 | WebDAV 在渲染层贯穿 Library / Sources / Player / 设置 / 侧栏角标 | `views/library/Library.vue:25`、`views/Sources.vue:8`、`views/Player.vue:18`、`components/Sidebar.vue:6` |
| 9 | 首页空态次级入口硬编码 TVBox / 聚合插件（`settingsNavigation` 为 true 时） | `packages/app-core/src/views/Home.vue:309-314` |
| 10 | 首页 redesign 变体不渲染 DiscoverRail，Hero/分类栏由平台注入 | `packages/app-core/src/views/Home.vue:46,374,381` |
| 11 | Sources 的「本地脚本」入口只由 `legacyServices` 在动作层兜底，按钮本身不隐藏 | `views/Sources.vue:386-389,524` |
| 12 | About 的版本号唯一来源是 updater 事件 | `components/settings/AboutSettings.vue:15,32` |
| 13 | 公开仓库不内置源；`siteStore.sites` 初始为空 | `packages/shared/src/video/stores/site.ts:24` |
| 14 | Electron 打包含 `resources/pansou` 82MB；安装包 113MB | `apps/desktop/package.json` build.extraResources；`release/` 实测 |
| 15 | Tauri 壳 capability：updater=false、legacyServices=false、videoCache=true、multiWindow=true | `apps/desktop-tauri/src/platform/tauri.ts:18-31` |

## 3. 方案选择

| 方案 | 取舍 | 结论 |
|---|---|---|
| A. 运行时开关 | 一份壳，改动最小；但视图 chunk 与 shared 模块全部打包，产物不是极简 | 否决 |
| **B. 构建期裁剪 + 独立极简壳** | 新增极简壳文件，全量 `App.vue`/启动文件/设置页原样不动；入口经 alias 切换；产物真正变小 | **采纳** |
| C. 独立桌面应用 | 隔离最彻底；共享层、构建链、Tauri 壳都要第二份，长期双份维护 | 否决 |

**不变式**

1. 不设 `VITE_APP_VARIANT` 时，所有 alias 指向现有文件，全量构建行为逐字不变。
2. 极简分支不修改全量 `App.vue`、`bootstrap/createDesktopApp.ts`、`router/index.js`、`Sidebar.vue`、`Settings.vue`。
3. 极简分支不 import `@zplayer/shared/{novel,comic,music,audio,live,sync,aggregate-plugin,weather}`。
4. 极简与全量共用同一套 `packages/desktop-ui` 组件与视频 store，不做代码分叉。

## 4. 极简版范围

**保留**

- 路由：`/`、`/detail/:id`、`/player`、`/search`、`/favorites`、`/settings`、`/sources`（重定向到设置的源管理）。
- 页面：Home、Detail、Player、Search、Library（收藏 + 历史）、Settings（4 块）。
- 播放：换源、线路、弹幕、画质探测、倍速、跳片头尾、记忆进度、m3u8 广告过滤、截图/GIF（沿用 Player 现有能力）。
- 源管理：手动添加、粘贴链接安装、JSON 导入（文件/粘贴）、全部测速、源健康检测。
- 外观：主题色、深色模式。

**去掉**

- 直播、音乐、小说、漫画、听书、观影室、本地播放、磁力、网盘。
- 视频缓存（缓存页、设置项、详情/播放页缓存按钮）。
- 聚合插件、浏览器插件桥、MusicFree 插件引擎、TVBox 导入、源诊断、TV 配对/配置二维码。
- WebDAV 同步与播放偏好回传。
- AI、壁纸、Emby、天气、日历、宠物/歌词窗口、自动更新。

**用户流程（首次）**

```
打开 → 空首页（CTA：导入源文件 / 前往源管理）
     → 设置 · 视频源 → JSON 导入（选文件或粘贴）
     → 首页出现当前源分类与更新 → 详情 → 播放
```

## 5. 架构设计

### 5.1 变体开关

- 构建脚本注入 `VITE_APP_VARIANT=minimal`；两个壳的 Vite 配置以 `process.env.VITE_APP_VARIANT === 'minimal'` 决定 alias 与入口。
- 渲染层组件**不做运行时 env 判断**：可选能力统一由 `AppPlatformConfig.features` 注入（缺省全开），极简 bootstrap 注入关闭。这样组件逻辑可单测，Vitest 下无需 define。
- 唯一使用构建期常量的地方是 Electron 主进程托盘菜单（`__MINIMAL__`，见 §5.11）。

### 5.2 双壳共用的 alias 表

```js
// packages/desktop-ui/variant/alias.js（纯 JS，供两个 vite.config 直接 import）
export function variantAliases(uiRoot, minimal) {
  return [
    { find: /^@zplayer\/desktop-ui$/, replacement: `${uiRoot}/${minimal ? 'index.minimal.ts' : 'index.ts'}` },
    { find: /^@\/utils\/webdav$/,     replacement: `${uiRoot}/${minimal ? 'utils/webdav.stub.ts' : 'utils/webdav.ts'}` },
  ]
}
```

- `apps/desktop/vite.config.js` 与 `apps/desktop-tauri/vite.config.ts` 都改为函数式配置，`resolve.alias` 使用数组并在 `'@'` 之前展开本表。
- 必须是**精确匹配**（正则 `^...$`）：`@zplayer/desktop-ui/entries/boot` 等子路径不能被误吞。
- 全量分支的两条 alias 都指向与原解析完全相同的文件，行为不变。

### 5.3 入口切换

```ts
// packages/desktop-ui/src/index.minimal.ts（新增）
export { getDesktopPlatform, setDesktopPlatform } from './platform/current'
export * from './platform/types'
export { createDesktopApp } from './bootstrap/createDesktopApp.minimal'
export { rendererProbeFetch } from './utils/probe-fetch'
```

- 两个壳的 `src/main` 仍 `import { createDesktopApp } from '@zplayer/desktop-ui'`，一字不改；极简构建由 alias 指向 `index.minimal.ts`。
- `@zplayer/desktop-ui` 的其余消费方（`src/platform/*.ts`）都是 type-only import，Vite alias 不影响 `vue-tsc` 的类型解析。

### 5.4 极简壳

新增 `packages/desktop-ui/src/shell/MinimalApp.vue`：

- 暗色/主题色沿用 `useThemeMode` / `useThemeColor` / `useThemeOverrides`，与全量一致。
- 布局：固定侧栏 + 主面板（顶栏 + 内容区）；**不做**壁纸层、底栏、音乐播放器、视频小窗、海报分享、种子剪贴板。
- 顶栏：首页显示 `HomeSearchBox`；非首页显示返回 + 面包屑（`pageNav`）；同时渲染 `pageNav.search`（Search 页的搜索框）与 `pageNav.actions`（Library 的排序/清空）槽；右侧 `TopBarHistory`、`TopBarTheme`、`WindowControls`。
- `RouterView` + `KeepAlive include=['Home','Search','Library','Settings']`；滚动容器沿用 `.main-content` class（复制过来的 router `scrollBehavior` 按它找容器）。
- 保留 `<ToastHost />`。
- 外层 provider 与全量 App 一致：`NConfigProvider`（主题 overrides）/ `NMessageProvider` / `NDialogProvider` / `NNotificationProvider`。

新增 `packages/desktop-ui/src/shell/MinimalSidebar.vue`：

- 4 个入口：首页 `/`、搜索 `/search`、收藏 `/favorites`、设置 `/settings`。
- 顶部紧凑源选择器（`n-dropdown`，`useSiteStore` 已启用源；选中即 `setCurrentSite`），保证多源可切换。
- 监听 `window` 的 `zplayer-nav` 事件并 `router.push`：首页空态 CTA / 共享页导航都走这个事件总线（全量 Sidebar 同款职责）。
- 不引入 `useSyncStore`，不做同步角标/更新红点/玻璃揭示。

### 5.5 极简路由

新增两个文件：

- `packages/desktop-ui/src/router/minimal-routes.js`：纯路由数组（只含 §4 的路由；`/sources` 重定向到 `{ path: '/settings', query: { section: 'content-sources' } }`；catch-all 回 `/`）。单独成文件便于在 node 环境直接断言路由表，不触发 `createWebHashHistory`。
- `packages/desktop-ui/src/router/minimal.js`：用 `minimal-routes` 创建 router；滚动恢复和 `router.onError` 兜底逻辑从全量 router 复制（约 30 行，不抽公共模块，避免改动全量文件）。

### 5.6 极简设置页

新增 `packages/desktop-ui/src/views/Settings.minimal.vue`：

- `defineOptions({ name: 'Settings' })`（KeepAlive 需要）。
- 左侧 4 项：视频源 / 播放 / 外观 / 关于。
- 内容复用：`<Sources embedded />`、`<PlaybackSettings />`、`<AppearanceSettings />`、`<AboutSettings :show-updater="false" :version="appVersion" app-name="ZPlayer Lite" />`。
- 接受 `?section=content-sources|playback|appearance|about`，非法值回退到第一项。
- 不 import `SettingsHub` / `settings-sections` / `CacheManager` / `MusicSettings`。

对现有组件的向后兼容改动：

- `AboutSettings.vue` 新增可选 props `showUpdater?: boolean`（默认 true）、`version?: string`、`appName?: string`（默认 `ZPlayer Desktop`）；`showUpdater` 为 false 时隐藏更新卡片；`version` 优先于 updater 的 `currentVersion`。全量默认行为不变。
- `Sources.vue` 的「本地脚本」按钮由 `features.localTvbox !== false` 控制（全量缺省显示）。动作层原有 `legacyServices` 兜底保留。

### 5.7 极简 bootstrap

新增 `packages/desktop-ui/src/bootstrap/createDesktopApp.minimal.ts`，导出同名 `createDesktopApp(platform)`：

1. `runDesktopBootstrap`（platform → http → storage 顺序红线不变）。
2. `setVideoCachePlatform(platform.videoCache)`：Player 静态依赖 video-cache，注入真实现避免任何隐式调用抛「未注入」；缓存 UI 不注入。
3. `setAppPlatform` 只注入视频链路需要的钩子：
   - `settingsNavigation: false`（隐藏首页空态的 TVBox/聚合插件次级卡；极简设置页走自有侧栏）
   - `sourceEmptyAction: { label: '导入源文件', target: '/settings?section=content-sources' }`
   - `features: { cache: false, torrent: false, cast: false, identify: false, localTvbox: false, discover: false }`
   - `topBarNavigation: true`、`imageUrl: proxyResourceUrl`、`goPlayer`、`detailCommentsInfiniteScroll`、`watchedEpisodeBadge`
   - `mediaStreamUrl: platform.capabilities.forceNetworkBridge ? buildStreamProxyUrl : undefined`（**Tauri 必需**，否则媒体流不走 Rust 桥）
   - `home: { variant: 'redesign' }`（不注入 hero/categoryNav → 无豆瓣请求，分类回退 TabBar）
   - 不注入：`syncAfterMutation`、`videoCache`、`poster`、`cardTilt`、`cardShare`、`livePlayer`、`liveSpeedTest`、`liveHealthPopover`
4. 挂载：`import '../style.css'` + `import 'uno.css'`；`createApp(MinimalApp)` + `createPinia` + 版本化 persist + `app.use(NaiveUi)` + `app.use(router)` + `setRouter` + `window.uni = createUniGlobal()`；`MinimalApp` 内部包 `NConfigProvider` / `NMessageProvider` / `NDialogProvider` / `NNotificationProvider`（与全量 App 同款，Player 的 `useMessage`/`useDialog` 依赖）。
5. 不 import `@zplayer/shared/{novel,comic,music,live,audio,emby,aggregate-plugin,sync}`；不注册 uni-shim 搜索桥、宠物桥、`__zpSitesProvider`、`__zpContinueWatchProvider`。
6. 保留：`installChannelProbeTransport`、`setQualityProbeTransport`、源健康启动检测（`useSiteHealth().checkAllInBackground()`）。

### 5.8 WebDAV 移除

极简图中所有 `@/utils/webdav` 引用（Player、Sources、Library、LibraryTopActions）经 alias 指向 `utils/webdav.stub.ts`：

```ts
export function scheduleDataSync(): void {}
```

- 该 stub 只导出 `scheduleDataSync`；若未来极简图新增其他 webdav 符号，构建会立即失败，作为边界警报。
- `@zplayer/shared/sync`、`utils/webdav.ts`、`Sidebar` 的同步角标、设置页同步/二维码/配对均不进入极简模块图。

### 5.9 Player 的依赖边界与能力门

评审核实：`Player.vue` 对缓存/磁力/识图的入口是**无条件**的——`extendToolbar` 恒调 `injectCacheButton`（`:702`，`injectCacheButton` 在 `:234` 无能力门）、右侧工具条恒有「磁力」按钮（`:1795`）、分享面板恒有「识图」（`:1742`）。因此「不注入 `AppPlatformConfig.videoCache`」只对详情页有效，播放页仍会出现缓存按钮。

**决策**：在 `AppPlatformConfig` 增加可选特性开关，缺省全开，极简注入关闭：

```ts
features?: {
  cache?: boolean       // 播放页缓存按钮 + 详情页缓存按钮（缺省 true）
  torrent?: boolean     // 播放页磁力/种子入口（缺省 true）
  cast?: boolean        // 播放页 DLNA 投屏（缺省 true）
  identify?: boolean    // 分享面板「识图」（缺省 true）
  localTvbox?: boolean  // 源管理「本地脚本」三个入口（缺省 true）
  aggregatePlugin?: boolean // 源管理空态「设置 → 聚合插件」提示（缺省 true）
  discover?: boolean    // 搜索页豆瓣发现态（缺省 true）
}
```

- `Player.vue`：`injectCacheButton` 内部早退、磁力/投屏/识图按钮 `v-if` 均由 `features` 控制；缺省 true 时全量行为不变。
- `Sources.vue`：三处「本地脚本」入口（`:491`、`:517`、`:567`）统一由 `features.localTvbox !== false` 控制；空态底部「请通过『设置 → 聚合插件』加载资源」提示由 `features.aggregatePlugin !== false` 控制，极简改为指向 JSON 导入；全量不变。
- `Search.vue`：`features.discover === false` 时**保持 `searched=false` 的初始态**，但把发现面板替换为一块简单的「输入关键词搜索」提示；不调用 `loadWall`、`retryWallIfNeeded` 直接返回、结果态隐藏「返回发现」按钮、Esc 不回发现态。全量缺省行为不变。
- `@zplayer/shared/video-cache`、`@zplayer/shared/emby`、`@zplayer/shared/watch-room`（`usePlaySync`）仍会因 Player 的静态 import 留在极简包内——这是明确接受的取舍：v1 **不重构 Player 模块边界**，只做入口级能力门。`setVideoCachePlatform(platform.videoCache)` 照常注入，避免任何隐藏路径抛「未注入」。
- 无 Emby 源时 `embyReportProgress` 内部自跳过；极简源编辑不主动提供 Emby 类型。
- `HomePlatformHooks.hero` 改为可选（`hero?: Component`）：`Home.vue:374` 已有 `v-if="isRedesign && HomeHero"`，缺省不渲染；极简注入 `home: { variant: 'redesign' }` 即可，无需 cast。

### 5.10 版本号与导出源配置

两个 Vite 配置注入 `import.meta.env.VITE_APP_VERSION`（Electron 取 `apps/desktop/package.json`，Tauri 取 `apps/desktop-tauri/package.json`），极简设置页把它传给 `AboutSettings`。`AboutSettings` 增加可选 `showUpdater`、`version`、`appName`（默认 `ZPlayer Desktop`）；极简传 `appName="ZPlayer Lite"`、`showUpdater=false`。全量不传，继续用 updater 的 `currentVersion`。

`Sources.vue` 头部新增「导出配置」：把 `siteStore.sites` 序列化为 `Site[]` JSON，优先复制到剪贴板（失败时弹层展示只读文本供手动复制）。选剪贴板而不是文件下载：Tauri 的 CSP `default-src 'self'` 不放行 `blob:` 导航，Electron/Tauri 行为不一致；文本复制两端都稳，且极简现有「JSON 导入 → 粘贴」直接可用。极简版无需改导入逻辑——现有 `normalizeImport`（`Sources.vue:339-356`）已接受 `Site[]` 或 `{ site: Site[] }`。

### 5.11 打包

**Electron**

- 新增 `apps/desktop/electron-builder.minimal.json`：**以现有 `package.json#build` 为基线整份复制**（`--config` 不会与 package.json 的 build 合并），再改：`productName: "ZPlayer Lite"`、`appId: "com.zplayer.lite"`、`extraMetadata: { productName: "ZPlayer Lite", name: "zplayer-lite" }`、`directories.output: "release-minimal"`、`extraResources` 去掉 pansou（保留 hls）、无 `publish`、`nsis.shortcutName: "ZPlayer Lite"`、`win.artifactName: "ZPlayer-Lite-Setup-${version}.${ext}"`。
- **数据隔离必须靠 `extraMetadata.productName`**：Electron 的 `app.getName()` 取打包后 package.json 的 `productName`（无则 `name`），现有全量产物没有 `productName` → 实际 userData 是 `%APPDATA%\zplayer-desktop`。只改 electron-builder 的 `appId` 不会改 userData，也不会隔离单实例锁。加上 `extraMetadata.productName` 后 Lite 的 userData 与单实例锁独立，首次启动天然为空（不与全量迁移互通）。
- 窗口标题：`electron/main.js` 的 `mainWindow` BrowserWindow 选项加 `title: __MINIMAL__ ? 'ZPlayer Lite' : 'ZPlayer'`（无原生边框，标题仅在任务栏/系统层可见）；Tauri 侧由 `tauri.minimal.json` 的 `app.windows[main].title` 覆盖。
- 新增 scripts：
  - `build:win:minimal`: `cross-env VITE_APP_VARIANT=minimal vite build && electron-builder --win --x64 --publish never --config electron-builder.minimal.json`
  - `build:mac:minimal`: 同上 `--mac`。

**Tauri**

- 新增 `apps/desktop-tauri/src-tauri/tauri.minimal.json`：`productName: "ZPlayer Lite"`、`identifier: "com.zplayer.lite"`、`version` 与桌面版对齐；**`app.windows` 必须整份列出（main + boot）**并只改 main 的 title——数组若被合并策略替换，漏写 boot 会丢启动窗。
- 新增 scripts：
  - `build:tauri:minimal`: `cross-env VITE_APP_VARIANT=minimal tauri build --config src-tauri/tauri.minimal.json`
  - `dev:web:minimal`: `cross-env VITE_APP_VARIANT=minimal vite`

**两端共同**

- 极简构建不提供自动更新；Electron 不打包 update 配置，Tauri 本来就 `updater:false`。
- Vite `build.rollupOptions.input` 在极简时去掉 `pet` / `lyric`，保留 `main` / `boot`。
- **宠物入口必须一起消失**：两个壳的托盘都无条件带「显示 / 隐藏桌面宠物」菜单项（Electron `electron/main.js:1337`；Tauri `multiwindow_cmd.rs:549-604`），只删 `pet.html` 会留死入口。做法是**只改托盘菜单的条件分支**：
  - Electron：`electron/main.js::createTray` 的菜单数组按构建期常量 `__MINIMAL__` 决定是否 push 宠物项；`__MINIMAL__` 由 `vite.config.js` 里 electron 子构建的 `define` 注入（全量为 false）。
  - Tauri：`multiwindow_cmd.rs::init_tray` 按 `app.config().identifier == "com.zplayer.lite"` 决定是否加入宠物项；全量 identifier 为 `com.zplayer.tauri`，行为不变。
  - 宠物窗口的 IPC/Rust 命令保留但不可达（极简 bootstrap 不调用、托盘无入口），v1 不删代码。
  - 歌词窗口没有托盘入口，且唯一打开路径是音乐 UI（已移除），因此只删构建入口即可。
- pansou/ext-bridge 的能力在极简壳中没有调用入口；pansou 二进制不随包分发，若被误调用会失败——视为不可达路径。

## 6. 文件清单

**新增**

- `packages/desktop-ui/variant/alias.js`
- `packages/desktop-ui/src/index.minimal.ts`
- `packages/desktop-ui/src/bootstrap/createDesktopApp.minimal.ts`
- `packages/desktop-ui/src/shell/MinimalApp.vue`
- `packages/desktop-ui/src/shell/MinimalSidebar.vue`
- `packages/desktop-ui/src/views/Settings.minimal.vue`
- `packages/desktop-ui/src/router/minimal-routes.js`
- `packages/desktop-ui/src/router/minimal.js`
- `packages/desktop-ui/src/utils/webdav.stub.ts`
- `apps/desktop/electron-builder.minimal.json`
- `apps/desktop-tauri/src-tauri/tauri.minimal.json`
- 测试：`variant.test.ts`、`router/minimal.test.ts`、`createDesktopApp.minimal.test.ts`

**修改（全量行为保持不变）**

- `apps/desktop/vite.config.js`：函数式配置、alias 表、版本 define、极简 input。
- `apps/desktop-tauri/vite.config.ts`：同上。
- `apps/desktop/package.json`、`apps/desktop-tauri/package.json`：新增 minimal scripts。
- `packages/app-core/src/platform/context.ts`：`AppPlatformConfig` 增加可选 `features`（cache/torrent/cast/identify/localTvbox/aggregatePlugin/discover，缺省 true）；`HomePlatformHooks.hero` 改为可选（Home 已有 `v-if` 守卫）。
- `packages/desktop-ui/src/views/Player.vue`：缓存/磁力/识图入口按 `features` 门控（缺省 true，全量不变）。
- `packages/desktop-ui/src/components/settings/AboutSettings.vue`：`showUpdater` / `version` 可选 props。
- `packages/desktop-ui/src/views/Sources.vue`：三处「本地脚本」入口按 `features.localTvbox` 门控；新增「导出源配置」按钮。
- `packages/desktop-ui/src/views/Search.vue`：`features.discover === false` 时跳过豆瓣发现态（缺省 true，全量不变）。
- `apps/desktop/electron/main.js`：托盘菜单在 `__MINIMAL__` 时不加入宠物项。
- `apps/desktop-tauri/src-tauri/src/multiwindow_cmd.rs`：托盘菜单在 identifier 为 `com.zplayer.lite` 时不加入宠物项。
- `packages/desktop-ui/src/vite-env.d.ts`：如需要，补 `VITE_APP_VERSION` 类型（Vite client 已含 env，通常无需）。

**明确不动**

- `packages/desktop-ui/src/App.vue`
- `packages/desktop-ui/src/bootstrap/createDesktopApp.ts`
- `packages/desktop-ui/src/router/index.js`
- `packages/desktop-ui/src/components/Sidebar.vue`
- `packages/desktop-ui/src/views/Settings.vue`
- `packages/desktop-ui/src/views/settings-sections.ts`
- `packages/app-core/**`（除 `platform/context.ts` 的类型字段）
- `apps/desktop/electron/` 的其余文件（只动 `main.js` 托盘菜单一处）
- `apps/desktop-tauri/src-tauri/src/` 的其余文件（只动 `multiwindow_cmd.rs` 托盘菜单一处）

## 7. 测试与验证

1. **单元测试**
   - `router/minimal.test.ts`：路由名集合恰为允许集合；`/sources` 重定向到设置源管理。
   - `createDesktopApp.minimal.test.ts`：按现有 `createDesktopApp.test.ts` 的模式验证 platform → http → storage 顺序；`setAppPlatform` 注入 `features` 全关且不含 `syncAfterMutation`。
   - `features` 缺省行为测试：不注入 `features` 时 Player/Sources/Search 的可选入口仍显示（可用现有组件测试或纯函数判定）。
2. **四矩阵构建**
   - 全量 Electron（`pnpm --filter zplayer-desktop build`）
   - 极简 Electron（`VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop build`）
   - 全量 Tauri 渲染层（`pnpm --filter zplayer-desktop-tauri build`）
   - 极简 Tauri 渲染层（`VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop-tauri build`）
3. **产物检查**
   - 极简 `dist/assets` 不得出现 `MusicPlayer`、`Novel*`、`Comic*`、`Live*`、`Audio*`、`PanSearch`、`MagnetSearch`、`WatchRoom`、`Cache`、`pet`、`lyric` 相关 chunk。
   - 极简主 JS 不得出现 `aggregate-plugin`、`music/pluginEngine`、`shared/sync` 的稳定字符串（用源码特征串做 grep）。
   - 主 JS 体积与全量对比记录。
4. **全量回归**
   - 改动前后各打一次全量 Electron：chunk 清单与主 JS 体积应一致（允许 hash 变化）。
   - 现有 `pnpm test`（desktop / desktop-ui）全绿。
   - 全量主流程人工回归：首页、详情、播放、音乐、小说、直播、设置同步。
5. **极简人工冒烟**
   - 空首页 → 设置源管理 → JSON 导入 → 首页分类/更新 → 详情 → 播放（换源/线路/弹幕/记忆进度）→ 收藏/历史 → 重启后进度保留。
   - 源全失效时首页空态仍可进入导入。
   - 无更新入口、无同步入口；播放页无缓存/磁力/识图按钮；源管理无「本地脚本」。
   - 全量版导出源配置 → 极简版导入后源可用。
   - 托盘无「显示 / 隐藏桌面宠物」项；无法打开宠物或歌词窗口。
   - 搜索页直接进入源搜索态，不出现豆瓣 TOP3 / 热播墙。

## 8. 风险与取舍

| 风险 | 处理 |
|---|---|
| 两套壳布局长期漂移 | 极简壳只做「4 入口 + 顶栏 + 内容区」，不复制播放器逻辑；播放页面完全复用 |
| 全量文件被误改 | 全量核心文件列入「明确不动」；只有两处向后兼容的可选 props/v-if，且默认值保持原行为 |
| Player 仍带 video-cache/emby | 明确接受；UI 入口移除，模块保留；v2 再评估是否抽离 |
| alias 误吞子路径 | 使用正则精确匹配；构建后检查 `@zplayer/desktop-ui/entries/*` 仍能打包（全量 boot 入口） |
| 极简缺少批量源导入 | JSON 导入保留；完整版新增「导出源配置」，对方一键导入 |
| 独立 userData 导致配置不互通 | 有意的产品边界；用 `extraMetadata.productName` 真正隔离（`appId` 不够），冒烟时确认 `%APPDATA%\ZPlayer Lite` 与单实例锁独立 |
| 托盘宠物入口 | 只改托盘菜单条件分支：Electron 用构建期 `__MINIMAL__`，Tauri 用 identifier 判定；宠物 IPC/Rust 代码保留但不可达 |
| Player 特性门漏改 | 所有 `features.*` 缺省 true；逐项冒烟播放页（缓存/磁力/识图）与源管理（本地脚本） |
| Search 页豆瓣发现 | 待 §11 决定；若保留则极简仍访问豆瓣 |
| Tauri 版本号当前为 0.0.0 | 极简 Tauri 配置显式设置 version；关于页显示该值 |
| 截图/分享在无 legacy 壳降级 | Tauri 全量本就如此；极简沿用壳能力，不新增特判 |

## 9. 实施顺序

1. 变体开关 + 共用 alias 表 + 两个 Vite 配置接入；先验证全量构建产物与改动前一致。
2. `AppPlatformConfig.features` + Player/Sources 能力门（缺省 true，先在全量跑一遍回归）。
3. `index.minimal.ts` + 极简 bootstrap + 极简路由；空壳能启动。
4. `MinimalApp` + `MinimalSidebar`（保留 `pageNav.search` / `pageNav.actions` 槽）；跑通首页/详情/播放/收藏。
5. `Settings.minimal` + `AboutSettings` 兼容改动 + 完整版「导出源配置」；跑通导出/导入。
6. WebDAV stub alias 与产物 grep 校验。
7. 两端托盘菜单条件分支 + 极简 input 去掉 pet/lyric；Electron/Tauri 打包配置 + scripts；出两个极简包并做人工冒烟（含 userData 隔离与托盘）。
8. 全量四矩阵回归与测试收尾。

## 10. 留给实施者的判断

- 极简侧栏的具体视觉（宽度、图标、源选择器位置）按现有设计语言自行落地。
- 极简设置页的导航样式复用现有设置页的哪套 class，由实施者按最小改动决定。
- Tauri `tauri.minimal.json` 的版本号取值、窗口标题等打包细节。
- 是否为极简包准备一份给接收者的简短使用说明（如何导入源）。

## 11. 已确认的补充决策（评审后）

1. **宠物/歌词**：不要宠物。极简构建去掉 `pet`/`lyric` 入口；Electron 托盘与 Tauri 托盘菜单条件删掉宠物项（做法见 §5.11）。歌词没有托盘入口，随音乐移除而不可达。
2. **搜索页豆瓣**：不要发现态。`features.discover=false` 时搜索页直接进入源搜索态，不请求豆瓣；首页同源已无发现层。
3. **改名深度**：只改安装包/productName/appId/关于页/窗口标题；启动画面字标与托盘文案保持品牌原样（「ZPLAYER」「退出 ZPlayer」）。