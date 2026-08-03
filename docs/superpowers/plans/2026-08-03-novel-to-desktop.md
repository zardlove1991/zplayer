# 小说功能迁移桌面端 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 mobile 端小说模块（adapter/store/composable）迁入 `packages/shared/src/novel`，并给 desktop 端实现 7 个 Naive UI 小说页面，完成 monorepo 共享。

**Architecture:** 遵循已确立的 video/music 迁移模式：mobile 业务代码 → `packages/shared/src/novel` → `@zplayer/shared/novel` barrel → mobile + desktop 都从该 subpath 导入。desktop 侧新增 views/components/composables，uni-app 专属代码留 mobile。

**Tech Stack:** uni-app Vue3 (mobile) / Electron + Vue3 + Naive UI + Tailwind v4 (desktop) / `node-html-parser` / pinia-plugin-persistedstate / vitest

**Spec:** `docs/superpowers/specs/2026-08-03-novel-to-desktop-design.md`（commit `3769ebb` + `580a736`）

---

## File Structure

### 新建（packages/shared/src/novel/）
| 文件 | 职责 |
|---|---|
| `index.ts` | barrel，全部导出 |
| `adapters/types.ts` | `INovelAdapter` + 全部 domain 类型（move） |
| `adapters/rule-types.ts` | eReader schema（move） |
| `adapters/match.ts` | 匹配算法（move） |
| `adapters/utils.ts` | HTTP + HTML 工具（move，http 改 import） |
| `adapters/factory.ts` | 注册中心（move，storage→store） |
| `adapters/rules/dingdian.ts` + `index.ts` | 内置规则（move） |
| `adapters/sites/{rule-based,fsshu,biquge345,quarkrank}.ts` | 站点适配器（move） |
| `composables/useNovel.ts` | 聚合搜索 + 详情/章节（move，默认值修复） |
| `composables/useNovelRanking.ts` | 榜单协调（move，去重修复） |
| `composables/novel-reader-engine.ts` | 分页算法（move） |
| `stores/{novel-bookshelf,novel-history,novel-setting,novel-source}.ts` | 用户数据（move） |
| `stores/novel-bookmark.ts` | 书签 store（NEW） |
| `utils/concurrency.ts` | `parallelWithLimit`（NEW） |
| `utils/novel-resolve-cache.ts` | 缓存抽象（move + localStorage 兜底） |

### 修改
- `packages/shared/package.json` — 加 `./novel` export + `node-html-parser` dep
- `apps/mobile/src/utils/novel-resolve-cache.ts` — 重写为 uni storage wrapper
- `apps/mobile/src/pages-sub/novel-*/*.vue` — import 改 `@zplayer/shared/novel`
- `apps/mobile/src/pages/my/index.vue` — import 改 `@zplayer/shared/novel`
- `apps/desktop/src/api/http.ts` — form-urlencoded 支持
- `apps/desktop/package.json` — 加 vitest devDep + test script
- `apps/desktop/src/router/index.js` — 7 条 novel 路由
- `apps/desktop/src/components/Sidebar.vue` — 小说分组
- `apps/desktop/src/App.vue` — KeepAlive include 加 3 个 novel 页

### 新建（apps/desktop/）
- `src/composables/novel-book-cache.ts` — 目录共享内存缓存
- `src/composables/useNovelReader.ts` — 阅读器数据流 + 滚动进度
- `src/components/novel/NovelCard.vue` — 书卡
- `src/views/novel/{Novel,NovelSearch,NovelShelf,NovelHistory,NovelDetail,NovelCatalog,NovelReader}.vue`

### 删除（apps/mobile/）
- `src/adapters/novel/`（整目录，含 `sites/aaatxt.ts`、`sites/biquge22.ts`）
- `src/pages-sub/novel-reader/components/ReaderRenderjs.vue`（dead bridge）

---

## Task 1: shared/novel 骨架 — 新文件 + package 配置

**Files:**
- Create: `packages/shared/src/novel/utils/concurrency.ts`
- Create: `packages/shared/src/novel/utils/novel-resolve-cache.ts`
- Create: `packages/shared/src/novel/stores/novel-bookmark.ts`
- Create: `packages/shared/src/novel/index.ts`
- Modify: `packages/shared/package.json`
- Test: `packages/shared/src/novel/utils/concurrency.test.ts`
- Test: `packages/shared/src/novel/stores/novel-bookmark.test.ts`

- [ ] **Step 1: package.json 加 exports + 依赖**

编辑 `packages/shared/package.json`：
- `exports` 对象加（仿 `./music` 块）：
```json
    "./novel": {
      "import": {
        "types": "./src/novel/index.ts",
        "default": "./src/novel/index.ts"
      },
      "types": "./src/novel/index.ts"
    }
```
- `dependencies` 加 `"node-html-parser": "^7.1.0"`（对齐 mobile 的版本）

随后 `pnpm install` 更新 lockfile 并链接新依赖（node-html-parser 已在 workspace store 里，仅更新 pnpm-lock.yaml）。

- [ ] **Step 2: 写 concurrency.ts**

```ts
/** 限制并发数的并行执行器（纯函数，跨模块复用）。 */
export async function parallelWithLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++
      results[i] = await worker(items[i], i)
    }
  })
  await Promise.all(workers)
  return results
}
```

- [ ] **Step 3: 写 novel-resolve-cache.ts（shared 版）**

```ts
/** 排行榜解析结果缓存 —— 存储抽象，TTL 由调用方决定。 */
import type { NovelSearchResult } from '../adapters/types'

export interface ResolveCacheEntry {
  /** 所有命中的可读源候选（按打分排序）；空数组 = 搜过但无命中 */
  result: NovelSearchResult[]
  cachedAt: number
}

/** 存储抽象。不含 TTL —— 调用方用 cachedAt 自己判断。 */
export interface ResolveCache {
  /** 读原始条目。undefined = 未命中。 */
  getEntry(key: string): ResolveCacheEntry | undefined
  /** 写条目（自动盖 cachedAt）。空数组也合法（"搜不到"也缓存）。 */
  set(key: string, value: NovelSearchResult[]): void
  /** 清空（dev 用）。 */
  clear(): void
}

const STORAGE_KEY = '__novel_rank_resolve_cache__'

/**
 * localStorage 实现。无 localStorage（APP-JSCore / SSR）时降级为内存 map，
 * 保证 import 与调用不崩。mobile APP 用各端注入的 uni 缓存覆盖。
 */
export function localStorageResolveCache(): ResolveCache {
  const memory = new Map<string, string>()
  const hasLocalStorage = typeof localStorage !== 'undefined'

  function load(): Record<string, ResolveCacheEntry> {
    try {
      const raw = hasLocalStorage ? localStorage.getItem(STORAGE_KEY) : memory.get(STORAGE_KEY)
      return raw ? JSON.parse(raw) : {}
    }
    catch {
      return {}
    }
  }
  function save(map: Record<string, ResolveCacheEntry>): void {
    try {
      const raw = JSON.stringify(map)
      if (hasLocalStorage) localStorage.setItem(STORAGE_KEY, raw)
      else memory.set(STORAGE_KEY, raw)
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
        if (hasLocalStorage) localStorage.removeItem(STORAGE_KEY)
        else memory.delete(STORAGE_KEY)
      }
      catch {
        // ignore
      }
    },
  }
}
```

- [ ] **Step 4: 写 novel-bookmark store**

```ts
/** 章节书签 store —— desktop 新增，迁自 mobile 的 __novel_marks_* localStorage key。 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface NovelBookmark {
  site: string
  bookId: string
  chapterId: string
  chapterTitle: string
  /** 段落索引（正文按 \n 分段后的下标，用于滚动定位） */
  paragraphIndex: number
  /** 书签摘录（展示用） */
  excerpt: string
  createdAt: number
}

export const useNovelBookmarkStore = defineStore('novel-bookmark', () => {
  const bookmarks = ref<NovelBookmark[]>([])

  function isBookmarked(site: string, bookId: string, chapterId: string, paragraphIndex: number): boolean {
    return bookmarks.value.some(x =>
      x.site === site && x.bookId === bookId && x.chapterId === chapterId && x.paragraphIndex === paragraphIndex)
  }

  function addBookmark(b: Omit<NovelBookmark, 'createdAt'>): void {
    if (isBookmarked(b.site, b.bookId, b.chapterId, b.paragraphIndex)) return
    bookmarks.value.unshift({ ...b, createdAt: Date.now() })
  }

  function removeBookmark(site: string, bookId: string, chapterId: string, paragraphIndex: number): void {
    bookmarks.value = bookmarks.value.filter(x =>
      !(x.site === site && x.bookId === bookId && x.chapterId === chapterId && x.paragraphIndex === paragraphIndex))
  }

  /** 切换书签状态，返回切换后的状态（true = 已加书签）。 */
  function toggleBookmark(b: Omit<NovelBookmark, 'createdAt'>): boolean {
    if (isBookmarked(b.site, b.bookId, b.chapterId, b.paragraphIndex)) {
      removeBookmark(b.site, b.bookId, b.chapterId, b.paragraphIndex)
      return false
    }
    addBookmark(b)
    return true
  }

  /** 某本书的书签列表（按时间倒序）。 */
  function bookmarksOfBook(site: string, bookId: string): NovelBookmark[] {
    return bookmarks.value.filter(x => x.site === site && x.bookId === bookId)
  }

  function clearBookmarks(site: string, bookId: string): void {
    bookmarks.value = bookmarks.value.filter(x => !(x.site === site && x.bookId === bookId))
  }

  return {
    bookmarks,
    isBookmarked,
    addBookmark,
    removeBookmark,
    toggleBookmark,
    bookmarksOfBook,
    clearBookmarks,
  }
}, {
  persist: true,
})
```

- [ ] **Step 5: 写 barrel index.ts**

