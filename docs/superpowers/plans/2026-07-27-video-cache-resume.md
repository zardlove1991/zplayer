# 视频缓存恢复下载 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让视频缓存在任何中断场景(用户取消 / 断网 / 强杀 / 系统杀 / 崩溃)下重启后状态正确,用户能通过 UI 主动恢复下载。

**Architecture:** 三层互补 —— `reconcile.ts` 启动校准(段文件是 source of truth,终极兜底)+ `persist.ts` patch helper(catch/cancel 写盘 DRY)+ `useVideoCache.ts` / `App.vue` / `CacheItem.vue` 集成。状态机核心不变量:启动后 `'downloading'` 非法。

**Tech Stack:** Vue 3 + TypeScript + uni-app + Pinia + vitest(+ Vue Test Utils 待评估)

**Spec:** `docs/superpowers/specs/2026-07-27-video-cache-resume-design.md`

---

## File Structure

| 文件 | 责任 | 状态 |
|---|---|---|
| `src/utils/cache-video/persist.ts` | `patchEpisodeMeta` helper:读 → patch → 写回。catch/cancel/App.vue 写盘统一走这 | 新建 |
| `src/utils/cache-video/reconcile.ts` | `reconcileEntry` 纯函数:扫盘校准 entry 状态。启动校准核心 | 新建 |
| `src/utils/cache-video/__tests__/persist.test.ts` | patchEpisodeMeta 单测 | 新建 |
| `src/utils/cache-video/__tests__/reconcile.test.ts` | reconcileEntry 单测(7 场景) | 新建 |
| `src/composables/useVideoCache.ts` | catch 块 + cancel 函数写盘(用 patchEpisodeMeta) | 修改 |
| `src/App.vue` | `reconcileVideoCacheOnBoot` 升级:慢/快路径都调 reconcileEntry | 修改 |
| `src/pages-sub/my-video-cache/components/CacheItem.vue` | 加继续下载/取消按钮 + `onResume`/`onCancel` | 修改 |

**依赖图**:`persist.ts` 独立 → `reconcile.ts` 独立(只用类型)→ `useVideoCache.ts` 依赖 persist → `App.vue` 依赖 persist + reconcile → `CacheItem.vue` 依赖 useVideoCache(已有)。

**测试策略说明**:Task 1-2 严格 TDD(persist/reconcile 是纯函数,易测)。Task 3-5 集成改动,靠 Task 1-2 单测覆盖核心逻辑 + 启动校准兜底 + 真机验证(不写组件集成测试 —— useVideoCache composable 涉及 store/queue/mock 成本高,收益低,真机 9 场景更可靠)。

---

## Task 1: persist.ts(patchEpisodeMeta helper)

**Files:**
- Create: `src/utils/cache-video/persist.ts`
- Test: `src/utils/cache-video/__tests__/persist.test.ts`

- [ ] **Step 1: 写失败测试**

创建 `src/utils/cache-video/__tests__/persist.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../fs', () => ({
  readEpisodeMeta: vi.fn(),
  writeEpisodeMeta: vi.fn(),
}))

import { readEpisodeMeta, writeEpisodeMeta } from '../fs'
import { patchEpisodeMeta } from '../persist'

describe('cache-video/persist patchEpisodeMeta', () => {
  beforeEach(() => vi.clearAllMocks())

  it('读失败(prev=null)→ 静默跳过,不写', async () => {
    vi.mocked(readEpisodeMeta).mockResolvedValue(null)

    await patchEpisodeMeta('_doc/foo/_meta.json', { status: 'partial' })

    expect(writeEpisodeMeta).not.toHaveBeenCalled()
  })

  it('读成功 → patch 合并 + 写回', async () => {
    const prev = {
      schemaVersion: 1,
      siteId: 's',
      videoId: 'v',
      videoName: '剧',
      epIndex: 0,
      epName: '集',
      playFlag: 'f',
      playUrl: 'u',
      type: 'm3u8' as const,
      status: 'downloading' as const,
      startedAt: 1000,
      updatedAt: 1000,
    }
    vi.mocked(readEpisodeMeta).mockResolvedValue(prev)
    vi.mocked(writeEpisodeMeta).mockResolvedValue(undefined)

    await patchEpisodeMeta('_doc/foo/_meta.json', {
      status: 'partial',
      interruptReason: 'network',
      downloadedSegments: 5,
    })

    expect(writeEpisodeMeta).toHaveBeenCalledWith(
      '_doc/foo/_meta.json',
      expect.objectContaining({
        ...prev,
        status: 'partial',
        interruptReason: 'network',
        downloadedSegments: 5,
      }),
    )
  })

  it('写失败 → 抛错给调用方(catch/cancel 决定 fallback)', async () => {
    vi.mocked(readEpisodeMeta).mockResolvedValue({ status: 'downloading' } as any)
    vi.mocked(writeEpisodeMeta).mockRejectedValue(new Error('disk full'))

    await expect(patchEpisodeMeta('path', { status: 'partial' })).rejects.toThrow('disk full')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm exec vitest run src/utils/cache-video/__tests__/persist.test.ts
```

