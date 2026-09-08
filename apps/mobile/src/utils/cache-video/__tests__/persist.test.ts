import { beforeEach, describe, expect, it, vi } from 'vitest'

import { readEpisodeMeta, writeEpisodeMeta } from '../fs'
import { patchEpisodeMeta } from '../persist'

vi.mock('../fs', () => ({
  readEpisodeMeta: vi.fn(),
  writeEpisodeMeta: vi.fn(),
}))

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