```ts
// novel shared barrel: 4 site adapter + factory + 2 rules + 5 stores + 4 composables。
// 各 adapter class 不直接 export，调用方用 getNovelAdapter(key)。
// 页面（uni/Naive UI）+ uni composable 留各端（mobile 5 页 / desktop 7 views）。
export * from './adapters/types'
export * from './adapters/rule-types'
export * from './adapters/match'
export * from './adapters/utils'
export * from './adapters/factory'

export * from './stores/novel-bookshelf'
export * from './stores/novel-history'
export * from './stores/novel-setting'
export * from './stores/novel-source'
export * from './stores/novel-bookmark'

export * from './composables/useNovel'
export * from './composables/useNovelRanking'
export * from './composables/novel-reader-engine'
export * from './utils/novel-resolve-cache'
```

- [ ] **Step 6: 写 concurrency 测试**

`packages/shared/src/novel/utils/concurrency.test.ts`：
```ts
import { describe, it, expect } from 'vitest'
import { parallelWithLimit } from './concurrency'

describe('parallelWithLimit', () => {
  it('保持输入顺序', async () => {
    const r = await parallelWithLimit([1, 2, 3, 4, 5], 2, async (x) => {
      await new Promise(res => setTimeout(res, (6 - x) * 5))
      return x * 10
    })
    expect(r).toEqual([10, 20, 30, 40, 50])
  })

  it('并发数不超过 limit', async () => {
    let active = 0
    let maxActive = 0
    await parallelWithLimit([1, 2, 3, 4, 5, 6], 2, async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(res => setTimeout(res, 10))
      active--
    })
    expect(maxActive).toBeLessThanOrEqual(2)
  })

  it('空数组返回空', async () => {
    expect(await parallelWithLimit([], 3, async x => x)).toEqual([])
  })
})
```

- [ ] **Step 7: 写 bookmark store 测试**

`packages/shared/src/novel/stores/novel-bookmark.test.ts`：
```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useNovelBookmarkStore } from './novel-bookmark'

describe('novel-bookmark', () => {
  beforeEach(() => setActivePinia(createPinia()))

  const bm = { site: 'fsshu', bookId: 'b1', chapterId: 'c1', chapterTitle: '第一章', paragraphIndex: 5, excerpt: '夜雨寄北' }

  it('add + isBookmarked + bookmarksOfBook', () => {
    const s = useNovelBookmarkStore()
    s.addBookmark(bm)
    expect(s.isBookmarked('fsshu', 'b1', 'c1', 5)).toBe(true)
    expect(s.bookmarksOfBook('fsshu', 'b1')).toHaveLength(1)
  })

  it('toggle 两次回到未加状态', () => {
    const s = useNovelBookmarkStore()
    expect(s.toggleBookmark(bm)).toBe(true)
    expect(s.toggleBookmark(bm)).toBe(false)
    expect(s.bookmarksOfBook('fsshu', 'b1')).toHaveLength(0)
  })

  it('同位置重复添加去重', () => {
    const s = useNovelBookmarkStore()
    s.addBookmark(bm)
    s.addBookmark(bm)
    expect(s.bookmarksOfBook('fsshu', 'b1')).toHaveLength(1)
  })
})
```

- [ ] **Step 8: 跑测试**

Run: `pnpm --filter @zplayer/shared test`
Expected: 2 个新测试文件 PASS（concurrency 3 case + bookmark 3 case）

- [ ] **Step 9: Commit**

```bash
git add packages/shared/package.json packages/shared/src/novel/utils/concurrency.ts packages/shared/src/novel/utils/concurrency.test.ts packages/shared/src/novel/utils/novel-resolve-cache.ts packages/shared/src/novel/stores/novel-bookmark.ts packages/shared/src/novel/stores/novel-bookmark.test.ts packages/shared/src/novel/index.ts
git commit -m "refactor(monorepo): novel 骨架 — barrel + concurrency + bookmark store + 缓存抽象"
```

---

## Task 2: 搬 adapters + rules + composables + stores 到 shared

**Files:**（全部 `git mv`，见下）

- [ ] **Step 1: git mv 全部源文件**

```bash
cd D:/wlsk/zplayer
mkdir -p packages/shared/src/novel/adapters packages/shared/src/novel/adapters/rules packages/shared/src/novel/adapters/sites packages/shared/src/novel/composables
git mv apps/mobile/src/adapters/novel/types.ts packages/shared/src/novel/adapters/types.ts
git mv apps/mobile/src/adapters/novel/rule-types.ts packages/shared/src/novel/adapters/rule-types.ts
git mv apps/mobile/src/adapters/novel/match.ts packages/shared/src/novel/adapters/match.ts
git mv apps/mobile/src/adapters/novel/utils.ts packages/shared/src/novel/adapters/utils.ts
git mv apps/mobile/src/adapters/novel/factory.ts packages/shared/src/novel/adapters/factory.ts
git mv apps/mobile/src/adapters/novel/rules/dingdian.ts packages/shared/src/novel/adapters/rules/dingdian.ts
git mv apps/mobile/src/adapters/novel/rules/index.ts packages/shared/src/novel/adapters/rules/index.ts
git mv apps/mobile/src/adapters/novel/sites/rule-based.ts packages/shared/src/novel/adapters/sites/rule-based.ts
git mv apps/mobile/src/adapters/novel/sites/fsshu.ts packages/shared/src/novel/adapters/sites/fsshu.ts
git mv apps/mobile/src/adapters/novel/sites/biquge345.ts packages/shared/src/novel/adapters/sites/biquge345.ts
git mv apps/mobile/src/adapters/novel/sites/quarkrank.ts packages/shared/src/novel/adapters/sites/quarkrank.ts
git mv apps/mobile/src/composables/useNovel.ts packages/shared/src/novel/composables/useNovel.ts
git mv apps/mobile/src/composables/useNovelRanking.ts packages/shared/src/novel/composables/useNovelRanking.ts
git mv apps/mobile/src/composables/novel-reader-engine.ts packages/shared/src/novel/composables/novel-reader-engine.ts
git mv apps/mobile/src/stores/novel-bookshelf.ts packages/shared/src/novel/stores/novel-bookshelf.ts
git mv apps/mobile/src/stores/novel-history.ts packages/shared/src/novel/stores/novel-history.ts
git mv apps/mobile/src/stores/novel-setting.ts packages/shared/src/novel/stores/novel-setting.ts
git mv apps/mobile/src/stores/novel-source.ts packages/shared/src/novel/stores/novel-source.ts
# 删掉 disabled 的死适配器 + dead bridge
git rm apps/mobile/src/adapters/novel/sites/aaatxt.ts apps/mobile/src/adapters/novel/sites/biquge22.ts apps/mobile/src/pages-sub/novel-reader/components/ReaderRenderjs.vue
rmdir apps/mobile/src/adapters/novel 2>/dev/null || true
```

- [ ] **Step 2: 修 utils.ts 的 http import**

`packages/shared/src/novel/adapters/utils.ts` line 4：
```diff
-import { http } from '@/api/http'
+import { http } from '@zplayer/shared/core'
```

- [ ] **Step 3: 修 factory.ts — storage→store + 清注释**

`packages/shared/src/novel/adapters/factory.ts`：
- 删掉顶部对 aaatxt/biquge22 的注释 import（lines 10-12）
- `import { useNovelSourceStore } from '../stores/novel-source'`
- `ensureRuleAdapters()` 末尾的 storage 块改成：
```ts
  // 用户自定义规则：从 novel-source store 读（Pinia 持久化），不直接碰 storage
  try {
    const customRules = useNovelSourceStore().customRules
    for (const rule of customRules) {
      try {
        const adapter = new RuleBasedAdapter(rule)
        if (!adapters.has(adapter.key))
          register(adapter)
      }
      catch {}
    }
  }
  catch {}
```

- [ ] **Step 4: 修 fsshu.ts 的 parallelWithLimit import**

`packages/shared/src/novel/adapters/sites/fsshu.ts` line 16：
```diff
-import { parallelWithLimit } from '@/composables/useNovelRanking'
+import { parallelWithLimit } from '../../utils/concurrency'
```

- [ ] **Step 5: 修 useNovelRanking.ts — import + 去重键**

`packages/shared/src/novel/composables/useNovelRanking.ts`：
- line 18-21 import 改相对路径：
```ts
import { getNovelAdapter, getRankableNovelAdapters, getSearchableNovelAdapters } from '../adapters/factory'
import { normalizeNovelKey, novelMergeKey, pickBestMatch } from '../adapters/match'
import { localStorageResolveCache, type ResolveCache } from '../utils/novel-resolve-cache'
import type { Gender, NovelSearchResult, RankEntry, RankKey, RankOptions } from '../adapters/types'
import { parallelWithLimit } from '../utils/concurrency'
```
- 删掉文件内内联的 `export async function parallelWithLimit` 定义（lines 73-89），改从 `../utils/concurrency` import
- **去重键修复**（Q4）：line 161
```diff
-      const k = novelMergeKey(r.value.title, r.value.author)
+      const k = `${r.value.site}:${r.value.bookId}`
```
（注释更新：按 source 去重，保留跨源同书的多份候选）

- [ ] **Step 6: 修 useNovel.ts — 默认 adapter + import**

`packages/shared/src/novel/composables/useNovel.ts`：
- line 10-12 import 改相对路径：
```ts
import { getAllNovelAdapters, getNovelAdapter, getSearchableNovelAdapters } from '../adapters/factory'
import { novelMergeKey } from '../adapters/match'
import type { INovelAdapter, NovelBook, NovelChapter, NovelSearchResult } from '../adapters/types'
```
- **默认值修复**（Q5）：line 153 改成：
```ts
/** 取 raw adapter。默认取第一个已注册的 search-capable adapter（不再指向已下线的 biquge22）。 */
export function useNovelAdapter(site?: string): INovelAdapter {
  const key = site ?? getSearchableNovelAdapters()[0]?.key
  if (!key) throw new Error('没有可用的小说适配器')
  return requireAdapter(key)
}
```

- [ ] **Step 7: 修 novel-source.ts — 显式 vue import**

`packages/shared/src/novel/stores/novel-source.ts`：
```diff
+import { defineStore } from 'pinia'
+import { ref, computed } from 'vue'
 import type { NovelSourceRule } from '../adapters/rule-types'
 import { builtInRules } from '../adapters/rules'
```
（原文件靠 mobile auto-import 提供 defineStore/ref/computed，shared 没有 auto-import，必须显式）