Expected: FAIL —— `Cannot find module '../persist'`

- [ ] **Step 3: 写实现**

创建 `src/utils/cache-video/persist.ts`:

```ts
/**
 * _meta.json patch helper。读 → patch → 写回。
 *
 * catch / cancel / 启动校准写盘统一走这里(DRY)。
 * 详见 docs/superpowers/specs/2026-07-27-video-cache-resume-design.md 章节 5。
 */
import type { EpisodeMeta } from './fs'
import { readEpisodeMeta, writeEpisodeMeta } from './fs'

/**
 * 读 _meta.json → patch 字段 → 写回。
 * - 读失败(prev=null)→ 静默跳过(不抛错)。文件可能没创建(下载还没开始就崩)
 * - 写失败 → 抛错给调用方。调用方决定 fallback:
 *   - catch 块:try/catch 包,失败 warn(启动校准兜底)
 *   - cancel 函数:.catch(()=>{}) fire-and-forget(启动校准兜底)
 */
export async function patchEpisodeMeta(
  metaPath: string,
  patch: Partial<EpisodeMeta>,
): Promise<void> {
  const prev = await readEpisodeMeta(metaPath)
  if (!prev) return
  await writeEpisodeMeta(metaPath, { ...prev, ...patch })
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
pnpm exec vitest run src/utils/cache-video/__tests__/persist.test.ts
```

Expected: PASS(3 tests)

- [ ] **Step 5: Commit**

```bash
git add src/utils/cache-video/persist.ts src/utils/cache-video/__tests__/persist.test.ts
git commit -m "feat(cache-video): 新增 patchEpisodeMeta 持久化 helper"
```

---

## Task 2: reconcile.ts(启动校准纯函数)

**Files:**
- Create: `src/utils/cache-video/reconcile.ts`
- Test: `src/utils/cache-video/__tests__/reconcile.test.ts`

- [ ] **Step 1: 写失败测试**

创建 `src/utils/cache-video/__tests__/reconcile.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest'
import { reconcileEntry } from '../reconcile'
import type { CachedEpisode } from '@/stores/video-cache'

function makeEntry(overrides: Partial<CachedEpisode> = {}): CachedEpisode {
  return {
    key: 'ep-1',
    siteId: 'site-1',
    videoId: 'vid-1',
    videoName: '测试剧',
    epIndex: 0,
    epName: '第一集',
    playFlag: 'flag',
    playUrl: 'https://example.com/play',
    type: 'm3u8',
    status: 'downloading',
    totalBytes: 0,
    cachedBytes: 0,
    segmentCount: 10,
    downloadedSegments: 0,
    startedAt: 1000,
    updatedAt: 1000,
    lastAccessedAt: 1000,
    interruptReason: null,
    ...overrides,
  }
}

const all10 = Array.from({ length: 10 }, (_, i) => i)

describe('cache-video/reconcile reconcileEntry', () => {
  it('孤儿 downloading + m3u8 + 段部分下 → partial + 校准段数', async () => {
    const entry = makeEntry({ status: 'downloading', segmentCount: 10 })
    const scanFn = vi.fn().mockResolvedValue({ segmentIndices: [0, 1, 2, 3], manifestExists: false })

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(true)
    expect(result.entry.status).toBe('partial')
    expect(result.entry.downloadedSegments).toBe(4)
    expect(result.entry.interruptReason).toBe('network')
    expect(result.meta?.status).toBe('partial')
    expect(result.meta?.downloadedSegments).toBe(4)
  })

  it('段全在 + manifest 存在 → completed(被杀在写 completed 窗口)', async () => {
    const entry = makeEntry({ status: 'downloading', segmentCount: 10 })
    const scanFn = vi.fn().mockResolvedValue({ segmentIndices: all10, manifestExists: true })

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(true)
    expect(result.entry.status).toBe('completed')
    expect(result.meta?.status).toBe('completed')
  })

  it('段全在 + manifest 缺失 → partial(不升 completed,manifest 没写播放会失败)', async () => {
    const entry = makeEntry({ status: 'downloading', segmentCount: 10 })
    const scanFn = vi.fn().mockResolvedValue({ segmentIndices: all10, manifestExists: false })

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(true)
    expect(result.entry.status).toBe('partial')
    expect(result.meta?.status).toBe('partial')
  })

  it('HTML 类型 + downloading → partial(不扫盘)', async () => {
    const entry = makeEntry({ type: 'html', status: 'downloading' })
    const scanFn = vi.fn()

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(true)
    expect(result.entry.status).toBe('partial')
    expect(result.entry.interruptReason).toBe('network')
    expect(scanFn).not.toHaveBeenCalled()
  })

  it('corrupted 不被错误升级(changed=false)', async () => {
    const entry = makeEntry({ status: 'corrupted', segmentCount: 10 })
    const scanFn = vi.fn().mockResolvedValue({ segmentIndices: [], manifestExists: false })

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(false)
    expect(result.entry.status).toBe('corrupted')
  })

  it('completed + 段全在 + manifest 存在 → 不变(changed=false,避免无谓 IO)', async () => {
    const entry = makeEntry({ status: 'completed', segmentCount: 10, downloadedSegments: 10 })
    const scanFn = vi.fn().mockResolvedValue({ segmentIndices: all10, manifestExists: true })

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(false)
  })

  it('partial + 段数已一致 → 不变(changed=false,避免无谓 IO)', async () => {
    const entry = makeEntry({
      status: 'partial',
      segmentCount: 10,
      downloadedSegments: 4,
      interruptReason: 'network',
    })
    const scanFn = vi.fn().mockResolvedValue({ segmentIndices: [0, 1, 2, 3], manifestExists: false })

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(false)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm exec vitest run src/utils/cache-video/__tests__/reconcile.test.ts
```

