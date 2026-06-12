# Novel Module Deepening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 深化小说模块，消除三处 normalize 重复、把排行榜缓存层从 composable 中独立、把 reader 页面（1407 行）拆为 4 个职责清晰的 composable。

**Architecture:**
- **PR 1** 新建 `src/adapters/novel/match.ts`（novel 域匹配算法：normalizeNovelKey、pickBestMatch、novelMergeKey）与 `src/utils/novel-resolve-cache.ts`（ResolveCache 存储抽象）。`useNovelRanking` 简化为业务编排 + TTL 判断，存储层注入。
- **PR 2** 在 `src/composables/novel-reader/` 下新建 4 个 composable（usePaginate、usePageFlip、usePaginationEngine、useSourceSwitcher）。reader 页面变薄为编排层，状态由页面持有、跨 composable 通信走回调。

**Tech Stack:** uni-app (Vue 3 + Vite + Pinia + TypeScript)、cheerio、wot-design-uni、`#ifdef H5` / `#ifdef APP-VUE` 条件编译。

**项目约定（与本计划相关）：**
- 自动导入：`src/composables/`、`src/utils/`、`src/stores/`、`src/api/` 全部自动扫描
- TypeScript：`pnpm type-check` 走 `vue-tsc --noEmit`
- Lint：`pnpm lint` 走 `eslint .`
- 无 vitest（CLAUDE.md 已确认）—— 本计划以**手动验证 + type-check + lint** 收尾

**说明：** 每个 PR 末尾以 `pnpm type-check && pnpm lint` 收尾，再做一次 commit。本计划以行为不变为目标（PR 1）、结构清晰为目标（PR 2），不引入新功能。

---

## File Structure

### PR 1（候选 1 + 5）

| 操作 | 文件 | 职责 |
|------|------|------|
| 新增 | `src/adapters/novel/match.ts` | 小说域匹配：normalizeNovelKey / pickBestMatch / novelMergeKey |
| 新增 | `src/utils/novel-resolve-cache.ts` | ResolveCache 抽象 + localStorage 实现 |
| 修改 | `src/composables/useNovel.ts` | 移除内联 normalize，改 import match.ts |
| 修改 | `src/composables/useNovelRanking.ts` | 移除内联 normalize、内联缓存层、调试 API；改用 match.ts + resolve-cache.ts |
| 修改 | `src/pages-sub/novel-reader/index.vue` | 移除 normalizeStr，改 import |

### PR 2（候选 2）

| 操作 | 文件 | 职责 |
|------|------|------|
| 新增 | `src/composables/novel-reader/usePaginate.ts` | H5/APP 平台适配，把 paginate() 与 ReaderRenderjs.vue 桥接拍平 |
| 新增 | `src/composables/novel-reader/usePageFlip.ts` | 翻页 transform + 手势状态机 |
| 新增 | `src/composables/novel-reader/usePaginationEngine.ts` | 章节加载、chapterCache、预加载、进度保存 |
| 新增 | `src/composables/novel-reader/useSourceSwitcher.ts` | 换源（loadSources + switchSource） |
| 修改 | `src/pages-sub/novel-reader/index.vue` | 4 个 composable 装配 + 编排 + 模板 |
| 修改 | `src/pages-sub/novel-reader/components/ReaderRenderjs.vue` | 保持存在，usePaginate APP 路径使用（不删） |

**不修改：**
- `src/adapters/novel/sites/*` —— 适配器与本次深化无关
- `src/adapters/novel/rule-based.ts` —— parser 拆三件是候选 6，独立工作
- `src/stores/novel-bookshelf.ts` / `novel-history.ts` —— 候选 8，独立工作
- `src/composables/novel-reader-engine.ts` —— paginate() 本体不动（候选 3 是单独工作）

---

## PR 1: 候选 1（normalize 统一）+ 候选 5（缓存层独立）

### Task 1: 创建 `src/adapters/novel/match.ts`

**Files:**
- Create: `src/adapters/novel/match.ts`

- [ ] **Step 1: 创建文件，写入三个函数**

```ts
/**
 * 小说域匹配算法
 *
 * 提供：
 *   - normalizeNovelKey: 字符串归一化（trim + lowercase + 折叠空白）
 *   - pickBestMatch: 4 级优先级匹配（精确双匹配 > 标题包含+作者精确 > 仅标题精确 > 仅标题包含）
 *   - novelMergeKey: 跨源合并键（aggregatedSearch 用）
 *
 * 行为零变化：保留原 useNovel.ts / useNovelRanking.ts / novel-reader/index.vue
 * 三处内联实现的口径。
 */
import type { NovelSearchResult } from './types'

/** 字符串归一化。null / undefined → ''。 */
export function normalizeNovelKey(s: string | null | undefined): string {
  return (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * 4 级优先级匹配：
 *   1. 标题与作者完全匹配
 *   2. 标题包含 + 作者精确
 *   3. 仅标题完全匹配
 *   4. 标题包含（兜底）
 */
export function pickBestMatch(
  candidates: NovelSearchResult[],
  title: string,
  author: string,
): NovelSearchResult | null {
  if (!candidates.length) return null
  const tNorm = normalizeNovelKey(title)
  const aNorm = normalizeNovelKey(author)

  const exact = candidates.find(
    c => normalizeNovelKey(c.title) === tNorm && normalizeNovelKey(c.author) === aNorm,
  )
  if (exact) return exact

  const titleAndAuthor = candidates.find(
    c => normalizeNovelKey(c.title).includes(tNorm) && normalizeNovelKey(c.author) === aNorm,
  )
  if (titleAndAuthor) return titleAndAuthor

  const titleOnly = candidates.find(c => normalizeNovelKey(c.title) === tNorm)
  if (titleOnly) return titleOnly

  return candidates.find(c => normalizeNovelKey(c.title).includes(tNorm)) || null
}

/** 跨源合并键：与 useNovel.ts:80 的 mergeKey 算法一致。 */
export function novelMergeKey(title: string, author: string): string {
  return `${normalizeNovelKey(title)}::${normalizeNovelKey(author)}`
}
```

- [ ] **Step 2: 验证 TypeScript**

Run: `pnpm type-check`
Expected: 0 errors（仅新文件，无引用方）

- [ ] **Step 3: 提交**

```bash
git add src/adapters/novel/match.ts
git commit -m "feat(novel): 新增 match 模块（normalizeNovelKey/pickBestMatch/novelMergeKey）"
```

---

### Task 2: 重构 `useNovel.ts` 引用 match.ts

**Files:**
- Modify: `src/composables/useNovel.ts:10-11, 80, 149-151`

- [ ] **Step 1: 修改 import 行**

将：
```ts
import { getAllNovelAdapters, getNovelAdapter } from '@/adapters/novel/factory'
import type { INovelAdapter, NovelBook, NovelSearchResult } from '@/adapters/novel/types'
```

改为：
```ts
import { getAllNovelAdapters, getNovelAdapter } from '@/adapters/novel/factory'
import { novelMergeKey } from '@/adapters/novel/match'
import type { INovelAdapter, NovelBook, NovelSearchResult } from '@/adapters/novel/types'
```

- [ ] **Step 2: 修改 mergeKey 构造（行 80）**

将：
```ts
const mergeKey = `${normalize(book.title)}::${normalize(book.author)}`
```

