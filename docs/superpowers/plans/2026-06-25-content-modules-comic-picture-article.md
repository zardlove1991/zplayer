# 内容模块扩展：漫画 / 图片 /文章 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 zplayer 中新增漫画、图片、文章三类内容资源。沿用 zplayer 强类型 adapter 模式 + 现有 `HttpClient` / `proxyUrl` / Pinia persist 体系。tabbar 不动、入口放在「我的」→「功能」section。

**Architecture:** 抽 `ContentResource` 共享类型（`src/content/types.ts`）+ 三个 composable（`useContentSource` / `useContentBrowse` / `useContentReader`） + 三个 store（`content-source` / `content-history` / `content-bookmark`） + 三个 fallback adapter（硬编码示例源） + 三个 reader 组件 + `usePinchZoom` 手势 composable。**不引入 haoyong 的 JSON 规则引擎**（属于子项目 C 单独走流程）。

**Tech Stack:** Vue 3 + `<script setup lang="ts">` + Pinia 持久化 + auto-import + wot-design-uni + UnoCSS。**项目无测试运行器**（CLAUDE.md 已注明），TDD 步骤替换为「H5 dev 模式手测 + pnpm lint + 频繁 commit」。

**Spec:** `docs/superpowers/specs/2026-06-25-content-modules-comic-picture-article-design.md`

---

## 实现阶段硬性约定（必须遵守）

执行本 plan 任何 task 之前，先**主动 Skill 调用**对应技能（参考 [[feedback-vue-skills-and-commit-lang]]）：

| task 类型 | 调用技能 |
| --- | --- |
| 涉及 `<style lang="scss" scoped>` / UnoCSS 类 / unocss 配置 | **`frontend-design`**（写样式前） |
| 涉及 `<script setup lang="ts">` / `<template>` / composable / store / Pinia | **`vue-testing-best-practices`**（写 Vue 代码前） |
| `src/content/types.ts` 等纯类型 / adapter 业务逻辑 | `vue-testing-best-practices` |
| 纯 fixture JSON / 文档 | 不调用技能，但仍要中文 commit |

**commit 规范**：message 用中文。模板 `<type>(<scope>): <中文标题>` + 中文正文。type/scope 英文（feat/fix/docs/refactor/chore/test），标题与正文中文。

**type-check 收尾**：实现过程中跳过 `pnpm type-check`（参考 [[feedback-skip-ts-check-during-feature]]），留到 Task 14 收尾阶段统一跑。

---

## 任务 Skill 触发矩阵（速查）

| Task | 触发技能 |
| --- | --- |
| Task 1（types + 4 composable） | `vue-testing-best-practices` |
| Task 2（3 store） | `vue-testing-best-practices` |
| Task 3（factory） | `vue-testing-best-practices` |
| Task 4/5/6（adapter + fixture） | fixture 不触发；adapter TS 用 `vue-testing-best-practices` |
| Task 7（5 通用组件 + 3 reader stub） | **写样式**：`frontend-design`；**写 script**：`vue-testing-best-practices` |
| Task 8（content home） | 样式 `frontend-design` + script `vue-testing-best-practices` |
| Task 9/10/11（3 个 reader 组件 + 3 个 reader 页） | 样式 `frontend-design` + script `vue-testing-best-practices` |
| Task 12（source-edit） | 样式 `frontend-design` + script `vue-testing-best-practices` |
| Task 13（「我的」入口） | 样式 `frontend-design` + script `vue-testing-best-practices` |
| Task 14（收尾） | 不调用技能；跑 lint + type-check |

---

## File Structure

**新增（13 个文件）**

```
src/content/types.ts                              # 共享类型
src/content/composables/useContentSource.ts       # source composable
src/content/composables/useContentBrowse.ts       # 列表 composable
src/content/composables/useContentReader.ts       # 阅读 composable
src/composables/usePinchZoom.ts                   # 双指缩放手势
src/stores/content-source.ts                      # 内容源 store
src/stores/content-history.ts                     # 阅读历史 store
src/stores/content-bookmark.ts                    # 书签 store
src/adapters/content/factory.ts                   # 适配器工厂
src/adapters/content/comic-fallback.ts            # 漫画示例 adapter
src/adapters/content/picture-fallback.ts          # 图片示例 adapter
src/adapters/content/article-fallback.ts          # 文章示例 adapter
src/adapters/content/__fixtures__/comic-fallback.json
src/adapters/content/__fixtures__/picture-fallback.json
src/adapters/content/__fixtures__/article-fallback.json
src/components/content/ContentCover.vue
src/components/content/ContentCard.vue
src/components/content/ContentCategoryGrid.vue
src/components/content/ContentReader.vue
src/components/content/ContentReaderToolbar.vue
src/components/content/ComicReader.vue
src/components/content/PictureReader.vue
src/components/content/ArticleReader.vue
src/pages-sub/content/home.vue
src/pages-sub/content/source-edit.vue
src/pages-sub/content/comic/reader.vue
src/pages-sub/content/picture/reader.vue
src/pages-sub/content/article/reader.vue
```

**修改（1 个）**

```
src/pages/my/index.vue                            # 加 3 个 setting-row 入口
```

**Pages config**: 项目用 `@uni-helper/vite-plugin-uni-pages` 自动扫描 `src/pages/` + `src/pages-sub/`，新增 `pages-sub/content/*` 路径**无需手动注册 routes**。

---

## Task 1: 共享类型 + 抽象层骨架

**Files:**
- Create: `src/content/types.ts`
- Create: `src/content/composables/useContentSource.ts`
- Create: `src/content/composables/useContentBrowse.ts`
- Create: `src/content/composables/useContentReader.ts`
- Create: `src/composables/usePinchZoom.ts`

### Step 1.1: 写 types

`src/content/types.ts`：

```ts
export type ContentKind = 'comic' | 'picture' | 'article'

export const CONTENT_KINDS: readonly ContentKind[] = ['comic', 'picture', 'article'] as const

export const CONTENT_KIND_LABEL: Record<ContentKind, string> = {
  comic: '漫画',
  picture: '图片',
  article: '文章',
}

export interface ContentCategory {
  id: string
  name: string
  kind: ContentKind
}

export interface ContentSummary {
  id: string
  kind: ContentKind
  name: string
  cover?: string
  author?: string
  tags?: string[]
  desc?: string
  lastChapter?: string
  updatedAt?: number
}

export interface ContentChapter {
  id: string
  title: string
  index: number
  pageCount?: number
  wordCount?: number
  imageCount?: number
}

export interface ContentDetail extends ContentSummary {
  chapters: ContentChapter[]
}

export interface ContentPage {
  type: 'image' | 'text' | 'html'
  payload: string
  index: number
}

export interface ContentList {
  page: number
  pageCount: number
  total: number
  list: ContentSummary[]
}

export interface IContentAdapter {
  readonly kind: ContentKind
  getCategories(): Promise<ContentCategory[]>
  getList(categoryId: string, page: number, filters?: Record<string, any>): Promise<ContentList>
  getDetail(id: string): Promise<ContentDetail>
  getChapter(resourceId: string, chapterId: string, page?: number): Promise<{ pages: ContentPage[], total: number }>
  search(keyword: string, page: number): Promise<ContentList>
}

export interface ContentSource {
  id: string
  kind: ContentKind
  name: string
  url: string
  enabled: boolean
  ext?: Record<string, any>
}

export interface ContentHistoryItem {
  kind: ContentKind
  sourceId: string
  resourceId: string
  chapterId: string
  page: number
  progress: number
  updatedAt: number
}

export interface ContentBookmarkItem {
  kind: ContentKind
  sourceId: string
  resourceId: string
  chapterId: string
  page: number
  title: string
  createdAt: number
}
```

### Step 1.2: useContentSource

`src/content/composables/useContentSource.ts`：

```ts
import { useContentSourceStore } from '@/stores/content-source'
import { createContentAdapter } from '@/adapters/content/factory'
import type { ContentKind, ContentSource, IContentAdapter } from '@/content/types'
import { computed } from 'vue'

export function useContentSource() {
  const store = useContentSourceStore()

  function getAdapter(kind: ContentKind, sourceId?: string): IContentAdapter | null {
    const source: ContentSource | undefined = sourceId
      ? store.sources.find(s => s.id === sourceId)
      : store.sources.find(s => s.id === store.currentSourceIds[kind])
    if (!source) return null
    try {
      return createContentAdapter(source)
    } catch {
      return null
    }
  }

  function currentAdapter(kind: ContentKind) {
    return computed<IContentAdapter | null>(() => getAdapter(kind))
  }

  return {
    sources: computed(() => store.sources.filter(s => s.enabled)),
    allSources: computed(() => store.sources),
    currentSourceIds: computed(() => store.currentSourceIds),
    getAdapter,
    currentAdapter,
  }
}
```

### Step 1.3: useContentBrowse

`src/content/composables/useContentBrowse.ts`：

```ts
import type { IContentAdapter, ContentCategory, ContentList } from '@/content/types'
import { useToast } from '@/uni-app' // auto-imported; if fails import from 'wot-design-uni'

export function useContentBrowse(adapter: IContentAdapter | null) {
  const toast = useToast()

  async function loadCategories(): Promise<ContentCategory[]> {
    if (!adapter) return []
    try {
      return await adapter.getCategories()
    } catch (e: any) {
      toast.show(`加载分类失败：${e?.message || '未知错误'}`)
      return []
    }
  }

  async function loadList(categoryId: string, page = 1, filters?: Record<string, any>): Promise<ContentList | null> {
    if (!adapter) return null
    try {
      return await adapter.getList(categoryId, page, filters)
    } catch (e: any) {
      toast.show(`加载列表失败：${e?.message || '未知错误'}`)
      return null
    }
  }

  async function search(keyword: string, page = 1): Promise<ContentList | null> {
    if (!adapter) return null
    try {
      return await adapter.search(keyword, page)
    } catch (e: any) {
      toast.show(`搜索失败：${e?.message || '未知错误'}`)
      return null
    }
  }

  return { loadCategories, loadList, search }
}
```

> 注：项目 `wot-design-uni` 通过 auto-import 提供 `useToast`，无需显式 import；如果 TypeScript 报缺类型，从 `'wot-design-uni'` 显式 import 即可。

### Step 1.4: useContentReader

`src/content/composables/useContentReader.ts`：

