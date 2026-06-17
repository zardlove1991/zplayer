# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 命令

```bash
pnpm dev          # H5 开发（等同于 pnpm dev:h5）
pnpm dev:app      # App 开发（需 HBuilderX / Android SDK）
pnpm build:h5     # H5 生产构建
pnpm build:app    # App 构建
pnpm lint         # ESLint 检查
pnpm lint:fix     # ESLint 自动修复
pnpm type-check   # vue-tsc --noEmit
```

项目未配置测试运行器，暂无测试。

## 架构

zplayer 是基于 uni-app (Vue 3 + Vite) 的通用 CMS 数据浏览客户端。无后端，无预置数据源，用户自行添加 CMS API 地址后通过 HTTP 获取数据。

### 数据流

```
Site（Pinia store）→ createAdapter(site) → ICmsAdapter → http() → CMS API
```

- **`src/stores/site.ts`** — 管理 `Site[]`（id、name、url、type、enabled、ext）。启动时 `sites` 为空，不自动注入默认源；内置默认视频源列表放在 `src/stores/default-sites.json`，用户可在「我的」页面点「默认」按钮调用 `loadDefaultSites()`（按 id 去重）按需导入。`currentSite` 计算属性驱动全局数据加载。
- **`src/adapters/factory.ts`** — 根据 `site.type` 分发创建适配器实例（`t0`~`t4` 共 7 种）。所有适配器实现 `ICmsAdapter` 接口（`getCategories`、`getVideoList`、`getVideoDetail`、`getPlayUrl`、`search`）。
- **`src/api/http.ts`** — 封装 `uni.request`。导出三层 API：
  - `HttpClient` 类：提供 `get<T>` / `post<T>` / `request<T>` 方法，适配器通过基类访问。
  - `http<T>(opts)` 函数：兼容旧 API，供 video adapter / WBI sign 等非 music 模块使用。
  - `proxyUrl(url)` / `proxyResourceUrl(url)`：H5 环境自动为外部 URL 添加 `/__proxy/` 前缀，由 Vite dev server 中间件代理绕过 CORS。所有适配器必须使用 `proxyUrl`（从 `@/api/http` 导入），不得自建本地副本。

### Music 适配器

音乐模块采用两层架构：

- **`src/adapters/music/base.ts`** — `MusicAdapterBase` 抽象基类，提供 `protected http: HttpClient`（lazy 单例）和 `get<T>` / `post<T>` 便利方法。新适配器应继承此基类。
- **`src/adapters/music/factory.ts`** — 注册中心，`getMusicAdapter(source)` 按源名取适配器。`getAllMusicPlatforms()` 返回源列表。
- **已迁移到基类的适配器**：`migu`、`qianqian`（通过 `this.http.get/post` 发请求）。
- **未迁移的适配器**：`kugou`、`qq`、`kuwo`、`netease`（有自定义 `request` 方法直接调 `uni.request`，需显式 `import { proxyUrl } from '@/api/http'`）。`bilibili` 使用 WBI 签名 + `http()` 函数。
- **2026-06-15 主页 3 tab 重构**：`netease` 实现了 `getHotPlaylists`（推荐 tab 歌单源）；`kuwo` 实现了 `getHotArtists` / `getArtistHotSongs` / `getPlaylistSongs`（歌手/榜单/歌单 tab 数据源，榜单数据从 bangId 拉取）。两个适配器都只暴露「能用的」方法，其他 adapter 暂不实现。

### 小说模块

独立的适配器系统，与视频/音乐模块解耦：

- **`src/adapters/novel/types.ts`** — `INovelAdapter` 接口（所有方法可选，通过 `capabilities` 声明支持的能力）+ 排行榜类型（`Gender`、`RankKey`、`RankEntry`、`RankOptions`）。
- **`src/adapters/novel/factory.ts`** — 注册中心。`getNovelAdapter(key)`、`getSearchableNovelAdapters()`、`getRankableNovelAdapters()` 等查询方法。规则书源通过 `ensureRuleAdapters()` 懒注册。
- **`src/adapters/novel/utils.ts`** — 共享 HTML 解析工具（`fetchText`、`fetchJSON`、`stripTags`、`cleanText`、`decodeHTMLEntities`、`metaProperty`）。适配器应从此处导入，不要自建本地副本。
- **`src/adapters/novel/rule-types.ts`** — `NovelSourceRule` 类型定义，复用 eReader 的 JSON schema（`SelectorRule`、`SearchRule`、`CatalogRule`、`ContentRule`）。
- **`src/adapters/novel/sites/rule-based.ts`** — `RuleBasedAdapter` 类，用 cheerio 解释 JSON 规则，零代码添加书源。每个规则书源注册为独立的 adapter 实例。
- **`src/adapters/novel/rules/`** — 内置规则 JSON 文件目录（`biqubao`、`dingdian`、`tangsanshu` 等）。用户自定义规则通过 `novel-source` store 管理。
- **已注册适配器**：
  - `biquge22`：搜索 + 详情 + 阅读（硬编码）
  - `quarkrank`：仅排行榜（夸克小说榜）
  - `RuleBasedAdapter` 实例：每个规则书源自动注册，capabilities 根据规则内容动态声明