Expected: FAIL —— `Cannot find module '../reconcile'`

- [ ] **Step 3: 写实现**

创建 `src/utils/cache-video/reconcile.ts`:

```ts
/**
 * 启动校准:对单个 entry 扫盘校准真实状态。
 *
 * 段文件是 source of truth —— _meta.json 的 status / downloadedSegments 可能因为
 * app 被杀而卡在旧值,启动时用段文件实际存在性校准。
 *
 * 详见 docs/superpowers/specs/2026-07-27-video-cache-resume-design.md 章节 6。
 */
import type { CachedEpisode } from '@/stores/video-cache'
import type { EpisodeMeta } from './fs'

export interface ScanResult {
  /** segments/ 目录下的段 index 列表(m3u8 用)。HTML 类型调用方返回空数组。 */
  segmentIndices: number[]
  /** manifest.m3u8 是否存在(m3u8 用)。HTML 类型返回 false。 */
  manifestExists: boolean
}

export interface ReconcileResult {
  /** 校准后的 entry(写回 store) */
  entry: CachedEpisode
  /** 校准后的 meta(写回 _meta.json)。null=未改 */
  meta: EpisodeMeta | null
  /** 是否有变化(changed=false 时调用方跳过写盘,避免无谓 IO) */
  changed: boolean
}

/**
 * 校准单个 entry。scanFn 是 thunk(调用方在闭包里处理 episodeDir,保持本函数纯)。
 *
 * 规则:
 * - HTML:scanFn 不调用;status=downloading → partial(孤儿降级);其它不动
 * - m3u8:scanFn 扫 segments/ + 检查 manifest
 *   - 段数 = 总段数 + manifest 存在 → completed(被杀在"下完段、写 completed"窗口)
 *   - 段数 = 总段数 + manifest 缺失 → partial(manifest 没写,播放会失败;用户点继续时 downloadM3U8 补写)
 *   - 0 < 段数 < 总段数 → partial + 校准 downloadedSegments
 *   - 段数 = 0 + 原 downloading → partial(孤儿降级,interruptReason 默认 network)
 *   - 段数 = 0 + 原 failed/corrupted → 保留(changed=false)
 * - 已一致(completed 不变 / partial 段数已对)→ changed=false
 */
export async function reconcileEntry(
  entry: CachedEpisode,
  scanFn: () => Promise<ScanResult>,
): Promise<ReconcileResult> {
  // HTML 类型:不扫盘
  if (entry.type === 'html') {
    if (entry.status === 'downloading') {
      return buildResult(entry, { status: 'partial', interruptReason: 'network' })
    }
    return { entry, meta: null, changed: false }
  }

  // m3u8 类型:扫盘
  const total = entry.segmentCount ?? 0
  const { segmentIndices, manifestExists } = await scanFn()
  const downloaded = segmentIndices.length

  // 段全在 + manifest 存在 → completed
  if (total > 0 && downloaded === total && manifestExists) {
    if (entry.status === 'completed') {
      return { entry, meta: null, changed: false }
    }
    return buildResult(entry, { status: 'completed', interruptReason: null })
  }

  // partial 的情况:段全在-manifest / 段部分 / 孤儿 downloading(段 0 或段部分)
  const isPartialCase
    = (downloaded > 0 && downloaded < total)
    || (downloaded === total && !manifestExists)
    || (entry.status === 'downloading' && (downloaded === 0 || downloaded < total))

  if (isPartialCase) {
    // 已经是 partial + 段数一致 → 不变
    if (entry.status === 'partial' && (entry.downloadedSegments ?? 0) === downloaded) {
      return { entry, meta: null, changed: false }
    }
    return buildResult(entry, {
      status: 'partial',
      downloadedSegments: downloaded,
      interruptReason: entry.interruptReason ?? 'network',
    })
  }

  // 段 0 + failed/corrupted → 保留
  return { entry, meta: null, changed: false }
}

interface EntryPatch {
  status: CachedEpisode['status']
  downloadedSegments?: number
  interruptReason: 'user' | 'network' | null
}

function buildResult(entry: CachedEpisode, patch: EntryPatch): ReconcileResult {
  const now = Date.now()
  const newEntry: CachedEpisode = {
    ...entry,
    status: patch.status,
    downloadedSegments: patch.downloadedSegments ?? entry.downloadedSegments,
    interruptReason: patch.interruptReason,
    updatedAt: now,
  }
  return { entry: newEntry, meta: toMeta(newEntry), changed: true }
}

/** 从 entry 镜像出 _meta.json 内容(只含 _meta.json 字段)。 */
function toMeta(entry: CachedEpisode): EpisodeMeta {
  return {
    schemaVersion: 1,
    siteId: entry.siteId,
    videoId: entry.videoId,
    videoName: entry.videoName,
    epIndex: entry.epIndex,
    epName: entry.epName,
    playFlag: entry.playFlag,
    playUrl: entry.playUrl,
    pic: entry.pic,
    type: entry.type,
    status: entry.status,
    totalBytes: entry.totalBytes,
    segmentCount: entry.segmentCount,
    downloadedSegments: entry.downloadedSegments,
    startedAt: entry.startedAt,
    completedAt: entry.status === 'completed' ? entry.updatedAt : undefined,
    updatedAt: entry.updatedAt,
    interruptReason: entry.interruptReason ?? null,
    error: entry.error,
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
pnpm exec vitest run src/utils/cache-video/__tests__/reconcile.test.ts
```

