import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetVideoCachePlatformForTests, setVideoCachePlatform } from '../platform'
import { downloadQueue } from '../queue'
import { makeTestPlatform } from './make-platform'

/**
 * 桌面版基座队列的审计修复锁（mobile 版没有这三条，收编后 mobile 随迁）：
 * ① enqueue():boolean 拒收已取消集（2026-09 审计配套）
 * ② cancel 的 pending-cancelled 就地剔除（2026-09 审计 3.4）
 * ③ runOne 取消路径落 status='cancelled' 让 finally 清理并发槽（P1-1）
 *
 * downloadQueue 是模块级单例（MAX_CONCURRENCY=2 全局共享），每个测试必须把
 * 挂起的下载 Promise 收尾，否则并发槽泄漏到后续测试。
 */

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>(r => (resolve = r))
  return { promise, resolve }
}

const fsIo = {
  ensureDir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  readTextFile: vi.fn(async () => null),
  fileExists: vi.fn(async () => false),
  listDir: vi.fn(async () => []),
  removeDirRecursively: vi.fn(async () => {}),
  downloadBinary: vi.fn(async () => 100),
  cancelDownload: vi.fn(async () => {}),
  scanMetas: vi.fn(async () => []),
}

beforeEach(() => {
  resetVideoCachePlatformForTests()
  setVideoCachePlatform(makeTestPlatform({ fsIo }))
  fsIo.downloadBinary.mockReset()
  fsIo.downloadBinary.mockResolvedValue(100)
  fsIo.cancelDownload.mockReset()
  fsIo.cancelDownload.mockResolvedValue(undefined)
  downloadQueue.resume()
})

afterEach(() => {
  resetVideoCachePlatformForTests()
})

function job(episodeKey: string, overrides: Partial<Parameters<typeof downloadQueue.enqueue>[0]> = {}) {
  return {
    episodeKey,
    url: `http://cdn/${episodeKey}.ts`,
    destPath: `p/${episodeKey}.ts`,
    onDone: vi.fn(),
    onError: vi.fn(),
    ...overrides,
  }
}

const tick = () => new Promise(r => setTimeout(r, 5))

describe('video-cache/queue（desktop 基座）', () => {
  it('成功下载回调 onDone(bytes)，字节数来自 fsIo.downloadBinary', async () => {
    fsIo.downloadBinary.mockResolvedValue(321)
    const j = job('ep-ok')
    downloadQueue.enqueue(j)
    await tick()
    expect(j.onDone).toHaveBeenCalledWith(321)
    expect(j.onError).not.toHaveBeenCalled()
  })

  it('失败重试 3 次（1s/2s/4s 退避）后才 onError', async () => {
    vi.useFakeTimers()
    fsIo.downloadBinary.mockRejectedValue(new Error('boom'))
    const j = job('ep-retry')
    downloadQueue.enqueue(j)
    await vi.advanceTimersByTimeAsync(8000)
    expect(j.onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }))
    expect(fsIo.downloadBinary).toHaveBeenCalledTimes(4) // 首次 + 3 次重试
    vi.useRealTimers()
  })

  it('keepPart 标记透传 fsIo.downloadBinary 第五参（视频断点续传 opt-in）', async () => {
    const jKeep = job('ep-keep', { keepPart: true })
    downloadQueue.enqueue(jKeep)
    await tick()
    expect(fsIo.downloadBinary).toHaveBeenLastCalledWith(
      jKeep.url,
      jKeep.destPath,
      30000, // 默认 TIMEOUT_MS
      expect.any(String), // 自动生成 token dl-N
      { keepPart: true },
    )

    const jDefault = job('ep-default')
    downloadQueue.enqueue(jDefault)
    await tick()
    expect(fsIo.downloadBinary).toHaveBeenLastCalledWith(
      jDefault.url,
      jDefault.destPath,
      30000,
      expect.any(String),
      { keepPart: false }, // 不传即 false：音乐等签名轮换流维持「失败删 .part」保守语义
    )
  })

  it('① 拒收：cancelledKeys 命中的集 enqueue 返回 false', async () => {
    downloadQueue.cancel('ep-x')
    const j = job('ep-x')
    expect(downloadQueue.enqueue(j)).toBe(false)
    expect(fsIo.downloadBinary).not.toHaveBeenCalled()
  })

  it('② cancel 就地剔除 pending job：同 key 再入队能正常开跑', async () => {
    // 占满 2 个并发槽（deferred 收尾防泄漏），第三个 job 保持 pending
    const d1 = deferred<number>()
    const d2 = deferred<number>()
    fsIo.downloadBinary.mockImplementationOnce(() => d1.promise).mockImplementationOnce(() => d2.promise)
    downloadQueue.enqueue(job('ep-a'))
    downloadQueue.enqueue(job('ep-b'))
    const pending = job('ep-c')
    downloadQueue.enqueue(pending)
    downloadQueue.cancel('ep-c')
    expect(pending.onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'cancelled' }))
    // pending 槽已就地剔除：clearCancellation 后同 key 再入队不被拒收、正常开跑
    downloadQueue.clearCancellation('ep-c')
    const again = job('ep-c')
    expect(downloadQueue.enqueue(again)).toBe(true)
    d1.resolve(1)
    d2.resolve(1)
    await tick()
    expect(again.onDone).toHaveBeenCalled()
  })

  it('cancel 运行中 job → fsIo.cancelDownload(token) 被调，槽位随后收敛', async () => {
    const d = deferred<number>()
    fsIo.downloadBinary.mockImplementationOnce(() => d.promise)
    const j = job('ep-running')
    downloadQueue.enqueue(j)
    await tick()
    downloadQueue.cancel('ep-running')
    expect(fsIo.cancelDownload).toHaveBeenCalledWith(expect.stringMatching(/^dl-/))
    // resolve 挂起的下载 → runOne 发现 status 已非 running → finally 清理
    d.resolve(1)
    await tick()
  })

  it('run 自定义执行体优先于 downloadBinary，token 联动（comic/novel 消费面）', async () => {
    const run = vi.fn(async () => 7)
    const j = job('ep-run', { run })
    downloadQueue.enqueue(j)
    await tick()
    expect(run).toHaveBeenCalledWith({ token: expect.any(String) })
    expect(fsIo.downloadBinary).not.toHaveBeenCalled()
    expect(j.onDone).toHaveBeenCalledWith(7)
  })

  it('显式 token + timeoutMs 透传到 fsIo.downloadBinary（music 消费面）', async () => {
    const j = job('ep-token', { token: 'music:s1', timeoutMs: 120_000 })
    downloadQueue.enqueue(j)
    await tick()
    // 音乐不传 keepPart → { keepPart: false }：失败删 .part 防签名轮换流拼接坏文件
    expect(fsIo.downloadBinary).toHaveBeenCalledWith(j.url, j.destPath, 120_000, 'music:s1', { keepPart: false })
  })
})