- **`src/composables/useNovel.ts`** — 页面层封装：`aggregatedSearch`（跨源搜索合并）、`getNovelBookDetail`、`getNovelChapterContent`。
- **`src/composables/useNovelRanking.ts`** — 排行榜协调层：`loadRanking(gender, rank)` 拉榜 + 并发解析可读源（带 localStorage 7 天缓存 + 并发限流）。

### Composables 层

页面应通过 composables 访问适配器，而非直接调用：

- **`useSource()`** — 返回 `currentAdapter`（基于当前选中站点计算的 computed）和 `getAdapter(siteId?)` 方法。
- **`useFilm()`** — 基于 `useSource()` 的上层封装，暴露类型化的适配器方法。
- **`useTheme()`** — 管理主题色选择弹窗状态 + 8 种预设颜色选项。
- **`useMusicBrowse()`** — 音乐主页 3 tab + 3 个子详情页的数据加载入口；返回 `loadTabContent(tab)` / `loadChartDetail(bangId)` / `loadPlaylistDetail(id)` / `loadArtistDetail(id)`。每个方法内部对子请求失败做 try/catch 兜底，确保单点失败不阻塞整页。
- **`useMusic().crossSourceSearch(keyword)`** — 跨所有注册音乐源并发搜索同一关键词，每源限 20 条，结果扁平合并。供音乐搜索页（`pages-sub/music/search/index`）使用。

### 布局系统

页面通过 `definePage({ layout })` 宏声明所属布局：

- **`tabbar.vue`** — 包裹 `<wd-config-provider>` + `<wd-tabbar>`（4 个 Tab：首页、收藏、直播、我的）。APP-PLUS 端调用 `uni.hideTabBar()` 隐藏原生 tabBar。通过 `getCurrentPages()` 路由在 `onShow` 时检测当前激活 Tab。
- **`default.vue`** — 纯 `<slot />` 透传。

两个布局均设置 `options: { addGlobalClass: true, virtualHost: true, styleIsolation: 'shared' }` 以确保 uni-app 样式兼容。

### 路由

- 主包页面在 `src/pages/`，子包在 `src/pages-sub/`，由 `@uni-helper/vite-plugin-uni-pages` 根据 `pages.config.ts` 自动生成路由。
- 每个页面使用 `definePage()` 宏定义路由元信息（layout、navigationStyle、navigationBarTitleText）。
- TabBar 页面声明 `layout: 'tabbar'` + `navigationStyle: 'custom'`（无原生导航栏）。
- 子包页面通过 `uni.navigateTo({ url: '/pages-sub/.../index?params' })` 跳转。

### Pinia Stores（全部持久化）

| Store | 核心状态 | 说明 |
|-------|---------|------|
| `site` | `sites[]`, `currentSiteId` | 启动为空；内置默认源在 `src/stores/default-sites.json`，经 `loadDefaultSites()` 按需去重导入；`Site.id` 为自定义字符串 |
| `history` | `history[]` | 上限 500 条。`episodeProgressMap` 按集存储进度。按 `(id, siteId, playFlag)` upsert |
| `favorite` | `favorites[]` | 按 `(id, siteId)` 切换收藏 |
| `player` | `defaultPlaybackRate`, `autoPlayNext`, `skipHeadSeconds`, `skipEndSeconds` | 播放器设置 |
| `setting` | `themeColorValue` | 8 种预设主题色之一，驱动 `App.vue` 中的 CSS 变量更新 |
| `novel-bookshelf` | `books[]` | 书架：按 `(site, bookId)` 添加/移除 |
| `novel-history` | `history[]` | 阅读历史：记录 `chapterIndex` / `chapterTitle` / `updatedAt` |
| `novel-setting` | `fontSize`, `theme` | 阅读器设置：字号（`FONT_SIZE_OPTIONS`）+ 主题（`READER_THEMES`） |
| `novel-source` | `customRules[]` | 规则书源：用户自定义 JSON 规则，与内置规则合并，支持导入/导出 |

## 关键约定

### 条件编译

uni-app 使用 `#ifdef` / `#endif` 进行平台条件编译：

```js
// #ifdef H5
/* 仅 H5 */
// #endif

// #ifdef APP-VUE
/* 仅 App */
// #endif
```

模板中：`<!-- #ifdef H5 -->` … `<!-- #endif -->`。

主要差异：
- H5 的 yb-video 需要 `render-type="web"`。
- H5 通过 `/__proxy/` 代理绕 CORS；APP 直接请求。
- APP 需调用 `uni.hideTabBar()` 隐藏原生 tabBar 容器。

### 主题系统

CSS 变量驱动。`App.vue` **没有 `<template>`**，只有 `<script setup>` + `<style>`。

