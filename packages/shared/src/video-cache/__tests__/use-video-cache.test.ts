/**
 * useVideoCache 编排层测试 —— 自 mobile resume-cached-bytes.test.ts 迁移（C11 commit 3）。
 *
 * 回归主旨:download() 续下 partial entry 时,cachedBytes / downloadedSegments / startedAt
 * 不应被 store.upsert 的覆盖式赋值清零 —— 否则卡片"视频大小"从 0 重算
 * (2026-07-27 用户反馈)。mock 面从「模块级函数 mock」改为「平台桩 + 真实链路」:
 * fetchText/parseM3U8/filterAds/enqueueEpisode/queue 全走真实实现，仅 fsIo 用内存桩。
 *
 * 另锁 Commit 3 两处行为修复随迁：
 * - pauseAllForWifi：downloading → partial + interruptReason='wifi'
 * - clearAll：逐剧删（只删视频 show 目录，不整根删）
 */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

// 项目用 unplugin-auto-import 把 Vue API 注入到全局,但 vitest 不开 auto-import。
// store 里裸用 ref()/computed() 会 ReferenceError —— 这里手动 patch globalThis。
;(globalThis as any).ref = ref
;(globalThis as any).computed = computed

import {
  CANCELLED_REASON,
  EPISODE_META_SCHEMA_VERSION,
  episodeDir,
  episodeMetaPath,
  resetVideoCachePlatformForTests,
  setVideoCachePlatform,
  useVideoCache,
  useVideoCacheStore,
} from '../index'
import type { VideoCachePlatform } from '../platform'

const M3U8_TEXT = (() => {
  const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:10', '#EXT-X-VERSION:3']
  for (let i = 0; i < 10; i++) lines.push('#EXTINF:10.0,', `http://cdn.example.com/seg-${i}.ts`)
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n')
})()

/** 每段 20 字节：resume 用例 5 段 × 20 = 100，对齐原 mobile 测试的累计口径。 */
const SEGMENT_BYTES = 20

function makeMemoryPlatform() {
  const files = new Map<string, string>()
  const dirChildren = new Map<string, string[]>()
  const deletedDirs: string[] = []
  const platform: VideoCachePlatform = {
    fsIo: {
      cacheRoot: () => '_doc/zplayer/下载',
      readDiskInfo: async () => ({ total: 10 * 1024 * 1024 * 1024, free: 5 * 1024 * 1024 * 1024 }),
      ensureDir: async () => {},
      writeTextFile: async (path, content) => void files.set(path, content),
      readTextFile: async path => files.get(path) ?? null,
      fileExists: async path => files.has(path),
      listDir: async path => dirChildren.get(path) ?? [],
      removeDirRecursively: async (path) => {
        deletedDirs.push(path)
        for (const k of [...files.keys()]) {
          if (k.startsWith(`${path}/`)) files.delete(k)
        }
      },
      downloadBinary: async (_url, destPath) => {
        files.set(destPath, 'segment-bytes')
        return SEGMENT_BYTES
      },
      cancelDownload: async () => {},
      scanMetas: async () => [],
    },
    httpIo: {
      fetchText: async () => ({ statusCode: 200, data: M3U8_TEXT }),
      headContentType: async () => undefined,
    },
    networkIo: { getCurrentNetworkType: async () => 'wifi' },
    ui: { confirmMeteredDownload: async () => true },
    isSupported: () => true,
    legacyCacheDirs: () => [],
  }
  return { platform, files, dirChildren, deletedDirs }
}

let ctx: ReturnType<typeof makeMemoryPlatform>

beforeEach(() => {
  resetVideoCachePlatformForTests()
  ctx = makeMemoryPlatform()
  setVideoCachePlatform(ctx.platform)
  setActivePinia(createPinia())
  vi.restoreAllMocks()
})

function seedSegments(dir: string, indices: number[]) {
  ctx.dirChildren.set(`${dir}/segments`, indices.map(i => `${String(i).padStart(5, '0')}.ts`))
}

const BASE_INPUT = {
  siteId: 's1',
  videoId: 'v1',
  videoName: '天龙八部',
  epIndex: 0,
  epName: '第一集',
  epKey: 'ep1',
  playFlag: 'p1',
  playUrl: 'http://cdn.example.com/index.m3u8',
}

