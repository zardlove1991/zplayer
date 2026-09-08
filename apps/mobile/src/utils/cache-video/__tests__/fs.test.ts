import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * fs.ts 的 timeout 兜底测试。
 *
 * 背景: PLUS runtime 的 plus.io.FileWriter.onwrite / getDirectory 在某些场景下
 * 会静默 hang (同 [[APP m3u8 Custom pLoader Fix]] memory 提到的 race condition),
 * 不带 timeout 会让 `useVideoCache.download` 永远 await 不返回 → 缓存 entry
 * 一直卡在 'downloading'。这里验证 writeTextFile / ensureDir 在 onwrite /
 * getDirectory 都不 fire 的情况下, 能在指定 ms 后 reject 暴露真实错误。
 *
 * 跑测时通过 vi.stubGlobal('process.env.UNI_PLATFORM', 'app') 模拟 APP-PLUS,
 * 让 #ifdef APP-PLUS 分支被采用。H5/Node 环境下 fs.ts 函数是 noop resolve,
 * 无法模拟 hang。
 */

const mockPlusIo = {
  // 不调用任何回调 → 模拟 onwrite/onerror/getDirectory 永远不 fire
  resolveLocalFileSystemURL: vi.fn(),
  // 兜底: 如果测试需要 okCb 走 resolve path
}

beforeEach(() => {
  mockPlusIo.resolveLocalFileSystemURL.mockReset()
  vi.resetModules()
  // 让 #ifdef APP-PLUS 编译时把 + 'app' 的分支带上
  vi.stubGlobal('process', { ...process, env: { ...process.env, UNI_PLATFORM: 'app' } })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('cache-video/fs writeTextFile timeout', () => {
  it('rejects with timeout error when plus.io callbacks never fire', async () => {
    // plus.io 完全不 fire 回调 → 模拟 hang
    vi.stubGlobal('plus', { io: mockPlusIo })
    mockPlusIo.resolveLocalFileSystemURL.mockReturnValue(undefined)

    const { writeTextFile } = await import('../fs')
    const start = Date.now()
    await expect(
      writeTextFile('_doc/foo/bar.txt', 'hello', 100),
    ).rejects.toThrow(/timeout after 100ms/)
    const elapsed = Date.now() - start
    // 100ms ±50ms 浮动 (CI 慢时可能更宽)
    expect(elapsed).toBeGreaterThanOrEqual(80)
    expect(elapsed).toBeLessThan(800)
  })

  it('resolves quickly when onwrite fires before timeout', async () => {
    // 模拟 okCb 立即触发 (path 已存在) → entry.createWriter → writer.onwrite 立即 fire
    const fakeEntry: any = {
      createWriter: (okCb: any) => {
        const fakeWriter: any = {
          onwrite: null as null | (() => void),
          onerror: null as null | ((e: any) => void),
          write: () => {
            // 模拟 PLUS 行为: write 后异步 fire onwrite
            setTimeout(() => fakeWriter.onwrite?.(), 5)
          },
        }
        okCb(fakeWriter)
      },
    }
    vi.stubGlobal('plus', {
      io: {
        resolveLocalFileSystemURL: (_p: string, okCb: any) => okCb({ getFile: (_n: string, _o: any, cb: any) => cb(fakeEntry) }),
      },
    })

    const { writeTextFile } = await import('../fs')
    await expect(
      writeTextFile('_doc/foo/bar.txt', 'hello', 1000),
    ).resolves.toBeUndefined()
  })

  it('does not resolve after timeout even if onwrite fires later (no double-settle)', async () => {
    // onwrite 5s 后才 fire (晚于 100ms timeout) → 应该 reject timeout,onwrite 后续
    // 触发也不应该 unhandled-reject / 二次 settle (Promise 状态只变一次)
    const fakeEntry: any = {
      createWriter: (okCb: any) => {
        const fakeWriter: any = {
          onwrite: null as null | (() => void),
          onerror: null as null | ((e: any) => void),
          write: () => {
            setTimeout(() => fakeWriter.onwrite?.(), 500)
          },
        }
        okCb(fakeWriter)
      },
    }
    vi.stubGlobal('plus', {
      io: {
        resolveLocalFileSystemURL: (_p: string, okCb: any) => okCb({ getFile: (_n: string, _o: any, cb: any) => cb(fakeEntry) }),
      },
    })

    const { writeTextFile } = await import('../fs')
    await expect(
      writeTextFile('_doc/foo/bar.txt', 'hello', 100),
    ).rejects.toThrow(/timeout/)

    // 等 600ms 让"晚到的 onwrite"触发,确认无 unhandled rejection
    await new Promise(r => setTimeout(r, 600))
  })
})

describe('cache-video/fs ensureDir timeout', () => {
  it('rejects with timeout error when path resolve and _doc resolve both hang', async () => {
    vi.stubGlobal('plus', { io: mockPlusIo })
    mockPlusIo.resolveLocalFileSystemURL.mockReturnValue(undefined)

    const { ensureDir } = await import('../fs')
    const start = Date.now()
    await expect(
      ensureDir('_doc/foo/bar', 100),
    ).rejects.toThrow(/timeout after 100ms/)
    const elapsed = Date.now() - start
    expect(elapsed).toBeGreaterThanOrEqual(80)
    expect(elapsed).toBeLessThan(800)
  })

  it('resolves when getDirectory recursively succeeds (path created or already exists)', async () => {
    // 新 ensureDir 不再短路在"存在性检查"——某些 5+ runtime 对不存在的路径会返回最近的存在
    // 父目录 entry 而不是 failure,导致 segments/ 子目录被跳过没建。改成总是 getDirectory
    // 递归建,幂等可靠。这里 mock root entry 支持链式 getDirectory,验证流程能跑通。
    const makeDir = (): any => ({
      getDirectory: (_name: string, _opts: any, okCb: any) => okCb(makeDir()),
    })
    vi.stubGlobal('plus', {
      io: {
        resolveLocalFileSystemURL: (_p: string, okCb: any) => okCb(makeDir()),
      },
    })
    const { ensureDir } = await import('../fs')
    await expect(ensureDir('_doc/exists/sub/deep', 1000)).resolves.toBeUndefined()
  })
})
