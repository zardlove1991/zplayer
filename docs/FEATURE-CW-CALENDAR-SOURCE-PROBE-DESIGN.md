# zplayer 三功能实施级设计：继续观看 / 追剧日历 / 贴 URL 智能装源

> 依据：`docs/STREMIO-ARCHITECTURE-STUDY.md`（Board/Continue Watching、Calendar+Notifications、addon manifest 安装体验三节）。
> 所有行号与结构为 2026-09-09 在当前工作区实测（含未提交改动）。
> 参考 `docs/STREMIO-STUDY-DETAIL-DESIGN.md` A 章（持久化版本化）/ B 章（类型化 HttpError）的既有决策，本文不重复其机制设计，只做接线。

---

## 0. 现状核实（全部读源码实测）

### 0.1 数据层字段结论

**HistoryItem**（`packages/shared/src/video/stores/history.ts:9-23`）：

```ts
{ id, name, pic?, siteId, playFlag, episodeIndex, episodeName,
  playUrls: string[], progress, duration, updatedAt,
  episodeProgressMap?: Record<number, { progress, duration }> }
```

- `MAX_HISTORY = 500`（L26），upsert 按 `(id, siteId, playFlag)` 合并（L31-53），`episodeProgressMap` 合并保留旧集进度。
- 顶层的 `progress/duration/episodeIndex/episodeName` 永远对应**最后一次播放的那一集**（player 页 `handleTimeUpdate`/`saveProgress` 每 5 秒 upsert，`apps/mobile/src/pages-sub/player/index.vue:351-363`）。
- `playUrls` 全量存历史里 —— 这是续播免回详情页重拉的关键数据，`playUrls[i]` 形如 `集名$URL`。
- `persist: true`（L80），WebDAV sync 走 store state ⇒ **继续观看无需新 store，同步天然覆盖**。

**FavoriteItem**（`packages/shared/src/video/stores/favorite.ts:4-11`）：`{ id, name, pic?, type?, siteId, addedAt }`——**没有** playFlag/episode，收藏项不能直接续播。

**Site**（`packages/shared/src/video/stores/site.ts:4-14`）：`type` 是 8 值联合 `'t0' | 't1' | 't3-alist' | 't3-appys-v2' | 't4-drpys' | 't4-drpyjs0' | 't4-catvod' | 'bilibili'`；`addSite` 自动补 `updatedAt`（L37-42）；`addSite` 不做 URL 去重（只有 `importSites` 按 id 去重）。

**CmsVideo 时间字段（功能 2 数据可行性的核心结论）**：

- `CmsVideo`（`packages/shared/src/video/adapters/types.ts:6-26`）目前**没有任何时间戳字段**，只有 `last?`（= `vod_remarks`，文案如「更新至第12集」「完结」「HD」，已用于海报角标）和 `note?`。
- 但原始 API 响应**有更新时间**：Apple CMS 系（t0/t1 及 t4 代理透传）`ac=videolist` / `ac=detail` 返回 `vod_time`（最后更新 unix 秒级时间戳）；t0 XML 的 video 节点有 `<last>`（时间戳）；t3-appys-v2 的 list 项有 `vod_time`；bilibili 有 `pubdate`（已部分转成 `last` 的 ISO 日期串，`bilibili.ts:15-27`）。**全仓 grep `vod_time` 零命中——字段存在但 adapter 一律未映射**。
- **CMS 协议没有未来排片表**。所以日历诚实地做「最近更新时间线」（过去 7-14 天各片更新了什么），不做「未来播出表」。
- 站点没有配置接口可拿站名：t1 `getCategories` 只解析 `resp.class`（`t1-json.ts:27`），t0 只解析 `rss.class.ty`（`t0-xml.ts:40`），**`ac=class` 响应无站名字段**。功能 3 的「探测站名」退化为 hostname 清洗 + 用户可改，这是数据能力的诚实边界。

### 0.2 三端续播路由契约（现有逻辑，直接复用）

| 端 | 契约 | 实测出处 |
|---|---|---|
| desktop | `switchSite(siteId)` 后 `router.push({ path:'/player', query:{ id, name:enc, pic:enc, flag:enc, index, urls:enc(JSON) } })`，`urls` 取 `HistoryItem.playUrls` | `packages/app-core/src/views/Favorites.vue:70-85`（`goHistoryPlay`，收藏/历史页已在用） |
| tv | 同上 push；tv Player 的 `parsePlaybackRoutes` 先吃 `routes` 参数，**回退兼容 `urls` 参数** | `apps/tv/src/views/Player.vue:100-122` |
| mobile | `handoffPlayUrls(playUrls)`（5 秒 TTL 单例直通，`apps/mobile/src/utils/player-handoff.ts`）+ `uni.navigateTo('/pages-sub/player/index?id&name&pic&flag&index&siteId')` | 详情页 `apps/mobile/src/pages-sub/detail/index.vue:254-269` |
| 三端共同前提 | **播放前必须 `siteStore.setCurrentSite(item.siteId)`**：mobile player 在线播放用 `siteStore.currentSite` 建 adapter（`player/index.vue:259-266`），desktop Player 的 history/cache 也用 `currentSiteId`（`Player.vue:248`） | — |
| 备选契约 | 跳详情页带 `?ep=&flag=`（app-core Detail 支持 pendingFlag + 定位，`app-core/src/views/Detail.vue:54-105,238-242`；mobile Detail 自己查 history 定位 `historyEpIndex`，`detail/index.vue:170-177`，且支持 `?site=` 切源 `:212-223`） | — |

**决策**：继续观看直接续播（复用 Favorites 的直连 player 范式 + history.playUrls），行为与「历史 tab 点播放」完全一致，风险面（源数据已变播旧列表）也一致，不新造。playUrls 为空时降级跳详情页（Favorites.goHistoryPlay L71 已有同款兜底）。

### 0.3 首页结构

