本文档详解 zplayer 中四个功能型页面——**搜索页**、**收藏与历史页**、**我的（设置）页**和**数据源编辑页**——的实现架构。这四个页面分别承载了用户核心操作链路中的不同角色：搜索页是内容发现的入口，收藏/历史页是个人数据的管理中心，我的页面是全局设置与数据源切换的枢纽，而数据源编辑页则负责数据源的单条编辑与批量导入。理解这四个页面的交互模式和数据流，是掌握 zplayer 用户侧完整功能闭环的关键。

## 页面架构总览

这四个页面在路由体系中分属两个不同层级：收藏页和我的页作为主包 TabBar 页面，始终驻留在底部导航栏；搜索页和数据源编辑页则位于 `pages-sub` 子包中，通过 `navigateTo` 按需加载。所有页面均采用 `navigationStyle: 'custom'` 自定义导航栏，通过 `definePage` 宏声明路由元信息。

```
TabBar 主包页面                      子包页面
┌──────────────┐                   ┌──────────────┐
│  favorites   │ ──navigateTo──>   │   search     │
│  (收藏/历史)  │                   │  (搜索影片)   │
├──────────────┤                   ├──────────────┤
│     my       │ ──navigateTo──>   │ source-edit  │
│  (设置中心)   │                   │ (数据源编辑)  │
└──────────────┘                   └──────────────┘
```

下面是一张展示这四个页面核心依赖关系的 Mermaid 图：

```mermaid
graph TB
    subgraph "TabBar 主包页面"
        FAV["favorites/index.vue<br/>收藏 & 历史"]
        MY["my/index.vue<br/>设置中心"]
    end
    subgraph "子包页面"
        SRH["search/index.vue<br/>搜索"]
        EDIT["source-edit/index.vue<br/>数据源编辑"]
    end

    FAV -->|"goDetail / goPlay"| DET["detail 页面"]
    FAV -->|"goPlay"| PLY["player 页面"]
    MY -->|"goToSourceEdit"| EDIT
    SRH -->|"FilmCard → goDetail"| DET

    subgraph "Pinia Stores"
        SS["siteStore<br/>站点管理"]
        FS["favoriteStore<br/>收藏管理"]
        HS["historyStore<br/>历史记录"]
        PS["playerStore<br/>播放设置"]
        ST["settingStore<br/>主题设置"]
    end

    SRH --> SS
    SRH -->|"createAdapter"| ADP["适配器工厂"]
    FAV --> FS
    FAV --> HS
    FAV --> SS
    MY --> SS
    MY --> PS
    MY -->|"useTheme"| ST
    EDIT --> SS
```

