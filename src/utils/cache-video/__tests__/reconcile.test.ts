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

  it('孤儿 downloading + segmentCount 未持久化(total=0) + 磁盘有段 → partial 降级', async () => {
    // 场景:用户强杀在 fetchMediaPlaylist() 网络请求期间,entry.segmentCount 还没设就被
    // pinia persist 写入(undefined → total=0)。下次启动扫盘发现段已下,reconcile 必须降级。
    const entry = makeEntry({ status: 'downloading', segmentCount: undefined })
    const scanFn = vi.fn().mockResolvedValue({ segmentIndices: [0, 1, 2, 3, 4], manifestExists: false })

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(true)
    expect(result.entry.status).toBe('partial')
    expect(result.entry.downloadedSegments).toBe(5)
    expect(result.entry.interruptReason).toBe('network')
  })

  it('孤儿 downloading + 任何 fallthrough → 降级 partial(兜底分支)', async () => {
    // 兜底:即使上面的 case 没覆盖到,只要 status='downloading' 就要降级 partial。
    // 模拟一个奇怪的组合:total=0, downloaded=0, manifest 存在(理论上 completed 已处理但
    // 任何边界 case 走漏到 fallthrough 都不应该保留 'downloading')。
    const entry = makeEntry({ status: 'downloading', segmentCount: 0, downloadedSegments: 0 })
    const scanFn = vi.fn().mockResolvedValue({ segmentIndices: [], manifestExists: true })

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(true)
    expect(result.entry.status).toBe('partial')
  })

  it('fallthrough 兜底不误伤 failed/corrupted', async () => {
    // failed/corrupted 不应被降级 partial —— 用户主动标记的失败状态保留。
    const entry = makeEntry({ status: 'failed', segmentCount: 10 })
    const scanFn = vi.fn().mockResolvedValue({ segmentIndices: [], manifestExists: false })

    const result = await reconcileEntry(entry, scanFn)

    expect(result.changed).toBe(false)
    expect(result.entry.status).toBe('failed')
  })
})