**mobile**（`apps/mobile/src/pages/index/index.vue`）：
- 结构：`.home`（100vh、flex-col、overflow hidden，L371-379）→ `.home-header`（品牌 + 源 pill + 搜索，L200-223，onMounted 用 `createSelectorQuery` 实测高度写 `headerHeight`，L182-196）→ `wd-tabs`（sticky，`:sticky-offset="headerHeight"`，L226）→ 每 tab 惰性挂载 `z-paging`，`:paging-style="pagingStyle"`。
- `pagingStyle`（L78-81）：`height = windowHeight - headerHeight - tabBarHeight(50+safeArea)`，**px 直传不换 rpx**（平板封顶约定）。⇒ 插入任何常驻行都必须把行高从 pagingStyle 里扣掉，否则底部被 tabbar 遮挡。
- 空态分支 `<view v-else class="home-empty">`（L299）在无源时整页替换。

**desktop + tv 共用**（`packages/app-core/src/views/Home.vue`）：
- 结构：`PageHeader`（L257）→ 无源空态（L267，按钮带 `data-tv-focus`，L270）→ `<template v-else>`（L275）→ `.category-bar`（sticky TabBar，L277）→ `.scroll-shell`（flex:1，n-infinite-scroll → `.poster-grid`，L298-315）。
- `.home` 是 `height:100%; overflow:hidden` flex-col（L321-329），scroll-shell 之上的新行会自动挤压滚动区，布局安全。
- 页面 keepAlive（desktop router `meta.keepAlive:true`，`apps/desktop/src/router/index.js:45`；tv router 同，`apps/tv/src/router/index.js:25`），`onActivated` 已存在（L203-205）。
- 端差异注入点：`getAppPlatform()`（`packages/app-core/src/platform/context.ts`）；跨端导航用 `window.dispatchEvent(new CustomEvent('zplayer-nav', { detail: target }))`（Home.vue L247-251）。

**tv 焦点**（`apps/tv/src/composables/useTvFocus.ts`）：
- 候选元素 = 带 `data-tv-focus` 属性的可见元素（L22,202-226）；app-core 的 VideoCard 用的是裸属性而非指令（`VideoCard.vue:45`），desktop 无焦点引擎时该属性零副作用——**新组件照抄这个模式，desktop/tv 天然共用**。
- 聚焦时 `scrollIntoView({ block:'nearest', inline:'nearest' })`（L244）⇒ 横向滚动行内左右键移动焦点会**自动横向滚动**，无需自己写滚动跟随。
- Enter = `currentFocused.click()`（L378-385）；几何最近邻对同一水平行的卡片，左右键 primary=±dx 必命中相邻卡片（L249-299）。
- 约定：hover 交互必须有 `.tv-focused` 等价态（`VideoCard.vue:92-99` 是标准写法）。

### 0.4 添加源 UI 现状（功能 3 改造点）

- **mobile**：`apps/mobile/src/pages-sub/source-edit/index.vue` 手填表单（名称 L287 / API 地址 L293 / 类型 wd-picker 8 选 L49-58,299 / 测试连接 L34-47 / JSON 文件+粘贴导入 L215-264）。保存 `siteStore.addSite({ id: site_${Date.now()}, ... })`（L154）。入口在 `pages-sub/source-manager/index.vue` 视频源 tab「添加」按钮（L425-430）。
- **desktop**：`apps/desktop/src/views/Sources.vue` 「添加源」按钮（L344-347）→ NModal 手填表单（L415-442），`testConnection` 只做裸 fetch 探活（L164-189，连协议都对不上，探活结论可信度低）。
- **tv**：无源管理（`sourceEmptyAction: { label:'配对桌面端导入', target:'/settings' }`，`apps/tv/src/main.js:40`）。

### 0.5 八种 adapter 的探测成本表（功能 3 依据）

| type | 构造参数 | getCategories 的最便宜调用 | 响应判据 | 粘贴 URL 的代入方式 |
|---|---|---|---|---|
| t1 | `(url)` | GET `url?ac=class`（`t1-json.ts:17-39`） | JSON `.class` 数组 | URL 原样即 api |
| t0 | `(url)` | GET `url?ac=class`（`t0-xml.ts:27-52`） | XML `rss.class.ty` | 同上 |
| t4-drpys | `(url,{ext})` | GET `url?extend=&filter=true`（`t4-drpys.ts:15-27`） | JSON `.class` | ext 传 `''` |
| t4-drpyjs0 | `(url)` | GET `url` 裸（`t4-drpyjs0.ts:13-25`） | JSON `.class` | URL 原样 |
| t4-catvod | `(url)` | POST `url/home` body `{}`（`t4-catvod.ts:18-30`） | JSON `.class` | URL 原样 |
| t3-appys-v2 | `(url,{ext})` —— **实际 api 用 ext 不用 url**（`t3-appys-v2.ts:40-44`） | GET `{ext}/nav`（type2）或 `{ext}/types`（type1）（L46-60） | `.list`/`.data.typelist` | **ext = 粘贴的 URL**（两种形态各试一次） |
| t3-alist | `(url,{ext})`，ext 是 JSON 配置或指向配置的 http URL（`t3-alist.ts:18-68`） | init 打 `{server}/api/public/settings` | settings JSON | 两次尝试：ext=url（配置文件形态）；ext=`{"server":url}`（server 直连形态） |
| bilibili | **不接收 URL**（`bilibili.ts:90-92`，构造只吃 rid，getCategories 是静态表） | — | — | **不参与 URL 探测**（内置虚拟源），手填表单保留 |

**探测实现决策**：不为探测手写第二套解析——直接 `createAdapter({ id:'probe', name:'probe', url, type, enabled:true, ext })` 构造 8 种中的 7 种实例，调其 `getCategories()`，`Array.isArray && length>0` 即命中。解析逻辑与正式使用 100% 同源，零漂移（符合本仓库「算法三处一致」的一贯教训的反面：能复用就不抄第二份）。

### 0.6 必须绕开的坑（实测）

1. **非 2xx 不 reject**：mobile `UniHttpClient` 非 2xx resolve 不 reject、desktop web fetch 同（STREMIO-STUDY-DETAIL-DESIGN §1.3）。探测与健康检查判断成功必须看 `HttpResponse.statusCode`（`packages/shared/src/core/types.ts:27-30`），不能只靠不抛错。
2. `HttpRequestOptions.timeout`（`core/types.ts:11`）三端实现都支持，探测用它而非 Promise.race 硬掐（硬掐会留下悬挂请求）。
3. mobile 的 `proxyUrl` 在 H5 dev 走 `/__proxy/`（CORS 绕行），APP/desktop 原样——探测一律经 `proxyUrl`，H5 生产无代理时 CORS 失败会如实出现在失败摘要里，可接受。
4. tv 焦点候选只认 `[data-tv-focus]` 且宽高 >0 ⇒ 空态整行 `v-if` 不渲染即可，无需挂载隐藏元素。

