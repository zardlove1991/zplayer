本文的目标是帮助你对 zplayer 项目的目录结构建立清晰的认知地图。我们将从宏观的文件夹划分出发，逐一说明每个模块在应用中扮演的角色、承担的职责，以及模块之间的协作关系。阅读完毕后，你将能够在脑海中快速定位"某个功能对应的代码在哪个目录下"，为后续深入阅读各个专题页面奠定基础。

Sources: [CLAUDE.md](CLAUDE.md#L1-L138), [package.json](package.json#L1-L71)

## 项目全景目录树

以下是 `src/` 目录的完整结构，这也是你日常开发中打交道最多的区域。项目采用 **uni-app (Vue 3 + Vite)** 框架，所有业务代码集中在此目录下：

```
src/
├── App.vue                  # 应用根组件（无模板，仅主题初始化逻辑）
├── main.ts                  # 应用入口：创建 Pinia + SSR App
├── adapters/                # 【适配器系统】接入不同 CMS 采集站
│   ├── types.ts             #   ICmsAdapter 接口与统一数据模型定义
│   ├── factory.ts           #   适配器工厂：按 site.type 分发创建实例
│   ├── t0-xml.ts            #   T0 XML 格式适配器
│   ├── t1-json.ts           #   T1 JSON 格式适配器（默认 19 站点均为此类）
│   ├── t3-alist.ts          #   T3 Alist 适配器
│   ├── t3-appys-v2.ts       #   T3 AppYsV2 适配器
│   ├── t4-catvod.ts         #   T4 Catvod 适配器
│   ├── t4-drpyjs0.ts        #   T4 DrpyJs0 适配器
│   └── t4-drpys.ts          #   T4 Drpys 适配器
├── api/
│   └── http.ts              # HTTP 网络封装（uni.request + H5 CORS 代理）
├── components/
│   ├── FilmCard.vue         # 影视卡片组件（海报 + 名称）
│   └── FilmGrid.vue         # 影视网格组件（CSS Grid 布局容器）
├── composables/
│   ├── useSource.ts         # 当前站点的适配器响应式计算
│   ├── useFilm.ts           # 适配器方法的类型化上层封装
│   └── useTheme.ts          # 主题色选择弹窗状态管理
├── layouts/
│   ├── tabbar.vue           # 底部 TabBar 布局（4 个 Tab 页共用）
│   └── default.vue          # 默认透传布局（子包页面使用）
├── pages/                   # 【主包页面】TabBar 直接切换的 4 个页面
│   ├── index/index.vue      #   首页：分类加载 + 分页列表
│   ├── favorites/index.vue  #   收藏页
│   ├── live/index.vue       #   直播页（占位中）
│   └── my/index.vue         #   我的：数据源管理 + 设置
├── pages-sub/               # 【子包页面】通过 navigateTo 跳转
│   ├── detail/index.vue     #   影视详情页
│   ├── player/index.vue     #   视频播放页
│   ├── search/index.vue     #   搜索页
│   └── source-edit/index.vue#   数据源编辑页
├── stores/                  # 【Pinia 状态管理】全部持久化到 uni Storage
│   ├── site.ts              #   站点/数据源管理（增删改查 + 默认源初始化）
│   ├── history.ts           #   播放历史（三元组去重 + 按集进度存储）
│   ├── favorite.ts          #   收藏列表
│   ├── player.ts            #   播放器设置（倍速、跳片头尾等）
│   └── setting.ts           #   应用设置（主题色选择）
├── uni_modules/
│   └── yingbing-video/      # 视频播放器组件（封装 HLS.js / FLV.js）
├── utils/
│   └── index.ts             # 工具函数（HTML 描述文本清洗等）
└── static/
    └── start.png            # App 启动图
```

项目根目录还包含以下**工程化配置文件**，它们控制构建管线、依赖管理和部署：

| 文件 | 职责 |
|------|------|
| `vite.config.ts` | Vite 构建配置：CORS 代理插件、路由/布局/组件自动注册、UnoCSS |
| `pages.config.ts` | 页面路由全局配置：导航栏样式、自定义 TabBar 定义 |
| `manifest.config.ts` | uni-app 应用清单：应用名、图标、启动图、平台权限 |
| `uno.config.ts` | UnoCSS 原子化样式配置 |
| `tsconfig.json` | TypeScript 编译选项 |
| `.nvmrc` | Node.js 版本锁定（≥20） |

Sources: [package.json](package.json#L1-L71), [vite.config.ts](vite.config.ts#L1-L106), [pages.config.ts](pages.config.ts#L1-L35)

## 模块职责总览

接下来按功能领域对模块进行分组说明，帮助你在概念层面理解"哪类代码应该放在哪里"。

### 适配器系统（`src/adapters/`）

这是整个应用的**核心抽象层**。zplayer 是一个无后端的影视聚合应用，它的所有数据来自外部 CMS 采集站 API。但不同采集站的数据格式差异巨大——有的返回 XML，有的返回 JSON，有的甚至需要执行 JavaScript 才能获取播放地址。**适配器系统的存在，就是将这种差异封装在统一的接口后面**，让上层页面代码无需关心底层 CMS 的具体协议。

`types.ts` 定义了 `ICmsAdapter` 接口，它声明了五个核心方法：`getCategories`（获取分类）、`getVideoList`（获取视频列表）、`getVideoDetail`（获取详情）、`getPlayUrl`（获取播放地址）和 `search`（搜索）。所有七种适配器（T0 XML、T1 JSON、T3 Alist、T3 AppYsV2、T4 Catvod、T4 DrpyJs0、T4 Drpys）都实现这一接口。`factory.ts` 中的 `createAdapter()` 函数根据站点类型（`site.type`）自动分发创建对应的适配器实例，调用方只需拿到 `ICmsAdapter` 即可，无需知道底层细节。

| 文件 | 适配类型 | 说明 |
|------|----------|------|
| `t0-xml.ts` | `t0` | 解析 XML 格式 CMS 响应 |
| `t1-json.ts` | `t1` | 解析 JSON 格式 CMS 响应（默认源主流格式） |
| `t3-alist.ts` | `t3-alist` | 对接 Alist 网盘列表 |
| `t3-appys-v2.ts` | `t3-appys-v2` | 对接 AppYs V2 协议 |
| `t4-catvod.ts` | `t4-catvod` | 对接 CatVod 壳协议 |
| `t4-drpyjs0.ts` | `t4-drpyjs0` | 对接 Drpy Js0 协议 |
| `t4-drpys.ts` | `t4-drpys` | 对接 Drpys 协议 |

Sources: [src/adapters/types.ts](src/adapters/types.ts#L1-L50), [src/adapters/factory.ts](src/adapters/factory.ts#L1-L31)

### HTTP 网络层（`src/api/http.ts`）

这是适配器与外部 CMS API 通信的基础设施。它封装了 uni-app 的 `uni.request`，提供统一的 `http<T>()` 函数。关键的跨平台处理是：在 H5 环境下，外部 URL 会自动添加 `/__proxy/` 前缀，由 Vite 开发服务器的中间件代理转发，从而绕过浏览器的 CORS 跨域限制；在 APP 端则直接发起请求，无需代理。

Sources: [src/api/http.ts](src/api/http.ts#L1-L55)

### 状态管理（`src/stores/`）

zplayer 使用 **Pinia** 作为状态管理库，并通过 `pinia-plugin-persistedstate` 将所有 Store 持久化到 `uni.getStorageSync`，即应用重启后状态不会丢失。五个 Store 各司其职：

| Store 文件 | 核心职责 | 关键状态 |
|-----------|----------|---------|
| `site.ts` | 管理所有 CMS 数据源站点。首次启动时 `initDefaults()` 填充 19 个默认 JSON 采集站，`currentSite` 计算属性驱动全局数据加载 | `sites[]`, `currentSiteId`, `currentSite` |
| `history.ts` | 播放历史记录管理。使用 `(id, siteId, playFlag)` 三元组去重，支持按集存储播放进度（`episodeProgressMap`），上限 500 条 | `history[]`, `episodeProgressMap` |
| `favorite.ts` | 收藏列表管理。以 `(id, siteId)` 为唯一标识进行收藏/取消切换 | `favorites[]` |
| `player.ts` | 播放器偏好设置：默认倍速、自动播放下一集、跳过片头/片尾秒数 | `defaultPlaybackRate`, `autoPlayNext`, `skipHeadSeconds`, `skipEndSeconds` |
| `setting.ts` | 应用全局设置，目前主要是主题色。预置 8 种主题色选项（琥珀金、天空蓝、薄荷绿等） | `themeColorValue` |

其中 `site.ts` 是全局数据流的起点——当用户切换当前站点时，`currentSite` 计算属性发生变化，触发适配器重建，进而驱动首页重新加载分类和视频列表。

Sources: [src/stores/site.ts](src/stores/site.ts#L1-L107), [src/stores/history.ts](src/stores/history.ts#L1-L80), [src/stores/favorite.ts](src/stores/favorite.ts#L1-L50), [src/stores/player.ts](src/stores/player.ts#L1-L18), [src/stores/setting.ts](src/stores/setting.ts#L1-L43)

### Composables 层（`src/composables/`）

Composables 是 Vue 3 的组合式函数，充当**页面与适配器/Store 之间的桥梁**。页面不应直接导入适配器或手动创建实例，而是通过 composable 获取响应式的适配器引用和业务方法：

- **`useSource()`**：核心 composable。读取 `siteStore.currentSite`，通过 `createAdapter()` 创建适配器实例，返回 `currentAdapter` 计算属性。当用户切换站点时，适配器自动重建。
- **`useFilm()`**：在 `useSource()` 之上进一步封装，暴露 `getCategories()`、`getVideoList()`、`getVideoDetail()`、`search()`、`getPlayUrl()` 五个类型安全的方法。内部自动处理适配器为 null 的边界情况。
- **`useTheme()`**：管理主题色选择弹窗的开关状态，并将当前主题色转换为 wot-design-uni 组件库的 `themeVars` 格式。

Sources: [src/composables/useSource.ts](src/composables/useSource.ts#L1-L36), [src/composables/useFilm.ts](src/composables/useFilm.ts#L1-L38), [src/composables/useTheme.ts](src/composables/useTheme.ts#L1-L36)

### 页面与路由（`src/pages/` + `src/pages-sub/`）

页面按 uni-app 的**主包/子包**策略组织。主包中的 4 个页面（首页、收藏、直播、我的）通过 TabBar 直接切换，属于用户最高频使用的界面。子包中的 4 个页面（详情、播放、搜索、数据源编辑）通过 `uni.navigateTo()` 跳转，采用按需加载以减小主包体积。

每个页面通过 `definePage()` 宏声明路由元信息（布局类型、导航栏样式等），这些宏由 `@uni-helper/vite-plugin-uni-pages` 在构建时自动处理。

| 页面路径 | 布局 | 导航方式 | 核心功能 |
|---------|------|---------|---------|
| `pages/index/index.vue` | tabbar | `switchTab` | 多 Tab 分类加载、z-paging 分页、骨架屏 |
| `pages/favorites/index.vue` | tabbar | `switchTab` | 收藏列表展示与取消收藏 |
| `pages/live/index.vue` | tabbar | `switchTab` | 直播占位页（功能待开发） |
| `pages/my/index.vue` | tabbar | `switchTab` | 数据源管理、播放历史、主题切换 |
| `pages-sub/detail/index.vue` | default | `navigateTo` | 播放线路切换、历史续播定位、收藏联动 |
| `pages-sub/player/index.vue` | default | `navigateTo` | 视频类型探测、HLS 静音策略、进度保存 |
| `pages-sub/search/index.vue` | default | `navigateTo` | 关键词搜索、z-paging 分页 |
| `pages-sub/source-edit/index.vue` | default | `navigateTo` | 数据源增/改/导入/导出 |

Sources: [src/pages/index/index.vue](src/pages/index/index.vue#L1-L30), [src/pages/my/index.vue](src/pages/my/index.vue#L1-L30), [src/pages/live/index.vue](src/pages/live/index.vue#L1-L20), [src/pages-sub/detail/index.vue](src/pages-sub/detail/index.vue#L1-L30), [src/pages-sub/player/index.vue](src/pages-sub/player/index.vue#L1-L30), [src/pages-sub/search/index.vue](src/pages-sub/search/index.vue#L1-L20), [src/pages-sub/source-edit/index.vue](src/pages-sub/source-edit/index.vue#L1-L20)

### 布局系统（`src/layouts/`）

zplayer 配备了两种布局，页面通过 `definePage({ layout })` 声明使用哪种布局：

- **`tabbar.vue`**：包裹 `<wd-config-provider>`（wot-design-uni 的主题注入）和 `<wd-tabbar>`（自定义底部导航栏）。四个主包页面共用此布局。在 APP 端，`onMounted` 时调用 `uni.hideTabBar()` 隐藏原生 TabBar 容器。
- **`default.vue`**：纯 `<slot />` 透传，不添加任何额外 UI，子包页面（详情、播放等）使用此布局。

Sources: [src/layouts/tabbar.vue](src/layouts/tabbar.vue#L1-L70), [src/layouts/default.vue](src/layouts/default.vue#L1-L13)

### 组件（`src/components/`）

目前只有两个全局共享组件：

- **`FilmCard.vue`**：影视卡片，展示海报图（通过 CSS `background-image` 渲染以确保跨平台一致性）和影片名称，点击后跳转详情页。
- **`FilmGrid.vue`**：网格容器，使用 CSS Grid 布局将多个 `FilmCard` 按指定列数排列。

Sources: [src/components/FilmCard.vue](src/components/FilmCard.vue#L1-L106), [src/components/FilmGrid.vue](src/components/FilmGrid.vue#L1-L22)

### 工具函数（`src/utils/`）

目前包含 `cleanDesc()` 函数，用于清洗 CMS 采集站返回的影视描述文本——去除 HTML 标签、解码 HTML 实体（包括多重编码）、替换特殊空格、合并多余空白。这类函数虽然简单，但在对接不同 CMS 源时非常实用。

Sources: [src/utils/index.ts](src/utils/index.ts#L1-L33)

### 应用入口与根组件

`main.ts` 是应用启动的起点。它创建 Pinia 实例并配置持久化插件（适配 `uni.getStorageSync` / `uni.setStorageSync`），然后创建 SSR 兼容的 Vue 应用实例。`App.vue` 是根组件，它**没有 `<template>` 部分**，仅在 `<script setup>` 中完成两件事：在 `onLaunch` 时调用 `siteStore.initDefaults()` 初始化默认数据源，以及通过 `watch` 监听主题色变化并同步 CSS 变量到 `document.documentElement`。

Sources: [src/main.ts](src/main.ts#L1-L20), [src/App.vue](src/App.vue#L1-L85)

## 模块协作关系

下面这张架构图展示了各模块之间的数据流向和调用关系，帮助你理解"一次用户操作是如何穿过多个模块完成的"：

```mermaid
graph TD
    subgraph "页面层 (Pages)"
        A[首页 / 搜索 / 详情 / 播放]
    end

    subgraph "Composables 层"
        B[useSource]
        C[useFilm]
        D[useTheme]
    end

    subgraph "状态管理层 (Pinia Stores)"
        E[site store<br/>站点管理]
        F[history store<br/>播放历史]
        G[favorite store<br/>收藏列表]
        H[player store<br/>播放器设置]
        I[setting store<br/>主题色]
    end

    subgraph "适配器系统 (Adapters)"
        J[factory.ts<br/>适配器工厂]
        K["7 种 CMS 适配器<br/>(ICmsAdapter)"]
    end

    subgraph "网络层"
        L["http.ts<br/>(uni.request 封装)"]
    end

    subgraph "外部数据"
        M[(CMS 采集站 API)]
    end

    A -->|"调用"| C
    A -->|"调用"| D
    A -->|"读/写"| F
    A -->|"读/写"| G
    A -->|"读/写"| H
    C -->|"依赖"| B
    B -->|"读取 currentSite"| E
    B -->|"createAdapter"| J
    J -->|"按 type 分发"| K
    K -->|"HTTP 请求"| L
    L -->|"uni.request"| M
    D -->|"读取/设置"| I
    I -->|"CSS 变量同步"| AppVue[App.vue 主题色 watcher]
```

**一条典型的数据流路径**是这样的：用户在首页看到影视列表 → 首页调用 `useFilm().getVideoList()` → `useFilm` 内部委托给 `useSource().currentAdapter` → `useSource` 读取 `siteStore.currentSite` 并调用 `createAdapter()` 创建适配器 → 适配器调用 `http()` 发起请求 → `http()` 在 H5 环境自动走 CORS 代理 → CMS API 返回数据 → 适配器解析为统一的 `CmsVideo` 模型 → 返回给页面渲染。

Sources: [src/composables/useFilm.ts](src/composables/useFilm.ts#L1-L38), [src/composables/useSource.ts](src/composables/useSource.ts#L1-L36), [src/adapters/factory.ts](src/adapters/factory.ts#L1-L31), [src/api/http.ts](src/api/http.ts#L1-L55), [src/stores/site.ts](src/stores/site.ts#L35-L50)

## 各模块文件规模参考

下表列出各核心目录的文件数量和代码行数参考，帮助你感知各模块的复杂度分布：

| 模块目录 | 文件数 | 核心关注点 | 复杂度 |
|---------|-------|-----------|--------|
| `src/adapters/` | 9 | ICmsAdapter 接口 + 工厂 + 7 种实现 | ⭐⭐⭐⭐ 高 |
| `src/pages/` + `src/pages-sub/` | 8 | 全部 UI 页面 | ⭐⭐⭐⭐ 高 |
| `src/stores/` | 5 | 5 个 Pinia Store | ⭐⭐⭐ 中 |
| `src/composables/` | 3 | 3 个组合式函数 | ⭐⭐ 低 |
| `src/api/` | 1 | HTTP 封装 | ⭐ 低 |
| `src/components/` | 2 | 影视卡片 + 网格容器 | ⭐ 低 |
| `src/utils/` | 1 | 文本清洗工具 | ⭐ 低 |
| `src/layouts/` | 2 | TabBar 布局 + 默认布局 | ⭐ 低 |

适配器和页面是代码量最大、逻辑最复杂的两个模块，也是后续深入学习时需要投入最多精力的部分。

## 推荐阅读路径

理解了目录结构和模块职责后，建议按照以下顺序继续深入：

1. **先理解架构全景**：阅读 [整体架构设计：无后端纯前端的 CMS 采集站聚合方案](4-zheng-ti-jia-gou-she-ji-wu-hou-duan-chun-qian-duan-de-cms-cai-ji-zhan-ju-he-fang-an)，建立从数据源配置到页面渲染的完整心智模型。

2. **再深入核心数据流**：阅读 [核心数据流：从数据源配置到适配器到页面渲染的完整链路](5-he-xin-shu-ju-liu-cong-shu-ju-yuan-pei-zhi-dao-gua-pei-qi-dao-ye-mian-xuan-ran-de-wan-zheng-lian-lu)，追踪一次完整的数据请求是如何穿越 Store → Adapter → HTTP 的。

3. **然后按兴趣选择专题**：适配器系统（6-9）、状态管理（11-13）、页面实现（18-21）等章节可以按需阅读，每章都相对独立。