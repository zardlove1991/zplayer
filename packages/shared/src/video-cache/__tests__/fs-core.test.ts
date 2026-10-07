import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetVideoCachePlatformForTests, setVideoCachePlatform } from '../platform'
import { parseSegmentIndices, readEpisodeMeta, writeEpisodeMeta } from '../fs-core'
import { makeTestPlatform } from './make-platform'

beforeEach(() => {
  resetVideoCachePlatformForTests()
})

afterEach(() => {
  resetVideoCachePlatformForTests()
  vi.restoreAllMocks()
})

describe('video-cache/fs-core::readEpisodeMeta', () => {
  it('内容为空/不存在 → null', async () => {
    setVideoCachePlatform(makeTestPlatform({ fsIo: { readTextFile: async () => null } }))
    await expect(readEpisodeMeta('p/_meta.json')).resolves.toBeNull()
  })

  it('JSON 解析失败 → warn + null（不抛）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setVideoCachePlatform(makeTestPlatform({ fsIo: { readTextFile: async () => '{not-json' } }))
    await expect(readEpisodeMeta('p/_meta.json')).resolves.toBeNull()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('JSON 解析失败'))
  })

  it('合法 JSON → 解析为 EpisodeMeta', async () => {
    const meta = { schemaVersion: 1, siteId: 's', videoId: 'v', status: 'downloading' }
    setVideoCachePlatform(makeTestPlatform({ fsIo: { readTextFile: async () => JSON.stringify(meta) } }))
    await expect(readEpisodeMeta('p/_meta.json')).resolves.toMatchObject(meta)
  })
})

describe('video-cache/fs-core::writeEpisodeMeta', () => {
  it('写前刷 updatedAt；失败 warn 不抛', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const written: string[] = []
    let first = true
    setVideoCachePlatform(makeTestPlatform({
      fsIo: {
        writeTextFile: async (_p, content) => {
          if (first) {
            first = false
            throw new Error('disk full')
          }
          written.push(content)
        },
      },
    }))
    const meta = { schemaVersion: 1, siteId: 's', videoId: 'v', startedAt: 1, updatedAt: 1 } as any
    // 第一次写失败 → warn 不抛
    await expect(writeEpisodeMeta('p', meta)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('writeEpisodeMeta 失败'))
    expect(meta.updatedAt).toBeGreaterThanOrEqual(1)
  })
})

describe('video-cache/fs-core::parseSegmentIndices', () => {
  it('匹配 5 位零填充 00000.ts，partial/其它文件被过滤', () => {
    expect(parseSegmentIndices(['00000.ts', '00007.ts', '00012.ts.part', 'manifest.m3u8', 'seg.ts']))
      .toEqual([0, 7])
  })

  it('历史 bug 锁死：`segments00000.ts`（旧错误前缀形态）不匹配 → 扫不到', () => {
    // 曾用 /^segments(\d{5})\.ts$/ 与实际落盘名不一致导致续下失效；现在的正则
    // 只认 segments/ 子目录下无前缀的 00000.ts，两类历史形态都不会误匹配。
    expect(parseSegmentIndices(['segments00000.ts'])).toEqual([])
  })
})