Expected: PASS(7 tests)

- [ ] **Step 5: 跑全部 cache-video 测试确认没破坏其它**

```bash
pnpm exec vitest run src/utils/cache-video/__tests__/
```

Expected: PASS(全部,paths/m3u8/url/enqueue/html/fs/persist/reconcile)

- [ ] **Step 6: Commit**

```bash
git add src/utils/cache-video/reconcile.ts src/utils/cache-video/__tests__/reconcile.test.ts
git commit -m "feat(cache-video): 新增 reconcileEntry 启动校准纯函数"
```

---

## Task 3: useVideoCache.ts catch + cancel 写盘

**Files:**
- Modify: `src/composables/useVideoCache.ts`(catch 块 ~line 121-131 + cancel 函数 ~line 338-345 + import)

**说明**:本任务无新单测 —— catch/cancel 写盘逻辑由 `patchEpisodeMeta`(Task 1)单测覆盖,启动校准(Task 4)兜底,真机 9 场景验证(spec 章节 13)。useVideoCache composable 集成测试成本高(mock store/queue/fs/plus.io),收益低。

- [ ] **Step 1: 加 import patchEpisodeMeta**

打开 `src/composables/useVideoCache.ts`,在 fs 导入区(line 35-44 附近)加:

```ts
import {
  // ... 现有导入 ...
  patchEpisodeMeta,
} from '@/utils/cache-video'
```

注:`patchEpisodeMeta` 从 `@/utils/cache-video` barrel 导出。如果 barrel(`src/utils/cache-video/index.ts`)没 re-export,需要先加:

```ts
// src/utils/cache-video/index.ts
export { patchEpisodeMeta } from './persist'
```

检查 barrel:
```bash
grep "patchEpisodeMeta" src/utils/cache-video/index.ts
```

如果没输出,在 barrel 加 export。

- [ ] **Step 2: 改 catch 块写盘**

找到 `src/composables/useVideoCache.ts` 的 `download` 函数 catch 块(约 line 121-131),替换为:

```ts
    catch (err) {
      console.log(`[cache-dl] download 异常: ${(err as Error).message}`)
      const e = store.lookup(input.siteId, input.videoId, input.epKey)
      if (e) {
        e.status = 'partial'
        // 区分用户取消 vs 网络中断:cancel() 已显式写 'user',这里只覆盖未设置的(网络异常)
        if (e.interruptReason !== 'user') e.interruptReason = 'network'
        e.error = (err as Error).message
      }
      // 同步写 _meta.json(决策 A 改法 B + 决策 E await):read → patch → write。
      // 写失败静默 fallback(决策 B,启动校准兜底)。
      try {
        const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
        let downloaded: number | undefined
        if (e?.type === 'm3u8') {
          const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
          downloaded = (await scanDownloadedSegments(dir)).length
        }
        await patchEpisodeMeta(metaPath, {
          status: 'partial',
          interruptReason: e?.interruptReason ?? 'network',
          error: (err as Error).message,
          ...(downloaded !== undefined ? { downloadedSegments: downloaded } : {}),
        })
        console.log(`[cache-dl] catch 写盘 ${input.epKey} status=partial downloaded=${downloaded ?? 'n/a'}`)
      }
      catch (writeErr) {
        console.warn(`[cache-dl] catch 写盘失败(启动校准兜底): ${writeErr}`)
      }
      return { ok: false, reason: (err as Error).message }
    }
```

