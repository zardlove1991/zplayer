zplayer 是一个**零后端服务**的移动端影视聚合应用——它没有自有数据库，没有 API 网关，没有用户认证服务器。所有影视元数据、分类列表、播放地址均通过 HTTP 直接请求互联网上公开的 CMS 采集站接口获取。应用的核心架构挑战在于：如何用一套统一的前端代码同时对接 **7 种不同协议规范**的采集站 API，并在 H5 和原生 App 两个平台上保持一致的用户体验。本文将从架构设计哲学出发，逐层拆解这套无后端纯前端方案的分层策略、适配器模式、跨平台网络层以及本地持久化体系。

Sources: [CLAUDE.md](CLAUDE.md#L19-L31), [package.json](package.json#L1-L71)

## 架构设计哲学：为什么选择无后端

传统的影视聚合平台通常需要一个中间层（后端服务）来聚合多个数据源、统一数据格式、处理鉴权和缓存。zplayer 的核心设计洞察是：**采集站 API 本身已经是标准化的公共服务**——它们提供分类查询、影片列表、详情页、搜索、播放解析等完整的 REST 接口，且协议模式有限（XML、JSON、Alist、Drpy 等），完全可以在客户端侧完成协议适配。

这种「**适配器前置到客户端**」的架构带来了三个关键优势：

| 维度 | 有后端方案 | zplayer 无后端方案 |
|------|-----------|-------------------|
| **部署成本** | 需要服务器、数据库、域名、SSL、运维 | 仅需静态托管（或直接安装 App） |
| **数据新鲜度** | 后端缓存可能导致数据延迟 | 客户端直连采集站，数据实时获取 |
| **隐私与安全** | 用户数据经过第三方服务器 | 用户数据仅存储在本地设备 |
| **扩展性** | 新增数据源需修改后端代码 | 用户可自行添加数据源配置 |
| **离线能力** | 依赖服务端在线 | 已持久化的数据可离线访问（历史、收藏等） |

代价也很明确：**所有网络请求都依赖采集站的可用性**。zplayer 通过 `enabled` 标记和快速切换机制来应对单源不可用的场景——用户可以随时启用/禁用/切换数据源，系统内置了 19 个默认采集站作为初始种子。

Sources: [site.ts](src/stores/site.ts#L13-L33), [CLAUDE.md](CLAUDE.md#L19-L31)

## 四层架构与数据流全景

zplayer 的代码架构可以清晰地分为四个职责层次，每一层都有明确的上下游边界。下面的 Mermaid 图展示了从用户交互到网络请求的完整数据流路径。

```mermaid
graph TD
    subgraph "展示层 (Pages & Components)"
        P["pages/index<br/>首页"]
        D["pages-sub/detail<br/>详情页"]
        PL["pages-sub/player<br/>播放器"]
        S["pages-sub/search<br/>搜索"]
    end

    subgraph "组合逻辑层 (Composables)"
        US["useSource()<br/>适配器响应式封装"]
        UF["useFilm()<br/>业务方法封装"]
    end

    subgraph "适配器层 (Adapters)"
        IC["ICmsAdapter<br/>统一接口契约"]
        F["createAdapter()<br/>工厂分发"]
        T0["T0XmlAdapter"]
        T1["T1JsonAdapter"]
        T3A["T3AlistAdapter"]
        T3B["T3AppYsV2Adapter"]
        T4A["T4CatvodAdapter"]
        T4B["T4DrpyJs0Adapter"]
        T4C["T4DrpysAdapter"]
    end

    subgraph "网络层 (HTTP)"
        H["http()<br/>uni.request 封装"]
        PX["proxyUrl()<br/>CORS 代理"]
    end

    subgraph "状态管理层 (Pinia Stores)"
        SS["site Store<br/>数据源配置"]
        HS["history Store<br/>播放历史"]
        FS["favorite Store<br/>收藏"]
        PS["player Store<br/>播放器设置"]
        ST["setting Store<br/>主题设置"]
    end

    P --> UF
    D --> UF
    PL --> UF
    S --> UF
    UF --> US
    US --> F
    US --> SS
    F --> T0 & T1 & T3A & T3B & T4A & T4B & T4C
    T0 & T1 & T3A & T3B & T4A & T4B & T4C --> H
    H --> PX
    PL --> HS
    D --> FS

    classDef page fill:#e8f5e9,stroke:#4caf50,color:#1a1a2e
    classDef comp fill:#fff3e0,stroke:#ff9800,color:#1a1a2e
    classDef adapter fill:#e3f2fd,stroke:#2196f3,color:#1a1a2e
    classDef network fill:#fce4ec,stroke:#e91e63,color:#1a1a2e
    classDef store fill:#f3e5f5,stroke:#9c27b0,color:#1a1a2e

    class P,D,PL,S page
    class US,UF comp
    class IC,F,T0,T1,T3A,T3B,T4A,T4B,T4C adapter
    class H,PX network
    class SS,HS,FS,PS,ST store
```

### 各层职责边界

**展示层**（Pages & Components）只关心 UI 渲染和用户交互。页面文件通过 Vue Composition API 的 `setup` 调用 Composables 获取数据，不直接接触适配器实例或 HTTP 方法。FilmCard 和 FilmGrid 是纯展示组件，接收数据作为 props，不持有任何业务状态。

**组合逻辑层**（Composables）是适配器到页面的桥梁。`useSource()` 从 site Store 读取当前选中的站点配置，通过工厂函数 `createAdapter()` 创建对应的适配器实例，并以 Vue `computed` 的形式暴露 `currentAdapter`——当用户切换站点时，computed 自动重算，所有依赖此适配器的页面数据自动刷新。`useFilm()` 进一步封装了 `currentAdapter` 的五个核心方法，加上空值守卫（`if (!currentAdapter.value) return null`），让页面代码更简洁。

**适配器层**（Adapters）是整个架构的核心枢纽。它通过 `ICmsAdapter` 接口定义了五个标准化方法：`getCategories`、`getVideoList`、`getVideoDetail`、`getPlayUrl`、`search`。7 种适配器实现各自处理不同协议的请求构造和响应解析，但对外输出完全一致的 TypeScript 类型（`CmsCategory`、`CmsVideoList`、`CmsVideoDetail`、`CmsPlayUrl`）。这使得上层代码完全不需要知道底层是 XML 接口还是 JSON 接口。

**网络层**（HTTP）封装了 `uni.request`，并内建了 H5 环境的 CORS 代理策略——所有外部 URL 在 H5 端会自动添加 `/__proxy/` 前缀，由 Vite dev server 的中间件转发请求。App 端则直接发起原始请求，无跨域限制。

Sources: [useFilm.ts](src/composables/useFilm.ts#L1-L38), [useSource.ts](src/composables/useSource.ts#L1-L36), [types.ts](src/adapters/types.ts#L37-L43), [factory.ts](src/adapters/factory.ts#L11-L31), [http.ts](src/api/http.ts#L15-L54)

## 核心数据流：从站点配置到页面渲染

zplayer 最关键的一条数据链路可以浓缩为：

```
Site (Pinia) → createAdapter(site) → ICmsAdapter → http() → CMS API
```

具体来说，当用户打开首页时，系统执行以下步骤：

1. **site Store 初始化**：`App.vue` 的 `onLaunch` 调用 `siteStore.initDefaults()`，检测如果 `sites` 数组为空则填充 19 个内置采集站配置（`DEFAULT_SITES`），并将第一个站点设为当前站点。
2. **适配器实例化**：首页调用 `useFilm()`，其内部调用 `useSource()`，`useSource()` 的 `currentAdapter` computed 读取 `siteStore.currentSite`，通过 `createAdapter(site)` 根据 `site.type` 字段分发创建对应适配器。
3. **数据请求与标准化**：适配器调用 `http()` 发起网络请求，获取原始数据后解析为统一类型（如 `CmsVideoList`）。
4. **页面渲染**：首页拿到 `CmsVideoList.list`（类型为 `CmsVideo[]`），传递给 FilmGrid → FilmCard 组件进行渲染。

这条链路的关键设计在于 **`currentAdapter` 是一个 computed 属性**——当用户在「我的」页面切换数据源时，`siteStore.currentSiteId` 变化触发 `currentSite` 重算，进而触发 `currentAdapter` 重算（创建新适配器实例），所有依赖 `currentAdapter` 的响应式数据自动失效并重新请求。这种「**站点切换 = 适配器替换 = 数据刷新**」的机制，让多源聚合变得极为自然。

Sources: [App.vue](src/App.vue#L5-L10), [site.ts](src/stores/site.ts#L86-L91), [useSource.ts](src/composables/useSource.ts#L9-L16), [factory.ts](src/adapters/factory.ts#L11-L31)

## 适配器体系：七种协议的统一抽象

zplayer 当前支持 7 种 CMS 采集站协议，按照数据格式和接口风格可以分为四个大类：

| 类型标识 | 适配器类 | 协议格式 | 典型场景 |
|---------|---------|---------|---------|
| `t0` | `T0XmlAdapter` | XML（苹果 CMS v1） | 早期 XML 格式采集站 |
| `t1` | `T1JsonAdapter` | JSON（苹果 CMS v2） | 主流 JSON 格式采集站 |
| `t3-alist` | `T3AlistAdapter` | Alist 网盘目录 | 私人网盘影视资源 |
| `t3-appys-v2` | `T3AppYsV2Adapter` | AppYs V2 协议 | 特定 App 源 |
| `t4-catvod` | `T4CatvodAdapter` | CatVod 协议 | 电视猫/影视仓格式 |
| `t4-drpyjs0` | `T4DrpyJs0Adapter` | Drpy JS0 协议 | Drpy 系采集站 |
| `t4-drpys` | `T4DrpysAdapter` | Drpy S 协议 | Drpy S 系采集站 |

工厂函数 `createAdapter()` 的实现极其简洁——一个 `switch` 语句根据 `site.type` 匹配对应的适配器构造函数，传入 `site.url` 和可选的 `site.ext` 扩展配置。这种设计使得新增一种协议只需要三步：创建新的适配器类实现 `ICmsAdapter`、在 `Site` 接口的 type 联合类型中添加新标识、在工厂函数中添加一个 case 分支。

Sources: [factory.ts](src/adapters/factory.ts#L1-L31), [site.ts](src/stores/site.ts#L4-L11)

### ICmsAdapter：五个方法的统一契约

`ICmsAdapter` 接口定义了五个异步方法，覆盖了影视浏览的完整生命周期：

```typescript
interface ICmsAdapter {
  getCategories(): Promise<CmsCategory[]>           // 获取分类列表
  getVideoList(tid, page, filters?): Promise<CmsVideoList>  // 分页获取影片列表
  getVideoDetail(id): Promise<CmsVideoDetail>       // 获取影片详情
  getPlayUrl(playFlag, playUrl): Promise<CmsPlayUrl[]>      // 解析播放地址
  search(keyword, page): Promise<CmsVideoList>      // 搜索影片
}
```

这个契约的精妙之处在于：**输入参数和返回类型都是纯值类型**（string、number、Record），不包含任何适配器内部状态。这意味着适配器是无状态的（或者说轻状态的），每次调用都是独立的请求-响应周期。不同适配器之间的差异被完全封装在实现内部——`T0XmlAdapter` 使用 `fast-xml-parser` 将 XML 转换为 JSON 再映射到统一模型，而 `T1JsonAdapter` 直接操作 JSON 响应，但两者的输出类型完全一致。

Sources: [types.ts](src/adapters/types.ts#L1-L49), [t0-xml.ts](src/adapters/t0-xml.ts#L1-L16), [t1-json.ts](src/adapters/t1-json.ts#L1-L14)

## 网络层设计：跨平台 CORS 策略

HTTP 网络层是整个架构中最具平台差异性的部分。zplayer 需要同时运行在两个平台：**H5（浏览器）** 和 **App-VUE（WebView 容器）**。这两个平台对跨域请求的处理方式截然不同。

```mermaid
graph LR
    subgraph "H5 平台"
        A1["http({ url })"] -->|"proxyUrl() 编码"| A2["/__proxy/<encoded-url>"]
        A2 -->|"Vite 中间件"| A3["fetch(targetUrl)"]
        A3 --> A4["CMS API"]
    end

    subgraph "App 平台"
        B1["http({ url })"] -->|"proxyUrl() 透传"| B2["uni.request(url)"]
        B2 --> B3["CMS API"]
    end

    classDef h5 fill:#e3f2fd,stroke:#2196f3,color:#1a1a2e
    classDef app fill:#e8f5e9,stroke:#4caf50,color:#1a1a2e

    class A1,A2,A3,A4 h5
    class B1,B2,B3 app
```

`http.ts` 通过一个简单的平台检测变量 `isH5`（`typeof window !== 'undefined' && typeof document !== 'undefined'`）来决定请求路径。在 H5 环境中，所有以 `http` 开头的外部 URL 会被编码并加上 `/__proxy/` 前缀；在 App 环境中，URL 原样传递。Vite dev server 中注册的 `corsProxyPlugin()` 中间件拦截所有 `/__proxy` 请求，解码出目标 URL，使用 Node.js 的 `fetch` 转发请求，并在响应头中注入 `Access-Control-Allow-Origin: *` 等 CORS 头。

这种「**开发时代理 + 运行时直连**」的策略意味着：
- 开发调试时，H5 模式通过 Vite 代理绕过浏览器同源策略
- 生产构建的 App 版本直接请求，不存在跨域问题
- 生产构建的 H5 版本需要配合 Nginx 反向代理或其他方案（当前架构面向的主要场景是 App 端）

Sources: [http.ts](src/api/http.ts#L15-L54), [vite.config.ts](vite.config.ts#L12-L49)

## 状态管理：全部持久化的本地存储

zplayer 的 5 个 Pinia Store 全部启用了 `persist: true`，通过 `pinia-plugin-persistedstate` 持久化到 `uni.getStorageSync`/`uni.setStorageSync`——即 App 端的本地文件存储和 H5 端的 localStorage。这套持久化适配在 `main.ts` 中统一配置：

```typescript
pinia.use(createPersistedState({
  storage: {
    getItem: (key) => uni.getStorageSync(key) || null,
    setItem: (key, value) => uni.setStorageSync(key, value),
    removeItem: (key) => uni.removeStorageSync(key),
  },
}))
```

这种「**全持久化**」策略的意义在于：在无后端架构下，**本地存储就是唯一的数据持久层**。Store 之间形成了明确的读写边界：

| Store | 写入时机 | 读取时机 | 数据生命周期 |
|-------|---------|---------|------------|
| `site` | `initDefaults()`（首次启动）/ 用户手动增删改 | `useSource()` 创建适配器时 | 永久，除非用户清除 |
| `history` | 播放器 `timeupdate`（每 5 秒）/ `onUnmounted` | 详情页显示"继续播放"按钮 | 永久，上限 500 条 |
| `favorite` | 用户点击收藏按钮 | 收藏页面展示 | 永久 |
| `player` | 用户在设置页修改 | 播放器页面初始化 | 永久 |
| `setting` | 用户选择主题色 | `App.vue` watch 触发 CSS 变量同步 | 永久 |

Sources: [main.ts](src/main.ts#L7-L14), [site.ts](src/stores/site.ts#L105-L107), [setting.ts](src/stores/setting.ts#L40-L43)

## 架构层级总结

将 zplayer 的整体架构浓缩为一个分层视图：

```mermaid
graph TB
    subgraph "用户界面层"
        Pages["Pages<br/>(首页/详情/播放/搜索/收藏/我的)"]
        Components["Components<br/>(FilmCard / FilmGrid)"]
        Layouts["Layouts<br/>(tabbar / default)"]
    end

    subgraph "业务编排层"
        Comp1["useFilm()"]
        Comp2["useSource()"]
        Comp3["useTheme()"]
    end

    subgraph "数据访问层"
        Store1["site Store"]
        Store2["history Store"]
        Store3["favorite Store"]
        Store4["player Store"]
        Store5["setting Store"]
    end

    subgraph "协议适配层"
        Factory["createAdapter()"]
        Adapters["7 种 ICmsAdapter 实现"]
    end

    subgraph "基础设施层"
        HTTP["http() + CORS Proxy"]
        Persist["Pinia Persist<br/>↔ uni.Storage"]
        Theme["CSS Variables<br/>Theme System"]
    end

    Pages --> Comp1 & Comp3
    Components --> Pages
    Layouts --> Pages
    Comp1 --> Comp2
    Comp2 --> Store1 & Factory
    Factory --> Adapters
    Adapters --> HTTP
    Store1 & Store2 & Store3 & Store4 & Store5 --> Persist
    Comp3 --> Store5
    Store5 --> Theme

    classDef ui fill:#e8f5e9,stroke:#4caf50,color:#1a1a2e
    classDef biz fill:#fff3e0,stroke:#ff9800,color:#1a1a2e
    classDef data fill:#e3f2fd,stroke:#2196f3,color:#1a1a2e
    classDef proto fill:#fce4ec,stroke:#e91e63,color:#1a1a2e
    classDef infra fill:#f3e5f5,stroke:#9c27b0,color:#1a1a2e

    class Pages,Components,Layouts ui
    class Comp1,Comp2,Comp3 biz
    class Store1,Store2,Store3,Store4,Store5 data
    class Factory,Adapters proto
    class HTTP,Persist,Theme infra
```

这种分层架构的核心价值在于**每一层都可以独立演进**：新增采集站协议只需要扩展适配器层；新增页面只需要调用 Composables 层；更换 UI 组件库只需要修改展示层。适配器接口（`ICmsAdapter`）是整个架构的"接缝线"——它将"如何获取数据"和"如何展示数据"彻底解耦。

## 延伸阅读

要深入理解各层的实现细节，建议按以下顺序继续阅读：

- **数据流完整链路**：[核心数据流：从数据源配置到适配器到页面渲染的完整链路](5-he-xin-shu-ju-liu-cong-shu-ju-yuan-pei-zhi-dao-gua-pei-qi-dao-ye-mian-xuan-ran-de-wan-zheng-lian-lu)——本文的"一句话数据流"在完整链路文档中有更详细的代码级追踪
- **适配器体系深入**：[ICmsAdapter 接口契约与统一数据模型](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing) → [适配器工厂：基于站点类型的分发创建机制](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi) → [七种 CMS 适配器实现详解](8-qi-chong-cms-gua-pei-qi-shi-xian-xiang-jie-t0-xml-t1-json-t3-alist-and-appysv2-t4-catvod-and-drpyjs0-and-drpys)
- **网络层**：[uni.request 封装与 H5 端 CORS 代理中间件](10-uni-request-feng-zhuang-yu-h5-duan-cors-dai-li-zhong-jian-jian)
- **状态管理**：[站点管理 Store](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua) → [播放历史 Store](12-bo-fang-li-shi-store-ji-yu-san-yuan-zu-qu-zhong-de-jin-du-chi-jiu-hua-yu-hui-fu-ji-zhi)