- [ ] **Step 8: 修 novel-history.ts — progress 扩展 scrollTop**

`packages/shared/src/novel/stores/novel-history.ts`：
```diff
 export interface ChapterProgress {
   /** Reading progress as a fraction 0-1 within the chapter (for scroll position) */
   progress: number
+  /** 桌面阅读器滚动位置（px）。移动端无此字段，向后兼容。 */
+  scrollTop?: number
 }
```
`saveChapterProgress` 加可选参数：
```diff
-  function saveChapterProgress(site: string, bookId: string, chapterId: string, progress: number): void {
+  function saveChapterProgress(site: string, bookId: string, chapterId: string, progress: number, scrollTop?: number): void {
     const id = makeId(site, bookId)
     const item = history.value.find(h => h.id === id)
     if (!item)
       return
-    item.chapterProgressMap[chapterId] = { progress }
+    item.chapterProgressMap[chapterId] = { progress, scrollTop }
     item.updatedAt = Date.now()
   }
```
新增 `getChapterScrollTop`（return 语句里加）：
```ts
  /** Get chapter scroll position. Returns 0 if not found. */
  function getChapterScrollTop(site: string, bookId: string, chapterId: string): number {
    const id = makeId(site, bookId)
    const item = history.value.find(h => h.id === id)
    if (!item)
      return 0
    return item.chapterProgressMap[chapterId]?.scrollTop ?? 0
  }
```
`return { ... }` 加 `getChapterScrollTop`。

**顺带修一个真 bug**：`upsert` 的 merge 分支里，打开章节会把该章进度无条件重置为 `{ progress: 0 }`（`item.chapterProgressMap?.[item.chapterId] ?? { progress: 0 }` 在未传 map 时为 0），导致 `saveChapterProgress` 存的进度被冲掉。改成仅当该章无记录时才补默认：
```diff
-      if (item.chapterId) {
-        entry.chapterProgressMap[item.chapterId] = item.chapterProgressMap?.[item.chapterId] ?? { progress: 0 }
-      }
+      if (item.chapterId && !entry.chapterProgressMap[item.chapterId]) {
+        entry.chapterProgressMap[item.chapterId] = { progress: 0 }
+      }
```

- [ ] **Step 9: 写 match + 分页测试**

`packages/shared/src/novel/adapters/match.test.ts`：
```ts
import { describe, it, expect } from 'vitest'
import { normalizeNovelKey, pickBestMatch, novelMergeKey } from './match'
import type { NovelSearchResult } from './types'

const mk = (o: Partial<NovelSearchResult>): NovelSearchResult => ({
  site: 'x', bookId: '1', title: '', author: '', ...o,
})

describe('normalizeNovelKey', () => {
  it('trim + lowercase + 折叠空白', () => {
    expect(normalizeNovelKey('  斗破 苍穹  ')).toBe('斗破 苍穹')
    expect(normalizeNovelKey('Harry Potter')).toBe('harry potter')
    expect(normalizeNovelKey(null)).toBe('')
  })
})

describe('novelMergeKey', () => {
  it('跨源合并键', () => {
    expect(novelMergeKey('斗破苍穹', '天蚕土豆')).toBe('斗破苍穹::天蚕土豆')
  })
})

describe('pickBestMatch', () => {
  const cands = [
    mk({ title: '斗破苍穹', author: '天蚕土豆' }),
    mk({ title: '斗破苍穹之无上神域', author: '天蚕土豆' }),
    mk({ title: '凡人修仙传', author: '忘语' }),
  ]
  it('4 级优先级：精确双匹配优先', () => {
    const r = pickBestMatch(cands, '斗破苍穹', '天蚕土豆')
    expect(r?.title).toBe('斗破苍穹')
  })
  it('标题包含 + 作者精确其次', () => {
    const r = pickBestMatch(cands, '斗破', '天蚕土豆')
    expect(r?.title).toBe('斗破苍穹')
  })
  it('无匹配返回 null', () => {
    expect(pickBestMatch(cands, '不存在', '谁')).toBeNull()
  })
})
```

`packages/shared/src/novel/composables/novel-reader-engine.test.ts`：
```ts
import { describe, it, expect } from 'vitest'
import { paginate } from './novel-reader-engine'

describe('paginate smoke', () => {
  it('标题 + 短内容生成单页，首行是标题', () => {
    const pages = paginate('第一章 风起\n　　大漠黄沙，一骑绝尘。', {
      width: 360,
      height: 640,
      fontSize: 16,
      title: '第一章 风起',
      titleSize: 18,
    })
    expect(pages.length).toBeGreaterThanOrEqual(1)
    expect(pages[0][0]?.isTitle).toBe(true)
  })

  it('空内容返回空页', () => {
    expect(paginate('', { width: 360, height: 640, fontSize: 16, title: '', titleSize: 16 })).toEqual([])
  })
})
```

- [ ] **Step 10: 检查剩余 `@/` 引用**

Run: `grep -rn "@/api/http\|@/adapters\|@/composables\|@/stores\|@/utils" packages/shared/src/novel`
Expected: 无输出（全部改完）。

- [ ] **Step 11: 跑测试 + 单包 type-check**

Run: `pnpm --filter @zplayer/shared test && pnpm build:shared`
Expected: 测试 PASS（含新增 match + paginate）；`pnpm build:shared`（= tsc）校验 shared 类型，报错则逐个修（仿 c393974 的 Task 10 修复清单：合并行、缺 Vue import、implicit any）。

> 注意：此刻 mobile 是**有意的中间 broken 态**——页面 import 还指着已删的 `@/stores/novel-*`。对齐 Phase 2a Task 7→9 先例：mobile 的 import 更新（Task 4）在下一步 commit 做，全量 `pnpm type-check` 的 gate 在 Task 4 / Task 8。

- [ ] **Step 12: Commit**

```bash
git add -A packages/shared/src/novel apps/mobile/src
git commit -m "refactor(monorepo): novel adapters/rules/composables/stores 进 @zplayer/shared/novel"
```

---

## Task 3: desktop FetchHttpClient form-urlencoded 支持

**Files:**
- Modify: `apps/desktop/src/api/http.ts`
- Modify: `apps/desktop/package.json`（加 vitest）
- Create: `apps/desktop/vitest.config.ts`（隔离 electron 插件）
- Test: `apps/desktop/src/api/http.test.ts`

- [ ] **Step 1: 修 http.ts body 编码**

`apps/desktop/src/api/http.ts` `fetchRequest` 内 body 构造段（lines 30-42）改成：
```ts
    const isPost = (options.method || 'GET') === 'POST'
    const headers: Record<string, string> = { ...(options.headers || {}) }
    const contentType = (headers['Content-Type'] || headers['content-type'] || '')
    if (isPost && options.data && !contentType) {
      headers['Content-Type'] = 'application/json'
    }

    let body: string | undefined
    if (isPost && options.data !== undefined && options.data !== null) {
      if (typeof options.data === 'string') {
        body = options.data
      }
      else if (contentType.toLowerCase().includes('application/x-www-form-urlencoded')) {
        // 规则书源 POST form 搜索（dingdian / biquge345）。uni.request 会自动序列化，
        // 这里显式 URLSearchParams，否则对象会被 JSON.stringify 成错误 body。
        body = new URLSearchParams(options.data).toString()
      }
      else {
        body = JSON.stringify(options.data)
      }
    }
```
`fetch` 调用里 `body: isPost ? (...) : undefined` 改成 `body`：
```ts
    const resp = await fetch(url, {
      method: isPost ? 'POST' : 'GET',
      headers,
      body,
      signal: controller.signal,
      credentials: options.credentials || 'same-origin',
    })
```

- [ ] **Step 2: desktop package.json 加 vitest**

`apps/desktop/package.json`：
- `scripts` 加 `"test": "vitest run"`
- `devDependencies` 加 `"vitest": "^2.1.9"`（对齐 shared 版本）

随后 `pnpm install` 更新 lockfile。

- [ ] **Step 3: 建 vitest.config.ts（避开 electron 插件）**

`apps/desktop/vitest.config.ts`：
```ts
// vitest 优先读 vitest.config.ts，不加载含 vite-plugin-electron 的 vite.config.js，
// 否则测试会触发 electron main/preload 构建导致挂起。
import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: { environment: 'node' },
})
```

- [ ] **Step 4: 写 http 编码测试**

`apps/desktop/src/api/http.test.ts`：
```ts
import { describe, it, expect, vi, afterEach } from 'vitest'
import { FetchHttpClient } from './http'

afterEach(() => vi.restoreAllMocks())

describe('FetchHttpClient body 编码', () => {
  it('application/x-www-form-urlencoded 时用 URLSearchParams 序列化', async () => {
    let sentBody = ''
    globalThis.fetch = vi.fn(async (url, init) => {
      sentBody = String(init.body)
      return { status: 200, headers: new Headers({ 'content-type': 'text/plain' }), json: async () => ({}), text: async () => '' } as unknown as Response
    })
    const client = new FetchHttpClient()
    await client.post('https://x/s.php', { submit: '', type: 'articlename', s: '斗破苍穹' }, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    expect(sentBody).toBe('submit=&type=articlename&s=%E6%96%97%E7%A0%B4%E8%8B%8D%E7%A9%B9')
  })

  it('默认 JSON 序列化不受影响', async () => {
    let sentBody = ''
    globalThis.fetch = vi.fn(async (url, init) => {
      sentBody = String(init.body)
      return { status: 200, headers: new Headers({ 'content-type': 'text/plain' }), json: async () => ({}), text: async () => '' } as unknown as Response
    })
    const client = new FetchHttpClient()
    await client.post('https://x/api', { a: 1 })
    expect(sentBody).toBe('{"a":1}')
  })
})
```

- [ ] **Step 5: 跑测试**