```ts
import type { IContentAdapter, ContentDetail, ContentPage, ContentKind } from '@/content/types'
import { useContentHistoryStore } from '@/stores/content-history'
import { ref } from 'vue'

export function useContentReader(
  adapter: IContentAdapter | null,
  ctx: { kind: ContentKind, sourceId: string, resourceId: string },
) {
  const historyStore = useContentHistoryStore()
  const detail = ref<ContentDetail | null>(null)
  const pages = ref<ContentPage[]>([])
  const currentChapterId = ref('')
  const currentPage = ref(0)
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function loadDetail() {
    if (!adapter) return
    loading.value = true
    error.value = null
    try {
      detail.value = await adapter.getDetail(ctx.resourceId)
    } catch (e: any) {
      error.value = e?.message || '加载详情失败'
    } finally {
      loading.value = false
    }
  }

  async function loadChapter(chapterId: string) {
    if (!adapter) return
    loading.value = true
    error.value = null
    try {
      const res = await adapter.getChapter(ctx.resourceId, chapterId, 1)
      pages.value = res.pages
      currentChapterId.value = chapterId
      currentPage.value = 0
    } catch (e: any) {
      error.value = e?.message || '加载章节失败'
    } finally {
      loading.value = false
    }
  }

  function saveProgress(page: number, progress: number) {
    if (!currentChapterId.value) return
    historyStore.upsert({
      kind: ctx.kind,
      sourceId: ctx.sourceId,
      resourceId: ctx.resourceId,
      chapterId: currentChapterId.value,
      page,
      progress,
      updatedAt: Date.now(),
    })
  }

  function nextChapter() {
    if (!detail.value) return null
    const idx = detail.value.chapters.findIndex(c => c.id === currentChapterId.value)
    if (idx < 0 || idx >= detail.value.chapters.length - 1) return null
    return detail.value.chapters[idx + 1]
  }

  function prevChapter() {
    if (!detail.value) return null
    const idx = detail.value.chapters.findIndex(c => c.id === currentChapterId.value)
    if (idx <= 0) return null
    return detail.value.chapters[idx - 1]
  }

  return {
    detail,
    pages,
    currentChapterId,
    currentPage,
    loading,
    error,
    loadDetail,
    loadChapter,
    saveProgress,
    nextChapter,
    prevChapter,
  }
}
```

### Step 1.5: usePinchZoom

`src/composables/usePinchZoom.ts`：

```ts
import { ref } from 'vue'

interface PinchOptions {
  minScale?: number
  maxScale?: number
}

export function usePinchZoom(opts: PinchOptions = {}) {
  const min = opts.minScale ?? 1
  const max = opts.maxScale ?? 4
  const scale = ref(1)
  const tx = ref(0)
  const ty = ref(0)
  let startDist = 0
  let startScale = 1
  let startTx = 0
  let startTy = 0

  function dist(t0: any, t1: any): number {
    const dx = t0.x - t1.x
    const dy = t0.y - t1.y
    return Math.sqrt(dx * dx + dy * dy)
  }

  function onTouchStart(e: any) {
    if (e.touches.length < 2) return
    startDist = dist(e.touches[0], e.touches[1])
    startScale = scale.value
    startTx = tx.value
    startTy = ty.value
  }

  function onTouchMove(e: any) {
    if (e.touches.length < 2) return
    const d = dist(e.touches[0], e.touches[1])
    if (startDist <= 0) return
    let next = startScale * (d / startDist)
    if (next < min) next = min
    if (next > max) next = max
    scale.value = next
    if (next === 1) {
      tx.value = 0
      ty.value = 0
    }
  }

  function onTouchEnd() {
    if (scale.value < 1.05) {
      scale.value = 1
      tx.value = 0
      ty.value = 0
    }
  }

  function reset() {
    scale.value = 1
    tx.value = 0
    ty.value = 0
  }

  return {
    scale,
    tx,
    ty,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    reset,
  }
}
```

### Step 1.6: 手测 + commit

```bash
pnpm type-check 2>&1 | tail -20
# 预期：TypeScript 编译通过（auto-import 会自动发现新 composable）
```

```bash
git add src/content/ src/composables/usePinchZoom.ts
git commit -m "feat(content): 共享类型 + 抽象层 composable + pinch zoom 手势"
```

---

## Task 2: 三个 store

**Files:**
- Create: `src/stores/content-source.ts`
- Create: `src/stores/content-history.ts`
- Create: `src/stores/content-bookmark.ts`

### Step 2.1: content-source store

`src/stores/content-source.ts`：

```ts
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { ContentKind, ContentSource } from '@/content/types'

const MAX_HISTORY = 500

export const useContentSourceStore = defineStore('content-source', () => {
  const sources = ref<ContentSource[]>([])
  const currentSourceIds = ref<Record<ContentKind, string>>({
    comic: '',
    picture: '',
    article: '',
  })

  const sourcesByKind = computed(() => (kind: ContentKind) =>
    sources.value.filter(s => s.kind === kind && s.enabled),
  )

  function addSource(s: ContentSource) {
    if (sources.value.find(x => x.id === s.id)) return
    sources.value.push(s)
    if (!currentSourceIds.value[s.kind]) {
      currentSourceIds.value[s.kind] = s.id
    }
  }

  function removeSource(id: string) {
    const idx = sources.value.findIndex(s => s.id === id)
    if (idx === -1) return
    const removed = sources.value[idx]
    sources.value.splice(idx, 1)
    if (currentSourceIds.value[removed.kind] === id) {
      const next = sources.value.find(s => s.kind === removed.kind && s.enabled)
      currentSourceIds.value[removed.kind] = next?.id ?? ''
    }
  }

  function updateSource(id: string, data: Partial<ContentSource>) {
    const s = sources.value.find(x => x.id === id)
    if (s) Object.assign(s, data)
  }

  function setCurrentSource(kind: ContentKind, id: string) {
    currentSourceIds.value[kind] = id
  }

  return {
    sources,
    currentSourceIds,
    sourcesByKind,
    addSource,
    removeSource,
    updateSource,
    setCurrentSource,
  }
}, {
  persist: true,
})
```

### Step 2.2: content-history store

`src/stores/content-history.ts`：

```ts
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { ContentHistoryItem } from '@/content/types'

const MAX = 500

export const useContentHistoryStore = defineStore('content-history', () => {
  const history = ref<ContentHistoryItem[]>([])

  function keyOf(it: Pick<ContentHistoryItem, 'kind' | 'sourceId' | 'resourceId'>) {
    return `${it.kind}::${it.sourceId}::${it.resourceId}`
  }

  function upsert(item: ContentHistoryItem) {
    const k = keyOf(item)
    const idx = history.value.findIndex(h => keyOf(h) === k)
    if (idx >= 0) {
      history.value[idx] = item
    } else {
      history.value.unshift(item)
      if (history.value.length > MAX) history.value.length = MAX
    }
  }

  function find(kind: string, sourceId: string, resourceId: string) {
    return history.value.find(h => keyOf(h) === `${kind}::${sourceId}::${resourceId}`)
  }

  function remove(kind: string, sourceId: string, resourceId: string) {
    const k = `${kind}::${sourceId}::${resourceId}`
    const idx = history.value.findIndex(h => keyOf(h) === k)
    if (idx >= 0) history.value.splice(idx, 1)
  }

  return { history, upsert, find, remove }
}, {
  persist: true,
})
```

### Step 2.3: content-bookmark store

`src/stores/content-bookmark.ts`：

```ts
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { ContentBookmarkItem } from '@/content/types'

export const useContentBookmarkStore = defineStore('content-bookmark', () => {
  const bookmarks = ref<ContentBookmarkItem[]>([])

  function keyOf(it: Pick<ContentBookmarkItem, 'kind' | 'sourceId' | 'resourceId' | 'chapterId'>) {
    return `${it.kind}::${it.sourceId}::${it.resourceId}::${it.chapterId}`
  }

  function has(it: Pick<ContentBookmarkItem, 'kind' | 'sourceId' | 'resourceId' | 'chapterId'>) {
    return bookmarks.value.some(b => keyOf(b) === keyOf(it))
  }

  function add(item: Omit<ContentBookmarkItem, 'createdAt'>) {
    const full: ContentBookmarkItem = { ...item, createdAt: Date.now() }
    if (has(full)) return
    bookmarks.value.unshift(full)
  }

  function remove(kind: string, sourceId: string, resourceId: string, chapterId: string) {
    const k = `${kind}::${sourceId}::${resourceId}::${chapterId}`
    const idx = bookmarks.value.findIndex(b => keyOf(b) === k)
    if (idx >= 0) bookmarks.value.splice(idx, 1)
  }

  function toggle(item: Omit<ContentBookmarkItem, 'createdAt'>) {
    if (has(item)) remove(item.kind, item.sourceId, item.resourceId, item.chapterId)
    else add(item)
  }

  return { bookmarks, has, add, remove, toggle }
}, {
  persist: true,
})
```

### Step 2.4: 校验 + commit

```bash
pnpm lint src/stores/content-source.ts src/stores/content-history.ts src/stores/content-bookmark.ts 2>&1 | tail -10
# 预期：无 error
```

```bash
git add src/stores/content-source.ts src/stores/content-history.ts src/stores/content-bookmark.ts
git commit -m "feat(content): 三个内容 store（源/历史/书签）"
```

---

## Task 3: 适配器工厂

**Files:**
- Create: `src/adapters/content/factory.ts`

### Step 3.1: 写 factory

`src/adapters/content/factory.ts`：

```ts
import type { ContentSource, IContentAdapter } from '@/content/types'
import { ComicFallbackAdapter } from './comic-fallback'
import { PictureFallbackAdapter } from './picture-fallback'
import { ArticleFallbackAdapter } from './article-fallback'

export function createContentAdapter(source: ContentSource): IContentAdapter {
  switch (source.kind) {
    case 'comic':
      return new ComicFallbackAdapter(source)
    case 'picture':
      return new PictureFallbackAdapter(source)
    case 'article':
      return new ArticleFallbackAdapter(source)
    default:
      throw new Error(`Unsupported content kind: ${(source as ContentSource).kind}`)
  }
}
```

### Step 3.2: commit（适配器本身在 Task 4/5/6 才创建，TS 编译此时会失败）

```bash
git add src/adapters/content/factory.ts
git commit -m "feat(content): 适配器工厂（adapter 文件下个 task 创建）"
```

> 说明：Task 3 与 Task 4/5/6 严格耦合（factory 引用了三个未创建类）。**实操时**：先在 Task 3 写 factory + 创建空的 stub adapter（只实现 `kind` 字段），在 Task 4/5/6 替换为完整实现。详见 Task 4 头注。