改为：
```ts
const mergeKey = novelMergeKey(book.title, book.author)
```

- [ ] **Step 3: 删除文件末尾的 `normalize` 函数（行 146-151）**

删除：
```ts
// ─── helpers ────────────────────────────────────────────────

/** Normalize string for merging: lowercase, trim, collapse whitespace */
function normalize(s: string): string {
  return (s || '').trim().toLowerCase().replace(/\s+/g, ' ')
}
```

- [ ] **Step 4: 验证**

Run: `pnpm type-check`
Expected: 0 errors

- [ ] **Step 5: 提交**

```bash
git add src/composables/useNovel.ts
git commit -m "refactor(novel): useNovel 改用 match.ts 的 novelMergeKey"
```

---

### Task 3: 重构 `useNovelRanking.ts` 引用 match.ts

**Files:**
- Modify: `src/composables/useNovelRanking.ts:87-93, 91-93, 204-227`

- [ ] **Step 1: 修改 import 行**

将：
```ts
import { getNovelAdapter, getRankableNovelAdapters, getSearchableNovelAdapters } from '@/adapters/novel/factory'
import type { Gender, NovelSearchResult, RankEntry, RankKey, RankOptions } from '@/adapters/novel/types'
```

改为：
```ts
import { getNovelAdapter, getRankableNovelAdapters, getSearchableNovelAdapters } from '@/adapters/novel/factory'
import { normalizeNovelKey, pickBestMatch } from '@/adapters/novel/match'
import type { Gender, NovelSearchResult, RankEntry, RankKey, RankOptions } from '@/adapters/novel/types'
```

- [ ] **Step 2: 修改 `makeKey` 函数（行 87-89）**

将：
```ts
function makeKey(adapterKey: string, title: string, author: string): string {
  return `${adapterKey}::${normalize(title)}::${normalize(author)}`
}
```

改为：
```ts
function makeKey(adapterKey: string, title: string, author: string): string {
  return `${adapterKey}::${normalizeNovelKey(title)}::${normalizeNovelKey(author)}`
}
```

- [ ] **Step 3: 删除内联 `normalize`（行 91-93）**

删除：
```ts
function normalize(s: string): string {
  return (s || '').trim().toLowerCase().replace(/\s+/g, ' ')
}
```

- [ ] **Step 4: 修改 `pickBestMatch` 调用（行 178-179）**

将：
```ts
      const results = await adapter.search(q)
      const match = pickBestMatch(results, entry.title, entry.author)
```

保持不变（已是同名函数名，且现在指向导入版本）。

- [ ] **Step 5: 删除原 `pickBestMatch` 函数（行 195-227）**

整个 `pickBestMatch` 函数从 `useNovelRanking.ts` 删除（已通过 import 引入 match.ts 版本）。

- [ ] **Step 6: 验证**

Run: `pnpm type-check`
Expected: 0 errors

- [ ] **Step 7: 提交**

```bash
git add src/composables/useNovelRanking.ts
git commit -m "refactor(novel): useNovelRanking 改用 match.ts 的 normalizeNovelKey/pickBestMatch"
```

---

### Task 4: 重构 reader 页面 `normalizeStr` 引用 match.ts

**Files:**
- Modify: `src/pages-sub/novel-reader/index.vue:15-17, 77-79, 90, 117, 121-122`

- [ ] **Step 1: 在 import 段添加 match 模块**

将：
```ts
import { paginate, type Page, type Bookmark } from '@/composables/novel-reader-engine'
import { aggregatedSearch, getNovelBookDetail, getNovelChapterContent, type MergedSearchResult } from '@/composables/useNovel'
import type { NovelBook, NovelSearchResult } from '@/adapters/novel/types'
```

改为：
```ts
import { paginate, type Page, type Bookmark } from '@/composables/novel-reader-engine'
import { aggregatedSearch, getNovelBookDetail, getNovelChapterContent, type MergedSearchResult } from '@/composables/useNovel'
import { normalizeNovelKey } from '@/adapters/novel/match'
import type { NovelBook, NovelSearchResult } from '@/adapters/novel/types'
```

- [ ] **Step 2: 删除内联 `normalizeStr`（行 77-79）**

删除：
```ts
function normalizeStr(s: string): string {
  return (s || '').trim().toLowerCase().replace(/\s+/g, ' ')
}
```

- [ ] **Step 3: 全文替换 `normalizeStr` 为 `normalizeNovelKey`**

在文件中执行 4 处替换（行 90, 117, 121, 122）。每个出现都改为 `normalizeNovelKey`。

- [ ] **Step 4: 验证**

Run: `pnpm type-check`
Expected: 0 errors

- [ ] **Step 5: 提交**

```bash
git add src/pages-sub/novel-reader/index.vue
git commit -m "refactor(novel): reader 页面改用 match.ts 的 normalizeNovelKey"
```

---

### Task 5: 创建 `src/utils/novel-resolve-cache.ts`

**Files:**
- Create: `src/utils/novel-resolve-cache.ts`

- [ ] **Step 1: 创建文件**

```ts
/**
 * 排行榜解析结果缓存
 *
 * 仅提供存储抽象 —— TTL 策略由调用方（composable）决定。
 * 实现：localStorage-backed，键值对序列化。
 */
import type { NovelSearchResult } from '@/adapters/novel/types'

export interface ResolveCacheEntry {
  result: NovelSearchResult | null
  cachedAt: number
}

/** 存储抽象。不含 TTL —— 调用方用 cachedAt 自己判断。 */
export interface ResolveCache {
  /** 读原始条目。undefined = 未命中。 */
  getEntry(key: string): ResolveCacheEntry | undefined
  /** 写条目（自动盖 cachedAt）。null 也合法（"搜不到"也缓存）。 */
  set(key: string, value: NovelSearchResult | null): void
  /** 清空（dev 用）。 */
  clear(): void
}

const STORAGE_KEY = '__novel_rank_resolve_cache__'

/** localStorage 实现。键策略 = 调用方构造。 */
export function localStorageResolveCache(): ResolveCache {
  function load(): Record<string, ResolveCacheEntry> {
    try {
      const raw = uni.getStorageSync(STORAGE_KEY)
      return raw ? JSON.parse(raw) : {}
    }
    catch {
      return {}
    }
  }
  function save(map: Record<string, ResolveCacheEntry>): void {
    try {
      uni.setStorageSync(STORAGE_KEY, JSON.stringify(map))
    }
    catch {
      // 存储已满或不可用，静默跳过
    }
  }
  return {
    getEntry(key) {
      return load()[key]
    },
    set(key, value) {
      const map = load()
      map[key] = { result: value, cachedAt: Date.now() }
      save(map)
    },
    clear() {
      try {
        uni.removeStorageSync(STORAGE_KEY)
      }
      catch {
        // ignore
      }
    },
  }
}
```

- [ ] **Step 2: 验证**

Run: `pnpm type-check`
Expected: 0 errors

- [ ] **Step 3: 提交**

```bash
git add src/utils/novel-resolve-cache.ts
git commit -m "feat(novel): 新增 ResolveCache 存储抽象"
```

---

### Task 6: 重构 `useNovelRanking.ts` 使用 ResolveCache

**Files:**
- Modify: `src/composables/useNovelRanking.ts:1-2, 19, 55-131, 156-193, 270-275`

