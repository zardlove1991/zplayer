# 小说换源兜底（Novel Cross-Source Fallback）Spec

> 状态：已实现 · 2026-08-05
> 关联代码：`packages/shared/src/novel/composables/useNovel.ts`、`packages/shared/src/novel/adapters/factory.ts`、`apps/desktop/src/views/novel/NovelDetail.vue`、`apps/mobile/src/pages-sub/novel-detail/index.vue`
> 关联适配器：`sourceA.ts`（主）、`sourceE.ts`（备用，无搜索）、`sourceB.ts`（备用，有搜索）
> 前置：sourceF 已挂（Cloudflare CDN IP 被 GFW 间歇封锁 + 国内 DNS 污染），改用 sourceA.test 作为主源；本 spec 解决"主源挂了怎么办"

## 1. 背景与目标

同质规则站点内容相似，但 **bookId 跨源不通用**（同一本《斗破苍穹》在 sourceA 是 `/43/43715/`，在 sourceE 是 `/15/15707/`，在 sourceB 是 `/规则站/275/`）。一旦某源挂掉，用户书架/历史里该源的记录就会变成"点不开"的死链。

**目标**：用户从书架/历史/榜单打开书时，原源失败自动换其他同质规则站源；所有源都失败时给用户兜底入口（手动搜）。

**非目标**：
- 章节级换源（章节 ID 跨源完全不通用，标题匹配不可靠，YAGNI）
- 章节内容跨源拼接（不同源章节切分可能不同）
- 全书内容比对验证（同书在不同源的章节数 / 排版可能略异，不做精确等价校验）
- 健康检查 / 不健康标记缓存（YAGNI，请求开销可接受）
- 改 `aggregatedSearch`（Q1 决策 B "搜索提升命中率" 已由现有 `aggregatedSearch` 实现——它已经用 `Promise.allSettled` 并发搜所有 search-capable adapter。本 spec 不动它）

## 2. 决策（brainstorming 已确认）

| # | 决策 | 选择 | 理由 |
|---|---|---|---|
| Q1 | 换源目标 | A（救活失败路径）+ C（容灾冗余） | B（搜索提升）`aggregatedSearch` 已做；用户最关心书架/历史点得开 |
| Q2 | 匹配策略 | B（自动 title+author 重搜）+ C（0 命中时退手动） | 全局映射表（A）需要持久化、跨设备不通用；C 单独不够友好 |
| Q3 | 匹配标准 | 复用 `resolveBookSources` 的 `pickBestMatch` 4 级优先级（精确双匹配 > 标题包含+作者精确 > 仅标题精确 > 仅标题包含），取第 1 候选；0 命中退 C | 比纯 `novelMergeKey` 严格相等更鲁棒（作者字段偶有差异如尾随空格）；多命中不弹候选（YAGNI）；`resolveBookSources` 已有 7 天缓存 + 并发限流，零额外代码 |
| Q4 | 触发层 | composable 层包 `lookupBook`；返回 `{ book, switched, requestedSite, resolvedSite }`；全失败 throw → 组件 catch 走 C | adapter 层太隐式；component 层每个调用点都得改 |
| Q5 | 失败检测 | try-catch 任何 throw → fallback | 不加 `isHealthyHtml`（YAGNI；以后撞 Cloudflare JS 挑战再加） |
| Q6 | API 形状 | 新增独立 `lookupBook(site, bookId, hint)`；旧 `getNovelBookDetail` 不动 | 解耦；所有"详情页 onMounted" 走 lookupBook；旧函数留给阅读器内"用户主动换源"等不需要 fallback 的场景 |
| Q7 | store 一致性 | store 不动，仍存原 `site:bookId`；章节用 `resolvedSite` 抓；**书架按钮、历史标记等 store 比对场景一律读 `route.query.site` / `route.query.bookId`（原值），不读组件 ref `site.value` / `bookId.value`** | 改动最小；store 迁移复杂；mobile 端 `uni.redirectTo` 副作用大（页面刷新丢上下文） |
| Q8a | fallback 并发 | 并行 `Promise.allSettled`，谁先命中用谁 | 规则站搜索 1 次请求开销小；并行快 |
| Q8b | 原 site 超时 | 保留 adapter 默认 15s | DNS/reset 类失败立即抛；hang 住少见；YAGNI |
| Q8c | 原 site 重试 | 不重试 | adapter 内 `withRetry` 已处理；fallback 是另一层 |
| Q9 | 章节进度迁移 | `chapterIndex` 直接套到新源章节列表；越界跳到**最后一章**，不提示 | 盗版同质内容章节顺序高度一致；越界罕见；不加 toast（避免打扰） |
| Q10 | 换源提示 | 自动 fallback 时 `message.info("原源 X 不可用，已从 Y 打开")`；用户主动换源不 toast；全失败弹"尝试其他源"按钮 | info 不打扰；区分自动/主动避免啰嗦 |
| Q11 | 验证 | 单元测试（mock adapter，覆盖 7 分支）+ 手动验收（改 hosts 模拟 sourceA 挂） | 集成测试依赖网络太脆 |
| Q12 | 短路缓存 | 不缓存，每次 lookupBook 都先试原 site | 请求快、失败也快；用户场景低频；TTL/并发更新复杂度高 |