---

## Task 4: 漫画示例 adapter + fixture

**Files:**
- Create: `src/adapters/content/__fixtures__/comic-fallback.json`
- Create: `src/adapters/content/comic-fallback.ts`

### Step 4.1: 写 fixture

`src/adapters/content/__fixtures__/comic-fallback.json`：

```json
{
  "categories": [
    { "id": "all", "name": "全部" },
    { "id": "action", "name": "热血" },
    { "id": "romance", "name": "恋爱" },
    { "id": "fantasy", "name": "奇幻" },
    { "id": "scifi", "name": "科幻" }
  ],
  "list": [
    {
      "id": "c1",
      "name": "示例漫画 1：星河之旅",
      "cover": "https://picsum.photos/seed/c1/300/450",
      "author": "张三",
      "tags": ["科幻", "冒险"],
      "desc": "一段穿越星河的冒险旅程。",
      "lastChapter": "第 12 话",
      "updatedAt": 1719283200000,
      "chapters": [
        { "id": "c1-ch1", "title": "第 1 话 启程", "index": 0, "pageCount": 5 },
        { "id": "c1-ch2", "title": "第 2 话 相遇", "index": 1, "pageCount": 4 },
        { "id": "c1-ch3", "title": "第 3 话 决战", "index": 2, "pageCount": 6 }
      ]
    },
    {
      "id": "c2",
      "name": "示例漫画 2：城市夜行者",
      "cover": "https://picsum.photos/seed/c2/300/450",
      "author": "李四",
      "tags": ["都市", "悬疑"],
      "desc": "深夜的城市，隐藏着什么秘密？",
      "lastChapter": "第 5 话",
      "updatedAt": 1719196800000,
      "chapters": [
        { "id": "c2-ch1", "title": "第 1 话 雨夜", "index": 0, "pageCount": 4 },
        { "id": "c2-ch2", "title": "第 2 话 跟踪", "index": 1, "pageCount": 5 }
      ]
    }
  ],
  "chapterPages": {
    "c1-ch1": [
      "https://picsum.photos/seed/c1p1/800/1200",
      "https://picsum.photos/seed/c1p2/800/1200",
      "https://picsum.photos/seed/c1p3/800/1200",
      "https://picsum.photos/seed/c1p4/800/1200",
      "https://picsum.photos/seed/c1p5/800/1200"
    ],
    "c1-ch2": [
      "https://picsum.photos/seed/c1ch2p1/800/1200",
      "https://picsum.photos/seed/c1ch2p2/800/1200",
      "https://picsum.photos/seed/c1ch2p3/800/1200",
      "https://picsum.photos/seed/c1ch2p4/800/1200"
    ],
    "c1-ch3": [
      "https://picsum.photos/seed/c1ch3p1/800/1200",
      "https://picsum.photos/seed/c1ch3p2/800/1200",
      "https://picsum.photos/seed/c1ch3p3/800/1200",
      "https://picsum.photos/seed/c1ch3p4/800/1200",
      "https://picsum.photos/seed/c1ch3p5/800/1200",
      "https://picsum.photos/seed/c1ch3p6/800/1200"
    ],
    "c2-ch1": [
      "https://picsum.photos/seed/c2p1/800/1200",
      "https://picsum.photos/seed/c2p2/800/1200",
      "https://picsum.photos/seed/c2p3/800/1200",
      "https://picsum.photos/seed/c2p4/800/1200"
    ],
    "c2-ch2": [
      "https://picsum.photos/seed/c2ch2p1/800/1200",
      "https://picsum.photos/seed/c2ch2p2/800/1200",
      "https://picsum.photos/seed/c2ch2p3/800/1200",
      "https://picsum.photos/seed/c2ch2p4/800/1200",
      "https://picsum.photos/seed/c2ch2p5/800/1200"
    ]
  }
}
```

> `import` JSON 文件需在 `tsconfig.json` 有 `resolveJsonModule: true`。项目已有（vite + vue-tsc 默认开启）。如果意外编译失败，加 `import fixture from './__fixtures__/comic-fallback.json'` 同时确认 `env.d.ts` 含 `declare module '*.json'`。

### Step 4.2: 写 ComicFallbackAdapter

`src/adapters/content/comic-fallback.ts`：

```ts
import type { ContentCategory, ContentChapter, ContentDetail, ContentKind, ContentList, ContentPage, ContentSource, IContentAdapter } from '@/content/types'
import fixture from './__fixtures__/comic-fallback.json'

export class ComicFallbackAdapter implements IContentAdapter {
  readonly kind: ContentKind = 'comic'
  // 示例 adapter 不真用 source.url，留着以备未来切换到真实源
  // eslint-disable-next-line unused-vars
  constructor(_source: ContentSource) {}

  async getCategories(): Promise<ContentCategory[]> {
    return fixture.categories.map(c => ({ ...c, kind: this.kind }))
  }

  async getList(categoryId: string, page = 1): Promise<ContentList> {
    const list = fixture.list
      .filter(c => categoryId === 'all' || c.tags?.includes(this.tagFromCategory(categoryId)))
      .map(c => this.toSummary(c))
    return {
      page,
      pageCount: 1,
      total: list.length,
      list,
    }
  }

  async getDetail(id: string): Promise<ContentDetail> {
    const c = fixture.list.find(x => x.id === id)
    if (!c) throw new Error(`Comic not found: ${id}`)
    return {
      ...this.toSummary(c),
      chapters: c.chapters as ContentChapter[],
    }
  }

  async getChapter(_resourceId: string, chapterId: string): Promise<{ pages: ContentPage[], total: number }> {
    const urls = (fixture.chapterPages as Record<string, string[]>)[chapterId] || []
    const pages: ContentPage[] = urls.map((u, i) => ({ type: 'image', payload: u, index: i }))
    return { pages, total: pages.length }
  }

  async search(keyword: string, page = 1): Promise<ContentList> {
    const list = fixture.list
      .filter(c => c.name.includes(keyword) || c.author?.includes(keyword))
      .map(c => this.toSummary(c))
    return { page, pageCount: 1, total: list.length, list }
  }

  private tagFromCategory(id: string): string {
    const map: Record<string, string> = {
      action: '冒险',
      romance: '恋爱',
      fantasy: '奇幻',
      scifi: '科幻',
    }
    return map[id] || id
  }

  private toSummary(c: any): any {
    // eslint-disable-next-line unused-vars
    const { chapters, ...rest } = c
    return { ...rest, kind: this.kind }
  }
}
```

### Step 4.3: 手测 + commit

```bash
pnpm type-check 2>&1 | tail -10
# 预期：通过
```

```bash
git add src/adapters/content/__fixtures__/comic-fallback.json src/adapters/content/comic-fallback.ts
git commit -m "feat(content): 漫画示例 adapter + fixture"
```

---

## Task 5: 图片示例 adapter + fixture

**Files:**
- Create: `src/adapters/content/__fixtures__/picture-fallback.json`
- Create: `src/adapters/content/picture-fallback.ts`

### Step 5.1: 写 fixture

`src/adapters/content/__fixtures__/picture-fallback.json`：

```json
{
  "categories": [
    { "id": "all", "name": "全部" },
    { "id": "nature", "name": "自然" },
    { "id": "city", "name": "城市" },
    { "id": "portrait", "name": "人像" }
  ],
  "list": [
    {
      "id": "p1",
      "name": "自然风光集",
      "cover": "https://picsum.photos/seed/p1/600/600",
      "author": "摄影集",
      "tags": ["自然"],
      "desc": "一组自然风光摄影。",
      "chapters": [
        { "id": "p1-ch1", "title": "山水", "index": 0, "imageCount": 6 },
        { "id": "p1-ch2", "title": "森林", "index": 1, "imageCount": 5 }
      ]
    },
    {
      "id": "p2",
      "name": "城市夜景",
      "cover": "https://picsum.photos/seed/p2/600/600",
      "author": "夜景集",
      "tags": ["城市"],
      "desc": "城市夜景合集。",
      "chapters": [
        { "id": "p2-ch1", "title": "霓虹", "index": 0, "imageCount": 8 }
      ]
    }
  ],
  "chapterImages": {
    "p1-ch1": [
      "https://picsum.photos/seed/p1ch1a/1200/800",
      "https://picsum.photos/seed/p1ch1b/1200/800",
      "https://picsum.photos/seed/p1ch1c/1200/800",
      "https://picsum.photos/seed/p1ch1d/1200/800",
      "https://picsum.photos/seed/p1ch1e/1200/800",
      "https://picsum.photos/seed/p1ch1f/1200/800"
    ],
    "p1-ch2": [
      "https://picsum.photos/seed/p1ch2a/1200/800",
      "https://picsum.photos/seed/p1ch2b/1200/800",
      "https://picsum.photos/seed/p1ch2c/1200/800",
      "https://picsum.photos/seed/p1ch2d/1200/800",
      "https://picsum.photos/seed/p1ch2e/1200/800"
    ],
    "p2-ch1": [
      "https://picsum.photos/seed/p2ch1a/1200/800",
      "https://picsum.photos/seed/p2ch1b/1200/800",
      "https://picsum.photos/seed/p2ch1c/1200/800",
      "https://picsum.photos/seed/p2ch1d/1200/800",
      "https://picsum.photos/seed/p2ch1e/1200/800",
      "https://picsum.photos/seed/p2ch1f/1200/800",
      "https://picsum.photos/seed/p2ch1g/1200/800",
      "https://picsum.photos/seed/p2ch1h/1200/800"
    ]
  }
}
```

### Step 5.2: 写 PictureFallbackAdapter

`src/adapters/content/picture-fallback.ts`：

