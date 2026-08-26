# LRTS 集成实施 spec（2026-08-26）

> 基于 grill-with-docs 锁定的 10 个决策 + lrts.me 接口调研结论。
> 配套文档：`CONTEXT.md` 第 7 节 + `docs/adr/0001/0002`。

## 1. 调研结论

### 1.1 LRTS 接口形态（m.lrts.me Nuxt SSR）

| 路由 | SSR 数据 | 用途 |
|---|---|---|
| `GET /boutique` | `tabList` (分类) + `bannerList` + `recommendList` + `subTypeRecommendList` | 首页 tab + 子分类推荐 |
| `GET /boutique/list` | `bannerList` + `bookList` (bookId 列表) + `recommendList` | 首页推荐 + 限免 |
| `GET /rankList?id=<rankId>` | `groupList` + `bookList` (100 本) | 排行榜详情 |
| `GET /category` | `tabList` (分类数组) | 全部分类 |
| `GET /book/<bookId>` | `bookDetail` + `menuList` + `recommendList` + `relateGroup` | 节目详情 + 单集列表 |
| `GET /search?keyword=...` | **SSR 不返回搜索结果**（客户端 AJAX） | 搜索 |

### 1.2 关键数据结构

`bookDetail`：
```ts
{
  id: number,                    // bookId
  name: string,                  // 书名
  author: string,                // 作者
  announcer: string,             // 主播
  cover: string,                 // 封面 URL
  bestCover: string,             // 高清封面 URL
  desc: string,                  // 简介（多行）
  length: number,                // 总时长（秒）
  sections: number,              // 单集数（仅供参考；真实数 = menuList.length）
  feeType: number,               // 0=免费 / 1=VIP / 2=付费
  cantListen: 0|1,               // 是否禁听
  cantDown: 0|1,                 // 是否禁止下载
  appOnly: 0|1,                  // 是否仅 APP 可听
  typeId: number,                // 分类 ID
  typeName: string,
  fatherTypeId: number,          // 父分类 ID
  fatherTypeName: string,
  download: number,              // 下载量
  plays: number,                 // 播放量
  score: number,                 // 评分
  commentCount: number,
  lastUpdateTime: string,
  tags: string[],
  state: number,                 // 1=连载中 / 2=已完结
}
```

`menuList[]`（单集）：
```ts
{
  id: string,                    // bookId + section（数字字符串）
  sectionId: string,
  section: number,               // 单集序号
  name: string,                  // 单集标题
  length: number,                // 时长（秒）
  size: string,                  // 文件字节数（字符串！）
  listenPrice: string,
  downPrice: string,
  feeType: number,
  payType: number,
  strategy: string,
  cantListen: 0|1,
  tmeId: string,                 // 腾讯音乐 ID（推测 play URL 走 TME）
  hasLyric: 0|1,
  hqMedias: 0|1,
}
```

**关键限制**：`menuList[].path` 在 SSR 阶段**为空字符串** —— 真实播放 URL 必须二次 API 获取。
本次调研未抓到该 endpoint，**实施期间**用占位 + 真机日志进一步定位。

### 1.3 不可用项（不实现）

- **搜索**：SSR 不返回，必须客户端 AJAX。未抓到 endpoint。**先实现搜索 UI + SSR fallback（输入完整 bookId 直跳 /book/<id>），搜索结果页留 TODO 占位**。
- **播放 URL**：未抓到 endpoint。**预留 adapter 接口 `fetchPlayUrl(episode)`**，先抛 `Error('LRTS 播放 URL 调研中')` 让 player 显示占位 toast。

### 1.4 反爬 / 鉴权观察

- m.lrts.me 全站 WAF（X-WAF-UUID 头）；desktop 端 Chromium 无 ATS，CORS/端点
- 不需要登录态（验证决策 #2）
- UA 默认走 audio/adapter/base.ts 的桌面 Chrome UA 即可

## 2. 数据模型改造（决策 #4 全量升级）

### 2.1 id 统一为 `kind:sourceId`

| kind | id 格式 | sourceId 来源 |
|---|---|---|
| `rss` | `rss:<feedUrl>` | RSS feed URL |
| `itunes` | `itunes:<collectionId>` | iTunes collection ID |
| `lrts` | `lrts:<bookId>`（数字） | LRTS bookId |

### 2.2 改造面（4 处必须同步）