Run: `pnpm --filter @zplayer/desktop test`
Expected: 2 个 case PASS

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/api/http.ts apps/desktop/src/api/http.test.ts apps/desktop/vitest.config.ts apps/desktop/package.json pnpm-lock.yaml
git commit -m "feat(desktop): FetchHttpClient 支持 form-urlencoded POST（规则书源搜索）"
```

---

## Task 4: mobile 改 import 走 shared/novel + uni 缓存

**Files:**
- Modify: `apps/mobile/src/utils/novel-resolve-cache.ts`（重写为 uni wrapper）
- Modify: `apps/mobile/src/pages-sub/novel-home/index.vue`
- Modify: `apps/mobile/src/pages-sub/novel-search/index.vue`
- Modify: `apps/mobile/src/pages-sub/novel-detail/index.vue`
- Modify: `apps/mobile/src/pages-sub/novel-catalog/index.vue`
- Modify: `apps/mobile/src/pages-sub/novel-reader/index.vue`
- Modify: `apps/mobile/src/pages/my/index.vue`

- [ ] **Step 1: 重写 novel-resolve-cache.ts**

`apps/mobile/src/utils/novel-resolve-cache.ts` 整体替换：
```ts
/**
 * mobile 端排行榜解析缓存 —— uni storage 实现。
 * shared 的 localStorageResolveCache 在 APP-JSCore 无 localStorage，mobile 必须走 uni。
 */
import type { NovelSearchResult, ResolveCache, ResolveCacheEntry } from '@zplayer/shared/novel'

const STORAGE_KEY = '__novel_rank_resolve_cache__'

