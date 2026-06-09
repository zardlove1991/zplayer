影视详情页是 zplayer 中连接「内容发现」与「视频播放」的核心枢纽页面。它承担三重职责：从 CMS 适配器获取影视元数据并渲染、基于播放历史自动定位到用户上次观看的线路和集数、以及与收藏 Store 实现双向联动的收藏状态同步。整个页面以单一 SFC 实现（`src/pages-sub/detail/index.vue`，约 684 行），通过三个 Pinia Store（site、history、favorite）和一个适配器工厂完成全部数据交互，没有引入任何额外的 composable，体现了「页面即编排层」的设计思路。

Sources: [index.vue](src/pages-sub/detail/index.vue#L1-L155), [types.ts](src/adapters/types.ts#L27-L30)

## 页面整体架构与数据流

详情页的数据流可以用一条清晰的链路概括：**路由参数 → 适配器查询 → Store 联动 → 响应式渲染**。页面通过 `definePage` 宏声明自定义导航栏（`navigationStyle: 'custom'`），在 `onLoad` 生命周期中触发 `loadDetail()`，从当前页面的 URL query 中提取 `id` 参数，再结合 `siteStore.currentSite` 通过适配器工厂创建对应的 CMS 适配器实例，调用 `getVideoDetail(id)` 获取完整的影视详情数据。

下面的 Mermaid 图展示了详情页与各模块之间的完整交互关系：

```mermaid
flowchart TD
    subgraph 页面入口
        A["onLoad → loadDetail()"] --> B["getCurrentPages() 获取 id"]
    end

    subgraph 数据获取
        B --> C["createAdapter(siteStore.currentSite)"]
        C --> D["adapter.getVideoDetail(id)"]
        D --> E["CmsVideoDetail\n.playFlags: string[]\n.playUrls: string[][]"]
    end

    subgraph Store 联动
        E --> F["historyStore.history\n按 id + siteId 匹配"]
        F -->|找到记录| G["设置 activeFlagIndex\n→ 切换到历史线路"]
        F -->|无记录| H["保持默认线路 index=0"]
        E --> I["favoriteStore.isFavorite()\n→ isFav computed"]
    end

    subgraph 渲染层
        G --> J["episodes computed\n从 playUrls 提取当前线路集数"]
        J --> K["scrollIntoEp\n自动滚动到历史集数"]
        J --> L["ctaLabel\n继续播放 / 立即播放"]
        I --> M["导航栏收藏按钮状态"]
    end

    subgraph 用户操作
        K --> N["用户点击集数 → goPlay()"]
        L --> N
        N --> O["uni.navigateTo\n→ /pages-sub/player/index"]
        M --> P["toggleFavorite()\n→ favoriteStore.toggleFavorite()"]
    end
```

Sources: [index.vue](src/pages-sub/detail/index.vue#L86-L114), [factory.ts](src/adapters/factory.ts#L11-L31)

## CmsVideoDetail 数据模型与播放线路结构

影视详情页的渲染完全依赖于 `CmsVideoDetail` 接口所定义的数据结构。该接口继承自 `CmsVideo`（包含 id、name、pic、type、year、area、actor、director、desc 等基础字段），并扩展了两个关键字段：

| 字段 | 类型 | 说明 |
|------|------|------|
| `playFlags` | `string[]` | 播放线路名称数组，如 `["线路1", "线路2", "蓝光"]` |
| `playUrls` | `string[][]` | 二维数组，与 `playFlags` 一一对应，每个子数组包含该线路下所有集数的 URL |

每个集数 URL 采用 `$` 分隔符编码格式：**`名称$实际地址`**。例如 `"第1集$https://example.com/1.m3u8"`。页面提供了两个辅助函数 `parseName()` 和 `parseUrl()` 来拆分这种格式，当 URL 中不包含 `$` 时，整体作为地址使用，名称则回退为 `第N集` 的默认格式。

Sources: [types.ts](src/adapters/types.ts#L27-L30), [index.vue](src/pages-sub/detail/index.vue#L30-L48)

## 播放线路切换机制

**播放线路切换**是详情页最核心的交互模式之一。CMS 采集站通常为同一部影视提供多条播放线路（不同解析源、不同清晰度），这些线路在 `CmsVideoDetail.playFlags` 中以字符串数组形式返回。

页面的线路切换实现极为精简——整个机制围绕一个响应式变量 `activeFlagIndex`（初始值 `0`）构建：

```
activeFlagIndex (ref<number>)
  ↓ 驱动
episodes (computed) → 从 detail.playUrls[activeFlagIndex] 提取当前线路集数列表
historyEpIndex (computed) → 在 historyStore 中查找当前线路下的观看记录
ctaLabel (computed) → 根据 historyEpIndex 生成 CTA 按钮文案
scrollIntoEp → 控制集数列表自动滚动到历史位置
```

模板中线路切换通过水平滚动的 `scroll-view` 实现，每个线路标签（`.flag`）绑定 `@tap="activeFlagIndex = i"` 事件。当线路数量为 1 时，整个线路选择区域通过 `v-if="detail.playFlags.length > 1"` 隐藏，避免单线路时显示冗余 UI。

线路切换时的副作用由 `watch(activeFlagIndex)` 处理器管理：它先重置 `scrollIntoEp` 为空字符串，然后在 `nextTick` 中将其设为 `ep-${historyEpIndex.value}`，触发 `scroll-view` 的 `scroll-into-view` 属性执行带动画的自动滚动。

Sources: [index.vue](src/pages-sub/detail/index.vue#L21-L84), [index.vue](src/pages-sub/detail/index.vue#L262-L296)

## 历史续播定位：三元组匹配与自动滚动

**历史续播定位**是用户体验的关键环节，它确保用户再次进入某部影视的详情页时能无缝衔接上次的观看进度。这个机制分为两个阶段：**线路恢复**和**集数定位**。

### 线路恢复阶段

在 `loadDetail()` 函数中，数据加载完成后会执行一段历史匹配逻辑：

```typescript
const hist = historyStore.history.find(
  h => h.id === detail.value!.id && h.siteId === siteStore.currentSiteId,
)
if (hist) {
  const flagIdx = detail.value.playFlags.indexOf(hist.playFlag)
  if (flagIdx !== -1) activeFlagIndex.value = flagIdx
}
```

这里使用了 **二元组匹配**（`id` + `siteId`）来定位历史记录，然后通过 `playFlags.indexOf(hist.playFlag)` 找到该线路在当前数据中的索引位置并切换过去。注意此处故意使用了较宽松的匹配条件——不要求 `playFlag` 完全匹配，因为同一条历史记录可能属于不同的线路，先通过 id+siteId 定位到记录，再取其 `playFlag` 来决定线路。

### 集数定位阶段

`historyEpIndex` 是一个 computed 属性，它使用 **三元组匹配**（`id` + `siteId` + `playFlag`）在历史记录中精确查找当前线路下的观看进度：

```typescript
const hist = historyStore.history.find(
  h => h.id === detail.value!.id && h.siteId === siteStore.currentSiteId && h.playFlag === flag,
)
return hist?.episodeIndex ?? -1
```

当 `historyEpIndex >= 0` 时，页面上会产生三个可见的续播反馈：

| 反馈位置 | 实现方式 | 效果 |
|----------|----------|------|
| **CTA 按钮** | `ctaLabel` computed | 显示「继续播放 第X集」而非「立即播放」 |
| **集数高亮** | `:class="{ history: ep.index === historyEpIndex }"` | 历史集数左侧出现主题色边框，背景变为淡色 |
| **自动滚动** | `scrollIntoEp = 'ep-${historyEpIndex}'` | 集数列表自动滚动到历史集数位置 |

`playCta()` 函数根据 `historyEpIndex` 的值决定行为：有效时调用 `goPlay(historyEpIndex)` 跳转到历史集数，否则调用 `playFirst()` 从第一集开始播放。

Sources: [index.vue](src/pages-sub/detail/index.vue#L56-L114), [history.ts](src/stores/history.ts#L9-L23)

## 收藏联动：双向状态同步

收藏功能通过 `favoriteStore` 实现与详情页的双向联动。「双向」体现在两个方向：

**读取方向**：`isFav` computed 属性在每次渲染时调用 `favoriteStore.isFavorite(detail.value.id, siteStore.currentSiteId)`，以 `id` + `siteId` 二元组判断当前影视是否已被收藏。该 computed 依赖于 `detail.value` 和 `favoriteStore.favorites` 两个响应式数据源，当收藏列表发生任何变化时会自动重新计算。

**写入方向**：`toggleFavorite()` 函数调用 `favoriteStore.toggleFavorite()` 传入一个完整的 `FavoriteItem` 对象：

```typescript
{
  id: detail.value.id,
  name: detail.value.name,
  pic: detail.value.pic,
  type: detail.value.type,
  siteId: siteStore.currentSiteId,
  addedAt: Date.now(),
}
```

`favoriteStore` 内部的 `toggleFavorite` 实现了幂等切换逻辑——先通过 `isFavorite` 检查状态，已收藏则调用 `removeFavorite`，未收藏则调用 `addFavorite`。`addFavorite` 使用 `unshift` 将新收藏插入数组头部（最新的在前），并通过 `isFavorite` 去重防止重复添加。由于 Store 启用了 `persist: true`，所有变更会自动持久化到 `uni.Storage`。

模板中的收藏按钮位于自定义导航栏右侧，通过动态 class 绑定实现视觉反馈：未收藏时显示 `wd-icon name="star"` 的空心星星，已收藏时切换为金色渐变背景（`.is-fav`）配白色实心星字符 `★`。

Sources: [index.vue](src/pages-sub/detail/index.vue#L26-L28), [index.vue](src/pages-sub/detail/index.vue#L136-L150), [favorite.ts](src/stores/favorite.ts#L13-L50)

## 页面跳转到播放器的参数传递

详情页通过 `goPlay(episodeIndex)` 函数向播放器页面传递完整的播放上下文。由于 uni-app 的页面传参仅支持 URL query string，这里采用了手动拼接参数的方式：

| 参数 | 编码方式 | 用途 |
|------|----------|------|
| `id` | 原值 | 影视唯一标识，用于播放器保存历史 |
| `name` | `encodeURIComponent` | 影视名称，显示在播放器标题栏 |
| `pic` | `encodeURIComponent` | 封面图 URL，用作播放器 poster |
| `flag` | `encodeURIComponent` | 当前播放线路名称 |
| `index` | 数字 | 当前集数索引 |
| `urls` | `JSON.stringify` + `encodeURIComponent` | 当前线路的完整集数 URL 数组 |

值得注意的是，传递的是 `playUrls[activeFlagIndex]` 而非处理后的 URL 列表，这意味着播放器页面收到的仍然是原始的 `$` 分隔格式，需要自行调用 `split('$')` 解析。这种设计将 URL 解析责任推迟到实际播放时，保持详情页的职责单一。

播放器页面在 `onLoad` 中通过 `decodeURIComponent` + `JSON.parse` 还原 `urls` 数组，然后调用 `historyStore.getProgress()` 获取该集的精确播放进度（秒数），传入 `resolveAndPlay()` 作为初始 seek 位置。这构成了「详情页定位到集 → 播放器定位到秒」的两级续播体系。

Sources: [index.vue](src/pages-sub/detail/index.vue#L116-L134), [player/index.vue](src/pages-sub/player/index.vue#L166-L187)

## 页面渲染结构与 UI 模式

详情页的模板采用三段式渲染结构，通过 `v-if` / `v-else-if` 条件分支实现加载态与内容态的互斥显示：

```mermaid
flowchart LR
    subgraph 模板结构
        A["Nav 固定导航栏\n返回 + 收藏"] --> B{loading?}
        B -->|true| C["骨架屏\nHero / CTA / Content"]
        B -->|false 且 detail 存在| D["实际内容"]
        D --> D1["Hero 区域\n封面 + 标题 + 标签"]
        D1 --> D2["CTA 播放栏\n动态按钮文案"]
        D2 --> D3["Content 区域"]
        D3 --> D3a["简介（可展开）"]
        D3a --> D3b["导演/演员信息"]
        D3b --> D3c["线路选择（可选）"]
        D3c --> D3d["集数网格"]
    end
```

**骨架屏**采用纯 CSS 动画（`skel-pulse` 关键帧，1.5 秒周期在 opacity 1 和 0.4 之间渐变），模拟了 Hero 区域的海报+标题+标签、CTA 播放按钮、内容区的文字行和集数网格的完整布局结构，确保内容加载前后的布局偏移（CLS）最小化。

**集数网格**使用 CSS Grid 的 `auto-fill` + `minmax(160rpx, 1fr)` 实现自适应列数布局，配合 `scroll-view` 的 `scroll-y` 和 `max-height: 500rpx` 限制纵向滚动区域。每集卡片通过 `:id="'ep-' + ep.index"` 设置锚点，供 `scroll-into-view` 属性精确定位。历史集数卡片通过 `.history` 类获得左侧 4rpx 主题色边框和淡色背景的视觉标记。

**图片代理**方面，封面图通过自动导入的 `proxyResourceUrl()` 函数处理，在 H5 环境下为外部 URL 添加 `/__proxy/` 前缀以绕过 CORS 限制，APP 环境下则原样返回。

Sources: [index.vue](src/pages-sub/detail/index.vue#L157-L300), [http.ts](src/api/http.ts#L29-L32)

## 关键响应式依赖关系总结

详情页的响应式系统以 `detail` 和 `activeFlagIndex` 两个核心 ref 为驱动源，通过 computed 属性链式派生出演染所需的全部数据。下表梳理了完整的依赖链：

| 核心状态 | 派生属性 | 依赖链 | 用途 |
|----------|----------|--------|------|
| `detail` + `activeFlagIndex` | `episodes` | → `playUrls[activeFlagIndex]` → `parseName/parseUrl` | 当前线路的集数列表 |
| `detail` + `activeFlagIndex` + `siteStore.currentSiteId` | `historyEpIndex` | → `historyStore.history.find(id+siteId+flag)` → `episodeIndex` | 历史续播集数定位 |
| `historyEpIndex` + `episodes` | `ctaLabel` | → '继续播放' 或 '立即播放' | CTA 按钮文案 |
| `detail` + `siteStore.currentSiteId` | `isFav` | → `favoriteStore.isFavorite(id+siteId)` | 收藏状态 |
| `detail` + `descExpanded` | `shortDesc` | → 80 字截断或全文 | 简介展开/收起 |

这种以 computed 为主体的设计确保了任何上游数据变化都能自动传播到 UI 层，无需手动触发更新。`watch(activeFlagIndex)` 是整个页面中唯一的显式 watcher，专门处理线路切换后的自动滚动时序问题（先清空、nextTick 后设值），避免 `scroll-into-view` 在 DOM 未更新时失效。

Sources: [index.vue](src/pages-sub/detail/index.vue#L19-L84)

---

**下一步阅读**：了解详情页跳转后播放器如何处理视频类型探测、进度保存与自动续播，请参阅 [播放器页面：视频类型探测、HLS 静音策略与进度保存机制](20-bo-fang-qi-ye-mian-shi-pin-lei-xing-tan-ce-hls-jing-yin-ce-lue-yu-jin-du-bao-cun-ji-zhi)。如需回顾播放历史 Store 的三元组去重与持久化设计，请参阅 [播放历史 Store：基于三元组去重的进度持久化与恢复机制](12-bo-fang-li-shi-store-ji-yu-san-yuan-zu-qu-zhong-de-jin-du-chi-jiu-hua-yu-hui-fu-ji-zhi)。