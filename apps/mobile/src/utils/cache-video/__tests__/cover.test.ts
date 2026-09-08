import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 测并发去重行为:同一剧 N 集并发下载 → 实际只发一次 HTTP。
 *
 * 历史 bug 1:downloadShowCover 未去重,一剧 N 集 = 下 N 次同图 → in-flight Promise 缓存。
 * 历史 bug 2(2026-09 审计):占位 promise 曾在 `await ensureDir` 之后才 set,
 * 并发首波全部穿过 get 检查 → 占位必须与 get 检查同处一个同步段。
 *
 * mock 面(cover.ts 已自实现写盘,不再走 downloadBinary):
 *  - @/utils/cache-video/fs 的 ensureDir(纯 plus.io IO)→ 即时 resolve 桩;
 *    showCoverPath 在 paths.ts(纯函数)保持真实实现,保住"剧级目录 + 6 位 hash"断言。
 *  - 全局 uni.downloadFile + plus.io(resolveLocalFileSystemURL → getDirectory → moveTo 链)
 *    按 5+ runtime 真实回调形状桩。
 *  - cover.ts 经 hasPlusIo() 运行时判定走 APP 分支:beforeEach 挂上 plus 桩即生效。
 */

const { fakeEnsureDir, fakeDownloadFile, fakePlusIo, fakeMoveTo } = vi.hoisted(() => {
  return {
    fakeEnsureDir: vi.fn<(path: string) => Promise<void>>(),
    fakeDownloadFile: vi.fn<(opts: { url: string, success: (r: any) => void, fail: (e: any) => void }) => void>(),
    fakePlusIo: {
      resolveLocalFileSystemURL: vi.fn(),
    },
    fakeMoveTo: vi.fn<(dest: any, name: string, ok: () => void, fail: (e: any) => void) => void>(),
  }
})

vi.mock('@/utils/cache-video/fs', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/utils/cache-video/fs')>()
  // 只替换 ensureDir;fs.ts 其余导出保持真实(cover.ts 只消费 ensureDir)
  return { ...mod, ensureDir: fakeEnsureDir }
})

const { downloadShowCover, ensureShowCover } = await import('../cover')

// writeCoverToShowDir 的 plus.io 调用链桩(真实链有多段:getDirectory 逐级下钻
// zplayer/下载/<剧名>),所以剧级 entry 也必须带 getDirectory(返回自身)。
const showDirEntry: any = {
  fullPath: '/下载/天龙八部 (6654c7)',
  getDirectory: (_name: string, _opts: any, ok: (e: any) => void, _fail: (e: any) => void) => ok(showDirEntry),
}
const rootEntry = {
  getDirectory: (_name: string, _opts: any, ok: (e: any) => void, _fail: (e: any) => void) => ok(showDirEntry),
}
const tmpEntry = { moveTo: fakeMoveTo }

beforeEach(() => {
  fakeEnsureDir.mockReset()
  fakeEnsureDir.mockResolvedValue(undefined)
  fakeDownloadFile.mockReset()
  fakeDownloadFile.mockImplementation(({ success }) => success({ statusCode: 200, tempFilePath: 'file://tmp/cover-tmp.jpg' }))
  fakeMoveTo.mockReset()
  fakeMoveTo.mockImplementation((_dest, _name, ok) => ok())
  fakePlusIo.resolveLocalFileSystemURL.mockReset()
  fakePlusIo.resolveLocalFileSystemURL.mockImplementation((path: string, ok: (e: any) => void) => {
    if (path === '_doc/') ok(rootEntry)
    else ok(tmpEntry)
  })
  // cover.ts 直接引用裸全局 uni / plus(vitest 无 uni-app 注入,手动挂)
  ;(globalThis as any).uni = { downloadFile: fakeDownloadFile }
  ;(globalThis as any).plus = { io: fakePlusIo }
})