export function uniResolveCache(): ResolveCache {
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
    set(key, value: NovelSearchResult[]) {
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

- [ ] **Step 2: 全局替换 novel import**

对下列文件，把 `@/adapters/novel/...`、`@/composables/useNovel...`、`@/composables/novel-reader-engine`、`@/stores/novel-*`、`@/utils/novel-resolve-cache` 的 import 全部改成 `@zplayer/shared/novel`：

- `apps/mobile/src/pages-sub/novel-home/index.vue`（lines 12-21）
- `apps/mobile/src/pages-sub/novel-search/index.vue`（lines 10-11）
- `apps/mobile/src/pages-sub/novel-detail/index.vue`（lines 17-22）
- `apps/mobile/src/pages-sub/novel-catalog/index.vue`（lines 8-9）
- `apps/mobile/src/pages-sub/novel-reader/index.vue`（lines 15-22）
- `apps/mobile/src/pages/my/index.vue`（line 252）

改法示例（novel-search）：
```diff
-import { aggregatedSearch } from '@/composables/useNovel'
-import type { MergedSearchResult } from '@/composables/useNovel'
+import { aggregatedSearch } from '@zplayer/shared/novel'
+import type { MergedSearchResult } from '@zplayer/shared/novel'
```

novel-reader 的（多行）：
```diff
-import { paginate, setCharWidths, type Page, type Bookmark } from '@/composables/novel-reader-engine'
-import { getNovelBookDetail, getNovelChapterContent, type MergedSearchResult } from '@/composables/useNovel'
-import { resolveBookSources } from '@/composables/useNovelRanking'
-import { normalizeNovelKey, novelMergeKey } from '@/adapters/novel/match'
-import type { NovelBook, NovelSearchResult } from '@/adapters/novel/types'
-import { useNovelHistoryStore } from '@/stores/novel-history'
-import { useNovelBookshelfStore } from '@/stores/novel-bookshelf'
-import { useNovelSettingStore, type ReaderTheme, type TurnPageType } from '@/stores/novel-setting'
+import { paginate, setCharWidths, type Page, type Bookmark } from '@zplayer/shared/novel'
+import { getNovelBookDetail, getNovelChapterContent, type MergedSearchResult } from '@zplayer/shared/novel'
+import { resolveBookSources } from '@zplayer/shared/novel'
+import { normalizeNovelKey, novelMergeKey } from '@zplayer/shared/novel'
+import type { NovelBook, NovelSearchResult } from '@zplayer/shared/novel'
+import { useNovelHistoryStore } from '@zplayer/shared/novel'
+import { useNovelBookshelfStore } from '@zplayer/shared/novel'
+import { useNovelSettingStore, type ReaderTheme, type TurnPageType } from '@zplayer/shared/novel'
```
（可合并成少量 import 行，但保持可读即可）

- [ ] **Step 3: novel-home 缓存注入**

`apps/mobile/src/pages-sub/novel-home/index.vue`：先 grep 出所有 `loadRanking(` / `resolveRankingProgressive(` 调用点，逐个加 `cache: uniResolveCache()`：
```bash
grep -n "loadRanking(\|resolveRankingProgressive(" apps/mobile/src/pages-sub/novel-home/index.vue
```
示例（line 83 附近）：
```diff
-    await resolveRankingProgressive(rawBooks, { resolveConcurrency: 6 })
+    await resolveRankingProgressive(rawBooks, { resolveConcurrency: 6, cache: uniResolveCache() })
```
文件顶部加：
```diff
+import { uniResolveCache } from '@/utils/novel-resolve-cache'
```

- [ ] **Step 4: novel-reader 缓存注入**

`apps/mobile/src/pages-sub/novel-reader/index.vue` 里调用 `resolveBookSources(title, author)` 处，加第三个参数 `uniResolveCache()`。顶部加：
```diff
+import { uniResolveCache } from '@/utils/novel-resolve-cache'
```
调用处（先 grep 定位）：
```diff
-      const sources = await resolveBookSources(title, author)
+      const sources = await resolveBookSources(title, author, uniResolveCache())
```

- [ ] **Step 5: 清理 mobile 残留引用**

Run: `grep -rn "@/adapters/novel\|@/composables/useNovel\|@/composables/novel-reader-engine\|@/stores/novel-\|from '@/utils/novel-resolve-cache" apps/mobile/src`
Expected: 只剩 `apps/mobile/src/utils/novel-resolve-cache.ts` 内部（合法，它 import @zplayer/shared/novel）。其余全部替换完。

- [ ] **Step 6: type-check**

Run: `pnpm type-check`
Expected: mobile + shared + desktop 全绿（desktop 此时 novel views 未建，但没引入 novel import，应绿）。

- [ ] **Step 7: Commit**

```bash
git add apps/mobile/src
git commit -m "refactor(monorepo): mobile novel 改 import @zplayer/shared/novel + uni 缓存注入"
```

---

## Task 5: desktop novel 共享数据 composables

**Files:**
- Create: `apps/desktop/src/composables/novel-book-cache.ts`
- Create: `apps/desktop/src/components/novel/NovelCard.vue`

- [ ] **Step 1: novel-book-cache.ts**

```ts
/**
 * 详情/目录/阅读器共享的章节列表内存缓存。
 * 解决 mobile 的"detail 预加载全书目，但 reader 只 refetch 首页"碎片化问题。
 */
import { getNovelBookDetail, preloadNovelAllChapters, type NovelBook } from '@zplayer/shared/novel'

const cache = new Map<string, { book: NovelBook, ts: number }>()
const TTL = 30 * 60 * 1000

export function getCachedBook(site: string, bookId: string): NovelBook | undefined {
  const hit = cache.get(`${site}:${bookId}`)
  if (hit && Date.now() - hit.ts < TTL) return hit.book
  return undefined
}

export function setCachedBook(book: NovelBook): void {
  cache.set(`${book.site}:${book.bookId}`, { book, ts: Date.now() })
}

/** 优先读缓存，miss 时 fetch。totalPages>1 时后台预加载全书目。 */
export async function loadBook(site: string, bookId: string): Promise<NovelBook> {
  const cached = getCachedBook(site, bookId)
  if (cached) return cached

  let book = await getNovelBookDetail(site, bookId)
  if (book.totalPages && book.totalPages > 1) {
    const all = await preloadNovelAllChapters(site, bookId)
    if (all.length) book = { ...book, chapters: all }
  }
  setCachedBook(book)
  return book
}
```

- [ ] **Step 2: NovelCard.vue**

仿 `apps/desktop/src/components/VideoCard.vue` 的视觉风格（封面 + 标题 + 作者）。先读 VideoCard.vue 确认现有类名约定，再写：
```vue
<script setup lang="ts">
defineProps<{
  coverUrl?: string
  title: string
  author?: string
  latestChapter?: string
}>()
</script>

<template>
  <div class="novel-card group">
    <div class="novel-card__cover">
      <img v-if="coverUrl" :src="coverUrl" :alt="title" loading="lazy" />
      <div v-else class="novel-card__cover-fallback">
        <span class="novel-card__mark">文</span>
      </div>
    </div>
    <div class="novel-card__title">{{ title }}</div>
    <div class="novel-card__author">{{ author || '未知作者' }}</div>
    <div v-if="latestChapter" class="novel-card__latest">{{ latestChapter }}</div>
  </div>
</template>

<style scoped>
.novel-card {
  cursor: pointer;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  transition: border-color 0.15s, transform 0.15s;
}
.novel-card:hover {
  border-color: var(--accent);
  transform: translateY(-2px);
}
.novel-card__cover {
  aspect-ratio: 3 / 4;
  background: var(--bg-hover);
  overflow: hidden;
}
.novel-card__cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.novel-card__cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.novel-card__mark {
  font-size: 28px;
  color: var(--accent);
  font-weight: 700;
}
.novel-card__title {
  padding: 8px 10px 2px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.novel-card__author {
  padding: 0 10px 6px;
  font-size: 12px;
  color: var(--text-muted);
}
.novel-card__latest {
  padding: 0 10px 8px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
```

- [ ] **Step 3: Commit**

```bash
git add apps/desktop/src/composables/novel-book-cache.ts apps/desktop/src/components/novel/NovelCard.vue
git commit -m "feat(desktop): novel 书籍缓存 + 书卡组件"
```

---

## Task 6: desktop novel views（7 个）

**Files:**
- Create: `apps/desktop/src/views/novel/Novel.vue`（榜单/发现）
- Create: `apps/desktop/src/views/novel/NovelSearch.vue`
- Create: `apps/desktop/src/views/novel/NovelShelf.vue`
- Create: `apps/desktop/src/views/novel/NovelHistory.vue`
- Create: `apps/desktop/src/views/novel/NovelDetail.vue`
- Create: `apps/desktop/src/views/novel/NovelCatalog.vue`
- Create: `apps/desktop/src/views/novel/NovelReader.vue`
- Create: `apps/desktop/src/composables/useNovelReader.ts`

各 view 从 mobile 对应页面移植业务逻辑（行为 spec 见下），UI 用 Naive UI + shell CSS 变量（`var(--bg-surface)` / `var(--accent)` 等，见 `src/style.css`）。

- [ ] **Step 1: Novel.vue（榜单）**

移植自 `apps/mobile/src/pages-sub/novel-home/index.vue` 的「发现」tab。

```vue
<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NSpin, NRadioGroup, NRadioButton } from 'naive-ui'
import { RANK_TABS, fetchRankingEntries, resolveRankingProgressive, type RankBook } from '@zplayer/shared/novel'
import type { Gender, RankKey } from '@zplayer/shared/novel'
import NovelCard from '../../components/novel/NovelCard.vue'

const router = useRouter()
const gender = ref<Gender>('male')
const activeRank = ref<RankKey>('hot')
const loading = ref(false)
const books = ref<RankBook[]>([])

const rankTabs = RANK_TABS

async function load() {
  loading.value = true
  books.value = []
  try {
    const raw = await fetchRankingEntries(gender.value, activeRank.value, { topN: 30 })
    books.value = raw
    // 渐进解析：逐条后台关联可读源，不阻塞首屏
    resolveRankingProgressive(raw, { resolveConcurrency: 6 }).catch(() => {})
  }
  finally {
    loading.value = false
  }
}

function openBook(book: RankBook) {
  const r = book.resolved
  if (r) {
    router.push({ path: '/novel/detail', query: { site: r.site, bookId: r.bookId } })
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">小说</h1>
      <div class="page-actions">
        <n-radio-group v-model:value="gender" size="small" @update:value="load">
          <n-radio-button value="male">男频</n-radio-button>
          <n-radio-button value="female">女频</n-radio-button>
        </n-radio-group>
      </div>
    </header>

    <div class="rank-tabs">
      <button
        v-for="t in rankTabs"
        :key="t.key"
        class="rank-tab"
        :class="{ 'rank-tab--active': t.key === activeRank }"
        @click="activeRank = t.key; load()"
      >
        {{ t.name }}
      </button>
    </div>

    <n-spin :show="loading">
      <div v-if="!books.length && !loading" class="empty">
        <n-empty description="暂无榜单数据" />
      </div>
      <div v-else class="book-grid">
        <div v-for="(b, i) in books" :key="i" class="book-item" @click="openBook(b)">
          <span class="book-rank">{{ b.rankIndex }}</span>
          <NovelCard
            :cover-url="b.coverUrl"
            :title="b.title"
            :author="b.author"
            :latest-chapter="b.resolved?.latestChapter"
          />
          <span class="book-status">{{ b.resolved ? '已关联' : '解析中…' }}</span>
        </div>
      </div>
    </n-spin>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 800; color: var(--text-primary); }
.rank-tabs { display: flex; gap: 6px; margin-bottom: 20px; }
.rank-tab {
  padding: 6px 16px; border-radius: 999px; font-size: 13px;
  background: var(--bg-elevated); color: var(--text-secondary);
  border: 1px solid var(--border); cursor: pointer; transition: all 0.15s;
}
.rank-tab:hover { color: var(--text-primary); border-color: var(--accent); }
.rank-tab--active { background: var(--accent-bg); color: var(--accent); border-color: var(--accent); }
.book-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 18px; }
.book-item { position: relative; }
.book-rank {
  position: absolute; top: -6px; left: -6px; z-index: 1;
  width: 24px; height: 24px; border-radius: 8px;
  background: var(--accent); color: #fff; font-size: 12px; font-weight: 700;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 2px 6px var(--accent-glow);
}
.book-status {
  position: absolute; bottom: 6px; right: 6px; z-index: 1;
  font-size: 11px; padding: 2px 8px; border-radius: 999px;
  background: rgba(0,0,0,0.55); color: #fff;
}
.empty { padding: 80px 0; }
</style>
```

- [ ] **Step 2: NovelSearch.vue**

移植自 `apps/mobile/src/pages-sub/novel-search/index.vue`（聚合搜索 + 搜索历史）。

```vue
<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { NInput, NButton, NEmpty } from 'naive-ui'
import { aggregatedSearch, type MergedSearchResult } from '@zplayer/shared/novel'
import { useNovelSettingStore } from '@zplayer/shared/novel'

const router = useRouter()
const settingStore = useNovelSettingStore()
const keyword = ref('')
const loading = ref(false)
const results = ref<MergedSearchResult[]>([])
const history = ref<string[]>([])

const HISTORY_KEY = '__novel_search_history__'

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    history.value = raw ? JSON.parse(raw) : []
  }
  catch { history.value = [] }
}
function saveHistory(kw: string) {
  const list = [kw, ...history.value.filter(h => h !== kw)].slice(0, 20)
  history.value = list
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list))
}

async function doSearch(kw?: string) {
  const q = (kw ?? keyword.value).trim()
  if (!q) return
  keyword.value = q
  saveHistory(q)
  settingStore.lastSearchKeyword = q
  loading.value = true
  results.value = []
  try {
    const { results: r } = await aggregatedSearch(q)
    results.value = r
  }
  finally {
    loading.value = false
  }
}

function openBook(r: MergedSearchResult) {
  const site = r.preferredSite
  const bookId = r.primary.bookId
  router.push({ path: '/novel/detail', query: { site, bookId } })
}

onMounted(() => {
  loadHistory()
  if (settingStore.lastSearchKeyword) {
    keyword.value = settingStore.lastSearchKeyword
  }
})
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">小说搜索</h1>
      <div class="search-box">
        <n-input v-model:value="keyword" placeholder="书名 / 作者" clearable @keyup.enter="doSearch()" />
        <n-button type="primary" :loading="loading" @click="doSearch()">搜索</n-button>
      </div>
    </header>

    <div v-if="history.length && !results.length" class="history">
      <div class="history-label">搜索历史</div>
      <div class="history-tags">
        <button v-for="h in history" :key="h" class="history-tag" @click="doSearch(h)">{{ h }}</button>
      </div>
    </div>

    <n-empty v-if="!loading && !results.length" description="搜索小说以开始" class="empty" />
    <div v-else class="result-list">
      <div v-for="r in results" :key="r.key" class="result-item" @click="openBook(r)">
        <img v-if="r.coverUrl" :src="r.coverUrl" class="result-cover" />
        <div class="result-info">
          <div class="result-title">{{ r.title }}</div>
          <div class="result-author">{{ r.author }}</div>
          <div class="result-desc">{{ r.description }}</div>
          <div class="result-meta">
            <span class="result-count">{{ r.sourceCount }} 源</span>
            <span v-for="s in r.sources" :key="s.site" class="result-site">{{ s.site }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; flex-direction: column; gap: 12px; margin-bottom: 20px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 800; color: var(--text-primary); }
.search-box { display: flex; gap: 8px; max-width: 560px; }
.history-label { font-size: 12px; color: var(--text-muted); margin-bottom: 8px; }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px; }
.history-tag {
  padding: 4px 12px; border-radius: 999px; font-size: 12px;
  background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border); cursor: pointer;
}
.history-tag:hover { color: var(--accent); border-color: var(--accent); }
.empty { padding: 80px 0; }
.result-list { display: flex; flex-direction: column; gap: 12px; }
.result-item {
  display: flex; gap: 14px; padding: 12px; border-radius: var(--radius-md);
  background: var(--bg-elevated); border: 1px solid var(--border); cursor: pointer; transition: border-color 0.15s;
}
.result-item:hover { border-color: var(--accent); }
.result-cover { width: 64px; height: 88px; object-fit: cover; border-radius: 6px; flex-shrink: 0; }
.result-info { min-width: 0; flex: 1; }
.result-title { font-size: 15px; font-weight: 600; color: var(--text-primary); }
.result-author { font-size: 13px; color: var(--text-muted); margin: 2px 0 4px; }
.result-desc {
  font-size: 13px; color: var(--text-secondary);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.result-meta { display: flex; align-items: center; gap: 8px; margin-top: 6px; flex-wrap: wrap; }
.result-count { font-size: 12px; color: var(--accent); }
.result-site { font-size: 12px; padding: 2px 8px; border-radius: 4px; background: var(--accent-bg); color: var(--accent); }
</style>
```

- [ ] **Step 3: NovelShelf.vue**

移植自 mobile novel-home 的「书架」tab + novel-source 导入/导出。

```vue
<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NButton, NModal, NInput, useMessage } from 'naive-ui'
import { useNovelBookshelfStore, useNovelSourceStore, useNovelHistoryStore } from '@zplayer/shared/novel'
import NovelCard from '../../components/novel/NovelCard.vue'

const router = useRouter()
const message = useMessage()
const bookshelfStore = useNovelBookshelfStore()
const sourceStore = useNovelSourceStore()
const historyStore = useNovelHistoryStore()

const showImport = ref(false)
const importText = ref('')

function openBook(site: string, bookId: string) {
  router.push({ path: '/novel/detail', query: { site, bookId } })
}

function removeBook(item: any) {
  bookshelfStore.removeBook(item.site, item.bookId)
}

function exportRules() {
  const text = sourceStore.exportRules()
  navigator.clipboard.writeText(text).then(() => {
    message.success('规则已复制到剪贴板')
  })
}

function doImport() {
  try {
    const n = sourceStore.importRules(importText.value)
    if (n > 0) message.success(`导入 ${n} 条规则`)
    else message.warning('无新规则（已存在或格式不符）')
  }
  catch {
    message.error('JSON 解析失败')
  }
  showImport.value = false
  importText.value = ''
}

function openReaderFromHistory(site: string, bookId: string) {
  const last = historyStore.getLastChapter(site, bookId)
  router.push({ path: '/novel/reader', query: { site, bookId, chapterId: last?.chapterId ?? '' } })
}
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">书架</h1>
      <div class="page-actions">
        <n-button size="small" @click="exportRules">导出规则</n-button>
        <n-button size="small" @click="showImport = true">导入规则</n-button>
      </div>
    </header>

    <n-empty v-if="!bookshelfStore.books.length" description="书架空空如也，去小说库发现好书" class="empty" />
    <div v-else class="shelf-grid">
      <div
        v-for="b in bookshelfStore.books"
        :key="b.id"
        class="shelf-item"
        @click="openBook(b.site, b.bookId)"
      >
        <NovelCard :cover-url="b.coverUrl" :title="b.title" :author="b.author" :latest-chapter="b.latestChapter" />
        <button class="shelf-remove" @click.stop="removeBook(b)">✕</button>
      </div>
    </div>

    <n-modal v-model:show="showImport">
      <div class="import-modal">
        <h3 class="import-title">导入规则书源（JSON）</h3>
        <n-input
          v-model:value="importText"
          type="textarea"
          :rows="10"
          placeholder='[{"name":"示例","origin":"https://example.com",...}]'
        />
        <div class="import-actions">
          <n-button @click="showImport = false">取消</n-button>
          <n-button type="primary" @click="doImport">导入</n-button>
        </div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 800; color: var(--text-primary); }
.page-actions { display: flex; gap: 8px; }
.empty { padding: 80px 0; }
.shelf-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 18px; }
.shelf-item { position: relative; }
.shelf-remove {
  position: absolute; top: -6px; right: -6px; z-index: 1;
  width: 22px; height: 22px; border-radius: 50%;
  background: var(--danger, #e5484d); color: #fff; font-size: 12px;
  display: flex; align-items: center; justify-content: center; cursor: pointer;
  border: none;
}
.import-modal { background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 24px; max-width: 520px; width: 100%; }
.import-title { font-size: 16px; font-weight: 700; color: var(--text-primary); margin-bottom: 12px; }
.import-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
```

- [ ] **Step 4: NovelHistory.vue**

```vue
<script setup lang="ts">
import { useRouter } from 'vue-router'
import { NEmpty, NButton, NPopconfirm } from 'naive-ui'
import { useNovelHistoryStore } from '@zplayer/shared/novel'

const router = useRouter()
const historyStore = useNovelHistoryStore()

function continueRead(item: any) {
  router.push({ path: '/novel/reader', query: { site: item.site, bookId: item.bookId, chapterId: item.chapterId } })
}

function openDetail(item: any) {
  router.push({ path: '/novel/detail', query: { site: item.site, bookId: item.bookId } })
}
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">阅读历史</h1>
      <n-button v-if="historyStore.history.length" size="small" @click="historyStore.clearHistory()">清空</n-button>
    </header>

    <n-empty v-if="!historyStore.history.length" description="暂无阅读历史" class="empty" />
    <div v-else class="history-list">
      <div v-for="h in historyStore.history" :key="h.id" class="history-item">
        <img v-if="h.coverUrl" :src="h.coverUrl" class="history-cover" />
        <div class="history-info" @click="openDetail(h)">
          <div class="history-title">{{ h.title }}</div>
          <div class="history-author">{{ h.author }}</div>
          <div class="history-chapter">读到：{{ h.chapterTitle }}</div>
        </div>
        <div class="history-actions">
          <n-button size="small" type="primary" @click="continueRead(h)">继续阅读</n-button>
          <n-popconfirm @positive-click="historyStore.removeHistory(h.site, h.bookId)">
            <template #trigger>
              <n-button size="small">删除</n-button>
            </template>
            删除这条历史？
          </n-popconfirm>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 800; color: var(--text-primary); }
.empty { padding: 80px 0; }
.history-list { display: flex; flex-direction: column; gap: 12px; }
.history-item {
  display: flex; gap: 14px; align-items: center; padding: 12px;
  background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-md);
}
.history-cover { width: 56px; height: 76px; object-fit: cover; border-radius: 6px; flex-shrink: 0; }
.history-info { flex: 1; min-width: 0; cursor: pointer; }
.history-title { font-size: 15px; font-weight: 600; color: var(--text-primary); }
.history-author { font-size: 13px; color: var(--text-muted); }
.history-chapter { font-size: 13px; color: var(--text-secondary); margin-top: 2px; }
.history-actions { display: flex; gap: 8px; flex-shrink: 0; }
</style>
```

- [ ] **Step 5: NovelDetail.vue**

移植自 `apps/mobile/src/pages-sub/novel-detail/index.vue`。数据流：query 里 site+bookId → `loadBook`（带预加载）→ 展示前 10 章 + 换源 + 进目录/阅读。

```vue
<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NSpin, NButton, NDropdown, NEmpty, useMessage } from 'naive-ui'
import {
  getNovelAdapter, resolveBookSources, useNovelBookshelfStore, useNovelHistoryStore,
  type NovelBook,
} from '@zplayer/shared/novel'
import { loadBook } from '../../composables/novel-book-cache'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const bookshelfStore = useNovelBookshelfStore()
const historyStore = useNovelHistoryStore()

const site = String(route.query.site || '')
const bookId = String(route.query.bookId || '')

const book = ref<NovelBook | null>(null)
const loading = ref(true)
const sourceOptions = ref<Array<{ label: string, key: string }>>([])
const currentSite = ref(site)

async function load() {
  loading.value = true
  try {
    book.value = await loadBook(currentSite.value, bookId)
  }
  catch (e: any) {
    message.error(`加载详情失败：${e?.message || e}`)
  }
  finally {
    loading.value = false
  }
}

async function refreshSources() {
  if (!book.value) return
  const srcs = await resolveBookSources(book.value.title, book.value.author)
  const preferred = getNovelAdapter(currentSite.value)
  const all = srcs.length ? srcs : preferred ? [{ site: currentSite.value }] : []
  sourceOptions.value = all.map((s: any) => ({
    label: getNovelAdapter(s.site)?.name || s.site,
    key: s.site,
  }))
}

function onSwitchSource(key: string | number) {
  currentSite.value = String(key)
  load()
}

const isShelf = computed(() => bookshelfStore.isBookmarked(currentSite.value, bookId))

function toggleShelf() {
  if (!book.value) return
  bookshelfStore.toggleBookmark({
    site: currentSite.value,
    bookId,
    title: book.value.title,
    author: book.value.author,
    description: book.value.description,
    coverUrl: book.value.coverUrl,
    latestChapter: book.value.latestChapter,
    sourceUrl: book.value.sourceUrl,
  })
}

function openCatalog() {
  router.push({ path: '/novel/catalog', query: { site: currentSite.value, bookId } })
}

function startRead(chapterId = '') {
  const target = chapterId || historyStore.getLastChapter(currentSite.value, bookId)?.chapterId || book.value?.chapters[0]?.id || ''
  router.push({ path: '/novel/reader', query: { site: currentSite.value, bookId, chapterId: target } })
}

onMounted(async () => {
  await load()
  if (book.value) refreshSources()
})
</script>

<template>
  <div class="page">
    <n-spin :show="loading">
      <n-empty v-if="!book && !loading" description="加载失败" />
      <div v-else-if="book" class="detail">
        <div class="detail-head">
          <img v-if="book.coverUrl" :src="book.coverUrl" class="detail-cover" />
          <div class="detail-info">
            <h1 class="detail-title">{{ book.title }}</h1>
            <div class="detail-author">作者：{{ book.author }}</div>
            <div v-if="book.tags?.length" class="detail-tags">
              <span v-for="t in book.tags" :key="t" class="detail-tag">{{ t }}</span>
            </div>
            <div class="detail-actions">
              <n-button type="primary" @click="startRead()">开始 / 继续阅读</n-button>
              <n-button @click="toggleShelf">{{ isShelf ? '移出书架' : '加入书架' }}</n-button>
              <n-button @click="openCatalog">目录</n-button>
              <n-dropdown :options="sourceOptions" @select="onSwitchSource">
                <n-button>换源（{{ getNovelAdapter(currentSite)?.name || currentSite }}）</n-button>
              </n-dropdown>
            </div>
          </div>
        </div>
        <p v-if="book.description" class="detail-desc">{{ book.description }}</p>
        <div class="detail-chapters">
          <h2 class="detail-section">章节（前 {{ Math.min(book.chapters.length, 10) }} 章）</h2>
          <div class="chapter-list">
            <button
              v-for="c in book.chapters.slice(0, 10)"
              :key="c.id"
              class="chapter-item"
              @click="startRead(c.id)"
            >
              {{ c.title }}
            </button>
          </div>
          <n-button v-if="book.chapters.length > 10" class="chapter-more" @click="openCatalog">查看全部 {{ book.chapters.length }} 章</n-button>
        </div>
      </div>
    </n-spin>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.detail-head { display: flex; gap: 24px; }
.detail-cover { width: 150px; height: 210px; object-fit: cover; border-radius: 10px; flex-shrink: 0; }
.detail-info { min-width: 0; flex: 1; }
.detail-title { font-family: var(--font-display); font-size: 26px; font-weight: 800; color: var(--text-primary); }
.detail-author { font-size: 14px; color: var(--text-muted); margin: 6px 0; }
.detail-tags { display: flex; gap: 6px; margin-bottom: 14px; flex-wrap: wrap; }
.detail-tag { font-size: 12px; padding: 2px 10px; border-radius: 4px; background: var(--accent-bg); color: var(--accent); }
.detail-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.detail-desc {
  margin-top: 24px; font-size: 14px; line-height: 1.7; color: var(--text-secondary);
  white-space: pre-line;
}
.detail-chapters { margin-top: 28px; }
.detail-section { font-size: 16px; font-weight: 700; color: var(--text-primary); margin-bottom: 12px; }
.chapter-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
.chapter-item {
  padding: 8px 12px; text-align: left; font-size: 13px; color: var(--text-secondary);
  background: var(--bg-elevated); border: 1px solid var(--border); border-radius: 6px; cursor: pointer;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.chapter-item:hover { color: var(--accent); border-color: var(--accent); }
.chapter-more { margin-top: 14px; }
</style>
```

- [ ] **Step 6: NovelCatalog.vue**

```vue
<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NSpin, NEmpty, useMessage } from 'naive-ui'
import { useNovelHistoryStore, type NovelBook, type NovelChapter } from '@zplayer/shared/novel'
import { loadBook } from '../../composables/novel-book-cache'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const historyStore = useNovelHistoryStore()

const site = String(route.query.site || '')
const bookId = String(route.query.bookId || '')

const book = ref<NovelBook | null>(null)
const loading = ref(true)

async function load() {
  loading.value = true
  try {
    book.value = await loadBook(site, bookId)
  }
  catch (e: any) {
    message.error(`目录加载失败：${e?.message || e}`)
  }
  finally {
    loading.value = false
  }
}

function openChapter(c: NovelChapter) {
  router.push({ path: '/novel/reader', query: { site, bookId, chapterId: c.id } })
}

function currentChapterId(): string {
  return historyStore.getLastChapter(site, bookId)?.chapterId || ''
}

const listEl = ref<HTMLElement | null>(null)
function scrollToTop() {
  if (listEl.value) listEl.value.scrollTop = 0
}
function scrollToBottom() {
  if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">{{ book?.title || '目录' }}</h1>
      <div class="page-actions">
        <n-button v-if="book?.chapters.length" size="small" @click="scrollToTop">顶部</n-button>
        <n-button v-if="book?.chapters.length" size="small" @click="scrollToBottom">底部</n-button>
      </div>
    </header>
    <n-spin :show="loading">
      <n-empty v-if="!book && !loading" description="目录加载失败" />
      <div v-else-if="book" ref="listEl" class="catalog">
        <button
          v-for="(c, i) in book.chapters"
          :key="c.id"
          class="catalog-item"
          :class="{ 'catalog-item--current': c.id === currentChapterId() }"
          @click="openChapter(c)"
        >
          <span class="catalog-index">{{ i + 1 }}</span>
          <span class="catalog-title">{{ c.title }}</span>
        </button>
      </div>
    </n-spin>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.page-actions { display: flex; gap: 8px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 800; color: var(--text-primary); }
.catalog { display: flex; flex-direction: column; gap: 4px; max-height: calc(100vh - 220px); overflow-y: auto; }
.catalog-item {
  display: flex; align-items: center; gap: 10px; padding: 8px 12px;
  background: var(--bg-elevated); border: 1px solid transparent; border-radius: 6px;
  font-size: 13px; color: var(--text-secondary); cursor: pointer; text-align: left;
}
.catalog-item:hover { border-color: var(--accent); color: var(--text-primary); }
.catalog-item--current { background: var(--accent-bg); color: var(--accent); }
.catalog-index { width: 28px; text-align: right; color: var(--text-muted); flex-shrink: 0; }
.catalog-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
```

- [ ] **Step 7: useNovelReader.ts composable**

阅读器数据流：加载章节 → 渲染 → 滚动进度持久化 → 上一章/下一章 → 换源。

```ts
/**
 * 桌面阅读器 composable。
 * 整章渲染 + 滚动（非分页），进度 = { progress, scrollTop }。
 */
import { ref, nextTick } from 'vue'
import {
  getNovelChapterContent, useNovelHistoryStore, useNovelSettingStore,
  type NovelBook, type NovelChapter,
} from '@zplayer/shared/novel'
import { loadBook } from './novel-book-cache'

export function useNovelReader(site: string, bookId: string) {
  const historyStore = useNovelHistoryStore()
  const settingStore = useNovelSettingStore()

  const book = ref<NovelBook | null>(null)
  const chapter = ref<NovelChapter | null>(null)
  const content = ref('')
  const loading = ref(false)
  const error = ref('')

  const container = ref<HTMLElement | null>(null)

  /** 章节正文 → 段落数组（按空行分段） */
  function splitParagraphs(text: string): string[] {
    return text.split(/\r?\n+/).map(s => s.trim()).filter(Boolean)
  }

  async function openChapter(chapterId: string, scrollTop = 0) {
    loading.value = true
    error.value = ''
    try {
      if (!book.value) {
        book.value = await loadBook(site, bookId)
      }
      const idx = book.value.chapters.findIndex(c => c.id === chapterId)
      if (idx === -1) throw new Error('章节不存在')
      chapter.value = book.value.chapters[idx]
      // 在 upsert 之前读 savedScrollTop（upsert 会移动 history 数组，不影响 map，
      // 但 reader 恢复滚动必须在每次进入该章时拿到正确值）
      const savedScrollTop = scrollTop || historyStore.getChapterScrollTop(site, bookId, chapterId)
      content.value = await getNovelChapterContent(site, bookId, chapterId, chapter.value.url)
      historyStore.upsert({
        site,
        bookId,
        title: book.value.title,
        author: book.value.author,
        coverUrl: book.value.coverUrl,
        latestChapter: book.value.latestChapter,
        sourceUrl: book.value.sourceUrl,
        chapterId,
        chapterTitle: chapter.value.title,
        chapterIndex: idx,
        totalChapters: book.value.chapters.length,
      })
      await nextTick()
      if (container.value) {
        container.value.scrollTop = savedScrollTop
      }
    }
    catch (e: any) {
      error.value = e?.message || '加载失败'
    }
    finally {
      loading.value = false
    }
  }

  /** 滚动时保存进度（debounce 500ms） */
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  function onScroll() {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      const el = container.value
      if (!el || !chapter.value) return
      const maxScroll = el.scrollHeight - el.clientHeight
      const progress = maxScroll > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 0
      historyStore.saveChapterProgress(site, bookId, chapter.value.id, progress, el.scrollTop)
    }, 500)
  }

  async function prevChapter() {
    if (!book.value || !chapter.value) return
    const idx = book.value.chapters.findIndex(c => c.id === chapter.value!.id)
    if (idx > 0) await openChapter(book.value.chapters[idx - 1].id)
  }

  async function nextChapter() {
    if (!book.value || !chapter.value) return
    const idx = book.value.chapters.findIndex(c => c.id === chapter.value!.id)
    if (idx < book.value.chapters.length - 1) await openChapter(book.value.chapters[idx + 1].id)
  }

  return {
    book, chapter, content, loading, error, container,
    splitParagraphs, openChapter, onScroll, prevChapter, nextChapter, settingStore,
  }
}
```

- [ ] **Step 8: NovelReader.vue**

```vue
<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NSelect, NSpin, NEmpty, NDropdown, NPopover, useMessage } from 'naive-ui'
import {
  useNovelBookmarkStore, useNovelSettingStore, READER_THEMES, FONT_SIZE_OPTIONS, LINE_HEIGHT_OPTIONS,
} from '@zplayer/shared/novel'
import { useNovelReader } from '../../composables/useNovelReader'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const bookmarkStore = useNovelBookmarkStore()
const settingStore = useNovelSettingStore()

const site = String(route.query.site || '')
const bookId = String(route.query.bookId || '')
const initialChapter = String(route.query.chapterId || '')

const reader = useNovelReader(site, bookId)
// 解构出顶层 ref，模板才能自动解包（reader 是普通对象，不解构则 reader.chapter.title 是 undefined）
const { loading, chapter, content, error, container, openChapter, onScroll, prevChapter, nextChapter, splitParagraphs } = reader

const showBookmarks = ref(false)
const paragraphs = computed(() => reader.splitParagraphs(reader.content.value))

// 主题 → CSS 变量（桌面端渲染用，仿 mobile READER_THEMES 调色板）
const THEME_CSS: Record<string, { bg: string, fg: string }> = {
  light: { bg: '#ffffff', fg: '#333333' },
  sepia: { bg: '#f5eddf', fg: '#3a3630' },
  dark: { bg: '#16161a', fg: '#c9c9cf' },
  green: { bg: '#c9e8c9', fg: '#1f3d1f' },
}
const themeCss = computed(() => THEME_CSS[settingStore.readerTheme] || THEME_CSS.dark)

function keyHandler(e: KeyboardEvent) {
  if (e.key === 'ArrowLeft') prevChapter()
  if (e.key === 'ArrowRight') nextChapter()
  if (e.key === ' ') {
    e.preventDefault()
    const el = container.value
    if (el) el.scrollTop += el.clientHeight * 0.8
  }
}

function onScroll() {
  reader.onScroll()
}

function addBookmark() {
  const el = container.value
  if (!el || !chapter.value) return
  const mid = el.scrollTop + el.clientHeight / 2
  const paras = paragraphs.value
  const pidx = paras.length ? Math.max(0, Math.min(paras.length - 1, Math.floor((mid / (el.scrollHeight || 1)) * paras.length))) : 0
  bookmarkStore.addBookmark({
    site, bookId,
    chapterId: chapter.value.id,
    chapterTitle: chapter.value.title,
    paragraphIndex: pidx,
    excerpt: paras[pidx]?.slice(0, 20) || '',
  })
  message.success('已加书签')
}

function jumpToBookmark(b: any) {
  router.push({ path: '/novel/reader', query: { site, bookId, chapterId: b.chapterId } })
  showBookmarks.value = false
}

onMounted(() => {
  window.addEventListener('keydown', keyHandler)
  reader.openChapter(initialChapter)
})
onUnmounted(() => window.removeEventListener('keydown', keyHandler))
</script>

<template>
  <div class="reader">
    <header class="reader-toolbar">
      <div class="reader-tools">
        <n-button size="tiny" @click="prevChapter()">上一章</n-button>
        <n-button size="tiny" @click="nextChapter()">下一章</n-button>
        <n-select v-model:value="settingStore.fontSize" :options="FONT_SIZE_OPTIONS.map(f => ({ label: `${f}px`, value: f }))" size="tiny" class="tool-select" />
        <n-select v-model:value="settingStore.lineHeight" :options="LINE_HEIGHT_OPTIONS.map(l => ({ label: `${l.toFixed(1)}`, value: l }))" size="tiny" class="tool-select" />
        <n-select v-model:value="settingStore.readerTheme" :options="READER_THEMES.map(t => ({ label: t.label, value: t.value }))" size="tiny" class="tool-select" />
        <n-button size="tiny" @click="addBookmark">加书签</n-button>
        <n-popover v-model:show="showBookmarks" trigger="click" placement="bottom">
          <template #trigger>
            <n-button size="tiny">书签（{{ bookmarkStore.bookmarksOfBook(site, bookId).length }}）</n-button>
          </template>
          <div class="bookmark-list">
            <div
              v-for="b in bookmarkStore.bookmarksOfBook(site, bookId)"
              :key="`${b.chapterId}:${b.paragraphIndex}`"
              class="bookmark-item"
              @click="jumpToBookmark(b)"
            >
              <div class="bookmark-chapter">{{ b.chapterTitle }}</div>
              <div class="bookmark-excerpt">{{ b.excerpt }}…</div>
            </div>
            <div v-if="!bookmarkStore.bookmarksOfBook(site, bookId).length" class="bookmark-empty">暂无书签</div>
          </div>
        </n-popover>
      </div>
      <div class="reader-chapter-title">{{ chapter?.title }}</div>
    </header>

    <div class="reader-body">
      <n-spin :show="loading">
        <n-empty v-if="error" :description="error" />
        <div
          ref="container"
          class="reader-content"
          :style="{
            background: themeCss.bg,
            color: themeCss.fg,
            fontSize: `${settingStore.fontSize}px`,
            lineHeight: settingStore.lineHeight,
          }"
          @scroll.passive="onScroll"
        >
          <h1 class="reader-title">{{ chapter?.title }}</h1>
          <p
            v-for="(p, i) in paragraphs"
            :key="i"
            class="reader-para"
            :data-pidx="i"
          >{{ p }}</p>
        </div>
      </n-spin>
    </div>
  </div>
</template>

<style scoped>
.reader { display: flex; flex-direction: column; height: 100%; }
.reader-toolbar {
  display: flex; align-items: center; gap: 12px; padding: 10px 24px;
  border-bottom: 1px solid var(--border); background: var(--bg-surface);
}
.reader-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tool-select { width: 90px; }
.reader-chapter-title { margin-left: auto; font-size: 13px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.reader-body { flex: 1; min-height: 0; }
.reader-content {
  height: 100%; overflow-y: auto; padding: 40px 15%;
  font-family: 'Georgia', 'PingFang SC', 'Microsoft YaHei', serif;
}
.reader-title { font-size: 1.4em; text-align: center; margin-bottom: 1.2em; }
.reader-para { margin: 0 0 1em; text-indent: 2em; }
.bookmark-list { max-height: 300px; overflow-y: auto; width: 260px; }
.bookmark-item { padding: 8px; border-radius: 6px; cursor: pointer; }
.bookmark-item:hover { background: var(--bg-hover); }
.bookmark-chapter { font-size: 13px; color: var(--text-primary); }
.bookmark-excerpt { font-size: 12px; color: var(--text-muted); }
.bookmark-empty { padding: 12px; font-size: 12px; color: var(--text-muted); }
</style>
```

- [ ] **Step 9: type-check 修复**

Run: `pnpm type-check`
Expected: desktop 报错逐个修（主要是 Naive UI 组件 props、`reader.loading.value` 模板解包、missing imports）。修完再跑直到全绿。

- [ ] **Step 10: Commit**

```bash
git add apps/desktop/src/views/novel apps/desktop/src/composables/useNovelReader.ts
git commit -m "feat(desktop): 新增小说 7 页面（榜单/搜索/书架/历史/详情/目录/阅读器）"
```

---

## Task 7: desktop shell 集成（router + sidebar + KeepAlive）

**Files:**
- Modify: `apps/desktop/src/router/index.js`
- Modify: `apps/desktop/src/components/Sidebar.vue`
- Modify: `apps/desktop/src/App.vue`

- [ ] **Step 1: router 加 7 条**

`apps/desktop/src/router/index.js`：
- imports 加：
```js
import NovelView from '../views/novel/Novel.vue'
import NovelSearchView from '../views/novel/NovelSearch.vue'
import NovelShelfView from '../views/novel/NovelShelf.vue'
import NovelHistoryView from '../views/novel/NovelHistory.vue'
import NovelDetailView from '../views/novel/NovelDetail.vue'
import NovelCatalogView from '../views/novel/NovelCatalog.vue'
import NovelReaderView from '../views/novel/NovelReader.vue'
```
- routes 加：
```js
  // 小说模块
  { path: '/novel', name: 'Novel', component: NovelView, meta: { keepAlive: true, title: '小说' } },
  { path: '/novel/search', name: 'NovelSearch', component: NovelSearchView, meta: { keepAlive: true, title: '小说搜索' } },
  { path: '/novel/shelf', name: 'NovelShelf', component: NovelShelfView, meta: { keepAlive: true, title: '书架' } },
  { path: '/novel/history', name: 'NovelHistory', component: NovelHistoryView, meta: { keepAlive: true, title: '阅读历史' } },
  { path: '/novel/detail', name: 'NovelDetail', component: NovelDetailView, meta: { title: '小说详情' } },
  { path: '/novel/catalog', name: 'NovelCatalog', component: NovelCatalogView, meta: { title: '小说目录' } },
  { path: '/novel/reader', name: 'NovelReader', component: NovelReaderView, meta: { title: '阅读' } },
```

- [ ] **Step 2: Sidebar 加小说分组**

`apps/desktop/src/components/Sidebar.vue`：
- `novelNavItems` 常量（放 musicNavItems 后）：
```js
const novelNavItems = [
  { path: '/novel', icon: '书', label: '小说库' },
  { path: '/novel/search', icon: '⌕', label: '小说搜索' },
  { path: '/novel/shelf', icon: '≣', label: '书架' },
  { path: '/novel/history', icon: '↺', label: '阅读历史' },
]
```
- template 加（音乐导航块之后）：
```html
    <!-- 小说导航 -->
    <div class="nav-group-label">小说</div>
    <nav class="nav">
      <RouterLink v-for="item in novelNavItems" :key="item.path" :to="item.path" class="nav-item">
        <span class="nav-icon">{{ item.icon }}</span>
        <span class="nav-label">{{ item.label }}</span>
      </RouterLink>
    </nav>
```

- [ ] **Step 3: App.vue KeepAlive include 加 novel 页**

`apps/desktop/src/App.vue` line 103：
```diff
-  <KeepAlive :include="['Home', 'Search', 'Sources', 'Favorites', 'Settings', 'Music', 'MusicSearch', 'MusicMine']">
+  <KeepAlive :include="['Home', 'Search', 'Sources', 'Favorites', 'Settings', 'Music', 'MusicSearch', 'MusicMine', 'Novel', 'NovelSearch', 'NovelShelf', 'NovelHistory']">
```

- [ ] **Step 4: type-check + dev 启动**

Run: `pnpm type-check` → 全绿
Run: `pnpm --filter @zplayer/desktop dev`（或 `pnpm dev:desktop`），确认无红屏、sidebar 有小说分组、路由可达。

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/router/index.js apps/desktop/src/components/Sidebar.vue apps/desktop/src/App.vue
git commit -m "feat(desktop): 接入小说路由 + sidebar 分组 + KeepAlive"
```

---

## Task 8: 收尾验证

**Files:** 无新增

- [ ] **Step 1: 全仓测试 + 类型检查**

Run: `pnpm test && pnpm type-check && pnpm build:shared`
Expected: 全绿。若有失败，逐个修（对照 Task 10 教训：合并行、缺 vue import、implicit any）。

- [ ] **Step 2: 防漂 grep**

Run:
```bash
grep -rn "@/adapters/novel\|@/composables/useNovel\|@/composables/novel-reader-engine\|@/stores/novel-" apps/mobile/src packages/shared/src apps/desktop/src
```
Expected: 无输出（mobile 已全走 shared）。

- [ ] **Step 3: desktop 手动验证清单**

用 `pnpm dev:desktop` 起桌面端，手动过：
- [ ] 小说库：榜单 tab 能加载，切换男/女频触发重新加载，条目显示"已关联/解析中"
- [ ] 点已关联条目 → 详情页 → 换源下拉能列候选 → 目录 → 前 10 章 + 全部
- [ ] 阅读器：整章渲染、滚轮滚动、←/→ 翻章、字号/行距/主题切换生效、加书签 → 书签列表跳转
- [ ] 关掉重开（或刷新）：历史恢复章节 + 滚动位置
- [ ] 书架：加/移书架、导入/导出规则
- [ ] 搜索：聚合搜索结果 + 点击进详情

- [ ] **Step 4: mobile 手动验证**

`pnpm dev` 起 H5，确认 novel 页能打开（榜单/搜索/详情/目录/阅读器），无红屏报错（尤其 `@zplayer/shared/novel` 导入链）。

- [ ] **Step 5: Commit（若收尾有修复）**

```bash
git add -A
git commit -m "fix(monorepo): 小说迁移收尾修复"
```

---

## Self-Review（已对照 spec 自查）

| Spec 要求 | 落点 |
|---|---|
| §1 三层架构 + `./novel` export | Task 1 Step 1 + barrel |
| §2 5+1 store，history progress 扩展 | Task 2 Step 8（scrollTop）+ Task 1 Step 4（bookmark） |
| §3 搬迁清单（11 文件 + 删 3） | Task 2 Step 1 |
| §3 factory 剥离 aaatxt/biquge22 + 读 store | Task 2 Step 3 |
| §3 novel-resolve-cache 存储注入 | Task 1 Step 3（shared localStorage 兜底）+ Task 4 Step 1（mobile uni wrapper） |
| §4 7 views + reader 整章渲染 + 键盘 + 主题 + 书签 | Task 6 |
| §5 FetchHttpClient form 编码 | Task 3 |
| §6 错误处理（Promise.allSettled 已有 / try-catch / 书签过期 toast） | Task 6 各 view 的 catch + 设计已说明 |
| §7 7 步迁移 + 提交计划 | Task 1-8 |
| 调研 bug：Q4 去重、Q5 默认值 | Task 2 Step 5/6 |
| 测试（concurrency / match / bookmark / http form） | Task 1 Step 6-8 + Task 3 Step 3 |

**待办注意**：mobile `novel-reader/index.vue` 里 `resolveBookSources(title, author)` 若还有第二处调用（除 source-switch），也需补 `uniResolveCache()` 第三参数（Task 4 Step 4 用 grep 定位所有调用点）。