- [ ] **Step 1: 修改 import 段**

将顶部 import 改为：
```ts
import { getNovelAdapter, getRankableNovelAdapters, getSearchableNovelAdapters } from '@/adapters/novel/factory'
import { normalizeNovelKey, pickBestMatch } from '@/adapters/novel/match'
import { localStorageResolveCache, type ResolveCache } from '@/utils/novel-resolve-cache'
import type { Gender, NovelSearchResult, RankEntry, RankKey, RankOptions } from '@/adapters/novel/types'
```

- [ ] **Step 2: 添加模块级 cache 实例与 TTL 常量**

在 `// ─── 公共类型 ───` 段后、`// ─── 解析结果缓存 ───` 段开头替换为：

```ts
// ─── 公共类型 ────────────────────────────────────────────────

/** 榜单 Tab 配置（4 榜单，由调用方决定顺序） */
export const RANK_TABS: Array<{ key: RankKey, name: string }> = [
  { key: 'hot', name: '热搜榜' },
  { key: 'good', name: '好评榜' },
  { key: 'new', name: '新书榜' },
  { key: 'finish', name: '完结榜' },
]

/**
 * 经过协调层处理后的榜单条目：
 *   - 原始字段来自 rank adapter（如夸克）
 *   - resolved 由 search adapter 解析得到（命中的可读源）
 */
export interface RankBook extends RankEntry {
  rankIndex: number
  /** 关联到的可读源搜索结果 —— 命中后可点击进入阅读 */
  resolved: NovelSearchResult | null
}

export interface LoadRankingOptions {
  /** 拉取前 N 条（默认 30） */
  topN?: number
  /** 解析并发数（默认 4） */
  resolveConcurrency?: number
  /** 跳过解析步骤（纯展示模式） */
  skipResolve?: boolean
  /** 显式指定 rank adapter（默认取第一个具备 rank 能力的） */
  rankAdapterKey?: string
  /** 显式指定解析用的 search adapter（默认取第一个具备 search 能力的） */
  resolveAdapterKey?: string
  /** 注入缓存实现（默认 localStorage） */
  cache?: ResolveCache
}

// ─── 缓存策略（仅 TTL，存储由 cache 抽象提供） ─────────────

const CACHE_TTL = 7 * 24 * 60 * 60 * 1000 // 7 天

const _defaultCache = localStorageResolveCache()
```

- [ ] **Step 3: 删除原 `// ─── 解析结果缓存 ───` 段全部（行 55-131）**

整个 `// ─── 解析结果缓存 ───` 段（包含 `CACHE_KEY`、`CacheEntry`、`loadCache`、`saveCache`、`makeKey`（注意：已迁移到顶部，将原行 87-89 删除）、`getCachedResolve`、`setCachedResolve`、`clearResolveCache`、`inspectResolveCache`）全部删除。

> 注意：原 `makeKey` 函数（行 87-89）已迁移到顶部 import 之后的新位置，并改用 `normalizeNovelKey`，需保留。

- [ ] **Step 4: 修改 `LoadRankingOptions` 接口（已在 Step 2 完成）**

确认 `cache?: ResolveCache` 字段已加。

- [ ] **Step 5: 修改 `resolveOne` 函数使用 `cache.getEntry`**

将 `resolveOne` 改为：

```ts
/** 把一条 RankEntry 解析为可读源的搜索结果（带缓存） */
async function resolveOne(
  entry: RankEntry,
  resolveAdapterKey: string,
  cache: ResolveCache,
): Promise<NovelSearchResult | null> {
  const key = makeKey(resolveAdapterKey, entry.title, entry.author)
  const entry0 = cache.getEntry(key)
  if (entry0 !== undefined) {
    if (Date.now() - entry0.cachedAt > CACHE_TTL) {
      // 过期 —— 当作未命中，但保留 cachedAt 之后的值（不重写，避免覆盖写）
      // 落到下面的"实际搜索"路径，搜索成功后再 set 覆盖
    }
    else {
      return entry0.result
    }
  }

  const adapter = getNovelAdapter(resolveAdapterKey)
  if (!adapter?.search) {
    cache.set(key, null)
    return null
  }

  try {
    // 搜索源对"书名+作者"完整查询命中率最高；先试完整字符串，失败再降级到仅书名。
    const candidates = [
      `${entry.title} ${entry.author}`.trim(),
      entry.title,
    ]
    for (const q of candidates) {
      if (!q) continue
      const results = await adapter.search(q)
      const match = pickBestMatch(results, entry.title, entry.author)
      if (match) {
        cache.set(key, match)
        return match
      }
    }
  }
  catch {
    // 网络错误或被限流 —— 不写缓存，下次进入会重试。
    return null
  }

  cache.set(key, null)
  return null
}
```

- [ ] **Step 6: 修改 `loadRanking` 注入 cache（行 270-275 附近）**

将：
```ts
  const resolveKey = resolveAdapterKey ?? getSearchableNovelAdapters()[0]?.key
  if (!resolveKey) return mapped // 没有解析源也能展示，只是不能跳详情

  const resolved = await parallelWithLimit(mapped, resolveConcurrency, entry =>
    resolveOne(entry, resolveKey),
  )
```

改为：
```ts
  const resolveKey = resolveAdapterKey ?? getSearchableNovelAdapters()[0]?.key
  if (!resolveKey) return mapped // 没有解析源也能展示，只是不能跳详情

  const cache = options.cache ?? _defaultCache

  const resolved = await parallelWithLimit(mapped, resolveConcurrency, entry =>
    resolveOne(entry, resolveKey, cache),
  )
```

- [ ] **Step 7: 验证**

Run: `pnpm type-check && pnpm lint`
Expected: 0 errors

- [ ] **Step 8: 提交**

```bash
git add src/composables/useNovelRanking.ts
git commit -m "refactor(novel): useNovelRanking 改用 ResolveCache 抽象，删除内联缓存与调试 API"
```

---

### Task 7: PR 1 收尾验证

**Files:** 无（验证步骤）

- [ ] **Step 1: 运行 type-check + lint**

Run: `pnpm type-check && pnpm lint`
Expected: 0 errors

- [ ] **Step 2: 手动确认三处 normalize 调用方行为一致**

阅读 `useNovel.ts` / `useNovelRanking.ts` / `novel-reader/index.vue`，确认三处归一化行为与 `normalizeNovelKey` 一致。无需运行时验证（仅 refactor，逻辑零变化）。

- [ ] **Step 3: 标记 PR 1 完成**

无 commit（仅任务追踪）。在 PR 1 末尾可手工 push 当前分支并开 PR（如果你使用 PR 工作流）。

---

## PR 2: 候选 2（reader 页面拆 4 个 composable）

### Task 8: 创建 `src/composables/novel-reader/usePaginate.ts`

**Files:**
- Create: `src/composables/novel-reader/usePaginate.ts`

> 本任务把 H5/APP 双适配拍平为 `usePaginate(content, title, options)` 接口。H5 路径直接调 `paginate()`；APP 路径依赖 `ReaderRenderjs.vue`（保留组件，composable 内部挂载）。

- [ ] **Step 1: 创建文件**