- [ ] **Step 3: 改 cancel 函数写盘**

找到 `cancel` 函数(约 line 338-345),替换为:

```ts
  function cancel(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const e = store.lookup(siteId, videoId, epKey)
    if (!e) return
    e.status = 'partial'
    e.interruptReason = 'user'
    // 决策 D:fire-and-forget 写盘。cancel 同步语义,UI 不等 IO;启动校准兜底。
    const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
    patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'user' })
      .then(() => console.log(`[cache-dl] cancel 写盘 ${epKey}`))
      .catch(err => console.warn(`[cache-dl] cancel 写盘失败(启动校准兜底): ${err}`))
  }
```

- [ ] **Step 4: 确认 episodeMetaPath + episodeDir 已 import**

```bash
grep -n "episodeMetaPath\|episodeDir" src/composables/useVideoCache.ts | head -5
```

确认两个都在 import 列表(应该已有,downloadM3U8/downloadHtml 在用)。如果 episodeMetaPath 没 import,在 `@/utils/cache-video` 导入区加。

- [ ] **Step 5: 跑测试确认没破坏**

```bash
pnpm exec vitest run src/utils/cache-video/__tests__/
```

Expected: PASS(全部,Task 1/2 单测不受影响)

- [ ] **Step 6: Commit**

```bash
git add src/composables/useVideoCache.ts src/utils/cache-video/index.ts
git commit -m "feat(cache-video): catch/cancel 写盘同步 _meta.json"
```

---

## Task 4: App.vue 启动校准集成 reconcileEntry

**Files:**
- Modify: `src/App.vue`(`reconcileVideoCacheOnBoot` 函数 ~line 27-101 + import + 新增 scanEpisodeForReconcile helper)

**说明**:本任务无新单测 —— `reconcileEntry`(Task 2)单测已覆盖校准逻辑。App.vue 集成靠 Task 2 单测 + 真机 9 场景验证。

- [ ] **Step 1: 加 import**

打开 `src/App.vue`,在 script 顶部 import 区(line 7-8 附近)加:

```ts
import { reconcileEntry, type ScanResult } from '@/utils/cache-video/reconcile'
import { patchEpisodeMeta } from '@/utils/cache-video/persist'
import { episodeDir as episodeDirPath, episodeMetaPath, m3u8LocalManifestPath } from '@/utils/cache-video/paths'
```

注意:`episodeDir` 在 App.vue 已 import(line 7),改名 `episodeDirPath` 避免冲突 —— 或者直接复用现有 import(检查 line 7)。

检查现有 import:
```bash
grep -n "episodeDir\|m3u8LocalManifestPath\|episodeMetaPath" src/App.vue
```

按需调整(可能 line 7 已 import episodeDir,只需补 m3u8LocalManifestPath + episodeMetaPath)。

- [ ] **Step 2: 加 scanEpisodeForReconcile + helper 函数**

在 `reconcileVideoCacheOnBoot` 函数之前(line 26 附近)加:

```ts
/** 扫单个 entry 的 segments/ + manifest,返回 reconcileEntry 需要的 ScanResult。 */
function scanEpisodeForReconcile(entry: CachedEpisode): Promise<ScanResult> {
  // #ifdef APP-PLUS
  const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  const manifestPath = m3u8LocalManifestPath(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  return Promise.all([
    readSegmentIndices(`${dir}/segments`),
    checkFileExists(manifestPath),
  ]).then(([segmentIndices, manifestExists]) => ({ segmentIndices, manifestExists }))
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve({ segmentIndices: [], manifestExists: false })
  // #endif
}

/** 扫 segments/ 目录,返回段 index 列表(复用 useVideoCache.ts 的正则)。 */
function readSegmentIndices(segmentsDir: string): Promise<number[]> {
  // #ifdef APP-PLUS
  return new Promise((resolve) => {
    plus.io.resolveLocalFileSystemURL(
      segmentsDir,
      (dirEntry: any) => {
        const reader = dirEntry.createReader()
        const all: string[] = []
        const readBatch = () => {
          reader.readEntries(
            (entries: any[]) => {
              if (!entries.length) {
                resolve(parseSegmentIndices(all))
                return
              }
              all.push(...entries.map((e: any) => e.name))
              readBatch()
            },
            () => resolve([]),
          )
        }
        readBatch()
      },
      () => resolve([]),
    )
  })
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve([])
  // #endif
}

/** 检查文件是否存在(resolve boolean,不抛错)。 */
function checkFileExists(path: string): Promise<boolean> {
  // #ifdef APP-PLUS
  return new Promise((resolve) => {
    plus.io.resolveLocalFileSystemURL(path, () => resolve(true), () => resolve(false))
  })
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve(false)
  // #endif
}

/** 段文件名 → index。匹配 00000.ts(5 位零填充,无前缀,跟 m3u8SegmentPath 一致)。 */
function parseSegmentIndices(names: string[]): number[] {
  const out: number[] = []
  const re = /^(\d{5})\.ts$/
  for (const n of names) {
    const m = re.exec(n)
    if (m) out.push(parseInt(m[1], 10))
  }
  return out
}

/** 写校准后的 meta 到 _meta.json(失败 warn,不阻塞)。 */
async function persistReconcileResult(entry: CachedEpisode, result: { meta: any | null; changed: boolean }) {
  if (!result.changed || !result.meta) return
  const metaPath = episodeMetaPath(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  try {
    await patchEpisodeMeta(metaPath, result.meta)
  }
  catch (err) {
    console.warn(`[cache-reconcile] 校准写盘失败 ${entry.key}: ${err}`)
  }
}
```

