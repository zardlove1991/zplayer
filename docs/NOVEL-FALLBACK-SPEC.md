# 小说换源兜底（Novel Cross-Source Fallback）Spec

> 状态：设计已完成，待开发 · 2026-08-04
> 关联代码：`packages/shared/src/novel/composables/useNovel.ts`、`packages/shared/src/novel/adapters/factory.ts`、`apps/desktop/src/views/novel/NovelDetail.vue`、`apps/mobile/src/pages-sub/novel-detail/index.vue`
> 关联适配器：`biquge1.ts`（主）、`zdzn.ts`（备用，无搜索）、`fsshu.ts`（备用，有搜索）
> 前置：biquge345 已挂（Cloudflare CDN IP 被 GFW 间歇封锁 + 国内 DNS 污染），改用 biquge1.com 作为主源；本 spec 解决"主源挂了怎么办"

## 1. 背景与目标

笔趣阁系站点同质但 **bookId 跨源不通用**（同一本《斗破苍穹》在 biquge1 是 `/43/43715/`，在 zdzn 是 `/15/15707/`，在 fsshu 是 `/biquge/275/`）。一旦某源挂掉，用户书架/历史里该源的记录就会变成"点不开"的死链。

**目标**：用户从书架/历史/榜单打开书时，原源失败自动换其他笔趣阁系源；所有源都失败时给用户兜底入口（手动搜）。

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
| Q3 | 匹配标准 | title + author 归一化后**都相等**；单源 ≥1 命中**直接用第一个**；0 命中退 C | 笔趣阁系搜索结果常带 `[玄幻]` 前缀，归一化用 `novelMergeKey`（已有）；多命中不弹候选（YAGNI） |
| Q4 | 触发层 | composable 层包 `lookupBook`；返回 `{ book, switched, requestedSite, resolvedSite }`；全失败 throw → 组件 catch 走 C | adapter 层太隐式；component 层每个调用点都得改 |
| Q5 | 失败检测 | try-catch 任何 throw → fallback | 不加 `isHealthyHtml`（YAGNI；以后撞 Cloudflare JS 挑战再加） |
| Q6 | API 形状 | 新增独立 `lookupBook(site, bookId, hint)`；旧 `getNovelBookDetail` 不动 | 解耦；所有"详情页 onMounted" 走 lookupBook；旧函数留给阅读器内"用户主动换源"等不需要 fallback 的场景 |
| Q7 | store 一致性 | store 不动，仍存原 `site:bookId`；章节用 `resolvedSite` 抓；**书架按钮、历史标记等 store 比对场景一律读 `route.query.site` / `route.query.bookId`（原值），不读组件 ref `site.value` / `bookId.value`** | 改动最小；store 迁移复杂；mobile 端 `uni.redirectTo` 副作用大（页面刷新丢上下文） |
| Q8a | fallback 并发 | 并行 `Promise.allSettled`，谁先命中用谁 | 笔趣阁搜索 1 次请求开销小；并行快 |
| Q8b | 原 site 超时 | 保留 adapter 默认 15s | DNS/reset 类失败立即抛；hang 住少见；YAGNI |
| Q8c | 原 site 重试 | 不重试 | adapter 内 `withRetry` 已处理；fallback 是另一层 |
| Q9 | 章节进度迁移 | `chapterIndex` 直接套到新源章节列表；越界跳到**最后一章**，不提示 | 盗版同质内容章节顺序高度一致；越界罕见；不加 toast（避免打扰） |
| Q10 | 换源提示 | 自动 fallback 时 `message.info("原源 X 不可用，已从 Y 打开")`；用户主动换源不 toast；全失败弹"尝试其他源"按钮 | info 不打扰；区分自动/主动避免啰嗦 |
| Q11 | 验证 | 单元测试（mock adapter，覆盖 7 分支）+ 手动验收（改 hosts 模拟 biquge1 挂） | 集成测试依赖网络太脆 |
| Q12 | 短路缓存 | 不缓存，每次 lookupBook 都先试原 site | 请求快、失败也快；用户场景低频；TTL/并发更新复杂度高 |

