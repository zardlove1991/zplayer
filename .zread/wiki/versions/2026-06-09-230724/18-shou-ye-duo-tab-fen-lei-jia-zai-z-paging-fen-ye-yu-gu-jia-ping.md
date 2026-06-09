首页是 zplayer 的核心内容入口，承担着「数据源 → 分类列表 → 影片网格」这一主链路的完整渲染。本页将围绕三个关键机制展开：**多 Tab 分类系统**（基于 `wd-tabs` 实现的分类加载与切换）、**z-paging 分页引擎**（每个 Tab 独立实例的分页加载、下拉刷新与上拉加载更多），以及**骨架屏占位**（加载前的高保真视觉反馈）。理解首页的运作方式，就等于掌握了从 Store → Adapter → 组件的完整数据消费链路。

Sources: [index.vue](src/pages/index/index.vue#L1-L87), [factory.ts](src/adapters/factory.ts#L1-L31), [types.ts](src/adapters/types.ts#L1-L50)

## 整体架构概览

首页的渲染逻辑可以用一条清晰的数据管线来描述：**Pinia Store 持有当前数据源** → **Adapter 工厂按类型创建适配器实例** → **适配器拉取分类列表填充 Tab** → **每个 Tab 内的 z-paging 实例独立驱动分页请求** → **FilmCard 组件消费 `CmsVideo` 数据渲染卡片**。整个页面使用 `100vh` 锁定视口高度，通过 `flex` 弹性布局让 `wd-tabs` 撑满 header 以下的剩余空间，确保 z-paging 能精确计算可用滚动区域。

```mermaid
graph TD
    subgraph Store层
        SS[siteStore.currentSite]
        SET[settingStore.currentThemeColor]
    end

    subgraph 页面初始化
        SS -->|watch currentSiteId| RA[reloadAll]
        RA --> LC[loadCategories]
        LC --> ADP[createAdapter]
        ADP --> GC[adapter.getCategories]
        GC --> CAT[categories 数组]
    end

    subgraph 每个Tab的独立生命周期
        CAT --> TAB1[Tab: 推荐]
        CAT --> TAB2[Tab: 电影]
        CAT --> TAB3[Tab: ...]
        TAB1 --> ZP1[z-paging 实例 #1]
        TAB2 --> ZP2[z-paging 实例 #2]
        TAB3 --> ZP3[z-paging 实例 #3]
        ZP1 -->|@query| QL1[queryList]
        ZP2 -->|@query| QL2[queryList]
        ZP3 -->|@query| QL3[queryList]
    end

    subgraph 分页请求
        QL1 --> ADP2[createAdapter]
        ADP2 --> GVL[adapter.getVideoList]
        GVL --> TDM[tabDataMap 存入数据]
        TDM --> FC[FilmCard 渲染]
    end
```

页面采用 `definePage` 宏声明了 `tabbar` 布局与自定义导航栏，这意味着首页实际上被嵌套在 `[tabbar.vue](src/layouts/tabbar.vue)` 布局组件的 `<slot>` 中，底部有自定义 TabBar 覆盖在页面之上。`calcTabBarHeight` 函数通过 `safeArea` 反推原生 TabBar + 安全区的高度，再通过 `px2rpx` 换算成 `rpx` 单位赋值给 `pagingStyle.height`，让 z-paging 的可滚动区域精确避开底部的 TabBar。

Sources: [index.vue](src/pages/index/index.vue#L89-L136), [tabbar.vue](src/layouts/tabbar.vue#L53-L69), [site.ts](src/stores/site.ts#L13-L28)

## 多 Tab 分类系统

### Tab 数据模型与初始化

首页定义了一个特殊的常量 `REC_TAG = '__rec__'` 作为「推荐」Tab 的唯一标识。分类列表始终以这个内置的推荐 Tab 作为第一个元素，后续的分类通过适配器的 `getCategories()` 方法动态拉取并追加。这意味着无论 CMS 数据源返回什么分类结构，用户总能看到一个统一的「推荐」入口。

| 响应式变量 | 类型 | 职责 |
|---|---|---|
| `categories` | `ref<CmsCategory[]>` | 驱动 `wd-tabs` 渲染的完整分类数组 |
| `activeCategory` | `ref<string>` | 当前激活的 Tab ID，初始为 `REC_TAG` |
| `categoriesLoaded` | `ref<boolean>` | 分类是否已加载完成的标志位，防止重复请求 |
| `headerHeight` | `ref<number>` | Header 测量高度，用于 sticky 偏移量 |

`loadCategories` 函数是分类加载的核心入口：它从 `siteStore.currentSite` 创建适配器实例，调用 `getCategories()` 获取远程分类，然后与内置推荐 Tab 合并。失败时静默回退到仅包含推荐 Tab 的状态，确保页面不会因分类加载失败而完全不可用。

Sources: [index.vue](src/pages/index/index.vue#L104-L161)

### wd-tabs 配置与交互

`wd-tabs` 组件承载了 Tab 的全部交互逻辑，其配置体现了几个关键的 UX 决策：

| 属性 | 值 | 设计意图 |
|---|---|---|
| `sticky` | `true` | 滚动时 Tab 栏固定在顶部，不随内容滑走 |
| `sticky-offset` | `headerHeight` | 精确对齐自定义 Header 的高度 |
| `swipeable` | `true` | 支持手势左右滑动切换 Tab |
| `animated` | `true` | Tab 切换带平滑过渡动画 |
| `auto-line-width` | `true` | 底部指示器宽度跟随文字自适应 |
| `slidable` | `categories.length > 5 ? 'always' : 'auto'` | 超过 5 个 Tab 时常驻左右滑动箭头 |

Tab 的主题色通过 `settingStore.currentThemeColor.primary` 注入 `color` 属性，实现了 Tab 指示器颜色随主题色动态变化。非激活 Tab 使用 `var(--zy-text-secondary)` CSS 变量保持视觉层次。

Sources: [index.vue](src/pages/index/index.vue#L20-L32), [setting.ts](src/stores/setting.ts#L10-L19)

## z-paging 分页引擎

### 每 Tab 独立实例架构

这是首页最核心的设计决策之一：**每个 Tab 拥有独立的 z-paging 实例、独立的数据数组和独立的加载状态**。这三个 `reactive` 对象构成了 Tab 隔离的数据基础设施：

```
tabDataMap:    Record<string, CmsVideo[]>     // 每个 Tab 的影片数据
tabPagingRefs: Record<string, any>            // 每个 Tab 的 z-paging 组件引用
tabLoadedMap:  Record<string, boolean>        // 每个 Tab 是否已加载完成
```

这种设计的好处是显而易见的：用户在「推荐」Tab 滚动到第 3 页后切换到「电影」Tab，再切回来时，「推荐」Tab 的滚动位置和数据状态被完整保留——因为它们属于不同的 z-paging 实例，不存在数据互相覆盖的风险。

z-paging 实例的引用通过动态 `:ref` 函数绑定到 `tabPagingRefs` 中：

```html
<z-paging :ref="(el: any) => setPagingRef(el, cat.id)" ... />
```

`setPagingRef` 函数以 `cat.id` 为键将实例存入 Map，后续在 `queryList` 中通过 `tabPagingRefs[tabId]` 获取对应实例并调用 `complete()` 方法。

Sources: [index.vue](src/pages/index/index.vue#L47-L70), [index.vue](src/pages/index/index.vue#L110-L148)

### 分页请求流程

`queryList` 是 z-paging 的 `@query` 事件处理器，它接收 `pageNo`（页码）、`_pageSize`（每页条数，当前未使用）和 `tabId`（Tab 标识）三个参数。其内部逻辑如下：

```mermaid
flowchart TD
    A[z-paging 触发 @query] --> B{siteStore.currentSite 存在?}
    B -->|否| C[complete 空数组]
    B -->|是| D{categoriesLoaded?}
    D -->|否| E[await loadCategories]
    D -->|是| F[createAdapter]
    E --> F
    F --> G{tabId === REC_TAG?}
    G -->|是| H[tid = 空字符串]
    G -->|否| I["tid = tabId"]
    H --> J[adapter.getVideoList]
    I --> J
    J --> K[tabDataMap 初始化]
    K --> L["complete(result.list)"]
    L --> M["tabLoadedMap = true"]
    J -->|异常| N["complete(false)"]
```

关键细节在于 `REC_TAG` 的特殊处理：当 `tabId` 是推荐标签时，`tid` 被设为空字符串传入 `getVideoList`，由适配器自行决定返回默认推荐内容；非推荐 Tab 则直接传入分类 ID。`complete()` 是 z-paging 的核心回调——传入数组表示成功追加数据，传入 `false` 表示请求失败。

Sources: [index.vue](src/pages/index/index.vue#L163-L181)

### z-paging 配置参数解析

| 参数 | 值 | 说明 |
|---|---|---|
| `v-model` | `tabDataMap[cat.id]` | 双向绑定当前 Tab 的数据数组 |
| `fixed` | `false` | 不使用 fixed 定位，由外层 flex 布局控制高度 |
| `paging-style` | `{ height, backgroundColor }` | 通过 rpx 单位精确设定滚动区域高度 |
| `default-page-size` | `20` | 每次请求 20 条数据 |
| `auto` | `true` | 挂载后自动触发首次查询 |
| `refresher-enabled` | `true` | 启用下拉刷新 |
| `loading-more-enabled` | `true` | 启用上拉加载更多 |
| `empty-view-enabled` | `false` | 禁用内置空状态视图（使用自定义 `#empty` 插槽） |
| `refresher-background` | `transparent` | 下拉刷新背景透明，融入页面 |

`pagingStyle.height` 的计算方式值得特别关注。它通过 `px2rpx(sysInfo.windowHeight)` 将系统窗口高度从 `px` 换算为 `rpx`。`rpx` 是 uni-app 的响应式像素单位（750rpx = 屏幕宽度），使用它可以让 z-paging 的高度在不同屏幕尺寸下保持一致的视觉比例。同时，整个 `.home` 容器设置了 `height: 100vh; overflow: hidden`，配合 `flex: 1; min-height: 0` 的 `wd-tabs` 样式，形成了一个**外层锁定、内层滚动**的经典布局模式。

Sources: [index.vue](src/pages/index/index.vue#L47-L70), [index.vue](src/pages/index/index.vue#L126-L136), [index.vue](src/pages/index/index.vue#L234-L248)

## 骨架屏实现

### 条件渲染与视觉设计

骨架屏的显示条件是 `!tabLoadedMap[cat.id] && !tabDataMap[cat.id]?.length`——即该 Tab 尚未加载完成且没有任何已有数据。一旦 `tabLoadedMap` 被标记为 `true`（无论数据是否为空），骨架屏就会消失，z-paging 的真实内容或空状态将接管渲染区域。

骨架屏模拟了真实的 3 列影片网格，渲染 9 个占位卡片（对应 3 行 × 3 列），每个卡片包含一个 `aspect-ratio: 2/3` 的海报占位区和一个标题占位条。动画使用 `linear-gradient` 配合 `background-size: 200%` 和 `skeletonShimmer` 关键帧实现从右向左的流光扫描效果：

```scss
// 核心动画：渐变背景从 200% 位移到 -200%，产生从右向左的光泽扫过效果
background: linear-gradient(110deg,
  var(--zy-bg-card) 30%,
  var(--zy-bg-card-hover) 50%,    // 高光带
  var(--zy-bg-card) 70%
);
animation: skeletonShimmer 1.5s ease-in-out infinite;
```

骨架屏的 `min-height` 通过内联 `:style="{ minHeight: pagingStyle.height }"` 动态绑定，确保其高度与 z-paging 的实际可用高度一致，避免加载前后的视觉跳动。CSS 中还有一个 `600rpx` 的兜底值，作为 `pagingStyle` 尚未计算出来时的最低保障。

Sources: [index.vue](src/pages/index/index.vue#L34-L45), [index.vue](src/pages/index/index.vue#L326-L369)

## 数据源切换与状态重置

### watch 驱动的全局刷新

当用户在「我的」页面切换数据源时，`siteStore.currentSiteId` 发生变化，首页通过 `watch` 监听这一变化并触发 `reloadAll()`。这个函数执行了完整的状态重置：

1. `categoriesLoaded` 重置为 `false`
2. `activeCategory` 回到 `REC_TAG`
3. `categories` 恢复为仅包含推荐 Tab
4. `tabDataMap` 和 `tabLoadedMap` 的所有键被清空
5. 在 `nextTick` 后调用 `tabPagingRefs[REC_TAG]?.reload()` 重新触发推荐 Tab 的首次查询

### onShow 兜底机制

页面还注册了 `onShow` 生命周期钩子作为兜底。考虑这样一个场景：用户首次进入「我的」页面添加了数据源，然后切回首页——此时 `watch` 已经触发但 z-paging 组件可能尚未挂载完成，导致 `reload()` 调用无效。`onShow` 检查 `siteStore.currentSite` 存在但 `categoriesLoaded` 为 `false` 的条件，在 `nextTick` 中再次触发推荐 Tab 的 `reload()`，确保不会出现「有数据源但首页空白」的情况。

Sources: [index.vue](src/pages/index/index.vue#L188-L231)

## FilmCard 组件与影片网格

### FilmCard 渲染策略

`FilmCard` 是首页唯一的列表项组件，接收 `CmsVideo` 类型作为 prop。它的海报渲染采用了 `CSS background-image` 而非 uni-app 的 `<image>` 标签，这是一个有意为之的跨平台统一策略——在 APP-VUE 平台上，`<image>` 组件走原生渲染路径，在某些 webview 实现中可能出现加载行为差异；而 `background-image` 在所有平台上都走 webview 渲染，行为一致。

图片 URL 通过 `proxyResourceUrl` 函数处理，该函数由 `[http.ts](src/api/http.ts)` 导出，并通过 `unplugin-auto-import` 自动注册。在 H5 环境下，外部 URL 会被添加 `/__proxy/` 前缀走开发服务器代理以绕过 CORS；在 APP 环境下则原样返回。

点击卡片通过 `uni.navigateTo` 跳转到详情页 `/pages-sub/detail/index?id=${id}`，将影片 ID 作为查询参数传递。

Sources: [FilmCard.vue](src/components/FilmCard.vue#L1-L28), [http.ts](src/api/http.ts#L17-L32)

### 网格布局

影片网格使用 CSS Grid 实现 `repeat(3, 1fr)` 的三列等宽布局，间距 `16rpx`，内边距 `16rpx 28rpx`。每个 `FilmCard` 内部的海报区使用 `aspect-ratio: 2/3` 保持统一的竖版海报比例，底部渐变遮罩（`.poster-fade`）和集数角标（`.badge`）叠加在海报之上。卡片还通过 `:active { transform: scale(0.96) }` 实现了按压缩放的触觉反馈。

Sources: [index.vue](src/pages/index/index.vue#L318-L324), [FilmCard.vue](src/components/FilmCard.vue#L29-L104)

## 空状态处理

首页设计了两种空状态场景，对应不同的用户处境：

| 场景 | 条件 | 表现 |
|---|---|---|
| 无数据源 | `!siteStore.currentSite` | 全屏居中空状态，显示图标 + "还没有数据源" + "去配置" 按钮 |
| 分类无内容 | z-paging `#empty` 插槽 | 影片网格区域显示图标 + "暂无影片数据" |

无数据源状态提供了明确的行动引导——点击「去配置」按钮通过 `uni.switchTab` 跳转到「我的」页面。这一设计确保新用户首次打开 App 时不会面对一个毫无引导的空白界面。

Sources: [index.vue](src/pages/index/index.vue#L75-L84), [index.vue](src/pages/index/index.vue#L64-L69)

## 关键设计决策总结

| 设计点 | 实现方式 | 优势 |
|---|---|---|
| Tab 数据隔离 | 三个 `Record<string, T>` 分别存储数据、引用、状态 | 切换 Tab 时保留各自的滚动位置和加载进度 |
| 视口锁定布局 | `height: 100vh + overflow: hidden + flex: 1` | 避免 z-paging 撑大整个页面，滚动只发生在列表区域 |
| 推荐 Tab 内置 | `REC_TAG` 常量 + 空字符串传参 | 统一入口，适配器自行决定推荐策略 |
| 骨架屏高度同步 | 内联 `pagingStyle.height` 绑定 | 加载态与加载完成态的视觉区域完全一致 |
| 数据源切换刷新 | `watch` + `onShow` 双重保障 | 覆盖 z-paging 未就绪的边界场景 |

理解首页的这些机制后，建议继续阅读 [影视详情页：播放线路切换、历史续播定位与收藏联动](19-ying-shi-xiang-qing-ye-bo-fang-xian-lu-qie-huan-li-shi-xu-bo-ding-wei-yu-shou-cang-lian-dong) 了解点击 FilmCard 后的详情页实现，或回顾 [useSource 与 useFilm：适配器的响应式封装层](14-usesource-yu-usefilm-gua-pei-qi-de-xiang-ying-shi-feng-zhuang-ceng) 理解 Composable 层如何封装适配器调用。