---

## 一、功能 1：首页「继续观看」行

### 1.1 目标

Stremio Board 的 Continue Watching：从 history 筛「有进度且没看完」的条目，按 `updatedAt` 倒序取前 N，去重后以横向卡片行插在两端首页顶部；点击即从上次集数+进度续播；无数据整行不渲染。无新 store、无 schema 变更。

### 1.2 数据模型与接口（shared）

新文件 `packages/shared/src/video/composables/useContinueWatching.ts`：

```ts
import type { HistoryItem } from '../stores/history'

/** 完成判定：单集进度 ≥95% 视为该集看完 */
export const CW_FINISH_RATIO = 0.95
/** 默认返回条数（两端 UI 各自再截断） */
export const CW_DEFAULT_LIMIT = 20

export interface ContinueWatchingItem {
  id: string
  siteId: string
  name: string
  pic?: string
  playFlag: string
  /** 续播集数（可能比历史记录 +1，见 buildContinueWatchingList） */
  episodeIndex: number
  episodeName: string
  /** 集总数（取 playUrls.length） */
  episodeCount: number
  /** 续播那集的进度百分比 0-100 */
  progressPercent: number
  updatedAt: number
}

/**
 * 纯函数（单测直调）。契约：
 * - 输入任意顺序的 history，内部按 updatedAt 倒序处理
 * - 去重粒度 (id, siteId)：同剧多线路(playFlag)取 updatedAt 最新一条
 * - 「看完」= progress/duration ≥ 0.95 且已是最后一集（episodeIndex ≥ episodeCount-1）→ 剔除；
 *   非最后一集看完 → 续播集数 = episodeIndex + 1、进度归 0（对齐 autoPlayNext 手动关停的用户）
 * - duration ≤ 0（未拿到 metadata 就退出）不判看完，原集保留、进度 0%
 * - 过滤 playUrls 为空的脏记录
 */
export function buildContinueWatchingList(
  history: HistoryItem[],
  opts?: { limit?: number, now?: number },
): ContinueWatchingItem[]

/** composable：包一层 store 的 computed。siteFilter 可选（默认不过滤） */
export function useContinueWatching(): {
  items: ComputedRef<ContinueWatchingItem[]>
}
```

`items` 的 computed 依赖 `historyStore.history`（响应式），播放返回后自动刷新——desktop/tv 的 keepAlive Home 无需额外钩子。UI 层各自再过滤「siteId 不在 `siteStore.sites` 中」的项（源已删/WebDAV 只恢复了历史没恢复源的场景，诚实隐藏）。

### 1.3 UI 插入点（真实文件 + 行级）

**mobile 新组件** `apps/mobile/src/components/ContinueWatchingRow.vue`（`src/components/` 自动注册，无需 import）：

- 横向 `scroll-view scroll-x`，卡片：海报（`background-image` + `proxyResourceUrl`，遵守 FilmCard 的 webview 渲染约定，`apps/mobile/src/components/FilmCard.vue:51-62`）+ 底部细进度条 + 「第 N 集」角标 + 标题。宽度 `200rpx` 级（手机尺寸，rpx 封顶 480 约定下平板不放大）。
- 点击处理（复用 §0.2 mobile 契约）：

```ts
function resume(item: ContinueWatchingItem, raw: HistoryItem) {
  const site = siteStore.sites.find(s => s.id === item.siteId)
  if (!site) return
  if (siteStore.currentSiteId !== item.siteId) siteStore.setCurrentSite(item.siteId)
  handoffPlayUrls(raw.playUrls)   // raw 从 historyStore 按 (id,siteId,playFlag) 反查
  uni.navigateTo({
    url: `/pages-sub/player/index?id=${item.id}&name=${encodeURIComponent(item.name)}`
      + `&pic=${encodeURIComponent(item.pic || '')}&flag=${encodeURIComponent(item.playFlag)}`
      + `&index=${item.episodeIndex}&siteId=${item.siteId}`,
  })
}
```

**插入点** `apps/mobile/src/pages/index/index.vue`：

- 模板：L223（`.home-header` 闭合）与 L225（`<template v-if="siteStore?.currentSite">`）之间插 `<ContinueWatchingRow v-if="cwItems.length" :items="cwItems" @resume="onResume" />`。放 `v-if` 外部——历史不依赖当前源，删源后仍可看历史（但 resume 时项已被过滤，见上）。
- **高度记账（关键）**：仿 `headerHeight` 模式新增 `cwRowHeight = ref(0)`，onMounted 的 `createSelectorQuery()`（L189-195）追加 `.select('.cw-row')` 实测；`pagingStyle`（L78-81）改为 `windowHeight - headerHeight - tabBarHeight - cwRowHeight`。行 `v-if` 消失时置 0（组件 emit `heightchange`）。不扣这行高度 ⇒ z-paging 底部被 tabbar 永久遮挡（该文件 L67-73 注释里的 P0 教训同款）。
- `cwItems` = `useContinueWatching().items` + site 存在性过滤，页面内 computed。

**desktop/tv 共用新组件** `packages/app-core/src/components/ContinueWatchingRow.vue`：

- 结构：行标题「继续观看」+ 横向 `overflow-x:auto` flex 行。卡片复用 `VideoCard` 的视觉骨架但独立实现（要进度条 + 集数徽标）：`data-tv-focus` 属性 + `.tv-focused` 等价态（照抄 `VideoCard.vue:92-99` 的 hover/focus 双态写法）+ 进度条 + 右下角「第N集 · 45%」。
- TV 焦点：卡片带 `data-tv-focus` 后，左右键几何最近邻在同行内移动 + `useTvFocus` 的 `scrollIntoView(inline:'nearest')` 自动横向跟随（§0.3），**零额外代码**；Enter 触发 `click()`。
- 点击（desktop/tv 契约，照抄 Favorites.goHistoryPlay 形态）：