## 3. API 设计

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
 * 带 fallback 的取书：先试原 site，失败时按 title+author 在其他
 * search-capable adapter 并行搜索等价书，第一个命中即用。
 *
 * 失败链路：
 *   - 原 site 抛错 + 无 hint → 直接 throw（上层走 Q10 的 C 兜底）
 *   - 原 site 抛错 + 有 hint + fallback 全 0 命中 → throw
 *   - 原 site 抛错 + 有 hint + fallback ≥1 命中 → 返回 switched=true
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

## 4. 调用方改动清单

### 4.1 router 跳详情页/阅读器补 title/author query（**关键前置**）

所有跳转入口都得带上 `title` + `author`，否则详情页拿不到 hint、fallback 链路开不了：

| 调用点 | 现状 | 改后 |
|---|---|---|
| `apps/mobile/src/pages-sub/novel-home/index.vue`（榜单 openBook） | `router.push({ query: { site, bookId } })` | 加 `title, author`（来自 `RankBook.title` / `RankBook.author`） |
| `apps/mobile/src/pages-sub/novel-search/index.vue`（搜索结果 click） | `router.push({ query: { site, bookId } })` | 加 `title, author`（来自 `MergedSearchResult.title` / `.author`） |
| mobile 书架 / 历史 list click | `router.push({ query: { site, bookId } })` | 加 `title, author`（来自 store 字段） |
| desktop `Novel.vue` openBook、`NovelSearch.vue`（搜索结果 click）、`NovelShelf.vue`、`NovelHistory.vue` | 同上 | 同上 |

注：URL query 多两个字段对 uni-app APP 端无副作用（不会触发页面刷新）。

### 4.2 详情页 / 阅读器 onMounted 改用 lookupBook

| 调用点 | 现状 | 改后 |
|---|---|---|
| `apps/mobile/src/pages-sub/novel-detail/index.vue:156` | `getNovelBookDetail(site, bookId)` | `lookupBook(site, bookId, { title: route.query.title, author: route.query.author })` + switched 时 `uni.showToast` |
| `apps/mobile/src/pages-sub/novel-reader/index.vue:353` | `getNovelBookDetail(site, bookId)` | `lookupBook(site, bookId, hint)` + switched 时 `uni.showToast` |
| desktop `useNovelReader` 间接调 | 通过 composable wrapper | wrapper 内改用 `lookupBook` |

### 4.3 章节阅读时的 site/bookId 同步（**关键**）

换源后 `book.site / book.bookId` 是**新源**的，但组件 ref `site.value / bookId.value` 还是 URL query 来的**原值**。直接调 `getNovelChapterContent(site.value, bookId.value, chapter.id, chapter.url)` 会用错 adapter（biquge1 adapter 处理 fsshu URL）。

**修复**：`lookupBook` 返回后立即同步组件 ref：

```ts
const { book, switched } = await lookupBook(site.value, bookId.value, hint)
book.value = book
if (switched) {
  site.value = book.site        // 切到实际命中源
  bookId.value = book.bookId    // 用新源的 bookId 调章节
}
```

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
| `apps/mobile/src/pages-sub/novel-reader/index.vue:122` | `getNovelBookDetail(newSite, newBookId)` | **保持 `getNovelBookDetail` 不走 fallback**（用户主动选源），但成功后**更新 `useNovelHistoryStore` 里这条记录的 `site` / `bookId` / `title` / `author` 字段**为 newSite/newBookId/...（如有对应记录；如无说明用户还没读过这本书，不强写） |
| desktop `useNovelReader` 同位置 | 同上 | 同上：**统一更新 history store**（不调 `router.replace`）——desktop 虽然 vue-router 有 `router.replace`，但走 store 改动避免双端分叉 |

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

**现状提示**：当前 search-capable adapter 只有 `biquge1`（主）+ `fsshu`（唯一 fallback）。`zdzn` 是 `search: false` 不参与 fallback。所以**当前 fallback 池实际只有 1 个源**，Q8a 的"并行 vs 串行"在单 fallback 池下无差别。`Promise.allSettled` 的"先到先用"语义要等未来扩充多 search-capable 源才真正生效。