## 3. API 设计

### 3.1 `lookupBook`（composable 层，双端共用）

```ts
// packages/shared/src/novel/composables/useNovel.ts

export interface BookLookupResult {
  /** 实际抓到的 book（章节列表是 resolvedSite 的） */
  book: NovelBook
  /** 原请求 site（URL query 里的，用于 store 比对） */
  requestedSite: string
  /** 实际命中 site（== requestedSite 表示没换源） */
  resolvedSite: string
  /** 是否发生过换源（组件按需 toast） */
  switched: boolean
}

export interface BookLookupHint {
  title: string
  author: string
}

/**
 * 带 fallback 的取书：先试原 site，失败时按 title+author 跨源搜索等价书。
 *
 * 失败链路：
 *   - 原 site 抛错 + 无 hint → 直接 throw（上层走 Q10 的 C 兜底）
 *   - 原 site 抛错 + 有 hint + fallback 全 0 命中 → throw
 *   - 原 site 抛错 + 有 hint + fallback ≥1 命中 → 返回 switched=true
 *
 * 快乐路径（原 site 成功）复用 novel-book-cache（desktop 30min TTL）。
 *
 * 不做的事：
 *   - 不缓存"原 site 不健康"（Q12）
 *   - 不重试原 site（Q8c）
 *   - 不做章节级 fallback（章节 ID 跨源不通用）
 */
export async function lookupBook(
  site: string,
  bookId: string,
  hint?: BookLookupHint,
): Promise<BookLookupResult>
```

**调用约定**：
- 调用方传入的 `site` / `bookId` 来自 URL query（保留原值用于 store 比对）
- 返回的 `book.site` / `book.bookId` 是实际抓取源（用于章节阅读、`book.chapters[i].url`）
- 组件根据 `switched` 决定是否 toast
- **`hint` 来源关键**：URL query 必须额外携带 `title` / `author`（见 §4 调用方改动），详情页 `onMounted` 从 `route.query` 读出来组成 hint 传给 `lookupBook`。**没有 hint → fallback 不触发**（按 Q10 直接 throw）

### 3.2 History store `migrateRecord`（§4.4 用户主动换源依赖）

```ts
// packages/shared/src/novel/stores/novel-history.ts

/**
 * 用户主动换源后，把 history 记录从旧 key (oldSite:oldBookId) 迁移到新 key。
 * 保留 chapterProgressMap，只改 site / bookId / title / author 字段。
 * 如果新 key 已有记录则合并 chapterProgressMap。
 */
migrateRecord(oldSite: string, oldBookId: string, newSite: string, newBookId: string, meta: { title: string, author: string }): void
```

实现要点：
- 读旧记录的 `chapterProgressMap` / `chapterId` / `chapterIndex` / `chapterTitle` / `totalChapters` → 删旧记录 → `upsert` 到新 key
- 如果新 key 已存在，`chapterProgressMap` 做浅合并（新值覆盖旧值）

