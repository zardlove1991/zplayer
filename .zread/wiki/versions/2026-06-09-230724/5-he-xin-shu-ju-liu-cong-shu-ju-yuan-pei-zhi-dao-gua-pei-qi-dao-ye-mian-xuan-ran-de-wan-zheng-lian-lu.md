本文档追踪 zplayer 中一条数据从**采集站 API 响应**到**用户屏幕上的影片卡片**所经过的全部环节。理解这条链路，是阅读适配器系统、状态管理层和页面实现等后续章节的认知基石。我们将按照数据流向的时间顺序，依次拆解六个阶段：**启动初始化 → 数据源配置 → 适配器创建 → HTTP 网络请求 → 数据归一化转换 → 页面渲染消费**。

Sources: [App.vue](src/App.vue#L1-L10), [site.ts](src/stores/site.ts#L1-L33)

## 全链路架构总览

在深入每个阶段之前，先用一张全景图建立整体认知。下图展示了从应用启动到影片内容呈现在屏幕上的完整数据流：

```mermaid
flowchart TD
    subgraph Init["① 启动初始化"]
        A[App.vue onLaunch] --> B["siteStore.initDefaults()"]
        B --> C["写入 DEFAULT_SITES 到持久化 Storage"]
    end

    subgraph Config["② 数据源配置"]
        D["「我的」页面 — 展示站点列表"] --> E["source-edit 页面 — 增删改查"]
        F["JSON 文件导入"] --> E
        E --> G["siteStore.addSite / updateSite / removeSite"]
        G --> C
        D --> H["点击站点 → setCurrentSite"]
        H --> I["currentSite computed 更新"]
    end

    subgraph Adapter["③ 适配器创建"]
        I --> J["createAdapter(site) — 工厂函数"]
        J --> K{"site.type 分发"}
        K -->|t0| L["T0XmlAdapter"]
        K -->|t1| M["T1JsonAdapter"]
        K -->|t3-alist| N["T3AlistAdapter"]
        K -->|t3-appys-v2| O["T3AppYsV2Adapter"]
        K -->|t4-catvod| P["T4CatvodAdapter"]
        K -->|t4-drpyjs0| Q["T4DrpyJs0Adapter"]
        K -->|t4-drpys| R["T4DrpysAdapter"]
    end

    subgraph HTTP["④ HTTP 网络层"]
        L & M & N & O & P & Q & R --> S["http() — uni.request 封装"]
        S --> T{"H5 平台?"}
        T -->|是| U["URL 改写为 /__proxy/ 前缀\n绕过 CORS"]
        T -->|否| V["直连原始 URL"]
        U & V --> W["CMS 采集站 API 响应"]
    end

    subgraph Normalize["⑤ 数据归一化"]
        W --> X["各适配器 parseVideoList / parsePlayInfo 等"]
        X --> Y["输出统一模型：CmsVideo / CmsVideoDetail / CmsVideoList"]
    end

    subgraph Render["⑥ 页面渲染"]
        Y --> Z["首页 — z-paging 分页 + FilmCard 网格"]
        Y --> AA["详情页 — 线路/集数列表 + 历史续播"]
        Y --> BB["搜索页 — 关键词查询 + FilmCard 网格"]
        AA --> CC["播放器页 — getPlayUrl 解析 → yb-video 播放"]
    end
```

这条链路的核心设计原则是**单向数据流**：站点配置决定适配器实例，适配器实例决定数据形态，数据形态驱动页面渲染。没有任何环节会反向修改上游状态。

Sources: [factory.ts](src/adapters/factory.ts#L1-L31), [types.ts](src/adapters/types.ts#L1-L50)

## 阶段一：启动初始化 — 默认数据源的注入

zplayer 采用"开箱即用"策略。当用户首次启动应用时，`App.vue` 的 `onLaunch` 生命周期钩子调用 `siteStore.initDefaults()`。该函数检测 `sites` 数组是否为空（Pinia 持久化存储中尚无数据），若为空则将 `DEFAULT_SITES` 常量中的 19 个预设采集站写入 Store，并设置第一个站点（非凡资源）为当前活跃站点。由于 `siteStore` 配置了 `persist: true`，这些数据会自动序列化到 `uni.setStorageSync`，后续启动不再重复注入。

默认站点均为 `t1` 类型（苹果 CMS JSON 接口），覆盖了非凡、快车、无尽等常见资源站，确保新用户首次进入首页即可看到影片列表。

Sources: [App.vue](src/App.vue#L5-L10), [site.ts](src/stores/site.ts#L13-L33), [site.ts](src/stores/site.ts#L86-L91)

## 阶段二：数据源配置 — Site 模型与用户管理

**Site 接口**是整条数据流的起点契约，定义在 `stores/site.ts` 中：

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | UUID 格式的唯一标识 |
| `name` | `string` | 用户可读的站点名称 |
| `url` | `string` | CMS API 根地址 |
| `type` | `'t0' \| 't1' \| 't3-alist' \| ...` | 决定使用哪个适配器 |
| `enabled` | `boolean` | 软开关，禁用后不出现在可选列表中 |
| `ext` | `Record<string, any>` | 扩展配置，如 `playUrl`（播放解析地址）、`categories`（过滤的分类名） |

用户通过两条路径管理数据源：

1. **手动添加/编辑**：`「我的」页面` → 点击某个站点或点击「添加」→ 进入 `source-edit` 页面，填写名称、API 地址，并从下拉选择器中选取适配器类型（共 7 种）。保存时调用 `siteStore.addSite()` 或 `siteStore.updateSite()`。
2. **JSON 文件导入**：`source-edit` 页面提供「从 JSON 文件导入」功能，支持桌面端（`zplayer`）导出格式和通用数组格式。导入逻辑通过 `normalizeImport()` 做字段映射（`api → url`、数字 `type → 字符串 type`），最终调用 `siteStore.importSites()` 批量写入并自动去重。

切换当前活跃站点是触发全链路刷新的关键操作。`「我的」页面` 中点击任一站点行即调用 `siteStore.setCurrentSite(id)`，这会更新 `currentSiteId` ref，进而使下游的 `currentSite` computed 属性和 `currentAdapter` computed 属性同步变更。

Sources: [site.ts](src/stores/site.ts#L4-L11), [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L24-L59), [my/index.vue](src/pages/my/index.vue#L129-L137)

## 阶段三：适配器创建 — 工厂函数的分发机制

`createAdapter(site)` 是连接配置层与执行层的桥梁，位于 `adapters/factory.ts`。它接收一个 `Site` 对象，根据 `site.type` 字段在 `switch` 语句中分发到七个具体的适配器类构造函数：

```mermaid
flowchart LR
    Site["Site 对象\n{ type, url, ext }"] --> Factory["createAdapter(site)"]
    Factory --> Switch{"switch(site.type)"}
    Switch -->|"'t0'"| T0["T0XmlAdapter(url)"]
    Switch -->|"'t1'"| T1["T1JsonAdapter(url, { playUrl, categories })"]
    Switch -->|"'t3-alist'"| T3A["T3AlistAdapter(url, { ext })"]
    Switch -->|"'t3-appys-v2'"| T3B["T3AppYsV2Adapter(url, { ext })"]
    Switch -->|"'t4-catvod'"| T4C["T4CatvodAdapter(url)"]
    Switch -->|"'t4-drpyjs0'"| T4D["T4DrpyJs0Adapter(url)"]
    Switch -->|"'t4-drpys'"| T4E["T4DrpysAdapter(url, { ext })"]
```

值得注意的是，工厂函数在构造适配器时会从 `site.ext` 中提取适配器特有的配置。例如 `T1JsonAdapter` 需要 `playUrl`（播放解析前缀）和 `categories`（排除分类列表），而 `T4` 系列适配器需要完整的 `ext` JSON 字符串。这种设计使得 `Site` 模型保持简洁的同时，各适配器仍能获取自己所需的定制参数。

工厂函数在**两个层面**被调用：

- **Composable 层**：`useSource()` composable 提供 `currentAdapter` computed 属性，自动根据 `siteStore.currentSite` 创建适配器实例。`useFilm()` 则进一步封装了 `currentAdapter` 的五个接口方法。这为偏好声明式风格的页面提供了便捷入口。
- **页面直接调用**：部分页面（如首页、详情页、播放器页）直接 `import { createAdapter }` 并在异步函数中手动创建适配器实例，获得更灵活的控制粒度——例如首页在每个 Tab 的 `queryList` 回调中创建实例，避免 computed 缓存带来的副作用。

Sources: [factory.ts](src/adapters/factory.ts#L11-L31), [useSource.ts](src/composables/useSource.ts#L6-L36), [useFilm.ts](src/composables/useFilm.ts#L1-L38)

## 阶段四：HTTP 网络请求 — 统一封装与 CORS 代理

所有适配器通过 `api/http.ts` 中的 `http()` 函数发起网络请求。该函数是对 `uni.request` 的轻量级 Promise 封装，提供参数序列化（`params` → query string，自动过滤空值）、超时控制（默认 15 秒）和统一的响应结构 `HttpResponse<T>`。

跨平台 CORS 处理是这一层的关键职责。`proxyUrl()` 函数在 H5 平台（`typeof window !== 'undefined'`）检测到 URL 以 `http` 开头时，自动将其改写为 `/__proxy/${encodeURIComponent(url)}` 格式。这个前缀由 Vite 开发服务器的中间件拦截，在 Node.js 端发起真正的 HTTP 请求并返回结果，从而绕过浏览器的同源策略限制。在 APP-VUE 平台上，`uni.request` 走原生通道，不存在 CORS 问题，URL 直接透传。

Sources: [http.ts](src/api/http.ts#L1-L54)

## 阶段五：数据归一化 — 从异构 API 到统一模型

七个 CMS 采集站系统返回的 JSON / XML 结构各不相同，但 zplayer 通过**适配器模式**将它们全部归一化为 `ICmsAdapter` 接口定义的五类统一数据模型：

| 统一模型 | 核心字段 | 用途 |
|----------|----------|------|
| `CmsCategory` | `id`, `name` | 首页 Tab 分类列表 |
| `CmsVideo` | `id`, `name`, `pic`, `last`, `year`... | 影片列表项（卡片渲染） |
| `CmsVideoList` | `page`, `pageCount`, `total`, `list: CmsVideo[]` | 分页响应的完整包装 |
| `CmsVideoDetail` | 继承 `CmsVideo` + `playFlags[]`, `playUrls[][]` | 详情页数据（含多线路集数） |
| `CmsPlayUrl` | `url`, `header?` | 解析后的可播放地址 |

以最常用的 `T1JsonAdapter` 为例，数据归一化的核心逻辑如下：

1. **分类列表**（`getCategories`）：从响应的 `resp.class` 数组中提取 `type_id → id`、`type_name → name`，过滤掉空值、重复 ID 和被 `excludedCategories` 排除的分类名。
2. **影片列表**（`getVideoList` → `parseVideoList`）：从 `resp.list` 数组映射 `vod_id → id`、`vod_name → name`、`vod_pic → pic` 等字段，同时清洗描述文本（`cleanDesc` 工具函数去除 HTML 标签、解码实体、合并空白）。
3. **影片详情**（`getVideoDetail`）：在列表映射基础上额外解析播放信息。`parsePlayInfo` 方法按 `$$$` 分隔符拆分 `vod_play_from`（线路名数组 → `playFlags`）和 `vod_play_url`（各线路的集数 URL 数组 → `playUrls`），每条集数 URL 内部按 `#` 分隔。
4. **播放地址解析**（`getPlayUrl`）：采用三级回退策略——先正则检测 URL 是否直接包含视频后缀（`.m3u8`/`.mp4` 等），再尝试 JSON 解析接口（`json:` 前缀），最后尝试抓取分享页 HTML 并从 `<script>` 中提取 `const url = "..."` 形式的流媒体地址。

这种"各自解析，统一输出"的模式使得上层页面完全不需要关心底层 CMS 的接口差异，只需面向 `ICmsAdapter` 接口编程。

Sources: [types.ts](src/adapters/types.ts#L1-L50), [t1-json.ts](src/adapters/t1-json.ts#L5-L181), [index.ts](src/utils/index.ts#L1-L33)

## 阶段六：页面渲染消费 — 四个核心场景

归一化后的数据最终被四个主要页面消费。每个页面代表数据流的一个终端节点：

### 场景 A：首页分类浏览

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as 首页 index.vue
    participant A as createAdapter
    participant S as CMS 采集站 API

    U->>P: 首次加载 / 切换站点
    P->>A: createAdapter(siteStore.currentSite)
    A-->>P: adapter 实例
    P->>A: adapter.getCategories()
    A->>S: GET /api?ac=class
    S-->>A: 分类 JSON
    A-->>P: CmsCategory[]
    P->>P: 生成 Tab 列表（推荐 + 分类）

    loop 每个 Tab 的 z-paging 分页请求
        P->>A: adapter.getVideoList(tid, pageNo)
        A->>S: GET /api?ac=videolist&t=...&pg=...
        S-->>A: 影片列表 JSON
        A-->>P: CmsVideoList
        P->>P: tabDataMap[catId] = result.list
        P->>P: FilmCard v-for 渲染
    end
```

首页采用**按 Tab 独立分页**的架构。每个分类 Tab 拥有独立的 `tabDataMap[catId]`（`CmsVideo[]`）、`tabPagingRefs[catId]`（z-paging 实例引用）和 `tabLoadedMap[catId]`（是否已加载标记）。当用户切换站点时，`watch(siteStore.currentSiteId)` 清空所有 Tab 数据并触发推荐 Tab 的 `reload()`，实现全量刷新。

`FilmCard` 组件接收 `CmsVideo` 类型的 `film` prop，使用 CSS `background-image` 渲染海报图（跨平台统一走 webview 渲染路径），点击后 `uni.navigateTo` 跳转到详情页并携带 `id` 参数。

Sources: [index.vue (首页)](src/pages/index/index.vue#L88-L200), [FilmCard.vue](src/components/FilmCard.vue#L1-L28)

### 场景 B：影视详情页

详情页在 `onLoad` 生命周期中从页面路由参数获取 `id`，调用 `adapter.getVideoDetail(id)` 获取 `CmsVideoDetail`。拿到详情后，页面从 `historyStore` 查找该影片在同一站点下的历史播放记录，如果存在则自动切换到对应的播放线路（`activeFlagIndex`）并滚动到续播集数。

用户点击「立即播放」或「继续播放」按钮时，`goPlay()` 将 `id`、`name`、`pic`、`flag`（线路名）、`index`（集数索引）和完整的 `urls` 数组（JSON 序列化）编码为 URL 参数，导航到播放器页面。收藏功能通过 `favoriteStore.toggleFavorite()` 实现，以 `(id, siteId)` 二元组作为去重键。

Sources: [detail/index.vue](src/pages-sub/detail/index.vue#L86-L154)

### 场景 C：搜索页

搜索页的 `queryList` 回调直接调用 `adapter.search(keyword, pageNo)`。搜索结果同样是 `CmsVideoList` 类型，复用 `FilmCard` 组件渲染。与首页不同的是，搜索页使用 `auto: false` 的 z-paging 配置，需要用户主动触发搜索后才发起请求。

Sources: [search/index.vue](src/pages-sub/search/index.vue#L24-L37)

### 场景 D：播放器页面

播放器页面是数据流的最末端，也是唯一需要**二次网络请求**的场景。页面从路由参数获取原始 `playUrls` 数组后，`resolveAndPlay()` 函数执行以下逻辑：

1. 提取当前集数的 URL 部分（去除 `$名称$` 前缀）
2. 正则检测 URL 是否直接包含视频后缀 → 如果是，跳过解析直接播放
3. 否则调用 `adapter.getPlayUrl(playFlag, urlPart)` 发起二次请求，让适配器从解析接口或分享页中提取真实流媒体地址
4. 调用 `detectVideoType()` 探测视频类型（通过 URL 后缀和 `Content-Type` HEAD 请求双重检测）
5. 将解析后的 URL 和类型传递给 `yb-video` 组件进行播放

播放过程中的 `timeupdate` 事件每 5 秒触发一次进度保存（通过 `historyStore.upsert()`），页面卸载时（`onUnmounted`）做最终一次保存，形成完整的播放进度持久化闭环。

Sources: [player/index.vue](src/pages-sub/player/index.vue#L166-L230), [player/index.vue](src/pages-sub/player/index.vue#L240-L313)

## 数据流关键特征总结

| 特征 | 实现方式 | 设计收益 |
|------|----------|----------|
| **单向数据流** | Site → Adapter → Data → Page，无反向修改 | 状态可预测，调试链路清晰 |
| **适配器多态** | `ICmsAdapter` 接口 + 工厂分发 | 新增 CMS 类型只需添加一个类，无需修改页面代码 |
| **按需创建实例** | 适配器不在 Store 中缓存，每次调用 `createAdapter` | 避免陈旧实例，站点配置变更即时生效 |
| **页面级数据隔离** | 首页 `tabDataMap` 按 Tab ID 分桶 | Tab 间互不干扰，切换无闪烁 |
| **统一网络层** | `http()` 封装 + H5 CORS 代理 | 适配器只需关注业务逻辑，不处理跨平台差异 |
| **数据清洗前置** | 适配器内部完成 HTML 标签/实体清理 | 页面收到的数据即最终展示数据，渲染零开销 |

Sources: [factory.ts](src/adapters/factory.ts#L1-L31), [types.ts](src/adapters/types.ts#L1-L50), [http.ts](src/api/http.ts#L1-L54), [useSource.ts](src/composables/useSource.ts#L1-L36)

## 延伸阅读

理解完整数据流后，建议按以下顺序深入各模块的实现细节：

- **适配器接口契约**：[ICmsAdapter 接口契约与统一数据模型](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing) — 深入理解五个接口方法的设计意图与数据模型字段含义
- **工厂机制**：[适配器工厂：基于站点类型的分发创建机制](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi) — 工厂函数的扩展点与错误处理策略
- **具体适配器**：[七种 CMS 适配器实现详解](8-qi-chong-cms-gua-pei-qi-shi-xian-xiang-jie-t0-xml-t1-json-t3-alist-and-appysv2-t4-catvod-and-drpyjs0-and-drpys) — 各采集站 API 的请求/响应差异与解析技巧
- **网络层**：[uni.request 封装与 H5 端 CORS 代理中间件](10-uni-request-feng-zhuang-yu-h5-duan-cors-dai-li-zhong-jian-jian) — Vite 中间件的实现与部署注意事项
- **状态管理**：[站点管理 Store：数据源增删改查与默认源初始化](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua) — Pinia 持久化与 computed 响应式链