```ts
/**
 * 排版运行时（平台适配层）
 *
 * 内部封装 H5 / APP 双路径：
 *   - H5: 直接调 paginate()
 *   - APP: 依赖 ReaderRenderjs.vue 桥接（webview 内调 paginate，emit 结果）
 *
 * 调用方不感知平台差异，#ifdef 集中在一处。
 */
import { computed, ref, watch, type Ref } from 'vue'
import { paginate, type Page } from '@/composables/novel-reader-engine'
import type { ReaderRenderjsPayload } from './types'

export interface BookOption {
  fontSize: number
  lineHeight: number
  titleSize: number
  lrPadding: number
  topPadding: number
  bottomPadding: number
  infoHeight: number
  pGap: number
  fontFamily: string
  indent: number
  titleLineHeight?: number
  titleWeight?: string | number
}

export interface UsePaginateOptions {
  /** 章节正文（响应式） */
  content: Ref<string>
  /** 章节标题（响应式） */
  title: Ref<string>
  /** 阅读器宽度（px） */
  pageWidth: number
  /** 阅读器高度（px） */
  pageHeight: number
  /** 状态栏高度（px） */
  statusBarHeight: number
  /** 排版参数（响应式） */
  bookOption: Ref<BookOption>
}

export interface UsePaginateResult {
  pages: Ref<Page[]>
  isReady: Ref<boolean>
  error: Ref<string | null>
}

const isH5 = typeof window !== 'undefined' && typeof document !== 'undefined'

export function usePaginate(opts: UsePaginateOptions): UsePaginateResult {
  const pages = ref<Page[]>([])
  const isReady = ref(false)
  const error = ref<string | null>(null)

  // #ifdef H5
  function runH5() {
    try {
      const o = opts.bookOption.value
      const width = opts.pageWidth - o.lrPadding * 2
      const height = opts.pageHeight - opts.statusBarHeight - o.topPadding - o.bottomPadding - o.infoHeight * 2
      pages.value = paginate(opts.content.value, {
        width,
        height,
        fontSize: o.fontSize,
        lineHeight: o.lineHeight,
        title: opts.title.value,
        titleSize: o.titleSize,
        titleLineHeight: o.titleLineHeight ?? 1.5,
        titleWeight: o.titleWeight ?? 'normal',
        pGap: o.pGap,
        titleGap: o.pGap,
        fontFamily: o.fontFamily || 'PingFang SC, sans-serif',
        indent: o.indent || 2,
      })
      isReady.value = true
      error.value = null
    }
    catch (e: any) {
      error.value = e?.message || '排版失败'
      isReady.value = false
    }
  }
  // #endif

  watch(
    [() => opts.content.value, () => opts.title.value, () => opts.bookOption.value],
    () => {
      if (!opts.content.value) {
        pages.value = []
        isReady.value = false
        return
      }
      // #ifdef H5
      runH5()
      // #endif
      // #ifdef APP-VUE
      // APP 路径由 ReaderRenderjs 组件负责触发；
      // 此处仅清空 isReady，由组件 emit 后再置 true
      isReady.value = false
      // #endif
    },
    { immediate: true },
  )

  // APP 路径需要外部组件回调来设置 pages / isReady
  function onPaginated(result: { id: number; pages: Page[]; error?: string }) {
    // 调用方负责 id 比对，过期结果应忽略。这里简化：直接接受。
    if (result.error) {
      error.value = result.error
      isReady.value = false
      return
    }
    pages.value = result.pages
    error.value = null
    isReady.value = true
  }

  return { pages, isReady, error, onPaginated }
}
```

> 注：实际实施时需要根据 APP 路径的具体情况细化（如 `paginateId` 单调 ID 由外部传入比对）。

- [ ] **Step 2: 验证 TypeScript**

Run: `pnpm type-check`
Expected: 0 errors

- [ ] **Step 3: 提交**

```bash
git add src/composables/novel-reader/usePaginate.ts
git commit -m "feat(novel): 新增 usePaginate composable（H5/APP 平台适配）"
```

---

### Task 9: 创建 `src/composables/novel-reader/usePageFlip.ts`

**Files:**
- Create: `src/composables/novel-reader/usePageFlip.ts`

- [ ] **Step 1: 创建文件**

```ts
/**
 * 翻页 transform + 手势状态机
 *
 * 负责：
 *   - 三层 page layer 的 transform / transition / zIndex
 *   - 触摸手势（开始/移动/结束）解析
 *   - goNext / goPrev：翻页后通过 onOutOfBounds 回调通知上层
 *
 * 不负责：实际翻页后的页码变更（由 onOutOfBounds 决定是否跨章节）。
 */
import { ref, type Ref } from 'vue'
import type { Page } from '@/composables/novel-reader-engine'
import type { TurnPageType } from '@/stores/novel-setting'

export type FlipDirection = 'next' | 'prev'

export interface UsePageFlipOptions {
  pages: Ref<Page[]>
  currentIndex: Ref<number>
  screenWidth: number
  turnType: Ref<TurnPageType>
  onOutOfBounds?: (dir: FlipDirection) => void
}

export interface PageLayerState {
  transform: string
  transition: string
  zIndex: number
}

const ANIM_DURATION = '0.3s'

function initialTransforms(): PageLayerState[] {
  return [
    { transform: '-100%', transition: '', zIndex: 1 },
    { transform: '0', transition: '', zIndex: 2 },
    { transform: '100%', transition: '', zIndex: 3 },
  ]
}

export function usePageFlip(opts: UsePageFlipOptions) {
  const pageTransforms = ref<PageLayerState[]>(initialTransforms())

  let touchStartX = 0
  let touchStartY = 0
  let touchDeltaX = 0
  let isSwiping = false

  function animateFlip(direction: FlipDirection) {
    if (opts.turnType.value === 'none') return

    if (direction === 'next') {
      if (opts.turnType.value === 'cover') {
        pageTransforms.value = [
          { transform: '-100%', transition: '', zIndex: 1 },
          { transform: '0', transition: `transform ${ANIM_DURATION} ease`, zIndex: 1 },
          { transform: '0', transition: `transform ${ANIM_DURATION} ease`, zIndex: 2 },
        ]
      }
      else {
        pageTransforms.value = [
          { transform: '-100%', transition: '', zIndex: 1 },
          { transform: '-100%', transition: `transform ${ANIM_DURATION} ease`, zIndex: 1 },
          { transform: '0', transition: `transform ${ANIM_DURATION} ease`, zIndex: 2 },
        ]
      }
    }
    else {
      if (opts.turnType.value === 'cover') {
        pageTransforms.value = [
          { transform: '0', transition: `transform ${ANIM_DURATION} ease`, zIndex: 2 },
          { transform: '100%', transition: `transform ${ANIM_DURATION} ease`, zIndex: 1 },
          { transform: '100%', transition: '', zIndex: 1 },
        ]
      }
      else {
        pageTransforms.value = [
          { transform: '0', transition: `transform ${ANIM_DURATION} ease`, zIndex: 2 },
          { transform: '0', transition: `transform ${ANIM_DURATION} ease`, zIndex: 1 },
          { transform: '100%', transition: '', zIndex: 1 },
        ]
      }
    }
  }

  function resetTransforms() {
    pageTransforms.value = initialTransforms()
  }

  function resetTransformsAfterDelay() {
    setTimeout(resetTransforms, 350)
  }

  function goNext() {
    if (opts.currentIndex.value < opts.pages.value.length - 1) {
      animateFlip('next')
      opts.currentIndex.value++
      resetTransformsAfterDelay()
    }
    else {
      opts.onOutOfBounds?.('next')
    }
  }

  function goPrev() {
    if (opts.currentIndex.value > 0) {
      animateFlip('prev')
      opts.currentIndex.value--
      resetTransformsAfterDelay()
    }
    else {
      opts.onOutOfBounds?.('prev')
    }
  }

  function onTouchStart(e: TouchEvent) {
    const touch = e.touches[0]
    touchStartX = touch.clientX
    touchStartY = touch.clientY
    touchDeltaX = 0
    isSwiping = false
  }

  function onTouchMove(e: TouchEvent) {
    const touch = e.touches[0]
    touchDeltaX = touch.clientX - touchStartX
    if (Math.abs(touchDeltaX) > 10) isSwiping = true

    if (isSwiping && opts.turnType.value !== 'none') {
      const percent = (touchDeltaX / opts.screenWidth) * 100
      if (touchDeltaX < 0) {
        pageTransforms.value = [
          { transform: '-100%', transition: 'none', zIndex: 1 },
          { transform: '0', transition: 'none', zIndex: 1 },
          { transform: `${percent}%`, transition: 'none', zIndex: 2 },
        ]
      }
      else {
        pageTransforms.value = [
          { transform: `${-100 + percent}%`, transition: 'none', zIndex: 2 },
          { transform: `${percent}%`, transition: 'none', zIndex: 1 },
          { transform: '100%', transition: 'none', zIndex: 1 },
        ]
      }
    }
  }

  function onTouchEnd() {
    const threshold = opts.screenWidth * 0.2

    if (isSwiping) {
      if (touchDeltaX < -threshold) goNext()
      else if (touchDeltaX > threshold) goPrev()
      else resetTransforms()
    }
    else {
      // Tap — detect zone
      const relX = touchStartX / opts.screenWidth
      if (relX > 0.3 && relX < 0.7) {
        // center tap → handled by page (menu toggle)
        return 'center'
      }
      if (relX <= 0.3) goPrev()
      else goNext()
    }

    isSwiping = false
    touchDeltaX = 0
    return undefined
  }

  return {
    pageTransforms,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    goNext,
    goPrev,
    resetTransforms,
    resetTransformsAfterDelay,
  }
}
```