```ts
function resume(item: ContinueWatchingItem, raw: HistoryItem) {
  if (!siteStore.sites.some(s => s.id === item.siteId)) return
  if (siteStore.currentSiteId !== item.siteId) siteStore.setCurrentSite(item.siteId)
  if (!raw.playUrls?.length) { router.push(`/detail/${item.id}?site=${item.siteId}`); return }
  router.push({
    path: '/player',
    query: {
      id: item.id,
      name: encodeURIComponent(item.name),
      pic: encodeURIComponent(item.pic || ''),
      flag: encodeURIComponent(item.playFlag),
      index: String(item.episodeIndex),
      urls: encodeURIComponent(JSON.stringify(raw.playUrls)),
    },
  })
}
```

**插入点** `packages/app-core/src/views/Home.vue`：L275 `<template v-else>` 之后、L277 `.category-bar` 之前插一行 `<ContinueWatchingRow v-if="cwItems.length" ... />`（在 sticky category-bar 之上，随页面滚动而非 sticky）。`.scroll-shell` 是 flex:1，行出现自动收缩滚动区，不破坏内部滚动与 `fillViewportIfShort`。

**tv 端兼容清单**：卡片 `data-tv-focus`；`.tv-focused` 态有可见焦点环 + 抬升；行不出现横向焦点陷阱（焦点上/下键离开行由几何最近邻自然命中 category-bar 或 poster-grid）；空态不渲染；tv 无 WebDAV，`syncAfterMutation` 不涉及。

### 1.4 边界情况

1. 同 `(id, siteId)` 多线路：取 `updatedAt` 最新线路（线路不同的另一条仍留在 history 里，用户从历史 tab 仍可切）。
2. `playUrls` 只有 1 条（缓存页单集跳转写入的历史）：正常续播，player 内部有 index 超界 fallback（`player/index.vue:219-224`）。
3. 源被删：项不渲染（UI 过滤）；后续重新添加同 URL 源（新 id）后历史仍按旧 siteId 匹配不到——接受，历史 tab 行为一致。
4. WebDAV 多端合并后 `updatedAt` 乱序：纯函数内部自行 sort，不依赖 history 数组序。
5. 性能：500 条 history 的 computed 每次播放回首页重算一次，O(n log n) + 渲染上限 20 张卡，无压力。
6. 续播进度由 player 自己读 `historyStore.getProgress(...)`（`player/index.vue:172-175`、desktop `Player.vue:248`）——advanced 一集的场景（progressPercent=0）seek=0 天然正确，无需传进度。

### 1.5 测试计划

- `packages/shared/src/video/__tests__/continue-watching.test.ts`（shared vitest 直跑 src）：
  1. 去重：同 id+siteId 两条不同 playFlag → 只留 updatedAt 新的；
  2. 完成剔除：95% + 最后一集 → 不出现；95% + 非末集 → episodeIndex+1、percent 0；
  3. duration=0 保留、percent 0；playUrls 空剔除；updatedAt 倒序 + limit 截断；
  4. `now` 注入不影响任何分支（纯排序键），锁定无隐藏时间依赖。

### 1.6 改动文件清单

| 文件 | 变更 |
|---|---|
| `packages/shared/src/video/composables/useContinueWatching.ts` | 新建（纯函数 + composable） |
| `packages/shared/src/video/index.ts` | +1 行 barrel 导出 |
| `packages/shared/src/video/__tests__/continue-watching.test.ts` | 新建 |
| `apps/mobile/src/components/ContinueWatchingRow.vue` | 新建 |
| `apps/mobile/src/pages/index/index.vue` | 插行 + cwRowHeight 计入 pagingStyle（L78-81、L189-196、L223-225） |
| `packages/app-core/src/components/ContinueWatchingRow.vue` | 新建（desktop+tv 共用，含 tv 焦点态） |
| `packages/app-core/src/views/Home.vue` | L275/277 之间插行 + import |

### 1.7 实施顺序与风险

纯函数 → 单测 → mobile 行（H5 375×812 + 820×1180 验证 pagingStyle 扣减、平板列数不回归）→ app-core 行（desktop 桌面 + tv 遥控器过一遍焦点进出）。
风险集中在 mobile 高度记账：忘记扣行高会复现「最后 1-2 行被 tabbar 遮挡」P0；用「行渲染前后各量一次 + 空态置 0」的组件自治 emit 把风险封在组件内。

---

## 二、功能 2：追剧日历 + 更新角标

### 2.1 数据可行性结论（先诚实）

- CMS 有 `vod_time`（最后更新时间）+ `vod_remarks`（更新至第 N 集）+ detail 的 `playUrls` 长度（集数），**没有未来排片**。⇒ 日历 = 「最近 7-14 天更新时间线」：哪天、哪部片、集数从 X→Y、remark 文案。不做、不暗示未来播出表。
- bilibili 项有 pubdate（真实发布时间）；t4 系取决于上游透传；`vod_time` 拿不到时事件日期退化为**本地检查时间**（`lastCheckedAt`），UI 上不区分标注会撒谎——事件结构里带 `timeSource: 'site' | 'local'`，日历 UI 对 `'local'` 渲染为「今日发现」而非具体时刻。

### 2.2 adapter 增量：映射 `updateTime`

`packages/shared/src/video/adapters/types.ts` 的 `CmsVideo` 追加：

```ts
/** 站方最后更新时间（unix 秒）。映射自 vod_time / XML <last> / bilibili pubdate；拿不到为 undefined */
updateTime?: number
```

映射改动（每处 1-3 行，`|| undefined` 防脏数据）：
- `t1-json.ts`：`parseVideoList`（L142-158）加 `updateTime: Number(v.vod_time) || undefined`；`getVideoDetail`（L62-79）同。
- `t0-xml.ts`：`parseVideoList`（L134-149）与 `getVideoDetail`（L78-95）加 `updateTime: Number(v.last ?? v.vod_time) || undefined`。
- `t3-appys-v2.ts`：list map（L74-90）加 `v.vod_time` 同款。
- `t4-catvod.ts` / `t4-drpys.ts` / `t4-drpyjs0.ts`：各自 `parseList`/detail 加 `v.vod_time` 同款（上游透传 Apple CMS 字段，有则映射）。
- `bilibili.ts`：`parseVideoItem` 的 pubdate（L15-20）已算好秒级，透出 `updateTime: pubdate || undefined`。