```ts
export async function lookupBook(site, bookId, hint) {
  // 1. 先试原 site
  try {
    const book = await requireAdapter(site).getBookDetail!(bookId)
    return { book, requestedSite: site, resolvedSite: site, switched: false }
  } catch (e) {
    if (!hint) throw e  // Q10：无 hint 直接抛，上层走 C
  }

  // 2. 原 site 失败 + 有 hint → 并行 fallback
  //    Promise.allSettled 等所有 settle 后取首个 fulfilled——技术上不是
  //    "先到先用"（要等最慢的也结束），但单 fallback 池下无差异；未来多源时
  //    若真要 race，改成 Promise.race + AbortController 主动取消慢的。
  const fallbacks = getAllNovelAdapters()
    .filter(a => a.key !== site && a.capabilities.search && a.capabilities.detail)

  const settled = await Promise.allSettled(
    fallbacks.map(async (adapter) => {
      const books = await adapter.search!(hint.title)
      // 归一化匹配（去 [玄幻] 前缀、去《》、去空白 —— 复用 novelMergeKey）
      // 搜索结果偶发 author 字段缺失（biquge1 listing 异常时），任一 author 为空
      // 就退到 title-only 比对，避免明明同书却因 author 缺字段判 0 命中
      const match = books.find((b) => {
        const bothHaveAuthor = b.author && hint.author
        return bothHaveAuthor
          ? novelMergeKey(b.title, b.author) === novelMergeKey(hint.title, hint.author)
          : novelMergeKey(b.title, '') === novelMergeKey(hint.title, '')
      })
      if (!match) return null
      return adapter.getBookDetail!(match.bookId)  // 命中后立即拉详情
    }),
  )

  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value) {
      return {
        book: r.value,
        requestedSite: site,
        resolvedSite: r.value.site,
        switched: true,
      }
    }
  }

  throw new Error(`所有源均不可用：${site} 失败，fallback 0 命中`)
}
```

### 5.2 章节进度迁移（Q9）

迁移发生在**阅读器入口**（不是详情页），步骤：

1. `lookupBook` 返回 `{ book, switched }` —— book 是新源的，章节列表是 `book.chapters`
2. 同步组件 ref：`if (switched) { site.value = book.site; bookId.value = book.bookId }`（见 §4.3）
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

注意：mobile 阅读器 `startChapterIndex` 现状是从 URL `opts.chapter` 读的（`apps/mobile/src/pages-sub/novel-reader/index.vue:342`）。换源场景下 URL 里是原源的 chapter 序号，**组件应优先用 `getLastChapter` 的值覆盖 `startChapterIndex`**（如果 last 存在），否则用 URL `opts.chapter`。

### 5.3 全失败兜底（Q10 C 路径）

- `NovelDetail.vue` catch `lookupBook` throw
- 显示空状态 + 按钮"《{hint.title}》在其他源搜索"
- 点击 → `router.push('/novel/search?q=' + encodeURIComponent(hint.title))`

### 5.4 双端统一性

| 层 | mobile | desktop |
|---|---|---|
| adapter（biquge1/zdzn/fsshu） | shared ✓ | shared ✓ |
| composable（lookupBook） | shared ✓ | shared ✓ |
| 网络层 | vite `/__proxy/` 通用转发 | IPC `zplayer:fetch`（白名单已含 biquge1.com / zdzn.net / fsshu.net） |

fallback 改动**只在 composable 层**，双端零差异。

## 6. 测试

### 6.1 单元测试

`packages/shared/src/novel/composables/__tests__/useNovel.test.ts`（新建），mock `getNovelAdapter` / `getAllNovelAdapters`：

| # | 场景 | 期望 |
|---|---|---|
| 1 | 原 site 成功 | `{ switched: false, resolvedSite: site }` |
| 2 | 原 site 抛错 + 单 fallback 命中 | `{ switched: true, resolvedSite: fallbackKey }` |
| 3 | 原 site 抛错 + 多 fallback 并行，2 个命中 | 按 `fallbacks` 数组顺序取首个 fulfilled（`Promise.allSettled` 等所有 settle，**非真"先到先用"**；多 fallback 池下若需 race 要改 `Promise.race` + AbortController） |
| 4 | 原 site 抛错 + fallback 全 0 命中 | throw |
| 5 | 原 site 抛错 + 无 hint | throw（不尝试 fallback） |
| 6 | 原 site 抛错 + title 匹配但 author 不等 | 不算命中，继续试下一个 adapter |
| 7 | fallback 命中但 `chapterIndex >= book.chapters.length` | 阅读器入口应跳到 `book.chapters.length - 1`（验证越界保护逻辑，单独抽函数测试） |

