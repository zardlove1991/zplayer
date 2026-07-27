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