- `:root` / `page` 定义默认变量：`--zy-bg`、`--zy-text`、`--zy-accent`、`--zy-bg-card` 等。
- `settingStore.themeColorValue` 的 watcher 调用 `syncAccentColor()`，在 `document.documentElement` 和所有 `<page>` 元素上设置 `--zy-accent`、`--wot-color-theme` 及其 RGB/dark 变体。
- wot-design-uni 主题：设置 `--wot-color-theme` 和 `--wot-color-theme-rgb` 匹配强调色。tabbar 布局中 `wd-config-provider` 传入 `themeVars`。

### 播放器（yingbing-video）

- 通过 iframe 加载内部 HTML 播放器，封装 HLS.js / FLV.js / 原生 HTML5。
- `type` 属性：`hls` | `flv` | `video` | `auto`。播放页会先探测 URL 扩展名 + HEAD 请求 `content-type` 来判定类型，避免使用 `auto` 产生音频杂音。
- **禁止用 `v-if` 切换视频源** — 会导致 iframe 内 video 元素叠加、音频残留。保持组件挂载，通过更新 `:src` 触发内部 watcher 的 `unload() → reloadVideo()` 流程。
- HLS 流初始静音（`hlsMuted`），500ms 后取消静音，规避浏览器自动播放策略限制。
- `timeupdate` 事件直接发射 `number`（currentTime），不是对象。
- `loadedmetadata` 事件发射 `{ duration, videoWidth, videoHeight, type }`。

### z-paging 使用

所有使用 z-paging 的页面均设置 `fixed: false`（内部滚动模式）。需要：

1. 通过 `uni.createSelectorQuery()` 测量 header 元素高度。
2. 将 px 转换为 rpx 以保证不同屏幕宽度下视觉一致。
3. 通过 `:paging-style="{ height: 'NNNNrpx' }"` 传入计算后高度。

### 自动导入

在 `vite.config.ts` 中通过 `unplugin-auto-import` 配置：

- **Vue API**：`ref`、`computed`、`watch`、`onMounted`、`onUnmounted`、`onLoad`、`onShow`、`nextTick` 等 — 无需手动 import。
- **VueUse**：所有 `@vueuse/core` 函数。
- **Pinia**：`defineStore`、`storeToRefs`。
- **uni-app**：`uni`、uni 生命周期钩子。
- **wot-design-uni**：`useToast`、`useMessage`、`useNotify`。
- **自动扫描目录**：`src/composables/`、`src/stores/`、`src/utils/`、`src/api/`。
- **组件**：`src/components/` 自动注册（WotResolver + easycom）。

### UnoCSS

在 `uno.config.ts` 中使用 `presetUni` 配置。attributify 模式需 `uno-` 前缀（如 `<view uno-text-red />`）。启用 `transformerDirectives` + `transformerVariantGroup`。

### FilmCard 图片渲染

使用 CSS `background-image` 而非 uni-app `<image>`，强制走 webview 渲染路径，确保 APP-VUE 和 H5 行为一致（APP 端 `<image>` 走原生渲染，行为不同）。

### 播放历史进度

`HistoryItem.episodeProgressMap` 按集存储 `{ progress, duration }`。从详情页进入播放器时，通过 `historyEpIndex` 计算上次观看集数，显示"继续播放"按钮。播放器每 5 秒通过 `timeupdate` 保存进度，`onUnmounted` 时也会保存。

## 排查经验

### APP 端 "H5 正常 / APP 失败" 类网络问题

**最高频根因**：adapter 里残留 `http://` 明文端点。**先 grep 再下结论**。

- iOS 默认开启 ATS（App Transport Security），Android 9+ (API 28+) 默认 `usesCleartextTraffic="false"`，**明文 HTTP 会被系统静默拦截**
- 拦截错误被 `uni.request` 包装成模糊的 `errMsg: "request:fail"`，**没有具体原因**
- H5 走 `vite.config.ts` 的 `/__proxy/` 中间件（Node 服务端转发，**不受 ATS / cleartext 限制**），所以同样 URL 在 H5 正常
- `src/api/http.ts` 的 `proxyUrl()` 在 APP 端**原样返回 URL**（检测 `typeof window/document`，APP 端无这俩全局变量），不走代理

**诊断顺序**：

1. `grep -n "http://" src/adapters/**/*.ts` — 看端点是不是明文 HTTP
   - 修复：全部改 `https://`（已验证网易 4/4 HTTPS 端点正常返回 200）
   - 注意区分：Referer header 值是字符串（如 `REFERER = 'http://music.163.com/'`），**不要改**
2. CORS 只影响浏览器，APP 端 `uni.request` 不做 CORS 检查
3. 真要排查：`curl` 模拟 APP 端（无代理）调一次，看 status code + body

**示例 case**（2026-06-17）：`src/adapters/music/netease.ts` 3 个端点用 `http://`（line 6/7/78），导致 netease tab 在 APP 端全部不可用。改 `https://` 后即修复。
