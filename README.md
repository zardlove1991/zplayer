# ZPlayer

> 📢 **推广页面**：[zardlove1991.github.io/zplayer-release](https://zardlove1991.github.io/zplayer-release/) — 产品介绍 + 下载入口（[English](https://zardlove1991.github.io/zplayer-release/en/)）

ZPlayer 是一个个人向的跨端媒体工作台：用同一套业务层驱动移动端和桌面端，聚合用户自行配置的视频、音乐、小说、漫画与直播源。它更接近一个可扩展的播放/阅读客户端，而不是单一平台的仿写。

项目不托管、不存储、不分发任何媒体内容；播放和阅读能力取决于用户导入的第三方源，以及这些源自身的可用性与授权状态。

## 功能概览

### 视频

- CMS 视频源管理，支持多种常见 CMS 协议类型与 Bilibili 源
- 分类浏览、跨源搜索、详情、选集与播放
- HLS / FLV / MP4 播放，播放历史、断点进度与收藏
- App 端视频缓存、断点续下、仅 WiFi 下载与导出
- m3u8 广告切片过滤与播放链路统一

### 音乐

- 榜单、歌单、歌手、专辑浏览
- 跨源搜索、本地歌单与播放记录
- 歌词展示与音乐下载（按端能力支持）

### 小说与漫画

- 小说搜索、书架、阅读历史、书签、分页阅读
- 规则书源导入，支持 TXT / EPUB / HTML 导出与听书
- 漫画分类、搜索、排行、书架、详情、阅读历史与阅读器
- 桌面端阅读器支持上下滚动与左右翻页，并按章节记忆进度
- 章节级离线缓存（按端能力支持）

### 直播与桌面扩展

- IPTV M3U 订阅、频道分组、XMLTV 节目单
- HLS 直播播放，支持 EPG 展示与当前节目定位
- 桌面端观影室、壁纸、天气与 WebDAV 数据同步
- 桌面端可配置全局媒体快捷键、启动更新检查、缓存策略与按类型/整包缓存导出

## 平台与结构

| 路径 | 说明 |
| --- | --- |
| `apps/mobile` | uni-app + Vue 3 移动端，支持 H5 与 App 构建（当前主要验证 Android） |
| `apps/desktop` | Electron + Vue 3 + Naive UI + Tailwind CSS 桌面端 |
| `apps/landing` | Astro 静态站点，推广页（中英双语 + GitHub Pages 部署） |
| `packages/shared` | 跨端业务层：adapter、store、composable 与领域工具 |
| `packages/desktop-ui` | 桌面共享渲染层（Electron/Tauri 双壳复用）：强类型平台契约 + 边界防漂检查 |
| `packages/m3u8-strip` | 零依赖 m3u8 广告过滤与 URL 重写算法 |
| `zplayer-plugin`（私有仓库） | 聚合源插件构建仓库，产物经 WebDAV 分发加载；主仓库仅保留加载器 |

核心数据流：

```text
mobile / desktop UI
  -> shared composables
  -> domain adapters
  -> shared HttpClient interface
  -> platform transport (uni.request / Electron fetch)
  -> user-configured sources
```

移动端与桌面端各自只实现平台传输、文件系统和 UI 差异；源协议解析、状态合并和业务规则尽量沉到 `packages/shared`，避免两端逻辑漂移。

## 环境要求

- Node.js `>= 20`
- pnpm `9.9.0`（建议通过 Corepack 启用）
- H5 / desktop：常规浏览器或 Electron 开发环境
- Android App：HBuilderX 或已配置好的 uni-app App 构建环境
- macOS / Windows 安装包：分别需要对应系统的 Electron Builder 构建环境

## 快速开始

从仓库根目录执行：

```bash
corepack enable
pnpm install

# mobile H5
pnpm dev

# desktop Electron
pnpm dev:desktop
```

常用命令：

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | mobile H5 开发服务 |
| `pnpm dev:app` | mobile App 开发模式 |
| `pnpm dev:desktop` | desktop Electron 开发模式 |
| `pnpm build:h5` | mobile H5 生产构建 |
| `pnpm build:app` | mobile App 生产构建 |
| `pnpm build:shared` | 构建 `@zplayer/shared` 类型产物 |
| `pnpm build:win` | Windows NSIS 安装包 |
| `pnpm build:mac` | macOS dmg 安装包 |
| `pnpm dev:landing` | landing 本地开发（Astro dev server） |
| `pnpm build:landing` | landing 生产构建（产物在 `apps/landing/dist/`） |
| `pnpm lint` | ESLint 检查 |
| `pnpm typecheck` | `vue-tsc` / `tsc` 类型检查 |
| `pnpm test` | Vitest 测试 |

按包执行命令时使用：

```bash
pnpm --filter @zplayer/mobile test:run
pnpm --filter @zplayer/m3u8-strip test
pnpm --filter @zplayer/mobile verify:ploader
```

当前仓库存在一个已知的 `cover.test.ts` 预失败项，原因是测试里的文件系统 mock 不完整；它不是功能回归的判定标准。

## 源与数据

ZPlayer 以空源模式启动，公开仓库不内置任何源清单。日常使用通过私有 `zplayer-plugin` 导入，或在应用内添加源：

- CMS API、本地 TVBox 配置或 Bilibili 源
- IPTV M3U 订阅与 XMLTV 节目单
- 音乐源、规则书源、漫画源或私有聚合插件
- WebDAV 同步配置，用于在设备间合并收藏、历史、书架等数据

不同源的质量、鉴权、CORS、ATS 和时效性差异很大。移动 App 端优先使用 HTTPS；H5 开发环境通过本地代理处理部分 CORS 场景。

## 开发约定

- 仓库根目录运行 Turbo 与 pnpm workspace 命令，不进入子目录单独安装依赖。
- 新的跨端业务逻辑优先落在 `packages/shared`，平台差异通过注入的 transport / filesystem adapter 处理。
- adapter 不直接绑定平台请求 API，统一走 shared `HttpClient` 接口与 `proxyUrl`。
- mobile 使用 `#ifdef` 条件编译处理 H5 与 App 差异。
- 视频源切换保持播放器实例挂载，通过 `src` 更新触发内部重载，避免多路音频残留。
- m3u8 过滤逻辑统一使用 `@zplayer/m3u8-strip`，不要在各端复制规则。

更详细的仓库工作说明见 [AGENTS.md](./AGENTS.md)，架构词汇与模块边界见 [CONTEXT.md](./CONTEXT.md)。

## 发布

推送 `v*` 标签会触发 GitHub Actions，同时构建 macOS 与 Windows 桌面安装包；手动 workflow 可以只产出 artifacts。发布产物位于 `apps/desktop/release/`。

## License

[Apache-2.0](./LICENSE)

## Disclaimer

This project is developed for technical learning and research purposes only. It does not host, store, or distribute media content. Users are responsible for ensuring that their use of the software and any third-party sources complies with applicable laws and regulations.

本项目仅用于技术学习与研究。项目本身不托管、不存储、不分发媒体内容；用户需自行确保使用方式及所配置第三方源的行为符合所在地法律法规，并对自身行为承担责任。