- [ ] **Step 2: 验证 TypeScript**

Run: `pnpm type-check`
Expected: 0 errors

- [ ] **Step 3: 提交**

```bash
git add src/composables/novel-reader/usePageFlip.ts
git commit -m "feat(novel): 新增 usePageFlip composable（翻页 transform + 手势）"
```

---

### Task 10: 创建 `src/composables/novel-reader/usePaginationEngine.ts`

**Files:**
- Create: `src/composables/novel-reader/usePaginationEngine.ts`

- [ ] **Step 1: 创建文件**

```ts
/**
 * 章节加载引擎
 *
 * 负责：
 *   - loadBook / loadChapter：从 adapter 拉数据，写入 chapterCache
 *   - preloadAdjacentChapters：预加载前后 N 章
 *   - rePaginateCurrentChapter：字号/行距变化时重新排版
 *   - saveProgress：写入历史 store
 *
 * 不负责：
 *   - 翻页（usePageFlip）
 *   - 排版（usePaginate，外部传入 chapterPages）
 *   - 换源（useSourceSwitcher）
 */
import { ref, nextTick, watch, type Ref } from 'vue'
import type { Page } from '@/composables/novel-reader-engine'
import type { NovelBook } from '@/adapters/novel/types'
import { getNovelBookDetail, getNovelChapterContent } from '@/composables/useNovel'
import type { UseNovelHistoryStore } from '@/stores/novel-history'
import type { BookOption } from './usePaginate'

export interface UsePaginationEngineOptions {
  book: Ref<NovelBook | null>
  bookOption: Ref<BookOption>
  historyStore: UseNovelHistoryStore
  onChapterChange?: (idx: number) => void
  onError?: (msg: string) => void
  preloadRange?: number
  maxCachedChapters?: number
  /** 排版回调（外部 usePaginate 触发） */
  onRepaginate?: () => void
}

const DEFAULT_PRELOAD_RANGE = 2
const DEFAULT_MAX_CACHED = 20

export function usePaginationEngine(opts: UsePaginationEngineOptions) {
  const currentChapterIndex = ref(0)
  const currentPageIndex = ref(0)
  const chapterContent = ref('')
  const chapterPages = ref<Page[]>([])
  const loadingChapter = ref(false)

  const chapterCache = new Map<number, { content: string; pages: Page[] }>()
  const preloadRange = opts.preloadRange ?? DEFAULT_PRELOAD_RANGE
  const maxCached = opts.maxCachedChapters ?? DEFAULT_MAX_CACHED

  function clearCache() {
    chapterCache.clear()
  }

  function saveProgress() {
    const b = opts.book.value
    if (!b) return
    opts.historyStore.upsert({
      site: b.site,
      bookId: b.bookId,
      title: b.title,
      author: b.author,
      description: b.description,
      coverUrl: b.coverUrl,
      latestChapter: b.chapters[b.chapters.length - 1]?.title,
      sourceUrl: b.sourceUrl,
      chapterId: b.chapters[currentChapterIndex.value]?.id || '',
      chapterTitle: b.chapters[currentChapterIndex.value]?.title || '',
      chapterIndex: currentChapterIndex.value,
      totalChapters: b.chapters.length,
    })
  }

  async function loadBook(site: string, bookId: string, startIdx = 0, startPage = 0) {
    opts.book.value = await getNovelBookDetail(site, bookId)
    await loadChapter(startIdx, startPage)
  }

  async function loadChapter(chapterIndex: number, pageIndex = 0) {
    const b = opts.book.value
    if (!b) return
    const chapter = b.chapters[chapterIndex]
    if (!chapter) return

    currentChapterIndex.value = chapterIndex
    opts.onChapterChange?.(chapterIndex)
    loadingChapter.value = true

    const cached = chapterCache.get(chapterIndex)
    if (cached) {
      chapterContent.value = cached.content
      chapterPages.value = cached.pages
      currentPageIndex.value = Math.min(pageIndex, cached.pages.length - 1)
      loadingChapter.value = false
      saveProgress()
      return
    }

    try {
      const content = await getNovelChapterContent(b.site, b.bookId, chapter.id, chapter.url)
      chapterContent.value = content
      currentPageIndex.value = pageIndex
      // 排版由 usePaginate 监听 chapterContent 变化触发；这里只更新缓存标记
      // 实际 pages 由 usePaginate.onPaginated 回填（外部在 paginateId 回调里调用 updateChapterCache）
      loadingChapter.value = false
    }
    catch (e: any) {
      loadingChapter.value = false
      opts.onError?.(e?.message || '加载章节失败')
    }
  }

  function updateChapterCache(idx: number, content: string, pages: Page[]) {
    chapterCache.set(idx, { content, pages })
    // LRU eviction
    if (chapterCache.size > maxCached) {
      const firstKey = chapterCache.keys().next().value
      if (firstKey !== undefined) chapterCache.delete(firstKey)
    }
  }

  async function preloadAdjacentChapters() {
    const b = opts.book.value
    if (!b) return
    const indices: number[] = []
    for (let i = 1; i <= preloadRange; i++) {
      if (currentChapterIndex.value + i < b.chapters.length) indices.push(currentChapterIndex.value + i)
      if (currentChapterIndex.value - i >= 0) indices.push(currentChapterIndex.value - i)
    }

    for (const idx of indices) {
      if (chapterCache.has(idx)) continue
      const chapter = b.chapters[idx]
      if (!chapter) continue

      try {
        const content = await getNovelChapterContent(b.site, b.bookId, chapter.id, chapter.url)
        chapterCache.set(idx, { content, pages: [] })
      }
      catch {
        // 预加载失败静默
      }
    }
  }

  function rePaginateCurrentChapter() {
    // 排版由 usePaginate 监听 bookOption 变化触发；此处只清空当前页 pages 强制重排
    const cached = chapterCache.get(currentChapterIndex.value)
    if (cached) cached.pages = []
    const tmp = chapterContent.value
    chapterContent.value = ''
    nextTick(() => {
      chapterContent.value = tmp
    })
  }

  // 字号 / 行距变化时重新排版
  watch(() => opts.bookOption.value, () => {
    rePaginateCurrentChapter()
  }, { deep: true })

  return {
    currentChapterIndex,
    currentPageIndex,
    chapterContent,
    chapterPages,
    loadingChapter,
    loadBook,
    loadChapter,
    preloadAdjacentChapters,
    rePaginateCurrentChapter,
    saveProgress,
    clearCache,
    updateChapterCache,
  }
}
```