## 4. 调用方改动清单

### 4.1 router 跳详情页/阅读器补 title/author query（**关键前置**）

所有跳转入口都得带上 `title` + `author`，否则详情页拿不到 hint、fallback 链路开不了。

**重要**：`title` / `author` 含中文、全角符号、空格，必须显式调 `encodeURIComponent`（uni-app `navigateTo` 不自动编码；vue-router `router.push` query 会自动 encode 但显式写更安全，避免特殊字符边界）。

| 调用点 | 现状 | 改后 |
|---|---|---|
| `apps/mobile/src/pages-sub/novel-home/index.vue`（榜单 openBook） | `router.push({ query: { site, bookId } })` | 加 `title: encodeURIComponent(title), author: encodeURIComponent(author)`（来自 `RankBook.title` / `RankBook.author`） |
| `apps/mobile/src/pages-sub/novel-search/index.vue`（搜索结果 click） | `router.push({ query: { site, bookId } })` | 加 `title, author`（来自 `MergedSearchResult.title` / `.author`） |
| mobile 书架 / 历史 list click | `router.push({ query: { site, bookId } })` | 加 `title, author`（来自 store 字段） |
| mobile 历史"继续阅读"→ reader | `navigateTo({ site, bookId, chapter })` | 加 `title, author`（来自 `NovelHistoryItem.title` / `.author`） |
| desktop `Novel.vue` openBook | `router.push({ path: '/novel/detail', query: { site, bookId } })` | 加 `title, author`（来自 `RankBook.title` / `.author`） |
| desktop `NovelSearch.vue` 搜索结果 click | `router.push({ path: '/novel/detail', query: { site, bookId } })` | 加 `title, author`（来自 `MergedSearchResult.title` / `.author`） |
| desktop `NovelShelf.vue` openBook | `router.push({ path: '/novel/detail', query: { site, bookId } })` | 加 `title, author`（来自 `BookshelfItem.title` / `.author`） |
| desktop `NovelHistory.vue` openDetail | `router.push({ path: '/novel/detail', query: { site, bookId } })` | 加 `title, author`（来自 `NovelHistoryItem.title` / `.author`） |
| desktop `NovelHistory.vue` continueRead → reader | `router.push({ path: '/novel/reader', query: { site, bookId, chapterId } })` | 加 `title, author`（来自 `NovelHistoryItem.title` / `.author`） |
| desktop `NovelDetail.vue` startRead → reader | `router.push({ path: '/novel/reader', query: { site, bookId, chapterId } })` | 加 `title, author`（来自 `book.value.title` / `.author`） |

注：URL query 多两个字段对 uni-app APP 端无副作用（不会触发页面刷新）。vue-router 的 `query` 会自动 URL-encode，但显式写 `encodeURIComponent` 保证双端一致。

### 4.2 详情页 / 阅读器 onMounted 改用 lookupBook

| 调用点 | 现状 | 改后 |
|---|---|---|
| `apps/mobile/src/pages-sub/novel-detail/index.vue:156` | `getNovelBookDetail(site, bookId)` | `lookupBook(site, bookId, { title: route.query.title, author: route.query.author })` + switched 时 `uni.showToast` |
| `apps/mobile/src/pages-sub/novel-reader/index.vue:353` | `getNovelBookDetail(site, bookId)` | `lookupBook(site, bookId, hint)` + switched 时 `uni.showToast` |
| desktop `NovelDetail.vue:28` | `loadBook(currentSite.value, bookId)` | `lookupBook(currentSite.value, bookId, hint)` + switched 时 `message.info` |
| desktop `useNovelReader` (`apps/desktop/src/composables/useNovelReader.ts`) | 构造函数参数 `useNovelReader(site, bookId)`，内部 `openChapter` 首次调 `loadBook(site, bookId)` | **重构**：`useNovelReader` 接受 `hint?: BookLookupHint`，首次 `openChapter` 调 `lookupBook(site, bookId, hint)`；暴露 `updateSource(newSite, newBookId)` 方法供 `NovelReader.vue` 在切换后同步内部闭包变量 |