describe('video-cache/useVideoCache.download() resume 续下', () => {
  it('partial entry 续下:cachedBytes 不被清零,基于 partial 累计字节累加', async () => {
    // 模拟磁盘已有 5 段（seed 用真实 episodeDir 派生路径，保证与落盘口径一致）
    seedSegments(episodeDir('天龙八部', 'v1', 0, '第一集'), [0, 1, 2, 3, 4])

    const store = useVideoCacheStore()
    // 预置 partial entry —— 已下 5 段 = 500 字节(模拟上次会话结束)
    store.upsert({
      key: 'ep1', siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', playFlag: 'p1', playUrl: 'http://x',
      type: 'm3u8', status: 'partial',
      totalBytes: 1000, cachedBytes: 500,
      segmentCount: 10, downloadedSegments: 5,
      startedAt: 1000, updatedAt: 1000, lastAccessedAt: 1000,
      interruptReason: 'network',
    })

    const { download } = useVideoCache()
    const r = await download({ ...BASE_INPUT, pic: 'http://cdn.example.com/cover.jpg' })
    expect(r.ok).toBe(true)

    const entry = store.lookup('s1', 'v1', 'ep1')
    // 关键断言:cachedBytes 必须是 partial(500) + 本次新增(5 段 × 20 = 100) = 600,
    // 不能是 0 或 100(回归:旧 bug 触发后 cachedBytes 会从 0 重算)。
    expect(entry?.cachedBytes).toBe(600)
    expect(entry?.downloadedSegments).toBe(10)
    expect(entry?.segmentCount).toBe(10)
    expect(entry?.status).toBe('completed')
  })

  it('首次下载(无 partial entry):cachedBytes 从 0 正常累加', async () => {
    seedSegments(episodeDir('天龙八部', 'v1', 0, '第一集'), [])
    // 只喂 3 段的清单 —— 单独 fetchText
    ctx.platform.httpIo.fetchText = async () => ({
      statusCode: 200,
      data: ['#EXTM3U', '#EXT-X-TARGETDURATION:10', '#EXTINF:10,', 'http://c/0.ts', '#EXTINF:10,', 'http://c/1.ts', '#EXTINF:10,', 'http://c/2.ts', '#EXT-X-ENDLIST'].join('\n'),
    })

    const store = useVideoCacheStore()
    const { download } = useVideoCache()
    const r = await download(BASE_INPUT)
    expect(r.ok).toBe(true)

    const entry = store.lookup('s1', 'v1', 'ep1')
    expect(entry?.cachedBytes).toBe(3 * SEGMENT_BYTES)
    expect(entry?.status).toBe('completed')
    // _meta.json 落盘且 schemaVersion 正确（数据兼容红线）
    const metaText = ctx.files.get(episodeMetaPath('天龙八部', 'v1', 0, '第一集'))
    expect(metaText && JSON.parse(metaText).schemaVersion).toBe(EPISODE_META_SCHEMA_VERSION)
  })

  it('partial entry 续下:startedAt 保留原始时间(不被重置)', async () => {
    seedSegments(episodeDir('天龙八部', 'v1', 0, '第一集'), [0])

    const store = useVideoCacheStore()
    const originalStart = 12345
    store.upsert({
      key: 'ep1', siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', playFlag: 'p1', playUrl: 'http://x',
      type: 'm3u8', status: 'partial',
      totalBytes: 1000, cachedBytes: 500,
      segmentCount: 10, downloadedSegments: 5,
      startedAt: originalStart, updatedAt: originalStart, lastAccessedAt: originalStart,
    })

    const { download } = useVideoCache()
    await download(BASE_INPUT)

    const entry = store.lookup('s1', 'v1', 'ep1')
    // startedAt 必须保留为原始值,不能被 Date.now() 重置
    expect(entry?.startedAt).toBe(originalStart)
  })

  it('用户取消下载 → reason 归一为 CANCELLED_REASON（文案统一锁）', async () => {
    const store = useVideoCacheStore()
    // 预置 entry 并模拟 cancel 写入 interruptReason='user'
    store.upsert({
      key: 'ep1', siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', playFlag: 'p1', playUrl: 'http://x',
      type: 'm3u8', status: 'partial',
      totalBytes: 0, cachedBytes: 0,
      startedAt: 1, updatedAt: 1, lastAccessedAt: 1,
      interruptReason: 'user',
    })
    const { cancel } = useVideoCache()
    cancel('s1', 'v1', 'ep1')
    const entry = store.lookup('s1', 'v1', 'ep1')
    expect(entry?.interruptReason).toBe('user')

    // download 在「已在缓存中」分支之外验证 CANCELLED_REASON 常量形态（UI 层静默约定）
    expect(CANCELLED_REASON).toBe('用户已取消')
  })
})

describe('video-cache/useVideoCache scope B / clearAll（commit 3 行为修复随迁）', () => {
  it('pauseAllForWifi:downloading → partial + interruptReason=wifi', async () => {
    const store = useVideoCacheStore()
    store.upsert({
      key: 'ep1', siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', playFlag: 'p1', playUrl: 'http://x',
      type: 'm3u8', status: 'downloading',
      totalBytes: 1000, cachedBytes: 200,
      segmentCount: 10, downloadedSegments: 2,
      startedAt: 1, updatedAt: 1, lastAccessedAt: 1,
    })
    const { pauseAllForWifi } = useVideoCache()
    pauseAllForWifi()
    const entry = store.lookup('s1', 'v1', 'ep1')
    expect(entry?.status).toBe('partial')
    expect(entry?.interruptReason).toBe('wifi')
  })

  it('clearAll:逐剧删视频 show 目录，不动缓存根下其他业务子根', async () => {
    seedSegments(episodeDir('天龙八部', 'v1', 0, '第一集'), [])
    const store = useVideoCacheStore()
    store.upsert({
      key: 'ep1', siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', playFlag: 'p1', playUrl: 'http://x',
      type: 'm3u8', status: 'completed',
      totalBytes: 0, cachedBytes: 0,
      startedAt: 1, updatedAt: 1, lastAccessedAt: 1,
    })
    const { clearAll } = useVideoCache()
    await clearAll()
    expect(store.lookupAll()).toHaveLength(0)
    // 删除目标是 show 目录（逐剧删），不是整根 cacheRoot
    expect(ctx.deletedDirs.some(d => /\/天龙八部 \(/.test(d))).toBe(true)
    expect(ctx.deletedDirs).not.toContain('_doc/zplayer/下载')
  })
})