Sources: [pages.json](src/pages.json#L17-L118)

## 搜索页：适配器驱动的分页搜索

搜索页位于 `src/pages-sub/search/index.vue`，是子包中的独立全屏页面，使用自定义导航栏。该页面的核心职责是将用户输入的关键词通过**适配器系统**转换为对当前数据源 CMS 的搜索请求，并将返回的 `CmsVideo[]` 结果以三列网格形式展示。

**页面初始化时**，首先通过 `useSiteStore()` 获取当前激活站点。如果 `currentSite` 为空，页面直接显示"请先配置数据源"的空状态提示，不渲染 `z-paging` 组件。这一设计确保了在未配置任何数据源的场景下，不会发起无意义的网络请求。

**搜索触发机制**采用手动模式：`z-paging` 的 `auto` 属性设为 `false`，仅在用户点击搜索按钮或按回车时，`onSearch` 函数才会调用 `pagingRef.value?.reload()` 重新加载第一页数据。清空搜索框时，通过 `@clear` 事件直接将 `films` 数组置空。`queryList` 函数的调用链为：`createAdapter(siteStore.currentSite)` → `adapter.search(keyword, pageNo)` → `pagingRef.complete(result.list)`，这是适配器搜索接口在页面层的标准调用模式。

**布局与滚动**方面，页面通过 `uni.getSystemInfoSync()` 动态计算 `z-paging` 容器高度（`windowHeight - 52px`），使搜索结果区域能正确占满剩余屏幕。搜索结果使用 CSS Grid 的 `repeat(3, 1fr)` 三列等宽布局，每个条目通过 `FilmCard` 组件渲染，点击后跳转至详情页。

| 配置项 | 值 | 说明 |
|--------|-----|------|
| `auto` | `false` | 不自动加载，等待用户搜索触发 |
| `default-page-size` | `20` | 每页请求数量 |
| `refresher-enabled` | `true` | 支持下拉刷新 |
| `empty-view-enabled` | `false` | 禁用默认空视图，使用自定义 `#empty` 插槽 |
| `pagingStyle` | 动态计算 | `windowHeight - 52px` |

Sources: [search/index.vue](src/pages-sub/search/index.vue#L1-L153), [FilmCard.vue](src/components/FilmCard.vue#L1-L106)

## 收藏与历史页：双 Tab 切换的跨源数据聚合

收藏页位于 `src/pages/favorites/index.vue`，作为 TabBar 页面使用 `tabbar` 布局。该页面最显著的设计特征是**收藏与历史共享同一页面**，通过 `activeTab` 状态变量在两个视图之间切换，无需路由跳转。

### 收藏 Tab

收藏 Tab 直接读取 `favoriteStore.favorites` 数组进行渲染。每条收藏记录携带 `id` 和 `siteId` 双字段作为唯一标识（`:key="\`${item.id}-${item.siteId}\`"`），因为同一部影片在不同数据源中可能拥有相同的 `id`。点击收藏项时，`goDetail` 函数会执行一个关键操作——**站点上下文切换**：如果目标收藏项的 `siteId` 与当前 `siteStore.currentSiteId` 不同，先调用 `siteStore.setCurrentSite(siteId)` 切换激活站点，再跳转到详情页。这确保了详情页的适配器调用与收藏时的数据源一致。

### 历史 Tab

历史 Tab 读取 `historyStore.history` 数组，展示的信息更加丰富：海报、影片名、数据源名称（通过 `getSiteName` 反查 `siteStore.sites` 获取）、集数名称、更新时间和播放进度百分比。历史项的点击逻辑 `goPlay` 尤其值得注意——它会检查 `item.playUrls?.length`，如果播放 URL 列表存在，直接携带完整参数（包括 `urls` 的 JSON 序列化）跳转到播放器页面，实现**历史续播直达**；如果播放 URL 缺失（可能是旧版本记录），则回退到详情页。

**清除历史**操作通过 `uni.showModal` 弹出确认对话框，用户确认后调用 `historyStore.clearHistory()` 一次性清空所有记录。时间格式化函数 `formatTime` 将时间戳转换为 `M/D HH:mm` 格式，进度函数 `formatProgress` 计算 `progress / duration` 的百分比。

Sources: [favorites/index.vue](src/pages/favorites/index.vue#L1-L275), [favorite.ts](src/stores/favorite.ts#L1-L51), [history.ts](src/stores/history.ts#L1-L81)

### 图片代理与跨源渲染

两个 Tab 中的海报图片都通过 `proxyResourceUrl(item.pic || '')` 处理 URL。这个由 `unplugin-auto-import` 全局注册的工具函数在 H5 环境下会给外部 URL 添加 `/__proxy/` 前缀以绕过 CORS 限制，在 APP 环境下则原样返回。由于收藏和历史记录可能来自不同的数据源，图片的域名各不相同，统一经过代理处理保证了跨平台一致性。

Sources: [http.ts](src/api/http.ts#L17-L32), [auto-imports.d.ts](src/auto-imports.d.ts#L110)

## 我的页面：设置中心与数据源管理枢纽

我的页面位于 `src/pages/my/index.vue`，是 TabBar 页面中功能最密集的一个。它将数据源管理、外观设置和播放设置三个功能区域组织在一个滚动视图中，每个区域使用 `.section` 卡片式容器隔离。

### 数据源管理区

数据源列表直接遍历 `siteStore.sites`，每行显示站点名称、适配器类型和一个圆形指示器。指示器通过 CSS 类 `.on` 动态切换——当前激活站点显示主题色高亮并带有 `box-shadow` 光晕效果，非激活站点显示灰色圆点。**点击站点行**触发 `switchSite(id)`，该方法不仅更新 `currentSiteId`，还通过 `uni.switchTab` 跳转回首页，让用户立即看到新数据源的内容。右侧的箭头图标通过 `@tap.stop` 阻止事件冒泡，点击后进入数据源编辑页（携带 `id` 参数）。

### 主题色选择

主题色选择采用 `wd-action-sheet` 弹出面板而非独立页面。`useTheme` composable 封装了完整的主题选择逻辑：`openThemeColorSheet` 控制面板显示，`selectThemeColor` 调用 `settingStore.setThemeColor` 更新主题值，面板中当前选中项通过 `check` 图标标识。主题色选项定义在 `settingStore` 中的 `themeColorOptions` 数组，包含 8 种预设色（琥珀金、天空蓝、薄荷绿等），每种色定义了 `name`、`value` 和 `primary` 三个字段。

### 播放设置区

播放设置通过 `playerStore` 管理两个核心选项：
- **默认倍速**：使用 `wd-picker` 选择器组件，支持 0.5x 到 2.0x 共 6 档倍速，选中后通过 `onRateChange` 回调更新 `playerStore.defaultPlaybackRate`。
- **自动下一集**：使用 `wd-switch` 开关组件，直接双向绑定 `playerStore.autoPlayNext`。

Sources: [my/index.vue](src/pages/my/index.vue#L1-L344), [useTheme.ts](src/composables/useTheme.ts#L1-L37), [setting.ts](src/stores/setting.ts#L1-L44), [player.ts](src/stores/player.ts#L1-L19)

## 数据源编辑页：表单 CRUD 与批量导入

数据源编辑页位于 `src/pages-sub/source-edit/index.vue`，是子包中功能最复杂的页面。它同时承担**单条数据源的新增/编辑**和**批量数据源导入**两个职责，通过 `editId` 是否为空来区分新建和编辑模式。

### 表单 CRUD 流程

页面加载时，`onLoad` 钩子检查 URL 参数中是否携带 `id`：如果有，从 `siteStore.sites` 中查找对应站点并填充 `form` 响应式对象；如果没有，表单保持默认值（`type: 't1'`，`enabled: true`）。表单包含三个字段：名称（文本输入）、API 地址（文本输入）和适配器类型（`wd-picker` 选择器），适配器类型选项覆盖了项目支持的全部 7 种 CMS 类型。

保存逻辑在 `save` 函数中实现：先验证 `name` 和 `url` 非空，然后根据 `isEdit` 计算属性判断调用 `siteStore.updateSite`（编辑模式）还是 `siteStore.addSite`（新建模式，ID 格式为 `site_${Date.now()}`）。删除操作仅编辑模式可见，通过 `uni.showModal` 确认后调用 `siteStore.removeSite`。

```mermaid
flowchart TD
    A["onLoad 检查 URL 参数 id"] -->|"有 id"| B["填充表单<br/>editId = id"]
    A -->|"无 id"| C["空表单<br/>editId = ''"]
    B --> D["save()"]
    C --> D
    D --> E{isEdit?}
    E -->|"是"| F["siteStore.updateSite()"]
    E -->|"否"| G["siteStore.addSite()<br/>id = site_${Date.now()}"]
    F --> H["navigateBack"]
    G --> H
```

Sources: [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L1-L202), [site.ts](src/stores/site.ts#L1-L78)

### 批量导入：双通道设计

数据源编辑页提供两种导入通道：**文件导入**和**粘贴导入**。这两种方式最终都汇入 `handleImport` → `normalizeImport` → `siteStore.importSites` 的统一处理链路。

**文件导入**通过条件编译实现了平台差异化处理：

| 平台 | 实现方式 | 代码位置 |
|------|---------|---------|
| H5 | 动态创建 `<input type="file">` 元素，监听 `onchange` 读取文件内容 | `#ifdef H5` |
| APP-VUE | 使用 Native.js 调用 Android 系统 Intent 文件选择器，通过 `ContentResolver` 读取选中文件 | `#ifdef APP-VUE` |
| 其他 | 回退到粘贴导入 | `#ifndef H5 \|\| APP-VUE` |

APP 端的 Native.js 实现尤为复杂：通过 `plus.android.importClass` 导入 `Intent`、`BufferedReader`、`InputStreamReader` 等 Java 类，使用 `startActivityForResult` 启动系统文件选择器，在 `AbsActivityResultListener` 回调中通过 `ContentResolver` 读取 URI 指向的文件内容，最终拼成 JSON 字符串解析。

**粘贴导入**使用 `wd-action-sheet` 弹出面板，内含一个 `textarea` 供用户粘贴 JSON 内容，确认后调用 `confirmPasteImport` 解析并导入。

**数据归一化**是 `normalizeImport` 函数的核心职责。它处理三种输入格式：纯数组、带 `site` 字段的对象（兼容桌面端配置格式）、以及无法识别的结构。对于每个站点条目，它会将数字类型的 `type` 通过 `desktopTypeMap` 转换为字符串适配器标识（如 `0 → 't0'`，`1 → 't1'`），将 `api` 字段映射到 `url`，将 `isActive` 映射到 `enabled`，最终过滤掉 `name` 或 `url` 为空的无效条目。

Sources: [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L79-L197)

### 导入去重策略

`siteStore.importSites` 方法采用**按 ID 去重**策略：遍历导入列表，仅当 `sites` 数组中不存在相同 `id` 的站点时才追加。这意味着如果用户重复导入同一份配置，不会产生重复数据。导入完成后，如果当前没有激活站点，自动将第一个站点设为激活。整个导入过程后页面延迟 500ms 自动返回。

Sources: [site.ts](src/stores/site.ts#L53-L62), [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L106-L115)

## 页面间的数据流与状态协同

这四个页面通过共享的 Pinia Store 实现状态协同，形成了一个紧密的数据网络：

```mermaid
flowchart LR
    EDIT["数据源编辑页"] -->|"addSite / updateSite<br/>removeSite / importSites"| SS["siteStore"]
    MY["我的页面"] -->|"setCurrentSite"| SS
    MY -->|"setThemeColor"| ST["settingStore"]
    MY -->|"defaultPlaybackRate<br/>autoPlayNext"| PS["playerStore"]

    SS -->|"currentSite"| SRH["搜索页"]
    SS -->|"sites (getSiteName)"| FAV["收藏/历史页"]

    subgraph "详情/播放页写入"
        DET["detail 页"] -->|"addFavorite / removeFavorite"| FS["favoriteStore"]
        PLY["player 页"] -->|"upsert"| HS["historyStore"]
    end

    FS -->|"favorites"| FAV
    HS -->|"history"| FAV
```

**关键协同模式**：

1. **站点上下文传递**：收藏页在跳转详情/播放时，如果目标记录属于不同的数据源，会先切换 `currentSiteId`。这是一个**写操作**，会影响搜索页、首页等其他依赖 `currentSite` 的页面行为。

2. **数据源变更 → 搜索联动**：在数据源编辑页添加或修改数据源后返回，如果用户通过我的页面切换了站点，搜索页的 `queryList` 会使用新站点创建新的适配器实例。

3. **主题色全局生效**：我的页面中修改主题色后，`settingStore` 的持久化状态更新触发所有使用 `--zy-accent` CSS 变量的组件重新渲染，包括源指示器的光晕颜色、保存按钮的渐变背景等。

Sources: [site.ts](src/stores/site.ts#L1-L78), [favorite.ts](src/stores/favorite.ts#L1-L51), [history.ts](src/stores/history.ts#L1-L81), [setting.ts](src/stores/setting.ts#L1-L44), [player.ts](src/stores/player.ts#L1-L19)

## 相关阅读

- 搜索页的核心搜索逻辑依赖适配器系统，详见 [ICmsAdapter 接口契约与统一数据模型](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing) 和 [适配器工厂：基于站点类型的分发创建机制](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi)
- 收藏页的数据模型和去重策略参见 [收藏、播放器设置、主题设置 Store 详解](13-shou-cang-bo-fang-qi-she-zhi-zhu-ti-she-zhi-store-xiang-jie)
- 历史记录的进度持久化机制参见 [播放历史 Store：基于三元组去重的进度持久化与恢复机制](12-bo-fang-li-shi-store-ji-yu-san-yuan-zu-qu-zhong-de-jin-du-chi-jiu-hua-yu-hui-fu-ji-zhi)
- 数据源编辑页调用的 Store 方法完整定义在 [站点管理 Store：数据源增删改查与默认源初始化](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua)
- 我的页面的主题色实现依赖 [useTheme：主题色选择弹窗与 wot-design-uni 主题变量桥接](15-usetheme-zhu-ti-se-xuan-ze-dan-chuang-yu-wot-design-uni-zhu-ti-bian-liang-qiao-jie)
- 条件编译的跨平台差异处理详见 [条件编译指南：H5 与 APP-VUE 平台差异处理](24-tiao-jian-bian-yi-zhi-nan-h5-yu-app-vue-ping-tai-chai-yi-chu-li)
- 图片代理的 CORS 绕过机制详见 [uni.request 封装与 H5 端 CORS 代理中间件](10-uni-request-feng-zhuang-yu-h5-duan-cors-dai-li-zhong-jian-jian)