import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetVideoCachePlatformForTests, setVideoCachePlatform } from '../platform'
import { makeTestPlatform } from './make-platform'

/**
 * 测并发去重行为:同一剧 N 集并发下载 → 实际只发一次 HTTP（mobile 版迁移，IO 面
 * 改为 fsIo mock；mobile 的 plus.io 写盘链在 adapter，真机四分支清单覆盖）。
 *
 * 历史 bug 1:downloadShowCover 未去重,一剧 N 集 = 下 N 次同图 → in-flight Promise 缓存。
 * 历史 bug 2(2026-09 审计):占位 promise 曾在 `await ensureDir` 之后才 set,
 * 并发首波全部穿过 get 检查 → 占位必须与 get 检查同处一个同步段。
 */

const { fakeEnsureDir, fakeDownloadBinary, fakeFileExists } = vi.hoisted(() => ({
  fakeEnsureDir: vi.fn<(path: string) => Promise<void>>(),
  fakeDownloadBinary: vi.fn<(url: string, path: string, timeout?: number, token?: string) => Promise<number>>(),
  fakeFileExists: vi.fn<(path: string) => Promise<boolean>>(),
}))

beforeEach(() => {
  resetVideoCachePlatformForTests()
  fakeEnsureDir.mockReset().mockResolvedValue(undefined)
  fakeDownloadBinary.mockReset().mockResolvedValue(1)
  fakeFileExists.mockReset().mockResolvedValue(false)
  setVideoCachePlatform(makeTestPlatform({
    fsIo: {
      ensureDir: fakeEnsureDir,
      fileExists: fakeFileExists,
      downloadBinary: fakeDownloadBinary,
    },
  }))
})

afterEach(() => {
  resetVideoCachePlatformForTests()
})

async function importCover() {
  // 动态 import：确保 mock 的平台已注册（cover 模块顶层只建 Map，无注册期依赖）
  return import('../cover')
}

describe('video-cache/cover::downloadShowCover', () => {
  it('picUrl 为空 → 不调 downloadBinary,直接 resolve', async () => {
    const { downloadShowCover } = await importCover()
    await downloadShowCover('site1', 'v1', '天龙八部', undefined)
    expect(fakeDownloadBinary).not.toHaveBeenCalled()
  })

  it('同 (siteId, videoId) 并发 N 次 → downloadBinary 只调 1 次(占位先于 await)', async () => {
    const { downloadShowCover } = await importCover()
    const url = 'https://cdn.example.com/cover.jpg'
    await Promise.all([
      downloadShowCover('site1', 'v1', '天龙八部', url),
      downloadShowCover('site1', 'v1', '天龙八部', url),
      downloadShowCover('site1', 'v1', '天龙八部', url),
      downloadShowCover('site1', 'v1', '天龙八部', url),
      downloadShowCover('site1', 'v1', '天龙八部', url),
    ])
    expect(fakeDownloadBinary).toHaveBeenCalledTimes(1)
    expect(fakeDownloadBinary).toHaveBeenCalledWith(
      url,
      expect.stringMatching(/_doc\/zplayer\/下载\/天龙八部 \([a-f0-9]{6}\)\/_cover\.jpg$/),
      30000,
      'cover-site1::v1',
    )
    // 落盘父目录 = 剧级目录（6 位 hash 防同名）
    expect(fakeEnsureDir).toHaveBeenCalledWith(
      expect.stringMatching(/_doc\/zplayer\/下载\/天龙八部 \([a-f0-9]{6}\)$/),
    )
  })

  it('不同 (siteId, videoId) 各下一次,不去重', async () => {
    const { downloadShowCover } = await importCover()
    await Promise.all([
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v2', '射雕英雄传', 'https://cdn.example.com/cover2.jpg'),
      downloadShowCover('site2', 'v1', '天龙八部', 'https://cdn.example.com/cover3.jpg'),
    ])
    expect(fakeDownloadBinary).toHaveBeenCalledTimes(3)
  })

  it('downloadBinary 失败 → 所有 caller 拿到 swallow 后的 resolve(不抛)', async () => {
    const { downloadShowCover } = await importCover()
    fakeDownloadBinary.mockRejectedValue(new Error('HTTP 500'))
    const promises = [
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
    ]
    // 关键:必须 resolve(rejection 被吞 —— 封面失败不影响整集)
    await expect(Promise.all(promises)).resolves.toEqual([undefined, undefined])
    expect(fakeDownloadBinary).toHaveBeenCalledTimes(1)
  })

  it('promise 完成后从 Map 清理 → 同剧再下能重新发起', async () => {
    const { downloadShowCover } = await importCover()
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeDownloadBinary).toHaveBeenCalledTimes(1)
    // 第二轮:已完成的 promise 不能"黏住"Map,否则永远不下第二次
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeDownloadBinary).toHaveBeenCalledTimes(2)
  })
})

describe('video-cache/cover::ensureShowCover (检查+补齐语义)', () => {
  it('封面已存在(fileExists=true) → 跳过,不调 downloadBinary', async () => {
    const { ensureShowCover } = await importCover()
    fakeFileExists.mockResolvedValue(true)
    await ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeFileExists).toHaveBeenCalledTimes(1)
    expect(fakeDownloadBinary).not.toHaveBeenCalled()
  })

  it('封面不存在 → 触发下载（quirk 防护在 mobile adapter 的 fileExists，真机清单覆盖）', async () => {
    const { ensureShowCover } = await importCover()
    fakeFileExists.mockResolvedValue(false)
    await ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeDownloadBinary).toHaveBeenCalledTimes(1)
  })

  it('picUrl 为空 → 跳过,不检查文件,不下载', async () => {
    const { ensureShowCover } = await importCover()
    await ensureShowCover('site1', 'v1', '天龙八部', undefined)
    expect(fakeFileExists).not.toHaveBeenCalled()
    expect(fakeDownloadBinary).not.toHaveBeenCalled()
  })
})
