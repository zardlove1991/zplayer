import { beforeEach, describe, expect, it, vi } from 'vitest'

import { patchEpisodeMeta } from '../persist'

vi.mock('../fs-core', () => ({
  readEpisodeMeta: vi.fn(),
  writeEpisodeMeta: vi.fn(),
}))

// mock 后动态导入，断言用 mock 形态（经 unknown 中转绕开与真实签名的重叠检查）
const { readEpisodeMeta, writeEpisodeMeta } = (await import('../fs-core')) as unknown as {
  readEpisodeMeta: ReturnType<typeof vi.fn>
  writeEpisodeMeta: ReturnType<typeof vi.fn>
}

describe('video-cache/persist patchEpisodeMeta', () => {
  beforeEach(() => vi.clearAllMocks())

  it('读失败(prev=null)→ 静默跳过,不写', async () => {
    readEpisodeMeta.mockResolvedValue(null)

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
    readEpisodeMeta.mockResolvedValue(prev)
    writeEpisodeMeta.mockResolvedValue(undefined)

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
    readEpisodeMeta.mockResolvedValue({ status: 'downloading' } as any)
    writeEpisodeMeta.mockRejectedValue(new Error('disk full'))

    await expect(patchEpisodeMeta('path', { status: 'partial' })).rejects.toThrow('disk full')
  })
})