零行为风险：纯新增可选字段，无调用方受影响。

### 2.3 数据模型：新 store `packages/shared/src/video/stores/updates.ts`

```ts
import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface UpdateEvent {
  date: string                    // 'YYYY-MM-DD'（本地时区；timeSource='local' 时取检查日）
  episodeCount: number            // 发现时的总集数
  remark?: string                 // vod_remarks 原文（如「更新至第12集」）
  updateTime?: number             // 站方 vod_time（秒）
  timeSource: 'site' | 'local'
}

export interface TrackedItem {
  id: string
  siteId: string
  name: string
  pic?: string
  addedAt: number
  lastEpisodeCount: number
  lastUpdateTime?: number
  lastCheckedAt: number
  /** 自上次 markRead 以来的更新次数 */
  newCount: number
  events: UpdateEvent[]           // 新的 unshift，上限 14 条（≈14 天时间线）
}

export const MAX_TRACKED = 200
export const UPDATES_SCHEMA_VERSION = 1   // 为 A 章 registerPersistSchema('video-updates', …) 预留

export const useUpdatesStore = defineStore('video-updates', () => {
  const tracked = ref<TrackedItem[]>([])
  const lastRefreshAt = ref(0)
  const refreshing = ref(false)

  /** 收藏 ∪ 历史按 (id,siteId) 去重 → 同步跟踪集（新增补默认值，删除已不存在的项） */
  function syncTracking(favorites: FavoriteItem[], history: HistoryItem[]): void

  /** 读取守卫：persist hydrate 后调一次，version 不符走 migrate/drop（见边界 7） */
  function ensureSchema(): void

  function markRead(id: string, siteId: string): void
  function markAllRead(): void

  return { tracked, lastRefreshAt, refreshing, syncTracking, ensureSchema, markRead, markAllRead }
}, { persist: true })

/** 刷新执行器（放 composable 而非 store：涉及网络与并发调度，store 保持纯状态）
 *  复用 useSiteHealth 的 worker-pool 模式（apps/mobile/src/composables/useSiteHealth.ts:105-116）：
 *  并发 CONCURRENCY=2、in-flight 短路、单点失败不阻塞、generation token 防旧回包覆写 */
export function refreshUpdates(opts?: { force?: boolean }): Promise<void>
```

`refreshUpdates` 逻辑：
1. 节流：非 force 且 `Date.now() - lastRefreshAt < 30min` → 直接返回；`refreshing` in-flight → 返回。
2. `syncTracking(favoriteStore.favorites, historyStore.history)`。
3. worker pool（并发 2）逐项：`useSource().getAdapter(item.siteId)` 取 adapter（站点已删/禁用 → 跳过）；`adapter.getVideoDetail(item.id)`；超时 8s（`timeout` 选项）。
4. 对比：`playUrls[0]?.length`（总集数）> `lastEpisodeCount`，或 `updateTime` > `lastUpdateTime` → 生成 `UpdateEvent` unshift、`newCount++`。
5. 更新 `lastEpisodeCount/lastUpdateTime/lastCheckedAt`；detail 抛错 → 只记 `lastCheckedAt`，不生成事件，不影响后续项。
6. 结束写 `lastRefreshAt`。

**刷新调度入口**（三端，都挂在已有钩子上，不新增全局生命周期）：
- 日历页 `onShow`（mobile）/ `onMounted`（desktop/tv）→ `refreshUpdates()`；
- mobile 首页 `onShow`（`pages/index/index.vue:174-180` 已有钩子）追加一行 `refreshUpdates()`（自带 30min 节流，无感后台）；
- desktop Home `onActivated`（`app-core/Home.vue:203-205` 已有钩子）同上。

### 2.4 UI

**mobile 新页面** `apps/mobile/src/pages-sub/updates-calendar/index.vue`（`definePage({ layout:'default', navigationStyle:'custom' })`，子包路由 `uni.navigateTo('/pages-sub/updates-calendar/index')`）：

- 顶栏（返回 + 标题「更新日历」+「全部已读」）+ 按天分组列表：日期头（今天/昨天/MM-DD）→ 该日的更新卡（海报 120rpx + 名称 + 「12 → 14 集」/ remark + 红点 if `newCount>0`）+「无更新的跟踪项」折叠区。
- 点击卡片 → 跳详情页（`?site=` 切源契约，`detail/index.vue:212-223`）并 `markRead`。
- 空态：无跟踪项时提示「收藏或观看过的剧集会自动出现在这里」。

**mobile 入口两处**：
1. `apps/mobile/src/pages/index/index.vue`：继续观看行尾固定渲染一张「日历」入口卡（日字图标 + 总 newCount 红点角标）→ `uni.navigateTo`。
2. `apps/mobile/src/pages/my/index.vue` 菜单区（源管理入口 L54 附近同组）加「更新日历」行 + 角标。

**desktop/tv 共享视图** `packages/app-core/src/views/UpdatesCalendar.vue`（照 Home/Favorites 的共享视图模式：`getAppPlatform().imageUrl` 解析图片、`data-tv-focus` 标焦点、`.tv-focused` 等价态）。

- desktop：`apps/desktop/src/views/` 薄壳 re-export + `apps/desktop/src/router/index.js` routes 加 `{ path:'/updates', name:'Updates', component: …, meta:{ keepAlive:true, title:'更新日历' } }`（L44-92 列表内）。
- tv：`apps/tv/src/router/index.js:24-46` 同样加 `/updates`。
- 入口：app-core Home 继续观看行尾「日历」入口卡（`data-tv-focus`，点击 `window.dispatchEvent(new CustomEvent('zplayer-nav', { detail:'/updates' }))`，对齐 `Home.vue:247-251` 的既有导航事件模式）。

**角标范围（MVP 诚实标注）**：应用内红点 = 首页入口卡 + 我的页（mobile）两处，数值 = `Σ newCount`。**不做系统推送**（uni-push/厂商通道是独立工程）、不做 detail 页角标、desktop Sidebar 不动。文档与 UI 文案写明「应用内提醒」。