```ts
import type { ContentCategory, ContentChapter, ContentDetail, ContentKind, ContentList, ContentPage, ContentSource, IContentAdapter } from '@/content/types'
import fixture from './__fixtures__/picture-fallback.json'

export class PictureFallbackAdapter implements IContentAdapter {
  readonly kind: ContentKind = 'picture'
  // eslint-disable-next-line unused-vars
  constructor(_source: ContentSource) {}

  async getCategories(): Promise<ContentCategory[]> {
    return fixture.categories.map(c => ({ ...c, kind: this.kind }))
  }

  async getList(categoryId: string, page = 1): Promise<ContentList> {
    const list = fixture.list
      .filter(c => categoryId === 'all' || c.tags?.some((t: string) => this.tagFromCategory(categoryId).includes(t)))
      .map(c => this.toSummary(c))
    return { page, pageCount: 1, total: list.length, list }
  }

  async getDetail(id: string): Promise<ContentDetail> {
    const c = fixture.list.find(x => x.id === id)
    if (!c) throw new Error(`Picture album not found: ${id}`)
    return { ...this.toSummary(c), chapters: c.chapters as ContentChapter[] }
  }

  async getChapter(_resourceId: string, chapterId: string): Promise<{ pages: ContentPage[], total: number }> {
    const urls = (fixture.chapterImages as Record<string, string[]>)[chapterId] || []
    const pages: ContentPage[] = urls.map((u, i) => ({ type: 'image', payload: u, index: i }))
    return { pages, total: pages.length }
  }

  async search(keyword: string, page = 1): Promise<ContentList> {
    const list = fixture.list
      .filter(c => c.name.includes(keyword) || c.author?.includes(keyword))
      .map(c => this.toSummary(c))
    return { page, pageCount: 1, total: list.length, list }
  }

  private tagFromCategory(id: string): string[] {
    const map: Record<string, string[]> = {
      nature: ['自然', '山水', '森林'],
      city: ['城市', '夜景', '霓虹'],
      portrait: ['人像'],
    }
    return map[id] || [id]
  }

  private toSummary(c: any): any {
    // eslint-disable-next-line unused-vars
    const { chapters, ...rest } = c
    return { ...rest, kind: this.kind }
  }
}
```

### Step 5.3: commit

```bash
git add src/adapters/content/__fixtures__/picture-fallback.json src/adapters/content/picture-fallback.ts
git commit -m "feat(content): 图片示例 adapter + fixture"
```

---

## Task 6: 文章示例 adapter + fixture

**Files:**
- Create: `src/adapters/content/__fixtures__/article-fallback.json`
- Create: `src/adapters/content/article-fallback.ts`

### Step 6.1: 写 fixture

`src/adapters/content/__fixtures__/article-fallback.json`：

```json
{
  "categories": [
    { "id": "all", "name": "全部" },
    { "id": "tech", "name": "技术" },
    { "id": "life", "name": "生活" },
    { "id": "story", "name": "故事" }
  ],
  "list": [
    {
      "id": "a1",
      "name": "示例文章 1：Vue 3 响应式原理",
      "cover": "https://picsum.photos/seed/a1/600/400",
      "author": "技术小哥",
      "tags": ["技术"],
      "desc": "从源码理解 Vue 3 的响应式系统。",
      "lastChapter": "完整版",
      "chapters": [
        { "id": "a1-ch1", "title": "正文", "index": 0, "wordCount": 3 }
      ]
    },
    {
      "id": "a2",
      "name": "示例文章 2：城市角落的咖啡店",
      "cover": "https://picsum.photos/seed/a2/600/400",
      "author": "生活家",
      "tags": ["生活", "故事"],
      "desc": "一家咖啡店里发生的小故事。",
      "chapters": [
        { "id": "a2-ch1", "title": "正文", "index": 0, "wordCount": 4 }
      ]
    }
  ],
  "chapterContent": {
    "a1-ch1": [
      "Vue 3 的响应式系统基于 Proxy。",
      "当读取对象的属性时，track 函数会把这个属性与当前的副作用关联起来。",
      "当属性被修改时，trigger 会通知所有关联的副作用重新执行。"
    ],
    "a2-ch1": [
      "推开那扇木门，咖啡的香气扑面而来。",
      "靠窗的位置上，一个女孩正在翻一本旧书。",
      "我点了一杯拿铁，坐在她对面。",
      "我们对视了一秒，然后都笑了。"
    ]
  }
}
```

### Step 6.2: 写 ArticleFallbackAdapter

`src/adapters/content/article-fallback.ts`：

```ts
import type { ContentCategory, ContentChapter, ContentDetail, ContentKind, ContentList, ContentPage, ContentSource, IContentAdapter } from '@/content/types'
import fixture from './__fixtures__/article-fallback.json'

export class ArticleFallbackAdapter implements IContentAdapter {
  readonly kind: ContentKind = 'article'
  // eslint-disable-next-line unused-vars
  constructor(_source: ContentSource) {}

  async getCategories(): Promise<ContentCategory[]> {
    return fixture.categories.map(c => ({ ...c, kind: this.kind }))
  }

  async getList(categoryId: string, page = 1): Promise<ContentList> {
    const list = fixture.list
      .filter(c => categoryId === 'all' || c.tags?.includes(this.tagFromCategory(categoryId)))
      .map(c => this.toSummary(c))
    return { page, pageCount: 1, total: list.length, list }
  }

  async getDetail(id: string): Promise<ContentDetail> {
    const c = fixture.list.find(x => x.id === id)
    if (!c) throw new Error(`Article not found: ${id}`)
    return { ...this.toSummary(c), chapters: c.chapters as ContentChapter[] }
  }

  async getChapter(_resourceId: string, chapterId: string): Promise<{ pages: ContentPage[], total: number }> {
    const paras = (fixture.chapterContent as Record<string, string[]>)[chapterId] || []
    const pages: ContentPage[] = paras.map((p, i) => ({ type: 'text', payload: p, index: i }))
    return { pages, total: pages.length }
  }

  async search(keyword: string, page = 1): Promise<ContentList> {
    const list = fixture.list
      .filter(c => c.name.includes(keyword) || c.author?.includes(keyword))
      .map(c => this.toSummary(c))
    return { page, pageCount: 1, total: list.length, list }
  }

  private tagFromCategory(id: string): string {
    const map: Record<string, string> = {
      tech: '技术',
      life: '生活',
      story: '故事',
    }
    return map[id] || id
  }

  private toSummary(c: any): any {
    // eslint-disable-next-line unused-vars
    const { chapters, ...rest } = c
    return { ...rest, kind: this.kind }
  }
}
```

### Step 6.3: type-check + commit

```bash
pnpm type-check 2>&1 | tail -10
# 预期：通过（factory.ts 现在能 resolve 所有 adapter）
```

```bash
git add src/adapters/content/__fixtures__/article-fallback.json src/adapters/content/article-fallback.ts
git commit -m "feat(content): 文章示例 adapter + fixture"
```

---

## Task 7: 通用组件

**Files:**
- Create: `src/components/content/ContentCover.vue`
- Create: `src/components/content/ContentCard.vue`
- Create: `src/components/content/ContentCategoryGrid.vue`
- Create: `src/components/content/ContentReaderToolbar.vue`
- Create: `src/components/content/ContentReader.vue`

### Step 7.1: ContentCover

`src/components/content/ContentCover.vue`：

```vue
<template>
  <view
    class="content-cover"
    :style="cover ? { backgroundImage: `url(${proxyResourceUrl(cover)})` } : {}"
  >
    <view v-if="!cover" class="cover-fallback">
      <wd-icon name="photo" size="48px" color="var(--zy-text-dim)" />
    </view>
  </view>
</template>

<script setup lang="ts">
import { proxyResourceUrl } from '@/api/http'

defineProps<{
  cover?: string
  aspectRatio?: string  // e.g. "2 / 3", "16 / 9", "1 / 1"
}>()
</script>

<style lang="scss" scoped>
.content-cover {
  position: relative;
  width: 100%;
  background-color: var(--zy-bg-card-hover);
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  aspect-ratio: v-bind('props.aspectRatio || "2 / 3"');
  overflow: hidden;
  border-radius: 8rpx;
}
.cover-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
```

> 注：上面 `v-bind('props...')` 在 `<script setup>` 顶层需 `const props = defineProps<...>()` 重新赋值。修正：

```vue
<script setup lang="ts">
import { proxyResourceUrl } from '@/api/http'

const props = defineProps<{
  cover?: string
  aspectRatio?: string
}>()
</script>
```

### Step 7.2: ContentCard

`src/components/content/ContentCard.vue`：

```vue
<template>
  <view class="content-card" @tap="$emit('click', item)">
    <ContentCover :cover="item.cover" :aspect-ratio="aspectRatio" />
    <view class="info">
      <text class="name">{{ item.name }}</text>
      <text v-if="item.author" class="author">{{ item.author }}</text>
      <text v-if="item.lastChapter" class="latest">{{ item.lastChapter }}</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import type { ContentSummary } from '@/content/types'
import ContentCover from './ContentCover.vue'

withDefaults(defineProps<{
  item: ContentSummary
  aspectRatio?: string
}>(), {
  aspectRatio: '2 / 3',
})

defineEmits<{
  (e: 'click', item: ContentSummary): void
}>()
</script>

<style lang="scss" scoped>
.content-card {
  display: flex;
  flex-direction: column;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  overflow: hidden;
  &:active { transform: scale(0.96); }
}
.info {
  padding: 10rpx 12rpx 14rpx;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}
.name {
  font-size: 24rpx;
  color: var(--zy-text);
  font-weight: 500;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.35;
}
.author, .latest {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}
</style>
```

### Step 7.3: ContentCategoryGrid

`src/components/content/ContentCategoryGrid.vue`：

```vue
<template>
  <scroll-view scroll-x class="cat-scroll" :show-scrollbar="false">
    <view class="cat-row">
      <view
        v-for="c in categories"
        :key="c.id"
        class="cat-chip"
        :class="{ active: c.id === modelValue }"
        @tap="$emit('update:modelValue', c.id)"
      >
        <text class="cat-text">{{ c.name }}</text>
      </view>
    </view>
  </scroll-view>
</template>

<script setup lang="ts">
import type { ContentCategory } from '@/content/types'

defineProps<{
  categories: ContentCategory[]
  modelValue: string
}>()

defineEmits<{
  (e: 'update:modelValue', v: string): void
}>()
</script>

<style lang="scss" scoped>
.cat-scroll { white-space: nowrap; }
.cat-row {
  display: inline-flex;
  gap: 16rpx;
  padding: 16rpx 24rpx;
}
.cat-chip {
  padding: 8rpx 24rpx;
  border-radius: 32rpx;
  background: var(--zy-bg-card);
  &.active {
    background: var(--zy-accent);
    .cat-text { color: #fff; }
  }
}
.cat-text {
  font-size: 24rpx;
  color: var(--zy-text);
}
</style>
```

### Step 7.4: ContentReaderToolbar

`src/components/content/ContentReaderToolbar.vue`：