**Desktop `useNovelReader` 重构细节**（C2 修复）：

现状 `useNovelReader(site, bookId)` 的 `site`/`bookId` 是闭包常量，换源后 `openChapter` / `prevChapter` / `nextChapter` / `onScroll` 里的 `getNovelChapterContent(site, bookId, ...)` 和 `historyStore.upsert({ site, bookId, ... })` 用的仍是旧值 → adapter 用错 + history 写错 key。

最小改动：

```ts
// useNovelReader.ts
export function useNovelReader(site: string, bookId: string, hint?: BookLookupHint) {
  // 内部用 ref，支持换源后更新
  const currentSite = ref(site)
  const currentBookId = ref(bookId)
  // ... 所有内部调用改用 currentSite.value / currentBookId.value

  /** 首次/换源后重新查书。组件 onMounted 调一次，换源面板 select 后再调一次。 */
  async function loadBookWithFallback(): Promise<BookLookupResult> {
    // 快乐路径：先试原 site（复用 novel-book-cache）
    // 失败 + 有 hint：走 resolveBookSources fallback
  }

  function updateSource(newSite: string, newBookId: string) {
    currentSite.value = newSite
    currentBookId.value = newBookId
  }

  return { ..., updateSource, currentSite, currentBookId }
}
```

### 4.3 章节阅读时的 site/bookId 同步（**关键**）

换源后 `book.site / book.bookId` 是**新源**的，但组件 ref `site.value / bookId.value` 还是 URL query 来的**原值**。直接调 `getNovelChapterContent(site.value, bookId.value, chapter.id, chapter.url)` 会用错 adapter（sourceA adapter 处理 sourceB URL）。

**修复**：`lookupBook` 返回后立即同步组件 ref：

```ts
const { book, switched } = await lookupBook(site.value, bookId.value, hint)
book.value = book
if (switched) {
  site.value = book.site        // 切到实际命中源
  bookId.value = book.bookId    // 用新源的 bookId 调章节
}
```

**Desktop 端额外步骤**（C1 修复）：desktop 的 `NovelDetail.vue` 现状用 `const bookId = String(route.query.bookId || '')`（plain string），无法在换源后更新。需要改为：

```ts
// NovelDetail.vue — before
const site = String(route.query.site || '')
const bookId = String(route.query.bookId || '')

// NovelDetail.vue — after
const routeSite = String(route.query.site || '')   // 不变，用于 store 比对
const routeBookId = String(route.query.bookId || '') // 不变，用于 store 比对
const currentSite = ref(routeSite)                  // 可随换源变化，用于章节抓取
const currentBookId = ref(routeBookId)              // 可随换源变化，用于章节抓取、下游导航

// lookupBook 返回后：
if (switched) {
  currentSite.value = book.site
  currentBookId.value = book.bookId
}
```

**所有下游导航**（`openCatalog`、`startRead`）必须用 `currentSite.value` / `currentBookId.value`（新值），而 **store 比对**（`isBookmarked`、`getLastChapter`、`toggleBookmark`）必须用 `routeSite` / `routeBookId`（原值）。

注意：`site.value` 改了**不**触发 URL 更新（Q7 store 不动），下次刷新页面仍走 lookupBook 旧源——这是预期行为（如果旧源恢复就用旧源）。

**store 比对源**（关键）：因 §4.3 把组件 ref 改成了新值，**所有 store 比对场景必须读 `route.query.site` / `route.query.bookId`（原值），不读 ref**：

| 场景 | 错误写法（用 ref） | 正确写法（用 route.query） |
|---|---|---|
| 书架"已加入/未加入"判定 | `bookshelf.has(site.value, bookId.value)` → 换源后变 false → 按钮显示"未加入" | `bookshelf.has(route.query.site, route.query.bookId)` → 仍是 true |
| 历史"上次阅读"标记 | 同上 | 同上 |