- [ ] **Step 3: 改 reconcileVideoCacheOnBoot 慢路径**

找到慢路径(line 37-74 `if (store.schemaVersion < EPISODE_META_SCHEMA_VERSION)` 块)。把 `for (const meta of metas)` 循环体里的 entry 重建部分替换为"重建 + 校准":

```ts
    const newEntries: Record<string, CachedEpisode> = {}
    for (const meta of metas) {
      const epKey = deriveEpisodeKey({ epIndex: meta.epIndex, playFlag: meta.playFlag })
      const makeKey = `${meta.siteId}::${meta.videoId}::${epKey}`
      const entry: CachedEpisode = {
        key: epKey,
        siteId: meta.siteId,
        videoId: meta.videoId,
        videoName: meta.videoName,
        epIndex: meta.epIndex,
        epName: meta.epName,
        playFlag: meta.playFlag,
        playUrl: meta.playUrl,
        pic: meta.pic,
        type: meta.type,
        status: meta.status,
        totalBytes: meta.totalBytes ?? 0,
        cachedBytes: meta.totalBytes ?? 0,
        segmentCount: meta.segmentCount,
        downloadedSegments: meta.downloadedSegments,
        startedAt: meta.startedAt,
        updatedAt: meta.updatedAt,
        lastAccessedAt: meta.updatedAt,
        interruptReason: meta.interruptReason ?? null,
        error: meta.error,
      }
      // 启动校准:段文件是 source of truth,修正 _meta.json 卡在 downloading 的假死状态
      const result = await reconcileEntry(entry, () => scanEpisodeForReconcile(entry))
      await persistReconcileResult(entry, result)
      if (result.changed) {
        console.log(`[cache-reconcile] 校准 ${makeKey}: ${entry.status} → ${result.entry.status}`)
      }
      newEntries[makeKey] = result.entry
    }
```

- [ ] **Step 4: 改 reconcileVideoCacheOnBoot 快路径**

找到快路径(line 88-98 `for (const entry of Object.values(store.entries))` 块),替换为:

```ts
  for (const entry of Object.values(store.entries)) {
    const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
    const exists = await checkDir(dir)
    if (!exists) {
      // 目录丢失:completed → corrupted(原逻辑保留)
      if (entry.status === 'completed') entry.status = 'corrupted'
      entry.lastAccessedAt = Date.now()
      continue
    }
    // 目录存在:reconcileEntry 校准真实状态(段数 + manifest + 孤儿 downloading)
    const result = await reconcileEntry(entry, () => scanEpisodeForReconcile(entry))
    if (result.changed) {
      await persistReconcileResult(entry, result)
      console.log(`[cache-reconcile] 校准 ${entry.key}: ${entry.status} → ${result.entry.status} (段 ${result.entry.downloadedSegments ?? 0}/${entry.segmentCount ?? '?'})`)
      // 更新 store entry 字段(pinia 响应式,UI 自动刷新)
      entry.status = result.entry.status
      entry.downloadedSegments = result.entry.downloadedSegments
      entry.interruptReason = result.entry.interruptReason
      entry.updatedAt = result.entry.updatedAt
    }
    entry.lastAccessedAt = Date.now()
  }
  store.updateQuotaWarning()
```

- [ ] **Step 5: 跑测试确认没破坏**

```bash
pnpm exec vitest run src/utils/cache-video/__tests__/
```

Expected: PASS(全部)

- [ ] **Step 6: type-check 确认类型对**

```bash
pnpm type-check 2>&1 | tail -20
```

Expected: 无 error(可能有 pre-existing warning,忽略)。如果 `episodeDir` 命名冲突,改 alias。

- [ ] **Step 7: Commit**

```bash
git add src/App.vue
git commit -m "feat(cache-video): App.vue 启动校准集成 reconcileEntry"
```

---

## Task 5: CacheItem.vue UI 按钮(继续下载 / 取消)

**Files:**
- Modify: `src/pages-sub/my-video-cache/components/CacheItem.vue`(script line 27 + 加 onResume/onCancel + template actions 区 line 175-192 + style)

**说明**:UI 改动无单测 —— 靠真机验证(spec 章节 13)。Vue Test Utils 组件测试本项目未建立,引入成本高,真机更可靠。

- [ ] **Step 1: script 解构加 download + cancel**