### 2.5 边界情况

1. 收藏 200+ / 历史 500 条：`MAX_TRACKED=200`，`syncTracking` 按最近活跃（favorite.addedAt / history.updatedAt）截断；刷新 worker pool 串行度 2，200 项 × ~1s ≈ 100s 后台完成，`newCount` 随项完成即时可见。
2. 站点被删/禁用：跳过刷新；日历 UI 对 `siteId` 已不存在的项置灰且不可点。
3. detail 404/源改版：不生成事件，连续失败不重试（等下轮手动/超时触发），避免对死源打流量。
4. `updateTime` 缺失（t4 上游不透传 / bilibili 合集）：事件 `timeSource:'local'`，date 取检查日。
5. 时区/跨午夜：date 用本地时区格式化；`events` 写入时清理 >14 天旧事件。
6. **schema 版本化接线**：`docs/STREMIO-STUDY-DETAIL-DESIGN.md` A 章机制落地后，本 store 在 `packages/shared/src/core/persist-migrations.ts` 登记 `registerPersistSchema('video-updates', { version: 1, migrations: {} })`；A 章未落地期间，store 用内嵌 `schemaVersion` 字段 + `ensureSchema()` 读取守卫（版本高 → 保留 raw 弃读 + console.error；版本低 → 逐级 migrate），两种机制字段不冲突（信封在 storage 层、schemaVersion 在 state 内）。
7. WebDAV sync：走 store state（同其余 shared store），`syncTracking` 是幂等重建，多端合并安全；`newCount` 跨端 LWW 合并取 max 可接受（角标语义允许多报）。

### 2.5.1 测试计划

`packages/shared/src/video/__tests__/updates.test.ts`：
1. `syncTracking`：收藏∪历史去重、新增补默认、消失项剔除、MAX 截断排序；
2. 事件生成：集数增加 / updateTime 变新 / 二者皆无 → 事件与 `newCount` 三态；`timeSource` 正确；
3. `markRead/markAllRead` 清零；`events` 14 条上限与过期清理；
4. `refreshUpdates`（mock adapter via `createAdapter` 替身 + fake timer）：并发 ≤2、单点抛错不阻塞、30min 节流、in-flight 短路。

### 2.6 改动文件清单

| 文件 | 变更 |
|---|---|
| `packages/shared/src/video/adapters/types.ts` | `CmsVideo.updateTime?` +1 字段 |
| 7 个 adapter 文件 | 各 +1~2 行映射（见 §2.2） |
| `packages/shared/src/video/stores/updates.ts` | 新建 store + refreshUpdates |
| `packages/shared/src/video/index.ts` | +1 行导出 |
| `packages/shared/src/video/__tests__/updates.test.ts` | 新建 |
| `apps/mobile/src/pages-sub/updates-calendar/index.vue` | 新建页面 |
| `apps/mobile/src/components/ContinueWatchingRow.vue` | 行尾「日历」入口卡 + 角标 |
| `apps/mobile/src/pages/index/index.vue` | 挂 `refreshUpdates()` 到 onShow |
| `apps/mobile/src/pages/my/index.vue` | 入口行 + 角标 |
| `packages/app-core/src/views/UpdatesCalendar.vue` | 新建共享视图 |
| `packages/app-core/src/components/ContinueWatchingRow.vue` | 行尾入口卡 + 角标（`zplayer-nav`） |
| `packages/app-core/src/views/Home.vue` | onActivated 挂 `refreshUpdates()` |
| `apps/desktop/src/router/index.js`、`apps/tv/src/router/index.js` | 各 +1 route（`/updates`） |
| desktop/tv 各一个薄壳视图文件 | re-export 共享视图 |

### 2.7 实施顺序与风险

① adapter `updateTime` 映射（独立可上线，先跑一版）→ ② store + 纯逻辑单测 → ③ mobile 日历页 + 我的页入口 → ④ app-core 共享视图 + 双 router + 行尾入口。
风险：刷新对流量的压力（用节流 + 并发 2 + 跳过禁用源控制）；`vod_time` 在部分 t4 上游缺失导致时间线偏稀（已用 `timeSource` 诚实降级）；最大风险是「角标语义膨胀」——严格锁 MVP 范围（应用内红点），系统推送明确不做。

---

## 三、功能 3：贴 URL 智能装源（ProbeFlow）

### 3.1 目标

Stremio「粘贴 manifest URL → 预览 → 一键安装」的体验平移：粘贴 CMS API 地址 → 并发探测 7 种 URL 型 adapter（bilibili 无 URL 不参与）→ 展示识别结果（类型、站名、分类数、样例片单）→ 确认后 `addSite`。失败时逐类型给失败摘要。

### 3.2 数据模型与接口（shared）

新文件 `packages/shared/src/video/site-probe.ts`：

```ts
import type { CmsCategory, CmsVideo, Site } from './adapters/types'

export type ProbeableType = Exclude<Site['type'], 'bilibili'>

export interface ProbeAttempt {
  type: ProbeableType
  ok: boolean
  ms: number
  categoryCount?: number
  /** 失败原因单行摘要（B 章 describeHttpError 已落地则经它格式化，否则 err.message 截 80 字） */
  error?: string
}

export interface ProbeWinner {
  type: ProbeableType
  categories: CmsCategory[]
  /** 分类数最多者附带的样例片单（≤6 条，getVideoList(categories[0].id, 1)） */
  sample: CmsVideo[]
  ms: number
}

export interface ProbeResult {
  url: string
  attempts: ProbeAttempt[]        // 固定 7+ 条（appys-v2/alist 各两形态 → 最多 9 条 attempt）
  winners: ProbeWinner[]          // 按 categoryCount 降序、同分按 ms 升序
  elapsedMs: number
}

/** URL 校验：必须 http/https；拒绝 localhost / 127/8、10/8、172.16/12、192.168/16、
 *  169.254/16、::1、fc00::/7、*.local（内网/链路本地探测防护，Mimosa SSRF 约束同款）。
 *  无 scheme 自动补 https://。 */
export function normalizeProbeTarget(raw: string):
  | { ok: true, url: string }
  | { ok: false, reason: string }

/** 重复安装检测（UI 在确认前调用） */
export function findExistingSite(sites: Site[], url: string, type: ProbeableType): Site | undefined

/**
 * 探测主流程：
 * - 7 类型构造 attempt 列表（t3-appys-v2 拆 /nav 与 /types 两形态；t3-alist 拆 ext=url 与
 *   ext={"server":url} 两形态；其余一型一条），复用 createAdapter(type).getCategories()，
 *   判据 = statusCode 2xx（core/types.ts:29）且 categories.length > 0
 * - 每条 attempt timeout 6s（HttpRequestOptions.timeout，三端支持）；整体经 proxyUrl
 * - 并发上限 3（同域多路径限流，防 WAF 连锁封）；总预算 10s，超时未归的 attempt 记 'timeout'，
 *   未开始的记 'skipped'（预算耗尽）；winners 非空即停后续排队
 * - winners 取前三的 categoryCount 最大者补 sample（独立 getVideoList，超时则空数组不回滚）
 * - in-flight 锁由调用方持有；本函数无副作用不写 store
 */
export function probeSite(rawUrl: string, opts?: { timeoutMs?: number, concurrency?: number })
  : Promise<ProbeResult>

/** 全失败摘要：['t1: [timeout] 6000ms', 't0: XML 解析失败（非 CMS 响应）', …]，按 attempt 顺序 */
export function summarizeProbeFailure(result: ProbeResult): string[]
```