```vue
<template>
  <view class="reader-toolbar">
    <view class="left" @tap="$emit('prev')">
      <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
      <text class="label">上一章</text>
    </view>
    <view class="middle" @tap="$emit('chapters')">
      <text class="chapter-title">{{ chapterTitle }}</text>
      <text class="progress">{{ progressText }}</text>
    </view>
    <view class="right" @tap="$emit('bookmark')">
      <wd-icon :name="bookmarked ? 'bookmark' : 'bookmark-outline'" size="20px" :color="bookmarked ? 'var(--zy-accent)' : 'var(--zy-text)'" />
      <text class="label">书签</text>
    </view>
  </view>
</template>

<script setup lang="ts">
defineProps<{
  chapterTitle: string
  progressText: string
  bookmarked: boolean
}>()

defineEmits<{
  (e: 'prev'): void
  (e: 'next'): void
  (e: 'chapters'): void
  (e: 'bookmark'): void
}>()
</script>

<style lang="scss" scoped>
.reader-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16rpx 24rpx;
  background: var(--zy-bg-card);
  border-top: 1rpx solid var(--zy-bg-card-hover);
}
.left, .right {
  display: flex;
  align-items: center;
  gap: 6rpx;
  flex: 0 0 auto;
}
.middle {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2rpx;
  padding: 0 24rpx;
}
.chapter-title {
  font-size: 26rpx;
  color: var(--zy-text);
}
.progress {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}
.label {
  font-size: 20rpx;
  color: var(--zy-text);
}
</style>
```

### Step 7.5: ContentReader dispatcher

`src/components/content/ContentReader.vue`：

```vue
<template>
  <ComicReader
    v-if="kind === 'comic'"
    :detail="detail"
    :pages="pages"
    :source-id="sourceId"
    :resource-id="resourceId"
    @progress="onProgress"
  />
  <PictureReader
    v-else-if="kind === 'picture'"
    :detail="detail"
    :pages="pages"
    :source-id="sourceId"
    :resource-id="resourceId"
    @progress="onProgress"
  />
  <ArticleReader
    v-else
    :detail="detail"
    :pages="pages"
    :source-id="sourceId"
    :resource-id="resourceId"
    @progress="onProgress"
  />
</template>

<script setup lang="ts">
import type { ContentDetail, ContentPage, ContentKind } from '@/content/types'
import ComicReader from './ComicReader.vue'
import PictureReader from './PictureReader.vue'
import ArticleReader from './ArticleReader.vue'

defineProps<{
  kind: ContentKind
  detail: ContentDetail | null
  pages: ContentPage[]
  sourceId: string
  resourceId: string
}>()

const emit = defineEmits<{
  (e: 'progress', payload: { page: number, progress: number }): void
}>()

function onProgress(p: { page: number, progress: number }) {
  emit('progress', p)
}
</script>
```

> 注：Task 7 仅创建 dispatcher；三个具体 reader（`ComicReader` / `PictureReader` / `ArticleReader`）在 Task 9/10/11 创建。先创建空 stub（仅 `template` 占位），让 dispatcher 能编译。

### Step 7.6: 创建三个空 reader stub

`src/components/content/ComicReader.vue`（占位）：

```vue
<template>
  <view class="reader-stub">ComicReader（待 Task 9 填充）</view>
</template>
<script setup lang="ts">
import type { ContentDetail, ContentPage } from '@/content/types'
defineProps<{
  detail: ContentDetail | null
  pages: ContentPage[]
  sourceId: string
  resourceId: string
}>()
defineEmits<{ (e: 'progress', p: { page: number, progress: number }): void }>()
</script>
<style lang="scss" scoped>
.reader-stub {
  padding: 40rpx;
  color: var(--zy-text-dim);
  text-align: center;
}
</style>
```

`src/components/content/PictureReader.vue`：把 `ComicReader` 里的「ComicReader（待 Task 10 填充）」替换为「PictureReader（待 Task 10 填充）」，其余相同。

`src/components/content/ArticleReader.vue`：把上同替换为「ArticleReader（待 Task 11 填充）」，其余相同。

### Step 7.7: type-check + commit

```bash
pnpm type-check 2>&1 | tail -15
# 预期：通过
```

```bash
git add src/components/content/
git commit -m "feat(content): 通用 reader 组件（cover/card/category/toolbar/dispatcher + 3 reader stub）"
```

---

## Task 8: content home 页

**Files:**
- Create: `src/pages-sub/content/home.vue`

### Step 8.1: 写 home

`src/pages-sub/content/home.vue`：

```vue
<template>
  <view class="content-home">
    <view class="header">
      <text class="title">{{ kindLabel }}</text>
      <view class="actions">
        <view class="icon-btn" @tap="goSourceEdit">
          <wd-icon name="add" size="22px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <view v-if="!hasSource" class="empty">
      <text class="empty-title">还没有{{ kindLabel }}源</text>
      <text class="empty-desc">点击右上角添加或加载示例源</text>
      <view class="empty-action" @tap="loadExample">
        <text class="empty-action-text">加载示例源</text>
      </view>
    </view>

    <template v-else>
      <ContentCategoryGrid
        v-if="categories.length"
        v-model="selectedCategoryId"
        :categories="categories"
      />
      <view v-if="list.length" class="grid">
        <view
          v-for="item in list"
          :key="item.id"
          class="grid-cell"
        >
          <ContentCard :item="item" @click="goDetail(item)" />
        </view>
      </view>
      <view v-else-if="!loading" class="empty">
        <text class="empty-desc">暂无内容</text>
      </view>
    </template>
  </view>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import ContentCategoryGrid from '@/components/content/ContentCategoryGrid.vue'
import ContentCard from '@/components/content/ContentCard.vue'
import { useContentSource } from '@/content/composables/useContentSource'
import { useContentBrowse } from '@/content/composables/useContentBrowse'
import { CONTENT_KIND_LABEL, type ContentCategory, type ContentKind, type ContentSummary } from '@/content/types'

const kind = ref<ContentKind>('comic')
const selectedCategoryId = ref('all')
const categories = ref<ContentCategory[]>([])
const list = ref<ContentSummary[]>([])
const loading = ref(false)

const kindLabel = computed(() => CONTENT_KIND_LABEL[kind.value])
const { currentAdapter, getAdapter, sources } = useContentSource()
const adapter = computed(() => currentAdapter(kind.value).value)
const hasSource = computed(() => sources.value.some(s => s.kind === kind.value))
const browse = computed(() => useContentBrowse(adapter.value))

onLoad((q: any) => {
  if (q?.kind === 'comic' || q?.kind === 'picture' || q?.kind === 'article') {
    kind.value = q.kind
  }
  uni.setNavigationBarTitle({ title: kindLabel.value })
})

async function refresh() {
  if (!adapter.value) return
  loading.value = true
  categories.value = await browse.value.loadCategories()
  if (!selectedCategoryId.value && categories.value[0]) {
    selectedCategoryId.value = categories.value[0].id
  }
  const res = await browse.value.loadList(selectedCategoryId.value, 1)
  list.value = res?.list ?? []
  loading.value = false
}

onMounted(refresh)

function goDetail(item: ContentSummary) {
  uni.navigateTo({
    url: `/pages-sub/content/${kind.value}/reader?sourceId=${currentAdapter(kind.value).value ? sources.value.find(s => s.kind === kind.value)!.id : ''}&resourceId=${item.id}`,
  })
}

function goSourceEdit() {
  uni.navigateTo({ url: `/pages-sub/content/source-edit?kind=${kind.value}` })
}

function loadExample() {
  // 添加一个示例源
  const { useContentSourceStore } = await import('@/stores/content-source')
  const store = useContentSourceStore()
  const id = `example-${kind.value}`
  store.addSource({
    id,
    kind: kind.value,
    name: `示例${kindLabel.value}源`,
    url: 'https://example.com',
    enabled: true,
  })
  // 重置 selected 然后 refresh
  selectedCategoryId.value = 'all'
  refresh()
}
</script>

<style lang="scss" scoped>
.content-home {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--zy-bg);
}
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 24rpx;
}
.title {
  font-size: 36rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.icon-btn {
  padding: 8rpx;
}
.grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 20rpx;
  padding: 0 24rpx 40rpx;
}
.grid-cell {
  width: 100%;
}
.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 80rpx 24rpx;
  gap: 16rpx;
}
.empty-title {
  font-size: 30rpx;
  color: var(--zy-text);
  font-weight: 500;
}
.empty-desc {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}
.empty-action {
  margin-top: 24rpx;
  padding: 16rpx 48rpx;
  background: var(--zy-accent);
  border-radius: 32rpx;
}
.empty-action-text {
  font-size: 26rpx;
  color: #fff;
}
</style>
```

> 注：上面 `loadExample` 用了 `await import(...)` 在非 async 函数里会报错。修正：把 `loadExample` 改为 async：

```ts
async function loadExample() {
  const { useContentSourceStore } = await import('@/stores/content-source')
  const store = useContentSourceStore()
  const id = `example-${kind.value}`
  store.addSource({
    id,
    kind: kind.value,
    name: `示例${kindLabel.value}源`,
    url: 'https://example.com',
    enabled: true,
  })
  selectedCategoryId.value = 'all'
  await refresh()
}
```

### Step 8.2: 手测 + commit

```bash
pnpm dev:h5
# 浏览器打开 /pages-sub/content/home?kind=comic
# 预期：empty 状态 → 点击"加载示例源" → 分类 chip + 2 个示例漫画卡片
```

```bash
git add src/pages-sub/content/home.vue
git commit -m "feat(content): 内容 home 页（kind 路由 + empty 引导 + 分类 + 列表）"
```

---

## Task 9: 漫画 reader 页面 + ComicReader 组件

**Files:**
- Modify: `src/components/content/ComicReader.vue`
- Create: `src/pages-sub/content/comic/reader.vue`

### Step 9.1: 实现 ComicReader

替换 `src/components/content/ComicReader.vue`：