实施 checklist：grep 组件里所有 `site.value` / `bookId.value` 用法，区分"用于章节抓取（用 ref 新值）" vs "用于 store 比对（用 route.query 原值）"。

### 4.4 用户主动换源（阅读器内"换源"按钮）

| 调用点 | 现状 | 改后 |
|---|---|---|
| `apps/mobile/src/pages-sub/novel-reader/index.vue:122` | `getNovelBookDetail(newSite, newBookId)` | **保持 `getNovelBookDetail` 不走 fallback**（用户主动选源），但成功后**调用 `useNovelHistoryStore().migrateRecord(oldSite, oldBookId, newSite, newBookId, { title, author })`** |
| desktop `useNovelReader` 换源逻辑 | 同上 | 同上：**统一调 `migrateRecord`**（不调 `router.replace`）——desktop 虽然 vue-router 有 `router.replace`，但走 store 改动避免双端分叉 |

**`migrateRecord` 实现**（新增 store 方法，见 §3.2）：
1. 读旧 key `oldSite:oldBookId` 的 `chapterProgressMap` / `chapterId` / `chapterIndex` / `chapterTitle` / `totalChapters`
2. `removeHistory(oldSite, oldBookId)` 删旧记录
3. `upsert({ site: newSite, bookId: newBookId, title, author, chapterId, chapterIndex, chapterTitle, totalChapters, chapterProgressMap })` 写新记录
4. 如果新 key 已有记录，`chapterProgressMap` 浅合并（新值覆盖旧值）

**为什么 mobile 不能用 `router.replace`**：mobile 是 uni-app 路由（不是 vue-router），等价 API 是 `uni.redirectTo`，会**重新加载页面丢阅读器上下文**（已读进度、滚动位置、当前章节）。改 store 是无副作用的纯数据更新。

**Q7 例外说明**：Q7 限定"**自动** fallback 不动 store"。用户主动换源是**显式动作**，是 Q7 的合法例外——用户明确表达了"以后用新源读这本书"的意图，下次书架/历史 click 自然走新源。

### 4.5 hint 来源汇总

| 入口 | title / author 来源 |
|---|---|
| 榜单 openBook | `RankBook.title` / `RankBook.author` |
| 搜索结果 click | `MergedSearchResult.title` / `.author` |
| 书架 click | `BookshelfItem.title` / `.author` |
| 历史 click | `NovelHistoryItem.title` / `.author` |

所有来源都是 store 已有字段，零额外请求。

## 5. 实现要点

### 5.1 `lookupBook` 主流程

**设计决策**：`lookupBook` 的搜索+匹配逻辑**复用**已有的 `resolveBookSources`（`useNovelRanking.ts:107-160`），不重写。`resolveBookSources` 已经做了：
- 并发搜索所有 searchable adapter（限流 2 并发）
- `pickBestMatch` 4 级优先级匹配（精确双匹配 > 标题包含+作者精确 > 仅标题精确 > 仅标题包含）
- 跨源去重 + 打分排序
- 7 天 localStorage 缓存

这比 spec Q3 原来计划的纯 `novelMergeKey` 严格相等更鲁棒（能匹配作者名略有差异的同书），且零额外代码。

**现状提示**：当前 search-capable adapter 只有 `sourceA`（主）+ `sourceB`（唯一 fallback）。`sourceE` 是 `search: false` 不参与 fallback。所以**当前 fallback 池实际只有 1 个源**，Q8a 的"并行"在单 fallback 池下无差别。`Promise.allSettled` 的"先到先用"语义要等未来扩充多 search-capable 源才真正生效。

**Desktop 快乐路径优化**：原 site 成功时优先查 `novel-book-cache`（30min TTL），miss 再调 adapter，避免详情页 ↔ 目录 ↔ 阅读器频繁切换时重复请求。