实现要点：
- **探测即正式逻辑**：`createAdapter` 复用 factory（`packages/shared/src/video/adapters/factory.ts:12-35`），t3-appys-v2 传 `{ ext: url }`、t3-alist 两形态 ext、t4-drpys 传 `{ ext: '' }`——与手填表单产出的 Site 完全同构，探测通过 ⇒ 保存后必然可用。
- 站名：**诚实结论（§0.1）——CMS 响应拿不到站名**。默认名 = hostname 清洗（剥 `www.` / `api.` / `vod.`、去端口），预览表单可编辑后随 `addSite` 提交；catvod `/home` 响应若带 `name`/`site_name` 字段可选读取（`?.` 容错，拿不到走 hostname）。
- 错误文案接线：`describeHttpError`（B 章）已落地则 `summarizeProbeFailure` 经它格式化（`[cleartext-blocked] http://…`）；未落地则 `err.message` 截断——两形态都只依赖字符串，不互相阻塞。

### 3.3 UI

**mobile**：`apps/mobile/src/pages-sub/source-edit/index.vue` 表单顶部（L283 `.form` 内第一行前）加「粘贴链接自动识别」按钮 → `wd-popup`（bottom，套 `app-shell-dock` 类遵守底部弹层限宽约定）三态：
1. 输入态：textarea 一行 + 「开始识别」（校验 `normalizeProbeTarget`，不通过 toast reason）；
2. 探测态：7+ 个类型 chip（待测灰 / 成功绿带分类数 / 失败红）逐步点亮 + in-flight 锁按钮；
3. 结果态：winners 列表（默认选 categoryCount 最大）可切换类型；站名 input（预填 hostname 清洗）；分类数、样例海报横向 3 张（`proxyResourceUrl`）；重复安装警告条（`findExistingSite` 命中：「该源已安装为「X」，仍要再次添加？」）；底部「添加该源」→ `siteStore.addSite({ id: \`site_${Date.now()}\`, name, url, type: winner.type, enabled: true })` + `scheduleDataSync()`（对齐该页 save() L141-159 的既有收尾）→ toast → navigateBack。
全失败：chip 全红 + 折叠的 `summarizeProbeFailure` 逐行摘要 + 「手动填写」引导回表单。

**desktop**：`apps/desktop/src/views/Sources.vue` 工具区（L336-347 的 PageHeader side 按钮组）加「粘贴链接安装」→ `NModal` 同三态（NTag 列表 / NInput 站名 / NButton 确认）；确认同 `addSite` + `scheduleDataSync`（对齐 L128-144）。

**tv**：不加入口（TV 无源管理，ProbeFlow 依赖键盘粘贴输入，10-foot 场景不成立）。tv 端兼容性说明：本功能零 tv UI 改动。

### 3.4 边界情况

1. 无 scheme 输入（`www.x.com/api.php/provide/vod`）→ 自动补 `https://`；用户确要 http 明文源（局域网 NAS CMS）→ 校验会拒私网——提供表单「手动填写」兜底路径不封死（自动流禁内网，手动流保留）。
2. 一 URL 多类型命中（t1 与 t4-drpys 都返回 class）：winners 排序列表让用户选，默认 categoryCount 最大；不静默只取一个。
3. H5 生产无 `/__proxy/`：CORS 失败如实进摘要（`proxyUrl` 行为由端注入决定，探测器不感知）。
4. 粘贴内容带空格/换行/引号：`normalizeProbeTarget` 先 trim + 剥包裹引号。
5. 连点「开始识别」：UI in-flight 锁；`probeSite` 本身无状态。
6. 探测成功但 `addSite` 后源实际不可播（getCategories 通、playUrl 配置缺）：与手填路径风险一致，靠保存后健康检查（source-edit 已有 `checkOneInline`）兜底。
7. 总预算 10s 到点后未开始的 attempt 记 'skipped'，不启动；已 winner 则提前结束。

### 3.5 测试计划

`packages/shared/src/video/__tests__/site-probe.test.ts`（`setPlatformHttp` 注入 mock client，shared 现有测试模式）：
1. `normalizeProbeTarget` 表驱动：合法 https/http、无 scheme 补全、拒绝 localhost/各私网段/`.local`/`::1`、非法 URL；
2. winners 排序与 sample 补拉（mock 两类型命中验证 categoryCount 降序；sample 请求失败不回滚 winner）；
3. 非 2xx resolve（statusCode 500）必须判失败——锁死 §0.6-1 的坑；
4. 并发 ≤3 断言（mock 记录同时 in-flight 峰值）；总预算到点后未启动 attempt 记 skipped；
5. `summarizeProbeFailure` 逐行格式与 B 章 `describeHttpError` 接线开关两形态。

### 3.6 改动文件清单