```vue
<template>
  <view
    class="comic-reader"
    @touchstart="onTouchStart"
    @touchmove="onTouchMove"
    @touchend="onTouchEnd"
  >
    <view
      v-for="page in pages"
      :key="page.index"
      class="page-cell"
      :class="{ visible: page.index === currentIndex }"
    >
      <view
        class="page-img"
        :style="{
          backgroundImage: `url(${proxyResourceUrl(page.payload)})`,
          transform: `scale(${scale}) translate(${tx}px, ${ty}px)`,
        }"
      />
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import type { ContentDetail, ContentPage } from '@/content/types'
import { proxyResourceUrl } from '@/api/http'
import { usePinchZoom } from '@/composables/usePinchZoom'

const props = defineProps<{
  detail: ContentDetail | null
  pages: ContentPage[]
  sourceId: string
  resourceId: string
}>()

const emit = defineEmits<{
  (e: 'progress', p: { page: number, progress: number }): void
}>()

const currentIndex = ref(0)
let touchStartX = 0
let touchStartY = 0
const { scale, tx, ty, onTouchStart: onPinchStart, onTouchMove: onPinchMove, onTouchEnd: onPinchEnd, reset } = usePinchZoom()

function onTouchStart(e: any) {
  if (e.touches.length >= 2) {
    onPinchStart(e)
    return
  }
  touchStartX = e.touches[0]?.x ?? 0
  touchStartY = e.touches[0]?.y ?? 0
}

function onTouchMove(e: any) {
  if (e.touches.length >= 2) {
    onPinchMove(e)
  }
}

function onTouchEnd(e: any) {
  if (e.touches.length >= 2) {
    onPinchEnd()
    return
  }
  if (scale.value > 1) {
    reset()
    return
  }
  const endX = e.changedTouches[0]?.x ?? 0
  const endY = e.changedTouches[0]?.y ?? 0
  const dx = endX - touchStartX
  const dy = endY - touchStartY
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
    if (dx < 0 && currentIndex.value < props.pages.length - 1) {
      currentIndex.value++
    } else if (dx > 0 && currentIndex.value > 0) {
      currentIndex.value--
    }
    reset()
  }
}

watch(currentIndex, (idx) => {
  const total = props.pages.length
  const progress = total > 0 ? (idx + 1) / total : 0
  emit('progress', { page: idx, progress })
})
</script>

<style lang="scss" scoped>
.comic-reader {
  position: relative;
  width: 100%;
  min-height: 100vh;
  background: #000;
  overflow: hidden;
}
.page-cell {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.2s;
  pointer-events: none;
  &.visible {
    opacity: 1;
    pointer-events: auto;
  }
}
.page-img {
  width: 100%;
  height: 100vh;
  background-color: #000;
  background-size: contain;
  background-repeat: no-repeat;
  background-position: center;
  transform-origin: center center;
}
</style>
```

### Step 9.2: reader 页面

`src/pages-sub/content/comic/reader.vue`：

```vue
<template>
  <view class="reader-page">
    <view v-if="loading" class="loading">
      <text>加载中...</text>
    </view>
    <view v-else-if="error" class="error">
      <text>{{ error }}</text>
      <view class="retry" @tap="reload">
        <text>点此重试</text>
      </view>
    </view>
    <ContentReader
      v-else-if="detail"
      kind="comic"
      :detail="detail"
      :pages="pages"
      :source-id="sourceId"
      :resource-id="resourceId"
      @progress="onProgress"
    />
    <ContentReaderToolbar
      v-if="detail"
      :chapter-title="currentChapterTitle"
      :progress-text="progressText"
      :bookmarked="bookmarked"
      @prev="goPrev"
      @chapters="openChapterSheet"
      @bookmark="toggleBookmark"
    />
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import ContentReader from '@/components/content/ContentReader.vue'
import ContentReaderToolbar from '@/components/content/ContentReaderToolbar.vue'
import { useContentSource } from '@/content/composables/useContentSource'
import { useContentReader } from '@/content/composables/useContentReader'
import { useContentBookmarkStore } from '@/stores/content-bookmark'
import { useContentHistoryStore } from '@/stores/content-history'

const sourceId = ref('')
const resourceId = ref('')

const { getAdapter } = useContentSource()
const adapter = computed(() => getAdapter('comic', sourceId.value))
const {
  detail, pages, currentChapterId, currentPage, loading, error,
  loadDetail, loadChapter, saveProgress, nextChapter, prevChapter,
} = useContentReader(adapter.value, { kind: 'comic', sourceId: sourceId.value, resourceId: resourceId.value })

const bookmarkStore = useContentBookmarkStore()
const historyStore = useContentHistoryStore()

const currentChapterTitle = computed(() => {
  if (!detail.value) return ''
  return detail.value.chapters.find(c => c.id === currentChapterId.value)?.title ?? ''
})

const progressText = computed(() => {
  if (!pages.value.length) return '0%'
  return `${Math.round(((currentPage.value + 1) / pages.value.length) * 100)}%`
})

const bookmarked = computed(() => {
  if (!currentChapterId.value) return false
  return bookmarkStore.has({
    kind: 'comic', sourceId: sourceId.value, resourceId: resourceId.value, chapterId: currentChapterId.value,
  })
})

onLoad(async (q: any) => {
  sourceId.value = q?.sourceId || ''
  resourceId.value = q?.resourceId || ''
  await loadDetail()
  if (detail.value?.chapters[0]) {
    await loadChapter(detail.value.chapters[0].id)
    // 恢复阅读历史
    const h = historyStore.find('comic', sourceId.value, resourceId.value)
    if (h) {
      const idx = detail.value.chapters.findIndex(c => c.id === h.chapterId)
      if (idx >= 0) {
        await loadChapter(h.chapterId)
        currentPage.value = h.page
      }
    }
  }
})

function reload() {
  loadDetail()
}

function onProgress(p: { page: number, progress: number }) {
  currentPage.value = p.page
  saveProgress(p.page, p.progress)
}

function goPrev() {
  const prev = prevChapter()
  if (prev) loadChapter(prev.id)
}

function openChapterSheet() {
  // 简化：弹一个简单 picker，实际可改用 wd-action-sheet + 列表
  uni.showActionSheet({
    itemList: detail.value?.chapters.map(c => c.title) ?? [],
    success: (e) => {
      const ch = detail.value?.chapters[e.tapIndex]
      if (ch) loadChapter(ch.id)
    },
  })
}

function toggleBookmark() {
  if (!currentChapterId.value || !detail.value) return
  bookmarkStore.toggle({
    kind: 'comic',
    sourceId: sourceId.value,
    resourceId: resourceId.value,
    chapterId: currentChapterId.value,
    page: currentPage.value,
    title: `${detail.value.name} - ${currentChapterTitle.value}`,
  })
  uni.showToast({ title: bookmarked.value ? '已加书签' : '已取消书签', icon: 'none' })
}
</script>

<style lang="scss" scoped>
.reader-page {
  position: relative;
  width: 100%;
  min-height: 100vh;
  background: #000;
  padding-bottom: 100rpx;
}
.loading, .error {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  height: 100vh;
  color: #fff;
  gap: 24rpx;
}
.retry {
  padding: 12rpx 32rpx;
  background: var(--zy-accent);
  color: #fff;
  border-radius: 32rpx;
}
</style>
```

### Step 9.3: type-check + 手测

```bash
pnpm type-check 2>&1 | tail -10
# 预期：通过
```

```bash
pnpm dev:h5
# 打开 /pages-sub/content/comic/reader?sourceId=example-comic&resourceId=c1
# 预期：黑底 reader，左右滑动翻页，双指缩放，底部 toolbar
```

### Step 9.4: commit

```bash
git add src/components/content/ComicReader.vue src/pages-sub/content/comic/reader.vue
git commit -m "feat(content): 漫画 reader 组件 + reader 页面（左右翻页 + 双指缩放 + 书签 + 进度）"
```

---

## Task 10: 图片 reader 页面 + PictureReader 组件

**Files:**
- Modify: `src/components/content/PictureReader.vue`
- Create: `src/pages-sub/content/picture/reader.vue`

### Step 10.1: 实现 PictureReader

替换 `src/components/content/PictureReader.vue`：

```vue
<template>
  <view
    class="picture-reader"
    @touchstart="onTouchStart"
    @touchmove="onTouchMove"
    @touchend="onTouchEnd"
  >
    <view
      v-for="page in pages"
      :key="page.index"
      class="img-cell"
      :class="{ visible: page.index === currentIndex }"
    >
      <view
        class="img-bg"
        :style="{
          backgroundImage: `url(${proxyResourceUrl(page.payload)})`,
          transform: `scale(${scale}) translate(${tx}px, ${ty}px)`,
        }"
      />
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import type { ContentDetail, ContentPage } from '@/content/types'
import { proxyResourceUrl } from '@/api/http'
import { usePinchZoom } from '@/composables/usePinchZoom'

const props = defineProps<{
  detail: ContentDetail | null
  pages: ContentPage[]
  sourceId: string
  resourceId: string
}>()

const emit = defineEmits<{
  (e: 'progress', p: { page: number, progress: number }): void
}>()

const currentIndex = ref(0)
let touchStartX = 0
const { scale, tx, ty, onTouchStart: onPinchStart, onTouchMove: onPinchMove, onTouchEnd: onPinchEnd, reset } = usePinchZoom()

function onTouchStart(e: any) {
  if (e.touches.length >= 2) { onPinchStart(e); return }
  touchStartX = e.touches[0]?.x ?? 0
}
function onTouchMove(e: any) { if (e.touches.length >= 2) onPinchMove(e) }
function onTouchEnd(e: any) {
  if (e.touches.length >= 2) { onPinchEnd(); return }
  if (scale.value > 1) { reset(); return }
  const endX = e.changedTouches[0]?.x ?? 0
  const dx = endX - touchStartX
  if (Math.abs(dx) > 50) {
    if (dx < 0 && currentIndex.value < props.pages.length - 1) currentIndex.value++
    else if (dx > 0 && currentIndex.value > 0) currentIndex.value--
    reset()
  }
}

watch(currentIndex, (idx) => {
  const total = props.pages.length
  const progress = total > 0 ? (idx + 1) / total : 0
  emit('progress', { page: idx, progress })
})
</script>

<style lang="scss" scoped>
.picture-reader {
  position: relative;
  width: 100%;
  min-height: 100vh;
  background: #111;
  overflow: hidden;
}
.img-cell {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.2s;
  pointer-events: none;
  &.visible { opacity: 1; pointer-events: auto; }
}
.img-bg {
  width: 100%;
  height: 100vh;
  background-color: #111;
  background-size: contain;
  background-repeat: no-repeat;
  background-position: center;
  transform-origin: center center;
}
</style>
```

### Step 10.2: reader 页面

`src/pages-sub/content/picture/reader.vue`：