describe('cache-video/cover::downloadShowCover', () => {
  it('picUrl 为空 → 不调 uni.downloadFile,直接 resolve', async () => {
    await downloadShowCover('site1', 'v1', '天龙八部', undefined)
    expect(fakeDownloadFile).not.toHaveBeenCalled()
  })

  it('同 (siteId, videoId) 并发 N 次 → uni.downloadFile 只调 1 次(占位先于 await)', async () => {
    // 模拟 5 集同时下,pic URL 完全相同。
    // 关键回归:占位 set 与 get 检查之间不能有 await —— 否则首波 5 个调用全部穿透。
    const url = 'https://cdn.example.com/cover.jpg'
    const promises = [
      downloadShowCover('site1', 'v1', '天龙八部', url),
      downloadShowCover('site1', 'v1', '天龙八部', url),
      downloadShowCover('site1', 'v1', '天龙八部', url),
      downloadShowCover('site1', 'v1', '天龙八部', url),
      downloadShowCover('site1', 'v1', '天龙八部', url),
    ]
    await Promise.all(promises)
    expect(fakeDownloadFile).toHaveBeenCalledTimes(1)
    expect(fakeDownloadFile).toHaveBeenCalledWith(expect.objectContaining({ url }))
    // 落盘路径必须是剧级:ensureDir 建的是 <showDir>(6 位 hash 防同名),moveTo 落 _cover.jpg
    expect(fakeEnsureDir).toHaveBeenCalledWith(
      expect.stringMatching(/_doc\/zplayer\/下载\/天龙八部 \([a-f0-9]{6}\)$/),
    )
    expect(fakeMoveTo).toHaveBeenCalledWith(showDirEntry, '_cover.jpg', expect.any(Function), expect.any(Function))
  })

  it('不同 (siteId, videoId) 各下一次,不去重', async () => {
    await Promise.all([
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v2', '射雕英雄传', 'https://cdn.example.com/cover2.jpg'),
      downloadShowCover('site2', 'v1', '天龙八部', 'https://cdn.example.com/cover3.jpg'),
    ])
    expect(fakeDownloadFile).toHaveBeenCalledTimes(3)
  })

  it('uni.downloadFile 失败 → 所有 caller 拿到 swallow 后的 resolve(不抛)', async () => {
    fakeDownloadFile.mockImplementationOnce(({ fail }) => fail({ errMsg: 'downloadFile:fail' }))
    const promises = [
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
      downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'),
    ]
    // 关键:必须 resolve(rejection 被吞 —— 封面失败不影响整集)
    await expect(Promise.all(promises)).resolves.toEqual([undefined, undefined])
    expect(fakeDownloadFile).toHaveBeenCalledTimes(1)
  })

  it('promise 完成后从 Map 清理 → 同剧再下能重新发起', async () => {
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeDownloadFile).toHaveBeenCalledTimes(1)
    // 第二轮:已完成的 promise 不能"黏住"Map,否则永远不下第二次
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeDownloadFile).toHaveBeenCalledTimes(2)
  })

  it('失败后也从 Map 清理 → 重试能重新发起', async () => {
    fakeDownloadFile.mockImplementationOnce(({ fail }) => fail({ errMsg: 'downloadFile:fail' }))
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    // 失败已被吞,Map 清空;下次再下能重新尝试
    await downloadShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeDownloadFile).toHaveBeenCalledTimes(2)
  })
})

describe('cache-video/cover::ensureShowCover (检查+补齐语义)', () => {
  it('封面已存在(resolve 拿到 isFile=true + name 匹配) → 跳过,不调 uni.downloadFile', async () => {
    // 标准 5+ 行为:resolve 成功,entry 是文件 + name 匹配
    fakePlusIo.resolveLocalFileSystemURL.mockImplementationOnce(
      (_path: string, ok: any) => ok({ isFile: true, name: '_cover.jpg' }),
    )
    await ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakePlusIo.resolveLocalFileSystemURL).toHaveBeenCalledTimes(1)
    expect(fakeDownloadFile).not.toHaveBeenCalled()
  })

  it('5+ quirk:resolve 成功但 entry 是父目录(isFile=false) → 仍判定不存在,触发下载', async () => {
    // 这是最关键的回归:某些 5+ runtime 对不存在路径不调 failure,返回最近存在的
    // 父目录 entry。早期版本只看 success/fail 会误判"封面已存在 → 永远跳过"。
    // 修复后用 entry.isFile + name 二次验证,父目录 entry → 触发下载。
    fakePlusIo.resolveLocalFileSystemURL.mockImplementationOnce(
      (_path: string, ok: any) => ok({
        isFile: false,
        isDirectory: true,
        name: '天龙八部 (6654c7)',  // 父目录名,不是 _cover.jpg
      }),
    )
    await ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    expect(fakeDownloadFile).toHaveBeenCalledTimes(1)
    expect(fakeMoveTo).toHaveBeenCalledWith(showDirEntry, '_cover.jpg', expect.any(Function), expect.any(Function))
  })

  it('封面不存在(resolve 调 failure) → 触发下载', async () => {
    fakePlusIo.resolveLocalFileSystemURL.mockImplementationOnce(
      (_path: string, _ok: any, fail: any) => fail(),
    )
    await ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg')
    // 1 次存在性检查 + 写盘链 2 次(tmp entry、_doc/ 根)
    expect(fakePlusIo.resolveLocalFileSystemURL).toHaveBeenCalledTimes(3)
    expect(fakeDownloadFile).toHaveBeenCalledTimes(1)
  })

  it('picUrl 为空 → 跳过,不检查文件,不下载', async () => {
    await ensureShowCover('site1', 'v1', '天龙八部', undefined)
    expect(fakePlusIo.resolveLocalFileSystemURL).not.toHaveBeenCalled()
    expect(fakeDownloadFile).not.toHaveBeenCalled()
  })

  it('封面不存在时,uni.downloadFile 失败 → swallow,不抛(沿用 downloadShowCover 行为)', async () => {
    fakePlusIo.resolveLocalFileSystemURL.mockImplementationOnce(
      (_path: string, _ok: any, fail: any) => fail(),
    )
    fakeDownloadFile.mockImplementationOnce(({ fail }) => fail({ errMsg: 'downloadFile:fail' }))
    await expect(ensureShowCover('site1', 'v1', '天龙八部', 'https://cdn.example.com/cover.jpg'))
      .resolves.toBeUndefined()
  })
})