```ts
// packages/shared/src/novel/composables/useNovel.ts

import { resolveBookSources } from './useNovelRanking'

export async function lookupBook(
  site: string,
  bookId: string,
  hint?: BookLookupHint,
): Promise<BookLookupResult> {
  // 1. 先试原 site（快乐路径）
  try {
    const adapter = requireAdapter(site)
    if (!adapter.getBookDetail) throw new Error(`站点 ${site} 不支持详情查询`)
    // desktop 端此函数会被 novel-book-cache wrapper 包一层；
    // shared 层不做缓存（mobile 无此需求）
    const book = await adapter.getBookDetail(bookId)
    return { book, requestedSite: site, resolvedSite: site, switched: false }
  } catch (e) {
    if (!hint) throw e  // Q10：无 hint 直接抛，上层走 C 兜底
  }

  // 2. 原 site 失败 + 有 hint → 调用 resolveBookSources 跨源搜索
  //    resolveBookSources 内部：并发搜索 → pickBestMatch → 去重排序 → 7 天缓存
  const sources = await resolveBookSources(hint.title, hint.author)
  // 排除原 site（避免同源重试）
  const fallbackSources = sources.filter(s => s.site !== site)

  if (!fallbackSources.length) {
    throw new Error(`所有源均不可用：${site} 失败，fallback 0 命中`)
  }

  // 3. 取第一个候选拉详情
  const best = fallbackSources[0]
  const adapter = requireAdapter(best.site)
  if (!adapter.getBookDetail) {
    throw new Error(`fallback 源 ${best.site} 不支持详情查询`)
  }
  const book = await adapter.getBookDetail(best.bookId)

  return {
    book,
    requestedSite: site,
    resolvedSite: best.site,
    switched: true,
  }
}
```

**为什么用 `resolveBookSources` 而不是手写搜索**：
1. `resolveBookSources` 的 `pickBestMatch` 4 级优先级比纯 `novelMergeKey` 严格相等更鲁棒——同名书在不同源作者字段可能略有差异（如"天下霸唱" vs "天下霸唱 "）
2. 已有 7 天 localStorage 缓存 + 并发限流（2 并发），重复搜索开销极低
3. 跨源去重 + 打分排序逻辑已稳定运行（mobile/desktop 榜单 + 阅读器换源都在用）
4. `resolveBookSources` 接受 `cache` 参数注入，测试时可传 mock cache 绕过真实网络

### 5.2 章节进度迁移（Q9）+ reader 入口 site/bookId 同步

迁移发生在**阅读器入口**（不是详情页），步骤：

1. `lookupBook` 返回 `{ book, switched }` —— book 是新源的，章节列表是 `book.chapters`
2. 同步组件 ref：`if (switched) { site.value = book.site; bookId.value = book.bookId }`（见 §4.3）
   - **Desktop**：调 `useNovelReader` 暴露的 `updateSource(book.site, book.bookId)`（见 §4.2 重构方案）
3. 章节进度读取——**用 `route.query` 里的原 site/bookId**（store 不动）：
   ```ts
   // originalSite/originalBookId 是路由进入时从 route.query 读一次的快照
   // （在 §4.3 ref 同步之前），整个页面生命周期内不变
   const originalSite = route.query.site as string
   const originalBookId = route.query.bookId as string
   const last = useNovelHistoryStore().getLastChapter(originalSite, originalBookId)
   // last = { chapterId, chapterIndex, chapterTitle } | null
   ```
4. `chapterIndex` 套到新源 `book.chapters[chapterIndex]`
5. **越界处理**：`chapterIndex >= book.chapters.length` 时跳到 `book.chapters.length - 1`（最后一章），不提示
6. 用 `book.chapters[idx].url` 调 `getNovelChapterContent(book.site, book.bookId, chapter.id, chapter.url)`——**这里必须用新源的 site/bookId**，否则 adapter 用错
   - **Desktop**：`useNovelReader` 内部 `getNovelChapterContent(currentSite.value, currentBookId.value, ...)`，值已在步骤 2 通过 `updateSource` 同步

注意：mobile 阅读器 `startChapterIndex` 现状是从 URL `opts.chapter` 读的（`apps/mobile/src/pages-sub/novel-reader/index.vue:342`）。换源场景下 URL 里是原源的 chapter 序号，**组件应优先用 `getLastChapter` 的值覆盖 `startChapterIndex`**（如果 last 存在），否则用 URL `opts.chapter`。

