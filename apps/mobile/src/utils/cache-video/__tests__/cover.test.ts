import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 测并发去重行为:同一剧 N 集并发下载 → 实际只发一次 HTTP。
 *
 * 修这个 bug 之前,downloadM3U8 / downloadHtml 都直接调 downloadBinary(input.pic, episodeCoverPath(...)),
 * 一剧 N 集 = 下 N 次同图 + 写 N 份相同 _cover.jpg。
 * 修复后 downloadShowCover 走 in-flight Promise 缓存,同 (siteId, videoId) 并发只下一次。
 */

const { fakeBinary, fakePlusIo } = vi.hoisted(() => {
  return {
    fakeBinary: vi.fn<(url: string, dest: string) => Promise<void>>(),
    // cover.ts::ensureShowCover 用 plus.io.resolveLocalFileSystemURL 检查文件存在。
    // resolveLocalFileSystemURL 接受 (path, successCb, failureCb) —— mock 形式按 callback 触发。
    fakePlusIo: {
      resolveLocalFileSystemURL: vi.fn(),
    },
  }
})

vi.mock('../fs', () => ({
  // downloadBinary 被 cover.ts import,这里只 mock 这一个
  downloadBinary: fakeBinary,
}))

const { downloadShowCover, ensureShowCover } = await import('../cover')

beforeEach(() => {
  fakeBinary.mockReset()
  fakeBinary.mockResolvedValue(undefined)
  fakePlusIo.resolveLocalFileSystemURL.mockReset()
  // APP 端 stub:让 cover.ts 里的 `plus.io.resolveLocalFileSystemURL` 走我们 mock。
  // 默认行为:resolve (文件存在)。ensureShowCover 测试按需改。
  fakePlusIo.resolveLocalFileSystemURL.mockImplementation((_path: string, ok: any) => ok())
  ;(globalThis as any).plus = { io: fakePlusIo }
})

describe('cache-video/cover::downloadShowCover', () => {
  it('picUrl 为空 → 不调 downloadBinary,直接 resolve', async () => {
    await downloadShowCover('site1', 'v1', '天龙八部', undefined)
    expect(fakeBinary).not.toHaveBeenCalled()
  })

  it('同 (siteId, videoId) 并发 N 次 → downloadBinary 只调 1 次', async () => {
    // 模拟 5 集同时下,pic URL 完全相同
    const promises = [
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
    ]
    await Promise.all(promises)
    expect(fakeBinary).toHaveBeenCalledTimes(1)
    // 落盘路径必须是剧级 <showDir>/_cover.jpg,不是 EP##/_cover.jpg
    expect(fakeBinary).toHaveBeenCalledWith(
      'https://cdn.example.com/cover.jpg',
      expect.stringMatching(/_doc\/zplayer\/下载\/天龙八部 \([a-f0-9]{6}\)\/_cover\.jpg$/),
    )
  })

  it('不同 (siteId, videoId) 各下一次,不去重', async () => {
    await Promise.all([
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v2', '射雕英雄传', 'https://cdn.example.com/cover2.jpg'),
      downloadShowCover('site2', 'v1', '天龙八部', 'https://cdn.example.com/cover3.jpg'),
    ])
    expect(fakeBinary).toHaveBeenCalledTimes(3)
  })

  it('downloadBinary 失败 → 所有 caller 拿到 swallow 后的 resolve(不抛)', async () => {
    fakeBinary.mockRejectedValueOnce(new Error('HTTP 503'))
    const promises = [
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
    ]
    // 关键:必须 resolve(rejection 被吞,跟旧 try/catch 行为一致 —— 封面失败不影响整集)
    await expect(Promise.all(promises)).resolves.toEqual([undefined, undefined])
    expect(fakeBinary).toHaveBeenCalledTimes(1)
  })

  it('Promise 完成后从 Map 清理 → 同剧再下能重新发起', async () => {
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeBinary).toHaveBeenCalledTimes(1)
    // 第二轮:已完成的 promise 不能"黏住"Map,否则永远不下第二次
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeBinary).toHaveBeenCalledTimes(2)
  })

  it('失败后也从 Map 清理 → 重试能重新发起', async () => {
    fakeBinary.mockRejectedValueOnce(new Error('HTTP 503'))
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    // 失败已被吞,Map 清空;下次再下能重新尝试
    fakeBinary.mockResolvedValueOnce(undefined)
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeBinary).toHaveBeenCalledTimes(2)
  })
})

describe('cache-video/cover::ensureShowCover (检查+补齐语义)', () => {
  it('封面已存在(resolve 拿到 isFile=true + name 匹配) → 跳过,不调 downloadBinary', async () => {
    // 标准 5+ 行为:resolve 成功,entry 是文件 + name 匹配
    fakePlusIo.resolveLocalFileSystemURL.mockImplementation(
      (_path: string, ok: any) => ok({ isFile: true, name: '_cover.jpg' }),
    )
    await ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakePlusIo.resolveLocalFileSystemURL).toHaveBeenCalledTimes(1)
    expect(fakeBinary).not.toHaveBeenCalled()
  })

  it('5+ quirk:resolve 成功但 entry 是父目录(isFile=false) → 仍判定不存在,触发下载', async () => {
    // 这是最关键的回归:某些 5+ runtime 对不存在路径不调 failure,返回最近存在的
    // 父目录 entry。早期版本只看 success/fail 会误判"封面已存在 → 永远跳过"。
    // 修复后用 entry.isFile + name 二次验证,父目录 entry → 触发下载。
    fakePlusIo.resolveLocalFileSystemURL.mockImplementation(
      (_path: string, ok: any) => ok({
        isFile: false,
        isDirectory: true,
        name: '天龙八部 (6654c7)',  // 父目录名,不是 _cover.jpg
      }),
    )
    await ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeBinary).toHaveBeenCalledTimes(1)
    expect(fakeBinary).toHaveBeenCalledWith(
      'https://cdn.example.com/cover.jpg',
      expect.stringMatching(/_cover\.jpg$/),
    )
  })

  it('封面不存在(resolve 调 failure) → 触发下载', async () => {
    fakePlusIo.resolveLocalFileSystemURL.mockImplementation(
      (_path: string, _ok: any, fail: any) => fail(),
    )
    await ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakePlusIo.resolveLocalFileSystemURL).toHaveBeenCalledTimes(1)
    expect(fakeBinary).toHaveBeenCalledTimes(1)
  })

  it('picUrl 为空 → 跳过,不检查文件,不下载', async () => {
    await ensureShowCover('site1', 'v1', '天龙八部', undefined)
    expect(fakePlusIo.resolveLocalFileSystemURL).not.toHaveBeenCalled()
    expect(fakeBinary).not.toHaveBeenCalled()
  })

  it('封面不存在时,downloadBinary 失败 → swallow,不抛(沿用 downloadShowCover 行为)', async () => {
    fakePlusIo.resolveLocalFileSystemURL.mockImplementation(
      (_path: string, _ok: any, fail: any) => fail(),
    )
    fakeBinary.mockRejectedValueOnce(new Error('HTTP 503'))
    await expect(ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'))
      .resolves.toBeUndefined()
  })
})