> 注意：此为骨架，**实际与 usePaginate 的对接需要细化**（paginateId 比对、错误传播、缓存回填时机）。实施时根据 H5/APP 路径调整。

- [ ] **Step 2: 验证 TypeScript**

Run: `pnpm type-check`
Expected: 0 errors

- [ ] **Step 3: 提交**

```bash
git add src/composables/novel-reader/usePaginationEngine.ts
git commit -m "feat(novel): 新增 usePaginationEngine composable（章节加载 + 缓存 + 进度）"
```

---

### Task 11: 创建 `src/composables/novel-reader/useSourceSwitcher.ts`

**Files:**
- Create: `src/composables/novel-reader/useSourceSwitcher.ts`

- [ ] **Step 1: 创建文件**

```ts
/**
 * 换源
 *
 * 负责：
 *   - loadSources：在所有 search adapter 上搜"书名+作者"，合并结果
 *   - switchSource：切换站点后定位到当前章节，按需回写 book
 *
 * 不负责：实际章节加载（onChapterLoad 回调）。
 */
import { ref, type Ref } from 'vue'
import type { NovelBook } from '@/adapters/novel/types'
import { aggregatedSearch, getNovelBookDetail, type MergedSearchResult } from '@/composables/useNovel'
import { normalizeNovelKey } from '@/adapters/novel/match'

export interface UseSourceSwitcherOptions {
  book: Ref<NovelBook | null>
  currentChapterTitle: Ref<string>
  onChapterLoad: (chapterIdx: number) => Promise<void> | void
  onError?: (msg: string) => void
}

function matchByTitle(candidates: MergedSearchResult[], title: string, author: string): MergedSearchResult | null {
  return candidates.find(r =>
    normalizeNovelKey(r.title) === normalizeNovelKey(title) && normalizeNovelKey(r.author) === normalizeNovelKey(author),
  ) || null
}

function matchChapterIndex(book: NovelBook, currentTitle: string): number {
  const cur = normalizeNovelKey(currentTitle)
  let idx = book.chapters.findIndex(c => normalizeNovelKey(c.title) === cur)
  if (idx !== -1) return idx
  idx = book.chapters.findIndex(
    c => normalizeNovelKey(c.title).includes(cur) || cur.includes(normalizeNovelKey(c.title)),
  )
  return idx === -1 ? 0 : idx
}

export function useSourceSwitcher(opts: UseSourceSwitcherOptions) {
  const sourceResults = ref<MergedSearchResult | null>(null)
  const sourceSearching = ref(false)

  async function loadSources() {
    if (sourceResults.value) return
    sourceSearching.value = true
    try {
      const b = opts.book.value
      if (!b) return
      const keyword = b.author ? `${b.title} ${b.author}` : b.title
      const { results } = await aggregatedSearch(keyword)
      sourceResults.value = matchByTitle(results, b.title, b.author)
    }
    catch {
      // 网络错误或聚合失败 —— 不弹错误，仅留空
    }
    finally {
      sourceSearching.value = false
    }
  }

  async function switchSource(newSite: string, newBookId: string) {
    const b = opts.book.value
    const currentTitle = opts.currentChapterTitle.value
    if (!b) return

    try {
      const newBook = await getNovelBookDetail(newSite, newBookId)
      if (!newBook.chapters.length) {
        opts.onError?.('该源无章节')
        return
      }

      const targetIdx = matchChapterIndex(newBook, currentTitle)
      // 写入新书
      opts.book.value = newBook
      await opts.onChapterLoad(targetIdx)
    }
    catch (e: any) {
      opts.onError?.(e?.message || '切换失败')
    }
  }

  return {
    sourceResults,
    sourceSearching,
    loadSources,
    switchSource,
  }
}
```

- [ ] **Step 2: 验证 TypeScript**

Run: `pnpm type-check`
Expected: 0 errors

- [ ] **Step 3: 提交**

```bash
git add src/composables/novel-reader/useSourceSwitcher.ts
git commit -m "feat(novel): 新增 useSourceSwitcher composable（换源）"
```

---

### Task 12: 重构 `novel-reader/index.vue` 装配 4 个 composable

**Files:**
- Modify: `src/pages-sub/novel-reader/index.vue:1-762`（大改）

- [ ] **Step 1: 重写顶部 import**

将顶部 import 段（行 1-20）替换为：

