import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPosterSnapshotBridge } from '../poster-snapshot'
import { resetVideoCachePlatformForTests, setVideoCachePlatform } from '@zplayer/shared/video-cache'

/** 内存版 fsIo 桩：files Map 即虚拟盘 */
function makeFakeFsIo() {
  const files = new Map<string, string>()
  return {
    fsIo: {
      cacheRoot: () => 'zplayer-cache',
      ensureDir: async () => {},
      fileExists: async (p: string) => files.has(p),
      removeDirRecursively: async (p: string) => {
        for (const k of [...files.keys()]) {
          if (k === p || k.startsWith(`${p}/`)) files.delete(k)
        }
      },
      downloadBinary: async (url: string, dest: string) => {
        if (url.includes('fail')) throw new Error('download failed')
        files.set(dest, 'bytes')
        return 5
      },
    },
    files,
  }
}

let fake: ReturnType<typeof makeFakeFsIo>

beforeEach(() => {
  fake = makeFakeFsIo()
  setVideoCachePlatform({ fsIo: fake.fsIo } as any)
})

afterEach(() => {
  resetVideoCachePlatformForTests()
})

describe('poster-snapshot 海报快照桥', () => {
  it('save 落盘后 resolveSnapshot 命中缓存协议 URL', async () => {
    const bridge = createPosterSnapshotBridge()
    await bridge.save('s1', 'v1', 'https://img.example/a.jpg')
    expect(fake.files.size).toBe(1)
    const url = await bridge.resolveSnapshot('s1', 'v1')
    expect(url).toContain('poster.jpg')
  })

  it('save 幂等：已快照的 key 不再下载', async () => {
    const bridge = createPosterSnapshotBridge()
    await bridge.save('s1', 'v1', 'https://img.example/a.jpg')
    await bridge.save('s1', 'v1', 'https://img.example/b.jpg')
    expect(fake.files.size).toBe(1)
  })

  it('save 失败进负缓存：10min 内不再重试', async () => {
    const bridge = createPosterSnapshotBridge()
    await bridge.save('s1', 'v1', 'https://fail/a.jpg')
    expect(fake.files.size).toBe(0)
    await bridge.save('s1', 'v1', 'https://img.example/a.jpg')
    expect(fake.files.size).toBe(0)
  })

  it('resolve 未命中不写负缓存：save 随后可正常落盘', async () => {
    const bridge = createPosterSnapshotBridge()
    expect(await bridge.resolveSnapshot('s1', 'v1')).toBeUndefined()
    await bridge.save('s1', 'v1', 'https://img.example/a.jpg')
    expect(await bridge.resolveSnapshot('s1', 'v1')).toContain('poster.jpg')
  })

  it('forget 清目录：resolve 不再命中', async () => {
    const bridge = createPosterSnapshotBridge()
    await bridge.save('s1', 'v1', 'https://img.example/a.jpg')
    bridge.forget('s1', 'v1')
    await Promise.resolve()
    expect(fake.files.size).toBe(0)
  })

  it('非 http URL 不下载', async () => {
    const bridge = createPosterSnapshotBridge()
    await bridge.save('s1', 'v1', 'data:image/png;base64,xxx')
    expect(fake.files.size).toBe(0)
  })
})