mock 要点：
- 假 adapter 实现 `search` 返回固定结果数组
- 假 adapter 的 `getBookDetail` 返回固定 `NovelBook`
- 验证 `novelMergeKey` 归一化（带 `[玄幻]` 前缀的 title 仍能匹配）

### 6.2 手动验收 checklist

桌面端 + 移动端各跑一遍：

1. **正常路径**：biquge1 健康时打开书架书 → 不 toast，章节正常读
2. **fallback 触发**：改 hosts 把 `www.biquge1.com` 指到 `127.0.0.1` → 重启 app → 打开同一本书 → toast"原源 biquge1 不可用，已从 fsshu 打开" → 章节正常读
3. **章节进度迁移**：步骤 2 验证 chapterIndex 跨源后仍跳到对应章节（盗版同质内容章节顺序应一致）
4. **全失败兜底**：步骤 2 同时把 fsshu 也指到 127.0.0.1 → 打开书 → 显示"《XXX》在其他源搜索"按钮 → 点击跳搜索页
5. **原 site 恢复**：还原 hosts → 重启 → 打开同一本书 → 不 toast（用原 site）

## 7. 范围外（YAGNI 标记）

- **健康检查 / unhealthy 缓存**（Q12）：每次 lookupBook 都先试原 site。如果未来用户场景高频触发（如批量打开），再加 5 分钟 TTL 的 unhealthy map。
- **`isHealthyHtml` 检测**（Q5）：try-catch 兜底覆盖网络/HTTP 错误。如果未来撞 Cloudflare JS 挑战（200 但内容是挑战页），再加错误页特征检测。
- **章节级 fallback**：章节 ID 跨源完全不通用，标题匹配不可靠。如果未来章节失败率高，再加章节标题模糊匹配。
- **store 自动迁移**（Q7 B 方案）：URL `router.replace` + store key 升级。复杂度高，uni-app APP 端有刷新副作用。A 方案够用。
- **用户主动换源 UI**：阅读器内"换源"按钮已经在 `novel-reader/index.vue:122`，**用户主动操作不 fallback**（用户知道自己点了什么）。换源成功后的 URL/store 同步见 §4.4。
- **跨书 batch lookup**：当前是单本 lookup。如果未来有"批量书架体检"需求，再加 batch API。

## 8. 风险

| 风险 | 缓解 |
|---|---|
| **hint 丢失**（router.push 漏带 title/author） → fallback 不触发 | §4.1 列全所有跳转入口；新增入口必须 PR review 检查 |
| **章节 ref 不同步**（`site.value` 还是原值）→ adapter 用错 | §4.3 lookupBook 返回后立即 `site.value = book.site`；§5.2 步骤 2 强制同步 |
| `novelMergeKey` 归一化不够（特殊符号书名匹配失败） | 单元测试覆盖 `[玄幻]` 前缀、《》包裹、全角空格等场景 |
| fallback adapter 都不可用（笔趣阁系全挂） | 全失败兜底跳搜索页（Q10 C） |
| chapterIndex 跨源对应错位（章节顺序差异） | 不修复（Q9 接受）；用户可手动从目录重选 |
| 原 site 偶发抖动误判挂了 | 不缓存（Q12）；下次 lookupBook 仍会试原 site，自然恢复 |
| 用户书架同一本书出现两条记录（原 + 新） | 不动 store（Q7）；书架按钮用 URL 原 key 比对，不会出现"已加入/未加入"混淆 |
| 用户主动换源后下次打开仍走旧源 | §4.4 用户主动换源是 Q7 的合法例外——更新 `useNovelHistoryStore` 里这条记录的 `site` / `bookId` / `title` / `author` 为新源值；下次书架/历史 click 走 store 即是新源 |

## 9. 后续可能演进

- 笔趣阁系候选源扩充（更多镜像），按 PRIORITY 字典排序 fallback 顺序
- 章节标题辅助匹配（chapterTitle + chapterIndex 双重校验，提升迁移精度）
- "原 source 历史 unhealthy 时长"统计（用户感知哪个源最不稳）
- 跨设备书架同步（lookupBook + hint 是天然 cloud-ready 接口）