### 5.3 全失败兜底（Q10 C 路径）

- `NovelDetail.vue` catch `lookupBook` throw
- 显示空状态 + 按钮"《{hint.title}》在其他源搜索"
- 点击 → `router.push('/novel/search?q=' + encodeURIComponent(hint.title))`

### 5.4 双端统一性

| 层 | mobile | desktop |
|---|---|---|
| adapter（sourceA/sourceE/sourceB） | shared ✓ | shared ✓ |
| composable（lookupBook） | shared ✓ | shared ✓ |
| 网络层 | vite `/__proxy/` 通用转发 | IPC `zplayer:fetch`（白名单已含 sourceA.test / sourceE.test / sourceB.test） |

fallback 改动**只在 composable 层**，双端零差异。

## 6. 测试

### 6.1 单元测试

`packages/shared/src/novel/composables/__tests__/useNovel.test.ts`（新建），mock `getNovelAdapter` / `resolveBookSources`：

| # | 场景 | 期望 |
|---|---|---|
| 1 | 原 site 成功 | `{ switched: false, resolvedSite: site }` |
| 2 | 原 site 抛错 + `resolveBookSources` 返回 ≥1 候选 | `{ switched: true, resolvedSite: sources[0].site }` |
| 3 | 原 site 抛错 + `resolveBookSources` 返回空数组 | throw |
| 4 | 原 site 抛错 + 无 hint | throw（不尝试 fallback） |
| 5 | `resolveBookSources` 第 1 候选与原 site 相同 | 跳过，取第 2 候选（避免同源重试） |
| 6 | fallback 命中但 `chapterIndex >= book.chapters.length` | 阅读器入口应跳到 `book.chapters.length - 1`（验证越界保护逻辑，单独抽函数测试） |

`packages/shared/src/novel/stores/__tests__/novel-history.test.ts`（扩展现有测试文件）：

| # | 场景 | 期望 |
|---|---|---|
| 7 | `migrateRecord` 旧记录 → 新 key（新 key 不存在） | 旧 key 删除，新 key 存在，`chapterProgressMap` 保留 |
| 8 | `migrateRecord` 旧记录 → 新 key（新 key 已存在） | `chapterProgressMap` 浅合并（新值覆盖旧值同 key），旧 key 删除 |
| 9 | `migrateRecord` 旧记录不存在（idempotent） | 不抛错，新 key 不被意外创建 |

mock 要点：
- Mock `resolveBookSources` 返回固定 `NovelSearchResult[]`
- 假 adapter 的 `getBookDetail` 返回固定 `NovelBook`
- 验证 `resolveBookSources` 调用参数（title、author 正确传递）

### 6.2 手动验收 checklist

桌面端 + 移动端各跑一遍：

1. **正常路径**：sourceA 健康时打开书架书 → 不 toast，章节正常读
2. **fallback 触发**：改 hosts 把 `www.sourceA.test` 指到 `127.0.0.1` → 重启 app → 打开同一本书 → toast"原源 sourceA 不可用，已从 sourceB 打开" → 章节正常读
3. **章节进度迁移**：步骤 2 验证 chapterIndex 跨源后仍跳到对应章节（盗版同质内容章节顺序应一致）
4. **全失败兜底**：步骤 2 同时把 sourceB 也指到 127.0.0.1 → 打开书 → 显示"《XXX》在其他源搜索"按钮 → 点击跳搜索页
5. **原 site 恢复**：还原 hosts → 重启 → 打开同一本书 → 不 toast（用原 site）

## 7. 范围外（YAGNI 标记）

