本文档从宏观视角介绍 **zplayer** 项目的定位、核心能力与技术选型理由，帮助你建立对整个项目的第一印象。阅读完本页后，你将理解 zplayer 解决了什么问题、它的架构长什么样，以及为什么每一项技术选型都是有意为之的工程决策。

Sources: [README.md](README.md#L1-L3), [CLAUDE.md](CLAUDE.md#L19-L31)

## zplayer 是什么

**zplayer** 是一个基于 uni-app (Vue 3 + Vite + TypeScript) 的**移动端影视浏览与播放应用**。它的核心定位可以用一句话概括：**无后端的 CMS 采集站聚合浏览器**。应用本身不部署任何服务端逻辑，所有影视数据（分类、列表、详情、播放地址、搜索）都通过 HTTP 调用外部公开的 CMS 采集站 API 获取。用户可以自由添加、切换、管理多个数据源，在一个统一的界面内浏览和播放来自不同站点的影视内容。

项目的应用标识为 `__UNI__1F1A5A5`，版本号 `0.1.0`，采用 Apache 2.0 开源许可协议，目标平台覆盖 **H5（浏览器）** 和 **APP-VUE（Android/iOS 原生壳）** 两个平台。

Sources: [manifest.config.ts](manifest.config.ts#L1-L10), [LICENSE](LICENSE#L1-L11)

### 核心功能概览

| 功能领域 | 具体能力 | 技术关键词 |
|---------|---------|-----------|
| 数据源管理 | 内置 19 个默认 JSON 采集站，支持自定义增删、导入、启用/禁用 | Pinia Store + `uni.storage` 持久化 |
| CMS 协议适配 | 同时兼容 7 种 CMS 采集站 API 格式（T0 XML、T1 JSON、T3 Alist/AppYsV2、T4 Catvod/DrpyJs0/Drpys） | 适配器模式 + 工厂模式 |
| 影视浏览 | 按分类 Tab 加载、分页列表、骨架屏占位 | z-paging 分页组件 |
| 搜索 | 关键词搜索，跨数据源查询 | 适配器 `search()` 方法 |
| 视频播放 | HLS / FLV / 原生 HTML5 自动探测，播放倍速、自动续播 | yingbing-video + HLS.js + FLV.js |
| 播放历史 | 基于三元组去重，按集存储进度，续播定位 | Pinia + `episodeProgressMap` |
| 收藏管理 | 按影视 ID + 站点 ID 联合去重 | Pinia Store |
| 动态主题 | 8 种预设主题色，CSS 变量实时切换，同步 wot-design-uni 组件 | CSS Variables + `wd-config-provider` |
| 自定义 TabBar | 首页 / 收藏 / 直播 / 我的 四 Tab 底栏，主题色完全可控 | `wd-tabbar` + 自定义布局 |

Sources: [src/stores/site.ts](src/stores/site.ts#L1-L108), [src/adapters/factory.ts](src/adapters/factory.ts#L1-L31), [src/layouts/tabbar.vue](src/layouts/tabbar.vue#L1-L70)

## 架构一览：纯前端的 CMS 聚合方案

zplayer 的架构核心可以用一条数据流来表达：**站点配置 → 适配器工厂 → CMS 适配器 → HTTP 请求 → 外部 CMS API**。整个应用没有自己的后端服务，扮演的是一个「通用客户端」的角色——它知道如何用不同的协议与不同类型的 CMS 站点对话，然后把返回的异构数据统一成一致的内部数据模型，最终渲染到页面上。

下面的 Mermaid 图展示了系统的高层架构与数据流向。图中左侧是用户交互层（页面 + 布局），中间是业务逻辑层（Composables + Stores），右侧是数据获取层（适配器 + HTTP 封装），底部是外部 CMS 采集站。

```mermaid
graph LR
    subgraph 用户交互层
        P1[首页 / 搜索 / 收藏]
        P2[影视详情页]
        P3[播放器页面]
        P4[数据源编辑]
    end

    subgraph 布局系统
        L1[tabbar 布局]
        L2[default 布局]
    end

    subgraph 业务逻辑层
        C1["useSource()"]
        C2["useFilm()"]
        S1["site Store"]
        S2["history Store"]
        S3["favorite Store"]
        S4["setting Store"]
        S5["player Store"]
    end

    subgraph 数据获取层
        F["适配器工厂<br/>createAdapter()"]
        A1["T0 XML"]
        A2["T1 JSON"]
        A3["T3 Alist"]
        A4["T3 AppYsV2"]
        A5["T4 Catvod"]
        A6["T4 DrpyJs0"]
        A7["T4 Drpys"]
        H["http() 封装"]
    end

    subgraph 外部 CMS 采集站
        CMS["19+ 外部 CMS API"]
    end

    P1 & P2 & P3 & P4 --> L1 & L2
    P1 & P2 & P3 & P4 --> C1 & C2
    C1 & C2 --> F
    C1 & C2 --> S1 & S2 & S3
    F --> A1 & A2 & A3 & A4 & A5 & A6 & A7
    A1 & A2 & A3 & A4 & A5 & A6 & A7 --> H
    H -->|H5: /__proxy/ 代理| CMS
    H -->|APP: 直连| CMS
    S4 -->|主题色| L1
```

这个架构的关键设计决策是**适配器模式**：项目定义了一个统一的 `ICmsAdapter` 接口契约（包含 `getCategories`、`getVideoList`、`getVideoDetail`、`getPlayUrl`、`search` 五个方法），每种 CMS 类型都有对应的适配器实现。页面层完全不关心底层 API 的差异——它只和 `ICmsAdapter` 打交道。这意味着新增一种 CMS 类型，只需要编写一个新的适配器类并在工厂中注册即可，对已有页面代码零侵入。

Sources: [src/adapters/types.ts](src/adapters/types.ts#L37-L43), [src/adapters/factory.ts](src/adapters/factory.ts#L11-L31), [CLAUDE.md](CLAUDE.md#L23-L31)

## 技术栈全景与选型理由

下面这张表从工程视角解释了每一项技术选型的决策依据。这些不是随意堆砌的依赖——每一个选择都服务于 zplayer 的核心需求：**跨平台部署、无后端运行、多协议适配**。

| 技术领域 | 选用方案 | 版本要求 | 选型理由 |
|---------|---------|---------|---------|
| **跨平台框架** | uni-app (Vue 3) | `@dcloudio/uni-app` 3.0.0 | 一套代码编译为 H5 和原生 APP；Vue 3 Composition API 提供更优的代码组织与类型推导 |
| **构建工具** | Vite 5 | `vite` ^5.2.8 | 极速 HMR、原生 ESM 开发体验；丰富的插件生态适配 uni-app 工程化需求 |
| **编程语言** | TypeScript | `typescript` ~5.5.4 | 适配器接口契约的类型安全保证；Vue 3 + TS 深度集成（`vue-tsc` 类型检查） |
| **状态管理** | Pinia | `pinia` ^2.3.1 | Vue 3 官方推荐；Composition API 风格的 Store 定义；轻量且类型友好 |
| **持久化** | pinia-plugin-persistedstate | ^3.2.1 | 自动将 Store 状态序列化到 `uni.storage`，断电不丢失（站点配置、历史进度、收藏等） |
| **UI 组件库** | wot-design-uni | ^1.11.1 | 专为 uni-app 设计的 Vue 3 组件库；内置主题变量系统，支持 CSS 变量动态换肤 |
| **CSS 原子化** | UnoCSS | ^0.62.3 | 按需生成原子类，零冗余；`presetUni` 适配 uni-app 的 rpx 单位体系 |
| **网络请求** | uni.request（封装） | 内置 | uni-app 跨平台请求 API；H5 端配合 Vite 中间件代理绕过 CORS |
| **视频播放** | yingbing-video（uni_module） | 内置 | 通过 iframe 封装 HLS.js / FLV.js，提供统一的播放接口；支持类型自动探测 |
| **HLS 解析** | hls.js | ^1.6.16 | 业界标准的 HLS 流媒体播放库，用于 m3u8 格式视频的解析与播放 |
| **FLV 解析** | flv.js | ^1.6.2 | 用于 FLV 格式流媒体的解析与播放 |
| **XML 解析** | fast-xml-parser | ^5.8.0 | 用于 T0 XML 类型 CMS 采集站接口的 XML 数据解析 |
| **分页列表** | z-paging | ^2.8.8 | uni-app 生态成熟的上拉加载/下拉刷新分页组件 |
| **路由增强** | @uni-helper/vite-plugin-uni-pages | ^0.3.23 | 基于文件系统的路由自动生成；`definePage()` 宏声明路由元信息 |
| **布局系统** | @uni-helper/vite-plugin-uni-layouts | ^0.1.11 | 为 uni-app 引入布局插槽机制，实现 TabBar 布局与普通布局的分离 |
| **自动导入** | unplugin-auto-import | ^0.18.6 | Vue API、VueUse、Pinia 等无需手动 `import`，减少样板代码 |
| **包管理器** | pnpm | 9.9.0 | 硬链接 + 符号链接节省磁盘空间；严格的依赖隔离（`shamefully-hoist=true` 兼容 uni-app） |
| **Node.js** | ≥ 20 | `.nvmrc` | 现代 LTS 版本，支持最新的 V8 特性与 Node API |

Sources: [package.json](package.json#L1-L71), [.nvmrc](.nvmrc#L1), [.npmrc](.npmrc#L1), [vite.config.ts](vite.config.ts#L1-L106)

### 为什么选择 uni-app 而不是其他跨平台方案

这是技术选型中最核心的决策。zplayer 选择 uni-app 的理由可以归纳为三点：

**第一，uni-app 是国内 CMS 采集站生态的事实标准适配层。** 国内影视采集站 API 种类繁多（苹果 CMS、MacCMS、光年 CMS 等），它们往往以 XML 或 JSON 格式提供数据，协议格式各异。uni-app 的条件编译机制（`#ifdef H5` / `#ifdef APP-VUE`）让同一套代码可以优雅地处理 H5 端的 CORS 代理和 APP 端的直连请求差异，而无需维护两份代码。

**第二，uni-app 的原生能力桥接。** 通过 APP-VUE 平台，uni-app 可以直接调用 Android/iOS 原生 API（如 `uni.hideTabBar()` 隐藏原生 TabBar），同时渲染层基于 WebView，确保 CSS 和 DOM 操作行为与 H5 端一致。这对 zplayer 的自定义 TabBar 和 CSS 变量主题系统至关重要。

**第三，uni-app 的插件生态。** `z-paging`（分页）、`wot-design-uni`（UI 组件库）、`yingbing-video`（视频播放器）等关键依赖都是为 uni-app 定制的，它们内部已经处理了跨平台的兼容性问题，开发者不需要从零处理这些底层细节。

Sources: [src/api/http.ts](src/api/http.ts#L15-L22), [src/layouts/tabbar.vue](src/layouts/tabbar.vue#L36-L40), [CLAUDE.md](CLAUDE.md#L69-L88)

### 为什么选择 Vite 而不是 Webpack

uni-app 3.x 已全面拥抱 Vite 作为默认构建工具。对 zplayer 而言，Vite 的核心价值在于其**插件编排能力**——`vite.config.ts` 中串联了 10 个 Vite 插件，覆盖了从 CORS 代理、国际化内联、路由生成、布局注入、组件自动注册到原子 CSS 的完整工程链路。Vite 的插件系统比 Webpack 更简洁、更易组合，这让 zplayer 的构建配置保持在 106 行以内，可读性和可维护性远优于等价的 Webpack 配置。

此外，Vite 开发模式下的原生 ESM 热更新速度极快，对调试适配器数据转换逻辑（XML → 对象、JSON 字段映射）这种需要频繁修改验证的场景体验极佳。

Sources: [vite.config.ts](vite.config.ts#L1-L106)

## 项目目录结构一览

以下是项目源码目录的精简视图，标注了每个模块的核心职责。这能帮助你在阅读后续文档前建立空间感知——知道代码"住在哪里"。

```
src/
├── App.vue                 # 应用入口：初始化默认站点、同步主题色 CSS 变量
├── main.ts                 # 创建 Vue 应用实例、注册 Pinia（含持久化插件）
├── adapters/               # 🔑 适配器系统（核心模块）
│   ├── types.ts            #   ICmsAdapter 接口定义与统一数据模型
│   ├── factory.ts          #   适配器工厂：根据 site.type 分发创建实例
│   ├── t0-xml.ts           #   T0 XML 协议适配器
│   ├── t1-json.ts          #   T1 JSON 协议适配器
│   ├── t3-alist.ts         #   T3 Alist 协议适配器
│   ├── t3-appys-v2.ts      #   T3 AppYsV2 协议适配器
│   ├── t4-catvod.ts        #   T4 Catvod 协议适配器
│   ├── t4-drpyjs0.ts       #   T4 DrpyJs0 协议适配器
│   └── t4-drpys.ts         #   T4 Drpys 协议适配器
├── api/
│   └── http.ts             # uni.request 封装 + H5 CORS 代理 URL 转换
├── components/             # 公共组件
│   ├── FilmCard.vue        #   影视卡片（CSS background-image 渲染）
│   └── FilmGrid.vue        #   影视网格布局容器
├── composables/            # 组合式函数（适配器的响应式封装层）
│   ├── useSource.ts        #   当前适配器计算 + 适配器获取方法
│   ├── useFilm.ts          #   基于 useSource 的上层业务方法封装
│   └── useTheme.ts         #   主题色弹窗状态 + wot-design-uni 主题变量桥接
├── layouts/                # 布局组件
│   ├── tabbar.vue          #   自定义 TabBar 布局（首页/收藏/直播/我的）
│   └── default.vue         #   默认透传布局（纯 <slot />）
├── pages/                  # 主包页面（TabBar 页面）
│   ├── index/              #   首页：分类 Tab + z-paging 分页列表
│   ├── favorites/          #   收藏页
│   ├── live/               #   直播页
│   └── my/                 #   个人中心
├── pages-sub/              # 子包页面（按需加载）
│   ├── detail/             #   影视详情页
│   ├── player/             #   播放器页面
│   ├── search/             #   搜索页面
│   └── source-edit/        #   数据源编辑页面
├── stores/                 # Pinia 状态仓库（全部持久化）
│   ├── site.ts             #   站点管理（增删改查 + 默认源初始化）
│   ├── history.ts          #   播放历史（三元组去重 + 按集进度）
│   ├── favorite.ts         #   收藏管理
│   ├── player.ts           #   播放器设置（倍速/跳过片头片尾等）
│   └── setting.ts          #   应用设置（主题色）
├── uni_modules/
│   └── yingbing-video/     # 视频播放器组件（HLS.js/FLV.js 封装）
├── utils/
│   └── index.ts            # 工具函数
├── uni.scss                # 全局 SCSS 变量
└── static/
    └── start.png           # 启动页图片
```

Sources: [src/main.ts](src/main.ts#L1-L20), [src/App.vue](src/App.vue#L1-L85), [src/adapters/](src/adapters/types.ts#L1-L50)

## 一条完整的数据请求链路

为了让你对 zplayer 的运行机制有更直观的理解，让我们追踪一条完整的数据请求——假设用户在首页点击了一个分类 Tab，触发了影视列表加载：

1. **页面**通过 `useFilm()` composable 调用 `getVideoList(tid, page)` 方法
2. **`useFilm()`** 内部通过 `useSource()` 获取当前选中站点对应的适配器实例
3. **`useSource()`** 从 `site Store` 读取 `currentSite`，传入 `createAdapter(site)` 工厂函数
4. **工厂函数**根据 `site.type`（如 `'t1'`）创建对应的 `T1JsonAdapter` 实例
5. **适配器**调用 `http()` 发起请求，URL 指向采集站 API
6. **`http()`** 在 H5 环境下自动将 URL 转换为 `/__proxy/` 前缀，由 Vite 开发服务器中间件代理转发
7. **CMS 采集站**返回原始数据（如 JSON 格式的影视列表）
8. **适配器**将原始数据转换为统一的 `CmsVideoList` 数据模型返回给页面
9. **页面**使用 `FilmCard` + `FilmGrid` 组件渲染列表

这九个步骤构成了 zplayer 最核心的数据流骨架，理解了它就理解了这个项目的运行哲学。

Sources: [src/composables/useSource.ts](src/composables/useSource.ts), [src/composables/useFilm.ts](src/composables/useFilm.ts), [src/api/http.ts](src/api/http.ts#L15-L22), [src/adapters/factory.ts](src/adapters/factory.ts#L11-L31)

## 推荐阅读路径

本页为你建立了 zplayer 的全局认知地图。接下来，建议按照以下顺序深入各个模块：

1. **搭建环境，跑起来** — [开发环境搭建与项目运行](2-kai-fa-huan-jing-da-jian-yu-xiang-mu-yun-xing)：让你在本地把项目跑起来，获得第一手的运行体验
2. **看清目录职责** — [目录结构与模块职责总览](3-mu-lu-jie-gou-yu-mo-kuai-zhi-ze-zong-lan)：逐模块了解每个目录的设计意图和代码分工
3. **理解架构设计** — [整体架构设计：无后端纯前端的 CMS 采集站聚合方案](4-zheng-ti-jia-gou-she-ji-wu-hou-duan-chun-qian-duan-de-cms-cai-ji-zhan-ju-he-fang-an)：深入理解适配器模式、工厂模式在项目中的运用
4. **追踪数据流** — [核心数据流：从数据源配置到适配器到页面渲染的完整链路](5-he-xin-shu-ju-liu-cong-shu-ju-yuan-pei-zhi-dao-gua-pei-qi-dao-ye-mian-xuan-ran-de-wan-zheng-lian-lu)：逐层追踪一条完整请求的代码执行路径