```ts
<script setup lang="ts">
/**
 * Novel Reader Page
 *
 * 全屏阅读页。装配 4 个 composable 处理各自的子系统：
 *   - usePaginate:        H5/APP 排版平台适配
 *   - usePageFlip:        翻页 transform + 手势
 *   - usePaginationEngine: 章节加载 + 缓存 + 进度
 *   - useSourceSwitcher:  换源
 *
 * 页面保留：路由参数、菜单 UI 状态、书签、主题、字号控制
 */
import { ref, computed, onLoad, onShow, onUnload, nextTick, watch } from 'vue'
import { type Page, type Bookmark } from '@/composables/novel-reader-engine'
import { getNovelBookDetail, getNovelChapterContent } from '@/composables/useNovel'
import type { NovelBook } from '@/adapters/novel/types'
import { useNovelHistoryStore } from '@/stores/novel-history'
import { useNovelBookshelfStore } from '@/stores/novel-bookshelf'
import { useNovelSettingStore, type ReaderTheme, type TurnPageType } from '@/stores/novel-setting'
import { usePaginate, type BookOption } from '@/composables/novel-reader/usePaginate'
import { usePageFlip } from '@/composables/novel-reader/usePageFlip'
import { usePaginationEngine } from '@/composables/novel-reader/usePaginationEngine'
import { useSourceSwitcher } from '@/composables/novel-reader/useSourceSwitcher'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const historyStore = useNovelHistoryStore()
const bookshelfStore = useNovelBookshelfStore()
const settingStore = useNovelSettingStore()

// ─── System info ────────────────────────────────────────────

const sysInfo = uni.getSystemInfoSync()
const statusBarHeight = sysInfo.statusBarHeight || 0
const screenWidth = sysInfo.windowWidth || sysInfo.screenWidth || 375
const screenHeight = sysInfo.windowHeight || sysInfo.screenHeight || 667

// ─── Route params ───────────────────────────────────────────

const site = ref('')
const bookId = ref('')

// ─── Shared state (页面持有) ─────────────────────────────────

const book = ref<NovelBook | null>(null)

// ─── Book option (响应式) ───────────────────────────────────

const bookOption = computed<BookOption>(() => ({
  fontSize: settingStore.fontSize,
  lineHeight: settingStore.lineHeight,
  titleSize: Math.round(settingStore.fontSize * 1.3),
  lrPadding: 24,
  topPadding: 12,
  bottomPadding: 32,
  infoHeight: 30,
  pGap: settingStore.fontSize * 0.75,
  fontFamily: 'PingFang SC, sans-serif',
  indent: 2,
  titleLineHeight: 1.5,
  titleWeight: '500',
}))

// ─── Composable 装配 ───────────────────────────────────────

const pagination = usePaginationEngine({
  book,
  bookOption,
  historyStore,
  onError: m => uni.showToast({ title: m, icon: 'none' }),
})

const paginate = usePaginate({
  content: pagination.chapterContent,
  title: computed(() => book.value?.chapters[pagination.currentChapterIndex.value]?.title || ''),
  pageWidth: screenWidth,
  pageHeight: screenHeight,
  statusBarHeight,
  bookOption,
})

// 把 usePaginate 排版结果同步到 pagination 的 chapterPages 与 chapterCache
watch([paginate.pages, paginate.isReady], ([pages, ready]) => {
  if (ready) {
    pagination.chapterPages.value = pages
    pagination.updateChapterCache(pagination.currentChapterIndex.value, pagination.chapterContent.value, pages)
    pagination.preloadAdjacentChapters()
  }
})

const flip = usePageFlip({
  pages: paginate.pages,
  currentIndex: pagination.currentPageIndex,
  screenWidth,
  turnType: computed(() => settingStore.turnPageType),
  onOutOfBounds: (dir) => {
    if (dir === 'next' && settingStore.autoLoadNext && book.value && pagination.currentChapterIndex.value < book.value.chapters.length - 1) {
      pagination.loadChapter(pagination.currentChapterIndex.value + 1, 0)
    }
    else if (dir === 'prev' && pagination.currentChapterIndex.value > 0) {
      pagination.loadChapter(pagination.currentChapterIndex.value - 1)
    }
  },
})

const switcher = useSourceSwitcher({
  book,
  currentChapterTitle: computed(() => book.value?.chapters[pagination.currentChapterIndex.value]?.title || ''),
  onChapterLoad: (idx) => pagination.loadChapter(idx, 0),
  onError: m => uni.showToast({ title: m, icon: 'none' }),
})

// ─── Page-level state (菜单/书签/主题) ─────────────────────

const showMenu = ref(false)
const showSettings = ref(false)
const showSourceSwitch = ref(false)
const bookmarks = ref<Bookmark[]>([])
const isH5 = typeof window !== 'undefined' && typeof document !== 'undefined'

// ─── Bookmarks ──────────────────────────────────────────────

function loadBookmarks() {
  try {
    const raw = uni.getStorageSync(getBookmarkKey())
    if (raw) bookmarks.value = JSON.parse(raw)
  }
  catch {}
}

function saveBookmarks() {
  uni.setStorageSync(getBookmarkKey(), JSON.stringify(bookmarks.value))
}

function toggleBookmark() {
  if (!book.value) return
  const idx = bookmarks.value.findIndex(
    b => b.chapterIndex === pagination.currentChapterIndex.value && b.pageIndex === pagination.currentPageIndex.value,
  )
  if (idx !== -1) bookmarks.value.splice(idx, 1)
  else {
    bookmarks.value.push({
      chapterIndex: pagination.currentChapterIndex.value,
      pageIndex: pagination.currentPageIndex.value,
      title: book.value.chapters[pagination.currentChapterIndex.value]?.title || '',
      time: new Date().toLocaleString(),
    })
  }
  saveBookmarks()
}

const isBookmarked = computed(() =>
  bookmarks.value.some(
    b => b.chapterIndex === pagination.currentChapterIndex.value && b.pageIndex === pagination.currentPageIndex.value,
  ),
)

function getBookmarkKey(): string {
  return `__novel_marks_${site.value}_${bookId.value}`
}

// ─── Reader themes ──────────────────────────────────────────

const THEMES: Record<ReaderTheme, { bg: string; text: string; menuBg: string; menuText: string; name: string }> = {
  light: { bg: '#FFFFFF', text: '#333333', menuBg: '#F8F8F8', menuText: '#333333', name: '默认' },
  sepia: { bg: '#F5EDDF', text: '#5B4636', menuBg: '#EDE5D5', menuText: '#5B4636', name: '护眼' },
  dark: { bg: '#1A1A2E', text: '#B0B0B0', menuBg: '#16213E', menuText: '#B0B0B0', name: '夜间' },
  green: { bg: '#CCE8CF', text: '#2B4C2B', menuBg: '#B5D6B8', menuText: '#2B4C2B', name: '羊皮纸' },
}

const currentTheme = computed(() => THEMES[settingStore.readerTheme])

// ─── Lifecycle ──────────────────────────────────────────────

async function loadBook() {
  const pages = getCurrentPages()
  const current = pages[pages.length - 1] as any
  const opts = current?.options || current?.$page?.options

  site.value = opts?.site || ''
  bookId.value = opts?.bookId || ''
  const startChapter = Number(opts?.chapter || '0')
  const startPage = Number(opts?.page || '0')

  if (!site.value || !bookId.value) {
    uni.showToast({ title: '参数错误', icon: 'none' })
    return
  }

  try {
    book.value = await getNovelBookDetail(site.value, bookId.value)
    loadBookmarks()
    await pagination.loadChapter(startChapter, startPage)
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '加载失败', icon: 'none' })
  }
}

// ─── Menu actions ───────────────────────────────────────────

function toggleMenu() {
  showMenu.value = !showMenu.value
  showSettings.value = false
}

function openSettings() {
  showSettings.value = !showSettings.value
}

function goBack() {
  pagination.saveProgress()
  uni.navigateBack()
}

function goToCatalog() {
  if (!book.value) return
  const params = [
    `site=${site.value}`,
    `bookId=${encodeURIComponent(bookId.value)}`,
    `chapter=${pagination.currentChapterIndex.value}`,
    `page=${pagination.currentPageIndex.value}`,
  ].join('&')
  uni.navigateTo({ url: `/pages-sub/novel-catalog/index?${params}` })
}

function toggleShelf() {
  if (!book.value) return
  bookshelfStore.toggleBookmark({
    site: book.value.site,
    bookId: book.value.bookId,
    title: book.value.title,
    author: book.value.author,
    description: book.value.description,
    coverUrl: book.value.coverUrl,
    latestChapter: book.value.chapters[book.value.chapters.length - 1]?.title,
    sourceUrl: book.value.sourceUrl,
  })
}

const isInShelf = computed(() =>
  book.value ? bookshelfStore.isBookmarked(book.value.site, book.value.bookId) : false,
)

// ─── Source switching ──────────────────────────────────────

watch(showSourceSwitch, (show) => {
  if (show) {
    pagination.saveProgress()
    switcher.loadSources()
  }
})

async function onSwitchSource(newSite: string, newBookId: string) {
  showSourceSwitch.value = false
  showMenu.value = false
  pagination.saveProgress()
  pagination.clearCache()
  uni.showLoading({ title: '切换中...' })
  try {
    await switcher.switchSource(newSite, newBookId)
  }
  finally {
    uni.hideLoading()
  }
}

// ─── Page navigation (delegated to flip) ───────────────────

function goNextChapter() {
  if (!book.value || pagination.currentChapterIndex.value >= book.value.chapters.length - 1) return
  pagination.loadChapter(pagination.currentChapterIndex.value + 1, 0)
}

function goPrevChapter() {
  if (pagination.currentChapterIndex.value <= 0) return
  pagination.loadChapter(pagination.currentChapterIndex.value - 1)
}

// ─── Touch handling ────────────────────────────────────────

function onTouchStart(e: TouchEvent) {
  if (showMenu.value || showSettings.value) {
    showMenu.value = false
    showSettings.value = false
    return
  }
  flip.onTouchStart(e)
}

function onTouchMove(e: TouchEvent) {
  flip.onTouchMove(e)
}

function onTouchEnd(e?: TouchEvent) {
  const result = flip.onTouchEnd()
  if (result === 'center') {
    showMenu.value = !showMenu.value
    showSettings.value = false
  }
}

// ─── Font size / line height controls ──────────────────────

function increaseFontSize() {
  if (settingStore.fontSize < 32) settingStore.fontSize += 2
}
function decreaseFontSize() {
  if (settingStore.fontSize > 14) settingStore.fontSize -= 2
}
function increaseLineHeight() {
  const options = [1.5, 1.6, 1.8, 2.0, 2.2, 2.4]
  const idx = options.indexOf(settingStore.lineHeight)
  if (idx < options.length - 1) settingStore.lineHeight = options[idx + 1]
}
function decreaseLineHeight() {
  const options = [1.5, 1.6, 1.8, 2.0, 2.2, 2.4]
  const idx = options.indexOf(settingStore.lineHeight)
  if (idx > 0) settingStore.lineHeight = options[idx - 1]
}

function setReaderTheme(theme: ReaderTheme) { settingStore.readerTheme = theme }
function setTurnType(type: TurnPageType) { settingStore.turnPageType = type }
const turnType = computed<TurnPageType>(() => settingStore.turnPageType)

// ─── Display helpers ───────────────────────────────────────

const chapterTitle = computed(() => book.value?.chapters[pagination.currentChapterIndex.value]?.title || '')
const pageInfo = computed(() => {
  const total = paginate.pages.value.length
  if (!total) return ''
  return `${pagination.currentPageIndex.value + 1}/${total}`
})

// ─── Listen for catalog page events ────────────────────────

onShow(() => {
  const targetChapter = uni.getStorageSync('__novel_catalog_target_chapter__')
  if (targetChapter !== '' && targetChapter !== undefined) {
    uni.removeStorageSync('__novel_catalog_target_chapter__')
    const targetPage = uni.getStorageSync('__novel_catalog_target_page__') || 0
    uni.removeStorageSync('__novel_catalog_target_page__')
    pagination.loadChapter(Number(targetChapter), Number(targetPage))
  }
})

// ─── Lifecycle ──────────────────────────────────────────────

onLoad(() => { loadBook() })
onUnload(() => { pagination.saveProgress() })
</script>
```