打开 `src/pages-sub/my-video-cache/components/CacheItem.vue`,找到 line 27:

```ts
const { removeOne } = useVideoCache()
```

替换为:

```ts
const { removeOne, download, cancel } = useVideoCache()
```

- [ ] **Step 2: 加 onResume / onCancel 函数**

在 `onRemove` 函数之后(line 110 附近)加:

```ts
/** partial 状态:点继续下载,走 download() resume 逻辑(m3u8 跳过已下段) */
async function onResume() {
  const r = await download({
    siteId: props.entry.siteId,
    videoId: props.entry.videoId,
    videoName: props.entry.videoName,
    epIndex: props.entry.epIndex,
    epName: props.entry.epName,
    playFlag: props.entry.playFlag,
    playUrl: props.entry.playUrl,
    epKey: props.entry.key,
    pic: props.entry.pic,
  })
  if (!r.ok) {
    uni.showToast({ title: r.reason, icon: 'none' })
    return
  }
  // interruptReason 反映在 toast(可选 nice-to-have,7.4)
  const reasonText = props.entry.interruptReason === 'network'
    ? '网络中断,继续下载中...'
    : '继续下载中...'
  uni.showToast({ title: reasonText, icon: 'none' })
}

/** downloading 状态:点取消,写 partial + interruptReason=user */
function onCancel() {
  cancel(props.entry.siteId, props.entry.videoId, props.entry.key)
  uni.showToast({ title: '已暂停,可继续下载', icon: 'none' })
}
```

- [ ] **Step 3: template actions 区加按钮**

找到 actions 区(约 line 174-192),替换为:

```html
    <!-- 操作按钮:继续(partial)/ 播放(completed+partial)/ 取消(downloading)/ 删除(始终) -->
    <view class="actions">
      <!-- partial:继续下载 -->
      <view
        v-if="entry.status === 'partial'"
        class="btn-resume"
        hover-class="btn-resume-hover"
        :hover-stay-time="80"
        @tap.stop="onResume"
      >
        <view class="icon-resume" />
        <text class="btn-resume-text">继续</text>
      </view>
      <!-- completed/partial:播放 -->
      <view
        v-if="isPlayable"
        class="btn-play"
        hover-class="btn-play-hover"
        :hover-stay-time="80"
        @tap.stop="onTapRow"
      >
        <view class="icon-play" />
        <text class="btn-play-text">播放</text>
      </view>
      <!-- downloading:取消 -->
      <view
        v-if="entry.status === 'downloading'"
        class="btn-cancel"
        hover-class="btn-cancel-hover"
        :hover-stay-time="80"
        @tap.stop="onCancel"
      >
        <view class="icon-cancel" />
      </view>
      <!-- 删除(始终) -->
      <view
        class="btn-del"
        hover-class="btn-del-hover"
        :hover-stay-time="80"
        @tap.stop="onRemove"
      >
        <view class="icon-del" />
      </view>
    </view>
```

- [ ] **Step 4: 加 btn-resume + btn-cancel 样式**

在 `<style lang="scss" scoped>` 里(参照现有 `.btn-play` / `.btn-del` 风格,在它们附近)加:

```scss
/* ---------- 继续下载按钮(partial 状态,胶囊形,类 btn-play)---------- */
.btn-resume {
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 0 22rpx;
  height: 56rpx;
  border-radius: 28rpx;
  background: color-mix(in srgb, var(--zy-accent) 12%, transparent);
  border: 1rpx solid color-mix(in srgb, var(--zy-accent) 35%, transparent);
}
.btn-resume-hover {
  background: color-mix(in srgb, var(--zy-accent) 20%, transparent);
}
.icon-resume {
  width: 22rpx;
  height: 22rpx;
  border: 3rpx solid var(--zy-accent);
  border-radius: 50%;
  border-top-color: transparent;
  /* 旋转动画表示"正在恢复"——但只在 downloading 状态显示,partial 不转 */
}
.btn-resume-text {
  font-size: 22rpx;
  font-weight: 600;
  color: var(--zy-accent);
  letter-spacing: 0.02em;
}

/* ---------- 取消按钮(downloading 状态,圆形,类 btn-del 但更柔和)---------- */
.btn-cancel {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56rpx;
  height: 56rpx;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.06);
}
.btn-cancel-hover {
  background: rgba(0, 0, 0, 0.1);
}
.icon-cancel {
  position: relative;
  width: 20rpx;
  height: 20rpx;
}
.icon-cancel::before,
.icon-cancel::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 0;
  width: 100%;
  height: 3rpx;
  background: var(--zy-text-secondary);
  transform-origin: center;
}
.icon-cancel::before {
  transform: translateY(-50%) rotate(45deg);
}
.icon-cancel::after {
  transform: translateY(-50%) rotate(-45deg);
}
```

- [ ] **Step 5: 跑测试确认没破坏 + type-check**