| 文件 | 改造点 |
|---|---|
| `packages/shared/src/audio/types.ts` | `AudioShow.id` 改 `kind:sourceId` 字符串；`feedUrl` 改可选；`AudioSourceKind` 加 `'lrts'` |
| `packages/shared/src/audio/stores/audio-subscription.ts` | store key 从 feedUrl 改为 id；新增 `migrateStore()` 函数：老 `Record<feedUrl, AudioShow>` → 新 `Record<id, AudioShow>`（一次性升级期跑） |
| `packages/shared/src/audio/composables/useAudio.ts` | `subscribeShow(id, kind)` 参数签名改；`refreshShow(id, kind)`；`loadEpisodes(id, kind)` |
| `apps/desktop/src/views/audio/AudioShow.vue` | 路由 query `?feed=` → `?id=<kind:sourceId>` |
| `apps/desktop/src/views/audio/AudioHome.vue` | `openShow(show)` 改传 id |
| `apps/desktop/src/components/audio/ShowCard.vue` | 接收 id（已有 feedUrl → 改 id 透传） |
| `apps/desktop/src/components/audio/EpisodeRow.vue` | `episode.showId` 含义不变（仍引用 AudioShow.id） |
| `apps/desktop/src/audio/useAudioPlayer.ts` | `showId = show.id`（非 feedUrl） |
| `apps/desktop/src/audio/audio-download.ts` | 下载目录 `<id>` 替代 `<feedUrl>`（注意 `:` 在文件系统非法，用 `_` 替代） |

### 2.3 升级迁移

`audio-subscription store` 启动时检测旧格式（subscriptions 是 `Record<string, AudioShow>` 且 value.id 为 url 形态），跑一次迁移：
- 老 `Record<feedUrl, AudioShow>` → 新 `Record<rss:<feedUrl>, AudioShow>`
- 迁移后强制 persist 一次
- 迁移失败保留旧数据不破坏（try/catch + console.warn）

**`audio-history store`** 不迁移 —— 历史 `(showId, episodeId)` 二元组在新 id 模型下语义自洽（showId 旧值是 feedUrl 字符串，新值是 `rss:<feedUrl>` 字符串，episode id 不变）。**老历史**会**找不到**新节目（按 id 查不到），但**不破坏**。接受丢失。

## 3. LrtsAudioAdapter（shared 仓硬编码）

### 3.1 文件清单

| 文件 | 作用 |
|---|---|
| `packages/shared/src/audio/adapters/lrts.ts` | `LrtsAudioAdapter extends AudioAdapterBase` |
| `packages/shared/src/audio/adapters/lrts.test.ts` | vitest 单测（mock fetchText） |
| `packages/shared/src/audio/adapters/factory.ts` | 加 `'lrts'` 分支 + `enableBuiltinKey` / `pruneBuiltinKeys` |

### 3.2 adapter 接口扩展

```ts
export interface ILrtsAdapter extends IAudioAdapter {
  /** LRTS 首页推荐（轮播 + 限免 + 子分类推荐）。LRTS 专用。 */
  fetchHomeFeed(): Promise<{ banners: LrtsBanner[], featuredBooks: LrtsBook[], sections: LrtsSection[] }>
  /** LRTS 分类列表（tabList）。LRTS 专用。 */
  fetchCategories(): Promise<LrtsCategory[]>
  /** LRTS 排行榜详情。LRTS 专用。 */
  fetchRankList(rankId: number, rangeType?: number): Promise<LrtsBook[]>
  /** 二次接口：拿单集播放 URL。LRTS 专用；其他 adapter 不实现。 */
  fetchPlayUrl(episode: AudioEpisode): Promise<string>
}
```

LRTS 内部 type：
```ts
export interface LrtsBook { id: number, title: string, author: string, cover: string, sections: number, ... }
export interface LrtsCategory { id: number, name: string, type: number }
export interface LrtsBanner { id: number, title: string, image: string, link: string }
export interface LrtsSection { categoryId: number, title: string, books: LrtsBook[] }
```

### 3.3 与既有 interface 适配

`IAudioAdapter` 当前签名 `fetchShow(feedUrl)` / `fetchEpisodes(feedUrl)`，参数是 feedUrl。LRTS 没有 feedUrl：

**方案**：保留 `IAudioAdapter` 参数签名兼容 RSS，但 LRTS adapter 内部对 feedUrl 参数不直接用——用闭包变量 `bookId` 替代：

```ts
export class LrtsAudioAdapter extends AudioAdapterBase {
  readonly sourceKind = 'lrts' as const
  // IAudioAdapter 接口用 bookId 替代 feedUrl
  fetchShow(id: string): Promise<AudioShow> { ... }  // id = 'lrts:<bookId>'，内部 strip 4
  fetchEpisodes(id: string): Promise<AudioEpisode[]> { ... }
  // ...LRTS 专用方法
}
```