```vue
<template>
  <view class="reader-page">
    <view v-if="loading" class="loading"><text>加载中...</text></view>
    <view v-else-if="error" class="error">
      <text>{{ error }}</text>
      <view class="retry" @tap="reload"><text>点此重试</text></view>
    </view>
    <ContentReader
      v-else-if="detail"
      kind="picture"
      :detail="detail"
      :pages="pages"
      :source-id="sourceId"
      :resource-id="resourceId"
      @progress="onProgress"
    />
    <ContentReaderToolbar
      v-if="detail"
      :chapter-title="currentChapterTitle"
      :progress-text="progressText"
      :bookmarked="bookmarked"
      @prev="goPrev"
      @chapters="openChapterSheet"
      @bookmark="toggleBookmark"
    />
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import ContentReader from '@/components/content/ContentReader.vue'
import ContentReaderToolbar from '@/components/content/ContentReaderToolbar.vue'
import { useContentSource } from '@/content/composables/useContentSource'
import { useContentReader } from '@/content/composables/useContentReader'
import { useContentBookmarkStore } from '@/stores/content-bookmark'
import { useContentHistoryStore } from '@/stores/content-history'

const sourceId = ref('')
const resourceId = ref('')

const { getAdapter } = useContentSource()
const adapter = computed(() => getAdapter('picture', sourceId.value))
const {
  detail, pages, currentChapterId, currentPage, loading, error,
  loadDetail, loadChapter, saveProgress, prevChapter,
} = useContentReader(adapter.value, { kind: 'picture', sourceId: sourceId.value, resourceId: resourceId.value })

const bookmarkStore = useContentBookmarkStore()
const historyStore = useContentHistoryStore()

const currentChapterTitle = computed(() =>
  detail.value?.chapters.find(c => c.id === currentChapterId.value)?.title ?? '',
)
const progressText = computed(() =>
  pages.value.length ? `${Math.round(((currentPage.value + 1) / pages.value.length) * 100)}%` : '0%',
)
const bookmarked = computed(() => {
  if (!currentChapterId.value) return false
  return bookmarkStore.has({
    kind: 'picture', sourceId: sourceId.value, resourceId: resourceId.value, chapterId: currentChapterId.value,
  })
})

onLoad(async (q: any) => {
  sourceId.value = q?.sourceId || ''
  resourceId.value = q?.resourceId || ''
  await loadDetail()
  if (detail.value?.chapters[0]) {
    await loadChapter(detail.value.chapters[0].id)
    const h = historyStore.find('picture', sourceId.value, resourceId.value)
    if (h) {
      await loadChapter(h.chapterId)
      currentPage.value = h.page
    }
  }
})

function reload() { loadDetail() }
function onProgress(p: { page: number, progress: number }) {
  currentPage.value = p.page
  saveProgress(p.page, p.progress)
}
function goPrev() {
  const prev = prevChapter()
  if (prev) loadChapter(prev.id)
}
function openChapterSheet() {
  uni.showActionSheet({
    itemList: detail.value?.chapters.map(c => c.title) ?? [],
    success: (e) => {
      const ch = detail.value?.chapters[e.tapIndex]
      if (ch) loadChapter(ch.id)
    },
  })
}
function toggleBookmark() {
  if (!currentChapterId.value || !detail.value) return
  bookmarkStore.toggle({
    kind: 'picture',
    sourceId: sourceId.value,
    resourceId: resourceId.value,
    chapterId: currentChapterId.value,
    page: currentPage.value,
    title: `${detail.value.name} - ${currentChapterTitle.value}`,
  })
  uni.showToast({ title: bookmarked.value ? '已加书签' : '已取消书签', icon: 'none' })
}
</script>

<style lang="scss" scoped>
.reader-page {
  position: relative;
  width: 100%;
  min-height: 100vh;
  background: #111;
  padding-bottom: 100rpx;
}
.loading, .error {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  height: 100vh;
  color: #fff;
  gap: 24rpx;
}
.retry {
  padding: 12rpx 32rpx;
  background: var(--zy-accent);
  color: #fff;
  border-radius: 32rpx;
}
</style>
```

### Step 10.3: type-check + 手测 + commit

```bash
pnpm type-check 2>&1 | tail -10
```

```bash
pnpm dev:h5
# /pages-sub/content/picture/reader?sourceId=example-picture&resourceId=p1
# 预期：黑底图片滑动 + 双指缩放
```

```bash
git add src/components/content/PictureReader.vue src/pages-sub/content/picture/reader.vue
git commit -m "feat(content): 图片 reader 组件 + reader 页面"
```

---

## Task 11: 文章 reader 页面 + ArticleReader 组件

**Files:**
- Modify: `src/components/content/ArticleReader.vue`
- Create: `src/pages-sub/content/article/reader.vue`

### Step 11.1: 实现 ArticleReader

替换 `src/components/content/ArticleReader.vue`：

```vue
<template>
  <scroll-view
    class="article-reader"
    scroll-y
    :scroll-top="0"
    @scroll="onScroll"
  >
    <view class="article-body">
      <text v-for="page in pages" :key="page.index" class="paragraph">
        {{ page.payload }}
      </text>
    </view>
  </scroll-view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type { ContentDetail, ContentPage } from '@/content/types'

const props = defineProps<{
  detail: ContentDetail | null
  pages: ContentPage[]
  sourceId: string
  resourceId: string
}>()

const emit = defineEmits<{
  (e: 'progress', p: { page: number, progress: number }): void
}>()

const lastEmit = ref(0)

function onScroll(e: any) {
  // 节流：1 秒内只发一次
  const now = Date.now()
  if (now - lastEmit.value < 1000) return
  const scrollTop = e.detail?.scrollTop ?? 0
  const scrollHeight = e.detail?.scrollHeight ?? 1
  const progress = Math.min(1, scrollTop / Math.max(1, scrollHeight - 600))
  emit('progress', { page: 0, progress })
  lastEmit.value = now
}
</script>

<style lang="scss" scoped>
.article-reader {
  width: 100%;
  height: 100vh;
  background: var(--zy-bg);
}
.article-body {
  padding: 32rpx 40rpx 120rpx;
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}
.paragraph {
  font-size: 30rpx;
  line-height: 1.8;
  color: var(--zy-text);
}
</style>
```

### Step 11.2: reader 页面

`src/pages-sub/content/article/reader.vue`：

```vue
<template>
  <view class="reader-page">
    <view v-if="loading" class="loading"><text>加载中...</text></view>
    <view v-else-if="error" class="error">
      <text>{{ error }}</text>
      <view class="retry" @tap="reload"><text>点此重试</text></view>
    </view>
    <template v-else-if="detail">
      <view class="article-header">
        <text class="title">{{ detail.name }}</text>
        <text v-if="detail.author" class="author">{{ detail.author }}</text>
      </view>
      <ContentReader
        kind="article"
        :detail="detail"
        :pages="pages"
        :source-id="sourceId"
        :resource-id="resourceId"
        @progress="onProgress"
      />
      <ContentReaderToolbar
        :chapter-title="currentChapterTitle"
        :progress-text="progressText"
        :bookmarked="bookmarked"
        @prev="goPrev"
        @chapters="openChapterSheet"
        @bookmark="toggleBookmark"
      />
    </template>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import ContentReader from '@/components/content/ContentReader.vue'
import ContentReaderToolbar from '@/components/content/ContentReaderToolbar.vue'
import { useContentSource } from '@/content/composables/useContentSource'
import { useContentReader } from '@/content/composables/useContentReader'
import { useContentBookmarkStore } from '@/stores/content-bookmark'
import { useContentHistoryStore } from '@/stores/content-history'

const sourceId = ref('')
const resourceId = ref('')

const { getAdapter } = useContentSource()
const adapter = computed(() => getAdapter('article', sourceId.value))
const {
  detail, pages, currentChapterId, currentPage, loading, error,
  loadDetail, loadChapter, saveProgress, prevChapter,
} = useContentReader(adapter.value, { kind: 'article', sourceId: sourceId.value, resourceId: resourceId.value })

const bookmarkStore = useContentBookmarkStore()
const historyStore = useContentHistoryStore()

const currentChapterTitle = computed(() =>
  detail.value?.chapters.find(c => c.id === currentChapterId.value)?.title ?? '',
)
const progressText = ref('0%')
const bookmarked = computed(() => {
  if (!currentChapterId.value) return false
  return bookmarkStore.has({
    kind: 'article', sourceId: sourceId.value, resourceId: resourceId.value, chapterId: currentChapterId.value,
  })
})

onLoad(async (q: any) => {
  sourceId.value = q?.sourceId || ''
  resourceId.value = q?.resourceId || ''
  await loadDetail()
  if (detail.value?.chapters[0]) {
    await loadChapter(detail.value.chapters[0].id)
    const h = historyStore.find('article', sourceId.value, resourceId.value)
    if (h) {
      await loadChapter(h.chapterId)
      currentPage.value = h.page
    }
  }
})

function reload() { loadDetail() }
function onProgress(p: { page: number, progress: number }) {
  currentPage.value = p.page
  progressText.value = `${Math.round(p.progress * 100)}%`
  saveProgress(p.page, p.progress)
}
function goPrev() {
  const prev = prevChapter()
  if (prev) loadChapter(prev.id)
}
function openChapterSheet() {
  uni.showActionSheet({
    itemList: detail.value?.chapters.map(c => c.title) ?? [],
    success: (e) => {
      const ch = detail.value?.chapters[e.tapIndex]
      if (ch) loadChapter(ch.id)
    },
  })
}
function toggleBookmark() {
  if (!currentChapterId.value || !detail.value) return
  bookmarkStore.toggle({
    kind: 'article',
    sourceId: sourceId.value,
    resourceId: resourceId.value,
    chapterId: currentChapterId.value,
    page: currentPage.value,
    title: `${detail.value.name} - ${currentChapterTitle.value}`,
  })
  uni.showToast({ title: bookmarked.value ? '已加书签' : '已取消书签', icon: 'none' })
}
</script>

<style lang="scss" scoped>
.reader-page {
  background: var(--zy-bg);
  min-height: 100vh;
  padding-bottom: 100rpx;
}
.article-header {
  padding: 32rpx 40rpx 16rpx;
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}
.title {
  font-size: 40rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.author {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}
.loading, .error {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  height: 100vh;
  color: var(--zy-text);
  gap: 24rpx;
}
.retry {
  padding: 12rpx 32rpx;
  background: var(--zy-accent);
  color: #fff;
  border-radius: 32rpx;
}
</style>
```

### Step 11.3: type-check + 手测 + commit

```bash
pnpm type-check 2>&1 | tail -10
```

```bash
pnpm dev:h5
# /pages-sub/content/article/reader?sourceId=example-article&resourceId=a1
# 预期：标题 + 多段正文 + 滚动进度
```