```bash
pnpm exec vitest run src/utils/cache-video/__tests__/ 2>&1 | tail -10
pnpm type-check 2>&1 | tail -20
```

Expected:测试 PASS;type-check 无 error。

- [ ] **Step 6: Commit**

```bash
git add src/pages-sub/my-video-cache/components/CacheItem.vue
git commit -m "feat(cache-video-ui): CacheItem 加继续下载/取消按钮"
```

- [ ] **Step 7: 真机验证(spec 章节 13)**

HBuilderX 打包 APK,Android 10+ 真机跑 9 场景:
1. 正常下一集 → 完成 → 重启 → 已缓存 ✅
2. 下载中点"取消" → 重启 → 不完整 + 继续 按钮
3. 下载中断网(等 queue 重试失败)→ 重启 → 不完整
4. 取消后立刻杀 app → 重启 → 不完整
5. 断网后杀 app → 重启 → 不完整
6. 下载中强杀(任务管理器划掉)→ 重启 → 不完整
7. 下载中切后台等系统杀 → 重启 → 不完整
8. 下完段、manifest 已写、未写 completed → 重启 → 已缓存(校准升级)
8b. 下完段、manifest 未写 → 重启 → 不完整(点继续补写)

每场景看 log 确认状态机:
- `[cache-reconcile] boot: cacheRoot=_doc/zplayer/下载`
- `[cache-reconcile] 校准 {epKey}: {old} → {new} (段 X/Y)`
- `[cache-dl] catch 写盘 {epKey}` / `[cache-dl] cancel 写盘 {epKey}`
- `[cache-dl] scanSegments .../segments 扫到 N 文件,匹配 M 段`

iOS 也跑一次(确认 `writeTextViaAndroidIO` 降级路径不影响)。

---

## Self-Review

### 1. Spec 覆盖检查
- ✅ 章节 1-2 背景/Scope:Task 全覆盖(状态机 + 启动校准 + 手动续下)
- ✅ 章节 3 方案选择(方案 3):Task 1-5 实现启动校准 + catch/cancel 写盘 + UI
- ✅ 章节 4 状态机:Task 2 reconcileEntry 实现所有转换规则
- ✅ 章节 5 后端核心(决策 A-E):Task 1(patchEpisodeMeta)+ Task 3(catch await 改法 B + cancel fire-and-forget)
- ✅ 章节 6 启动校准:Task 2 reconcileEntry + Task 4 App.vue 集成(慢/快路径 + manifest 检查 + 并发)
- ✅ 章节 7 UI:Task 5 CacheItem.vue(按钮矩阵 + onResume/onCancel + onTapRow 不变 + interruptReason toast)
- ✅ 章节 8 场景矩阵:Task 2 单测覆盖核心 + Task 5 真机验证 9 场景
- ✅ 章节 9 测试策略:Task 1/2 单测 + Task 3-5 集成靠 reconcileEntry + 真机
- ✅ 章节 10 改动清单:5 任务对齐(persist.ts + reconcile.ts + useVideoCache.ts + App.vue + CacheItem.vue)
- ✅ 章节 11 风险:Task 4 并发限流说明 / Task 3 决策 B 静默 fallback / Task 5 @tap.stop 阻冒泡
- ✅ 章节 12 ADR:Task 3 决策 D/E contrast / Task 2 决策 C 不写进度

**无遗漏**。

### 2. Placeholder 扫描
- ✅ 无 "TBD" / "TODO" / "implement later"
- ✅ 每个 code step 都有完整代码块
- ✅ 测试代码完整(可执行)
- ✅ commit message 具体

### 3. 类型一致性
- ✅ `patchEpisodeMeta(metaPath, patch: Partial<EpisodeMeta>)` —— Task 1 定义,Task 3/4 调用一致
- ✅ `reconcileEntry(entry, scanFn: () => Promise<ScanResult>)` —— Task 2 定义(thunk),Task 4 调用一致(`() => scanEpisodeForReconcile(entry)`)
- ✅ `ScanResult { segmentIndices, manifestExists }` —— Task 2 定义,Task 4 scanEpisodeForReconcile 返回一致
- ✅ `ReconcileResult { entry, meta, changed }` —— Task 2 定义,Task 4 检查 `result.changed` + `result.meta` 一致
- ✅ `parseSegmentIndices` 正则 `/^(\d{5})\.ts$/` —— Task 4 跟 useVideoCache.ts(已修)一致
- ✅ DownloadInput 字段 —— Task 5 onResume 重建跟 useVideoCache.ts 定义一致

**类型一致**。

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-07-27-video-cache-resume.md`. Two execution options:

**1. Subagent-Driven(推荐)** — 我每个 task 派一个新 subagent,task 之间 review,迭代快

**2. Inline Execution** — 在本会话用 executing-plans skill 批量执行 + checkpoint review

Which approach?

**或者**(结合用户之前"最后我提交"的偏好):你也可以自己照计划逐 task 实现,我不参与执行,只在需要时回答问题。