`useAudio()` 的 `subscribeShow(id, kind?)`：传 `id = 'lrts:<bookId>'` + kind，adapter 走对应分支。

## 4. plugin 仓 audioBuiltins（决策 #3）

### 4.1 zplayer-plugin 仓改造

| 文件 | 改造点 |
|---|---|
| `src/data/audio/types.ts` | 加 `AudioBuiltinSource` 类型：`{ key: string, name: string }` |
| `src/index.ts` | `manifest.sources.audioBuiltins = [{ key: 'lrts', name: '懒人听书' }]` |

**plugin 仓不改 adapter 代码**，只推 key。

### 4.2 zplayer 主仓 applyAggregatePlugin

`packages/shared/src/aggregate-plugin/index.ts`：参考 `musicBuiltins` 分发，加 `audioBuiltins` 分发逻辑 + `BUILTIN_AUDIO_SOURCES` 常量数组 + `enableBuiltinKey` / `pruneBuiltinKeys`。

## 5. UI 改造（desktop-only）

### 5.1 AudioHome.vue（2026-08-26 重构为 2 顶层 tab + 子 chips）

**顶层 2 个 tab**：
- **已订阅**（默认）：`audioSubscriptionStore.subscribedShows`，含 RSS + LRTS 全部已订阅节目，按 `addedAt desc` 排序
- **懒人听书**：内嵌 3 个子 chips（精品 / 分类 / 榜单）

**懒人听书 tab 内的子 chips**：
- **精品**：调 `audio.loadHomeFeed()` → `/boutique/list` → `featuredBooks`（一次性返 ~20 本）
- **分类**：调 `audio.loadCategories()` → `/category` 4 池合并去重 → `LrtsCategory[]`；点击分类标签或「去原站浏览」按钮 → `window.open('https://m.lrts.me/category')`。**本期不展示分类下的书列表**（LRTS SPA 走内部 XHR endpoint，SSR 不暴露；详见 §1.3 后续 TODO）
- **榜单**：调 `audio.loadRankList(75, rangeType)` → `/rankList?id=75&rangeType=<1|2|3>` → `LrtsBook[]`（一次 100 本）；右上 chips 切换周榜 / 月榜 / 总榜

**为什么不实现「滚动加载更多」**：精品 + 榜单接口都是一次性返完所有数据，没有分页语义。视频模块的 `fillViewportIfShort` 不适用（数据有限：精品 ~20 本、榜单 100 本）。**真实分页要等 §1.3「SPA XHR 调研」**。

**手动 RSS URL 输入**保留在右上角（popover 模式不变）。

iTunes Search 移到 `AudioSearch.vue`（搜索结果页 TODO 占位）。


### 5.2 AudioHome 搜索 tab（2026-08-26 重构）

**入口**：AudioHome 顶层第 3 个 chip「搜索」。原 `/audio/search` 路由 + AudioSearch.vue 已删除，`/audio/search` 现在 redirect 到 `/audio?tab=search`。

**功能**（对齐视频 Search.vue）：
- 大搜索框 + 搜索按钮（参考视频 Search.vue 同款 round input + 蓝色 go 按钮）
- 搜索历史（audio-search-history Pinia store，persist localStorage，MAX 10）
- 本地订阅过滤：`useAudio().filterSubscribed(kw)` —— 按 title / author 子串匹配 store 里的节目，**不走网络**
- iTunes Podcast 搜索：`useAudio().searchPodcasts(kw)` —— Apple 发现层（已存在）
- 结果分两个 section：「你的订阅里」+「Apple Podcasts」

**LRTS 搜索**：本期不做。LRTS `/search?keyword=` SSR data 为空（实测 2026-08-26），SPA XHR endpoint 未抓到。spec §1.3 留 TODO。

**不做**：
- ❌ 输入 bookId 直跳（旧 AudioSearch.vue 里的「输入 73463570 跳转」功能，2026-08-26 删除：用户认为 search 不应该去查找 bookId）
- ❌ RSS feedUrl 输入（保留在 AudioHome header 顶部「添加 RSS」popover，不进搜索 tab）

### 5.3 ~~新增 AudioSearch.vue~~（已删除 2026-08-26）

### 5.4 AudioShow.vue

`?id=<kind:sourceId>` 路由 query；按 `:` 前缀 kind 分发到对应 adapter。

### 5.5 EpisodeRow.vue

接收 `episode: AudioEpisode`，`episode.showId` 含义不变。播放按钮：
- RSS/iTunes：现有逻辑（直接播）
- LRTS：调 `adapter.fetchPlayUrl(episode)`，失败 toast「LRTS 播放 URL 调研中」