```bash
git add src/components/content/ArticleReader.vue src/pages-sub/content/article/reader.vue
git commit -m "feat(content): 文章 reader 组件 + reader 页面"
```

---

## Task 12: 内容源编辑页

**Files:**
- Create: `src/pages-sub/content/source-edit.vue`

### Step 12.1: 写页面

`src/pages-sub/content/source-edit.vue`：

```vue
<template>
  <view class="source-edit">
    <view class="header">
      <text class="title">{{ kindLabel }}源管理</text>
    </view>
    <view v-if="sources.length" class="list">
      <view v-for="s in sources" :key="s.id" class="row">
        <view class="row-main">
          <text class="row-name">{{ s.name }}</text>
          <text class="row-id">{{ s.id }}</text>
        </view>
        <wd-switch v-model="s.enabled" @change="onToggle(s.id, s.enabled)" />
        <view class="row-del" @tap="onRemove(s.id)">
          <wd-icon name="delete" size="20px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>
    <view v-else class="empty">
      <text class="empty-text">暂无{{ kindLabel }}源</text>
    </view>

    <view class="add-form">
      <text class="form-title">添加新源</text>
      <view class="form-row">
        <text class="form-label">名称</text>
        <input v-model="newName" placeholder="例如 我的漫画源" class="form-input" />
      </view>
      <view class="form-row">
        <text class="form-label">URL</text>
        <input v-model="newUrl" placeholder="https://..." class="form-input" />
      </view>
      <view class="add-btn" @tap="onAdd">
        <text class="add-btn-text">添加</text>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import { useContentSourceStore } from '@/stores/content-source'
import { CONTENT_KIND_LABEL, type ContentKind } from '@/content/types'

const kind = ref<ContentKind>('comic')
const store = useContentSourceStore()
const sources = computed(() => store.sources.filter(s => s.kind === kind.value))
const kindLabel = computed(() => CONTENT_KIND_LABEL[kind.value])

const newName = ref('')
const newUrl = ref('')

onLoad((q: any) => {
  if (q?.kind === 'comic' || q?.kind === 'picture' || q?.kind === 'article') {
    kind.value = q.kind
  }
  uni.setNavigationBarTitle({ title: `${kindLabel.value}源管理` })
})

function onAdd() {
  if (!newName.value || !newUrl.value) {
    uni.showToast({ title: '请填写名称和 URL', icon: 'none' })
    return
  }
  const id = `${kind.value}-${Date.now()}`
  store.addSource({
    id,
    kind: kind.value,
    name: newName.value,
    url: newUrl.value,
    enabled: true,
  })
  newName.value = ''
  newUrl.value = ''
  uni.showToast({ title: '已添加', icon: 'success' })
}

function onToggle(id: string, enabled: boolean) {
  store.updateSource(id, { enabled })
}

function onRemove(id: string) {
  uni.showModal({
    title: '确认删除',
    content: '删除后该源的所有阅读历史和书签仍会保留，但无法继续访问。',
    success: (res) => {
      if (res.confirm) store.removeSource(id)
    },
  })
}
</script>

<style lang="scss" scoped>
.source-edit {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--zy-bg);
}
.header {
  padding: 24rpx;
  .title { font-size: 36rpx; font-weight: 600; color: var(--zy-text); }
}
.list {
  padding: 0 24rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.row {
  display: flex;
  align-items: center;
  padding: 20rpx;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  gap: 16rpx;
}
.row-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}
.row-name { font-size: 28rpx; color: var(--zy-text); }
.row-id { font-size: 20rpx; color: var(--zy-text-dim); }
.row-del { padding: 8rpx; }
.empty {
  padding: 80rpx 24rpx;
  text-align: center;
  .empty-text { font-size: 26rpx; color: var(--zy-text-dim); }
}
.add-form {
  margin: 40rpx 24rpx;
  padding: 24rpx;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.form-title { font-size: 28rpx; color: var(--zy-text); font-weight: 500; }
.form-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}
.form-label {
  flex: 0 0 100rpx;
  font-size: 26rpx;
  color: var(--zy-text);
}
.form-input {
  flex: 1;
  padding: 12rpx 16rpx;
  background: var(--zy-bg);
  border-radius: 8rpx;
  color: var(--zy-text);
  font-size: 26rpx;
}
.add-btn {
  align-self: flex-end;
  padding: 12rpx 40rpx;
  background: var(--zy-accent);
  border-radius: 32rpx;
  margin-top: 8rpx;
}
.add-btn-text {
  font-size: 26rpx;
  color: #fff;
}
</style>
```

### Step 12.2: type-check + commit

```bash
pnpm type-check 2>&1 | tail -10
```

```bash
git add src/pages-sub/content/source-edit.vue
git commit -m "feat(content): 内容源编辑页（增删改 + 启停）"
```

---

## Task 13: 「我的」入口

**Files:**
- Modify: `src/pages/my/index.vue`

### Step 13.1: 找到「小说阅读」入口

`src/pages/my/index.vue` 内搜索 `goToNovel` 找入口位置（参考 `pages/my/index.vue` 已有的 `isNovelEnabled` 区块）。在该区块下加 3 个 setting-row。

### Step 13.2: 添加 3 个入口

在 `isNovelEnabled` 的 `v-if` 区块下紧接添加 `v-if="isContentEnabled"` 区块（或者直接复用 `isMusicEnabled || isNovelEnabled` 那块），仿照 `goToNovel` 模式加：

```vue
<view v-if="isContentEnabled" class="section">
  <view class="section-bar">
    <text class="section-label">内容</text>
  </view>
  <view class="setting-row" @tap="goToContent('comic')">
    <view class="setting-label-with-icon">
      <wd-icon name="book" size="20px" color="var(--zy-accent)" />
      <text class="setting-label">漫画阅读</text>
    </view>
    <wd-icon name="arrow-right" size="16px" color="var(--zy-text-dim)" />
  </view>
  <view class="setting-row" @tap="goToContent('picture')">
    <view class="setting-label-with-icon">
      <wd-icon name="photo" size="20px" color="var(--zy-accent)" />
      <text class="setting-label">图片浏览</text>
    </view>
    <wd-icon name="arrow-right" size="16px" color="var(--zy-text-dim)" />
  </view>
  <view class="setting-row" @tap="goToContent('article')">
    <view class="setting-label-with-icon">
      <wd-icon name="document" size="20px" color="var(--zy-accent)" />
      <text class="setting-label">文章阅读</text>
    </view>
    <wd-icon name="arrow-right" size="16px" color="var(--zy-text-dim)" />
  </view>
</view>
```

在 `<script setup>` 区块添加：

```ts
import { useContentSourceStore } from '@/stores/content-source'

const contentSourceStore = useContentSourceStore()
const isContentEnabled = computed(() => true) // 始终显示（用户可加自己的源）

function goToContent(kind: 'comic' | 'picture' | 'article') {
  uni.navigateTo({ url: `/pages-sub/content/home?kind=${kind}` })
}
```

### Step 13.3: type-check + 手测 + commit

```bash
pnpm type-check 2>&1 | tail -10
```

```bash
pnpm dev:h5
# 预期：「我的」→ 内容 section 出现 3 个入口，点击进入对应 home
```

```bash
git add src/pages/my/index.vue
git commit -m "feat(content): 「我的」加 3 个内容模块入口（漫画/图片/文章）"
```

---

## Task 14: 收尾

**Files:** 无新增

### Step 14.1: lint

```bash
pnpm lint 2>&1 | tail -30
# 预期：无 error
```

如有 lint error，**优先用 `pnpm lint:fix`** 自动修复；修复后重新跑一次 `pnpm type-check` 确认无回归。

### Step 14.2: type-check 全量

```bash
pnpm type-check 2>&1 | tail -30
# 预期：通过
```

### Step 14.3: 端到端手测（H5）

按以下路径在 H5 dev 模式跑通：

1. 打开 `/pages/my/index` → 看到「内容」section 3 个入口
2. 点击「漫画阅读」→ 跳转 home → empty → 点「加载示例源」→ 看到 2 张漫画卡
3. 点击卡片 → reader → 左右滑动翻页 → 双指缩放 → 点书签 → 点章节切换
4. 返回 → 回到 home → 分类切换筛选
5. 同样路径走「图片浏览」「文章阅读」
6. 关浏览器 → 重开 → 收藏 / 历史 / 进度恢复

### Step 14.4: 提交

```bash
git status --short
# 确认无遗漏文件
git log --oneline -20
# 确认 13 个 commit 顺序合理
```

如有任何手测或 lint 发现的问题需要修复，按 TDD 节奏（小步提交）。无问题则无需 commit。

---

## 自我审查

**Spec 覆盖**：
- §2 架构（ContentResource 抽象 + 3 store + 3 composable + factory）→ Task 1/2/3 ✓
- §2.1 顶层目录所有 27 个新文件 + 1 个修改 → Task 1-13 ✓
- §3 组件（ContentCover/ContentCard/ContentCategoryGrid/ContentReader + 3 reader + toolbar）→ Task 7-11 ✓
- §4 数据流（home → detail → reader）→ Task 8/9/10/11 ✓
- §5 错误处理（toast + 失败重试 + corrupted 跳过）→ Task 9/10/11 内置 retry cell；corrupted 跳过属于未来扩展
- §6 测试（手测）→ Task 8/9/10/11/13/14 都有手测
- §7 验收（功能/架构/兼容/范围）→ Task 14 端到端手测
- §8 风险（pinch zoom、OOM、跨端）→ 设计层面已规避（background-image 路径，aspect-ratio 自适应）
- §9 实现顺序 → Task 1-14 严格按此

**占位符扫描**：无 TBD / TODO。`"fill in details"` / "类似" 等模糊短语未出现。

**类型一致性**：
- `IContentAdapter.getChapter` 在 Task 1/4/5/6/9/10/11 一致使用 `(resourceId, chapterId, page?)` 签名
- `useContentReader` 暴露的 `loadDetail/loadChapter/saveProgress/nextChapter/prevChapter` 在 Task 1 定义，Task 9/10/11 全部按此消费
- `ContentSource` 字段 `id/kind/name/url/enabled/ext` 在 Task 1/2/4/5/6/8/12 一致
- `proxyResourceUrl` 在 Task 7/9/10 中使用，导入路径 `@/api/http` 与 FilmCard 一致

**修复项**：
- 计划在 step 1.1 后台已加 `v-bind` 修正
- 计划在 step 8.1 后台已加 `async` 修正

执行已就绪。