- **健康检查 / unhealthy 缓存**（Q12）：每次 lookupBook 都先试原 site。如果未来用户场景高频触发（如批量打开），再加 5 分钟 TTL 的 unhealthy map。
- **`isHealthyHtml` 检测**（Q5）：try-catch 兜底覆盖网络/HTTP 错误。如果未来撞 Cloudflare JS 挑战（200 但内容是挑战页），再加错误页特征检测。
- **章节级 fallback**：章节 ID 跨源完全不通用，标题匹配不可靠。如果未来章节失败率高，再加章节标题模糊匹配。
- **store 自动迁移**（Q7 B 方案）：URL `router.replace` + store key 升级。复杂度高，uni-app APP 端有刷新副作用。A 方案够用。
- **用户主动换源 UI**：阅读器内"换源"按钮已经在 `novel-reader/index.vue:122`，**用户主动操作不 fallback**（用户知道自己点了什么）。换源成功后的 URL/store 同步见 §4.4。
- **跨书 batch lookup**：当前是单本 lookup。如果未来有"批量书架体检"需求，再加 batch API。
- **shared 层 `novel-book-cache` 集成**：desktop 的 `novel-book-cache.ts`（30min TTL 内存缓存）是 desktop-only；mobile 无此需求。`lookupBook` 的 shared 层实现不做缓存——desktop 端在 `NovelDetail.vue` 的调用层包一层 `novel-book-cache`（`loadBook` → 内部调 `lookupBook`）。详见 §5.1 伪代码注释。

## 8. 风险

| 风险 | 缓解 |
|---|---|
| **hint 丢失**（router.push 漏带 title/author） → fallback 不触发 | §4.1 列全所有跳转入口（含 desktop NovelHistory continueRead + NovelDetail startRead）；新增入口必须 PR review 检查 |
| **章节 ref 不同步**（`site.value` 还是原值）→ adapter 用错 | §4.3 lookupBook 返回后立即 `site.value = book.site`；§5.2 步骤 2 强制同步 |
| **Desktop `bookId` 是 plain const，换源后下游导航拼出错位 URL**（C1） | §4.3 加了 `routeBookId`（原值）+ `currentBookId`（ref，可随换源更新）双变量模式；`openCatalog`/`startRead` 用 current 值 |
| **Desktop `useNovelReader` 闭包 site/bookId 不可变，换源后 adapter 用错**（C2） | §4.2 重构方案：`useNovelReader` 内部改用 `ref`，暴露 `updateSource()` |
| **`migrateRecord` 实现错误 → 用户换源后历史丢失或重复** | §3.2 定好契约：删旧 → upsert 新，合并 chapterProgressMap；单元测试覆盖 |
| `novelMergeKey` 归一化不够（特殊符号书名匹配失败） | 已改用 `resolveBookSources` 的 `pickBestMatch`（4 级优先级，比纯严格相等更鲁棒）；单元测试覆盖 `[玄幻]` 前缀、《》包裹、全角空格等场景 |
| `pickBestMatch` 模糊匹配选错书（同名不同作者） | `resolveBookSources` 第 1 优先级是"标题+作者都精确匹配"，只有 fallback 到第 3-4 级才放松作者约束；且只取第 1 候选 + 用户可手动换源 |
| fallback adapter 都不可用（同质规则站全挂） | 全失败兜底跳搜索页（Q10 C） |
| chapterIndex 跨源对应错位（章节顺序差异） | 不修复（Q9 接受）；用户可手动从目录重选 |
| 原 site 偶发抖动误判挂了 | 不缓存（Q12）；下次 lookupBook 仍会试原 site，自然恢复 |
| 用户书架同一本书出现两条记录（原 + 新） | 不动 store（Q7）；书架按钮用 URL 原 key 比对，不会出现"已加入/未加入"混淆 |
| 用户主动换源后下次打开仍走旧源 | §4.4 用户主动换源是 Q7 的合法例外——调 `migrateRecord` 迁移 history key；下次书架/历史 click 走 store 即是新源 |

## 9. 后续可能演进

- 同质规则站候选源扩充（更多镜像），按 PRIORITY 字典排序 fallback 顺序
- 章节标题辅助匹配（chapterTitle + chapterIndex 双重校验，提升迁移精度）
- "原 source 历史 unhealthy 时长"统计（用户感知哪个源最不稳）
- 跨设备书架同步（lookupBook + hint 是天然 cloud-ready 接口）