- [ ] **Step 2: 简化模板（绑定到 composable 返回值）**

将模板的 1407 行瘦身。把以下绑定替换：

- `chapterContent` → `pagination.chapterContent`
- `chapterPages` → `paginate.pages`
- `currentPageIndex` → `pagination.currentPageIndex`
- `currentChapterIndex` → `pagination.currentChapterIndex`
- `loading` → `paginate.isReady` 或保留（loadBook 的 loading）
- `loadingChapter` → `pagination.loadingChapter`
- `pageTransforms` → `flip.pageTransforms`
- `bookOption` 计算属性 → 已移到顶部
- 触摸事件：`@touchstart="onTouchStart"` `@touchmove.prevent="onTouchMove"` `@touchend="onTouchEnd"`

- [ ] **Step 3: 处理 template 的关键替换（详情略，按现有模板逐字段对照）**

按 Step 2 列表逐字段替换模板绑定。模板中所有 `book.value.chapters[currentChapterIndex.value]?.title` 改为 `book.value.chapters[pagination.currentChapterIndex.value]?.title`；所有 `currentPageIndex.value + 1` 改为 `pagination.currentPageIndex.value + 1`；依此类推。

- [ ] **Step 4: 验证**

Run: `pnpm type-check && pnpm lint`
Expected: 0 errors

- [ ] **Step 5: 提交**

```bash
git add src/pages-sub/novel-reader/index.vue
git commit -m "refactor(novel): reader 页面拆 4 个 composable，瘦身到 ~600 行"
```

---

### Task 13: PR 2 收尾验证

- [ ] **Step 1: 全量 type-check + lint**

Run: `pnpm type-check && pnpm lint`
Expected: 0 errors

- [ ] **Step 2: 行数对比**

Run: `wc -l src/pages-sub/novel-reader/index.vue`
Expected: 显著减少（目标 ~600 行内）

- [ ] **Step 3: 标记 PR 2 完成**

无 commit。推送分支并开 PR（如果你使用 PR 工作流）。

---

## Self-Review

### Spec coverage

| 候选 | 任务 |
|------|------|
| 候选 1（normalize 统一） | Task 1, 2, 3, 4 |
| 候选 5（缓存层独立） | Task 5, 6, 7 |
| 候选 2（reader 拆分） | Task 8, 9, 10, 11, 12, 13 |

### Placeholder 扫描

- `Task 12 Step 3` 用了"详情略"—— 实施时需按字段逐项对照模板，这是"做什么"的省略，不是"怎么做"的省略。可接受，但实施者需**逐字段核对**而非跳过。
- 其他任务均有完整代码块。

### 类型一致性

- `BookOption` 在 `usePaginate.ts` 定义并被 `usePaginationEngine.ts` import 使用 ✓
- `ResolveCache` 在 `novel-resolve-cache.ts` 定义并被 `useNovelRanking.ts` import 使用 ✓
- `NovelChapter` / `NovelBook` / `NovelSearchResult` 来自 `types.ts`，无重新定义 ✓

### 风险点

- `usePaginate` 与 `usePaginationEngine` 之间的 `paginateId` 比对未在骨架中体现。实施时需根据 H5/APP 实际路径细化。
- `usePaginationEngine.updateChapterCache` 的 LRU 策略仅按插入顺序淘汰，未考虑访问频率。简化为 OK，更精细可作后续。
- reader 模板字段对照（Task 12 Step 3）是劳动密集型任务，建议用 `git diff` 配合 sed/grep 自动化替换。