| 文件 | 变更 |
|---|---|
| `packages/shared/src/video/site-probe.ts` | 新建 |
| `packages/shared/src/video/index.ts` | +1 行导出 |
| `packages/shared/src/video/__tests__/site-probe.test.ts` | 新建 |
| `apps/mobile/src/pages-sub/source-edit/index.vue` | 入口按钮 + 探测 popup 三态 |
| `apps/desktop/src/views/Sources.vue` | 入口按钮 + NModal 三态 |

### 3.7 实施顺序与风险

① `normalizeProbeTarget` + 单测 → ② probe 主体（mock http 全绿）→ ③ desktop UI（Electron 无 CORS，验证最快）→ ④ mobile UI（H5 dev 走代理验一遍 + APP 真机抽验明文/私网拒绝）。
风险：t3-alist/appys-v2 的 ext 形态枚举若有第三种部署形态会探不出——失败摘要可见，手动表单兜底；「重复探测触发目标站风控」由并发 3 + 单 URL 低频（用户手动触发）控制，不做后台自动探测。

---

## 四、实施总顺序（依赖关系）

```
F1 继续观看（纯读 history，无依赖，最先）
 ├─ 产出物被 F2 依赖：两端首页「行尾日历入口卡」挂在 F1 的行组件上
F3 贴 URL 装源（独立：shared 纯函数 + 两端独立 UI，可与 F1 并行）
F2 追剧日历（最大改动面：adapter 字段 → store → 页面 → 入口）
 ├─ 步骤①(adapter updateTime) 无依赖可先行合入
 ├─ 步骤④(行尾入口) 依赖 F1 的行组件存在
 └─ 若 F1 延期，F2 入口先只上 mobile 我的页 + desktop /updates 直达路由，行尾入口后补
```

建议交付序：**F1 → F3 → F2**（F2 最重，放最后避免阻塞前两个已完整闭环的功能；F2 的 adapter 字段步骤可以提前单独合入）。

全局约定：全程遵守 `pnpm lint` / `pnpm typecheck` / `pnpm test` 三管道 + `pnpm --filter @zplayer/mobile verify:ploader` 不受影响；不引入新依赖；不做任何 git 操作。

## 五、验收标准

**F1**
- [ ] 有未看完历史时，mobile 首页（375×812 与 820×1180）与 desktop/tv 首页顶部出现继续观看行；无历史整行不渲染、z-paging 高度精确回落（列表底部不被 tabbar 遮挡）。
- [ ] 点击卡片：三端都切到正确源、落到上次集数；上次进度 >5s 时播放器自动 seek（现有 getProgress 逻辑，无需新代码）。
- [ ] 看完最后一集的剧从行中消失；看完非末集自动指向下一集（单测覆盖）。
- [ ] tv 遥控器：焦点可进入行、左右键逐卡移动并横向跟随滚动、Enter 续播、上下键可离开行；desktop hover 与 tv `.tv-focused` 双态都在。
- [ ] 源已删的历史项不渲染；WebDAV 同步后另一端行内容一致（无新 store，history 即数据）。

**F2**
- [ ] 7 个 URL 型 adapter + bilibili 的列表/详情结果带 `updateTime`（curl 一个真实 t1 源比对 `vod_time`）；缺失时字段 undefined 不报错。
- [ ] 收藏/观看过的剧在日历页按天分组展示；某剧集数增加后刷新，日历出现新事件且首页/我的页角标 +1；点开或「全部已读」后清零。
- [ ] 刷新并发 ≤2、单源失败不阻塞（断网状态跑一轮，其余项正常更新）；30 分钟内重复触发不发请求。
- [ ] tv：日历页焦点可达、卡片红点为纯视觉；desktop `/updates`、mobile `/pages-sub/updates-calendar/` 路由可达。
- [ ] store 有 `UPDATES_SCHEMA_VERSION` 且 A 章机制可用后登记 `registerPersistSchema('video-updates', …)` 不需要改 store 本体。
- [ ] 无任何系统推送代码路径（grep 无 uni-push/plus.push 引用）。

**F3**
- [ ] 粘贴一个真实 t1 源 URL：识别为 t1、展示分类数与样例、确认后源出现在列表并可正常浏览。
- [ ] 粘贴 t3-appys-v2 / t4-catvod URL 各一条验证 ext 代入正确；粘贴私网/localhost URL 被拒并给出原因；无 scheme 自动补 https。
- [ ] 全类型失败时 UI 逐类型列出失败原因（timeout / 非 CMS 响应可辨）；B 章 `describeHttpError` 落地后摘要升级为 `[kind]` 格式。
- [ ] 已装同 URL 同类型源时出现「已安装」警告；仍可强制重复添加（与手填行为一致）。
- [ ] 探测期间并发峰值 ≤3（单测断言）；`pnpm typecheck` 全局绿。

---

### 关键文件路径索引（实现时直接对照）

- 数据层：`D:\wlsk\zplayer\packages\shared\src\video\stores\history.ts`、`...\stores\site.ts`、`...\stores\favorite.ts`、`...\adapters\types.ts`、`...\adapters\factory.ts`、`...\composables\useSource.ts`
- 网络/存储注入：`D:\wlsk\zplayer\packages\shared\src\core\http.ts`、`...\core\types.ts`、`...\core\storage.ts`
- 健康检查参照：`D:\wlsk\zplayer\apps\mobile\src\composables\useSiteHealth.ts`
- mobile UI：`D:\wlsk\zplayer\apps\mobile\src\pages\index\index.vue`、`...\pages-sub\player\index.vue`、`...\pages-sub\detail\index.vue`、`...\pages-sub\source-edit\index.vue`、`...\utils\player-handoff.ts`
- app-core：`D:\wlsk\zplayer\packages\app-core\src\views\Home.vue`、`...\views\Detail.vue`、`...\views\Favorites.vue`（goHistoryPlay 续播范式 L70-85）、`...\components\VideoCard.vue`、`...\platform\context.ts`
- desktop/tv 壳：`D:\wlsk\zplayer\apps\desktop\src\main.js`（goPlayer 注入 L52-62）、`...\src\views\Sources.vue`、`apps\tv\src\main.js`、`apps\tv\src\composables\useTvFocus.ts`、`apps\tv\src\views\Player.vue`（urls 回退 L100-122）