## 6. 实施顺序（4 阶段）

| 阶段 | 工作 | 验证 |
|---|---|---|
| **1. 数据层** | audio-subscription store id 模型 + migrateStore + types.ts + factory.ts 加 lrts 分支（adapter class 先写空实现） | vitest 跑 migrateStore 单测 |
| **2. adapter 实现** | LrtsAudioAdapter 完整实现（fetchHomeFeed / fetchCategories / fetchRankList / fetchShow / fetchEpisodes / fetchPlayUrl 占位抛 Error） | vitest 单测 mock fetchText |
| **3. plugin 集成** | zplayer-plugin 改 types.ts + index.ts（推 lrts key）；aggregate-plugin 加 audioBuiltins 分发 | 本地构建聚合插件 + 真机加载 |
| **4. UI** | AudioHome 改顶部 LRTS 首页 + AudioSearch 新页 + AudioShow 改 id 路由 + EpisodeRow 加 fetchPlayUrl 调用 | desktop 真机验证 |

## 7. 真机验证清单

- [ ] desktop 启动 + 进入音频 tab，console 无 `PlatformHttp 未注入`
- [ ] 聚合插件加载后看到「懒人听书」开启状态
- [ ] AudioHome 默认进「已订阅」tab，空状态有 CTA
- [ ] AudioHome 切到「懒人听书」tab，默认进「精品」chip，能看到 ~20 本推荐书
- [ ] AudioHome「懒人听书」切到「分类」chip，能看到分类池标签 + 「去原站浏览」按钮
- [ ] AudioHome「懒人听书」切到「榜单」chip，能看到 Top 100 + 周/月/总榜 chips
- [ ] 点 LRTS 书 → AudioShow 页显示书详情 + 单集列表
- [ ] 点单集 → toast「LRTS 播放 URL 调研中」（预期 placeholder）
- [ ] RSS 老订阅：升级前添加的 RSS 节目升级后仍可见（迁移生效）
- [ ] 手动添加 RSS feedUrl 仍可用
- [ ] audio-history 老记录：历史列表仍可见（按 showId 兼容查找）

## 8. 不做（明确范围）

- ❌ LRTS 播放 URL 真接通（依赖 native APP 抓包，本次仅留 adapter 接口 + TODO）
- ❌ LRTS 搜索结果（依赖未知 AJAX endpoint）
- ❌ mobile 端 audio 模块（CLAUDE.md P0 不在范围）
- ❌ LRTS 离线下载完整流程（audio-download.ts 现状是 P0 占位；LRTS 走下载目录按 id 分路径即可，下载实现留给 P1）
- ❌ **LRTS 分类下书列表 + 分页加载**（LRTS mobile SPA 走内部 XHR endpoint，SSR HTML 不暴露；需真机抓 SPA 网络请求调研；本期分类 tab 只展示分类池 + 外链兜底）





## 9. 已知 SSR payload vs spec §1.1 字段不一致（2026-08-26 实测修正）

实施期间抓 m.lrts.me 真实 SSR HTML 发现 spec §1.1 描述的几个字段实际并不存在或名字不同，影响 adapter 行为：

| 路由 | spec §1.1 写的字段 | 实测 SSR 字段 | 修复方式 |
|---|---|---|---|
| `/boutique/list` | `bannerList + bookList + recommendList` | `ids: string[]` + `list: BookItem[]`（每项 `announcer/author/cover/desc/id/name/playCount/recReason/tags/typeName`，**没有** sections/length/feeType） | adapter `fetchHomeFeed()` 改读 `d.list`，`boutiqueBookToLrtsBook()` 新映射函数把 `playCount → plays` |
| `/category` | `tabList` | `ablumnTypeList + hotCategory + bookTypeList + otherList`（4 个池，每池内是分类项；`bookTypeList[].subList[]` 是子分类） | adapter `fetchCategories()` 合并 4 池 + 跨池去重 |
| `/`（首页） | — | `bannerList + tagAction + blockList[]`（每个 block 是 `endTime + isSdk + list: BookItem[]`） | 本期不消费，留作后续扩展 |
| `/book/<id>` | `bookDetail + menuList + recommendList + relateGroup` | 实测一致 | 不变 |
| `/search?keyword=...` | SSR 不返回搜索结果 | SSR 返回 200 页面但 `data[0] = {}`（空） | spec §1.3 留 TODO；audio 搜索 tab 走 iTunes + 本地过滤，不做 LRTS 搜索 |

详见 `packages/shared/src/audio/adapters/lrts.ts` 头部注释 + `packages/shared/src/audio/composables/useAudio.ts::filterSubscribed()`。
