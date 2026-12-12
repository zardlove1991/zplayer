import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { HttpError } from '@zplayer/shared/cli-kit'
import { CancelledError, DeadlineError, currentAbortSignal, runWithDeadline } from '../src/core/deadline'
import { NodeFetchHttpClient } from '../src/platform/node-fetch-client'

// 挂死端点：收到请求后不回包——用来验证「到点中止进行中的请求」
let server: Server
let baseUrl = ''
let hangClosed: Promise<void>
let resolveHangClosed: () => void

beforeAll(async () => {
  hangClosed = new Promise<void>((r) => { resolveHangClosed = r })
  server = createServer((req) => {
    if (req.url === '/hang') req.socket.once('close', () => resolveHangClosed())
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}`
})

afterAll(async () => {
  server.closeAllConnections?.()
  await new Promise<void>(r => server.close(() => r()))
})

describe('runWithDeadline', () => {
  it('期限内完成：返回 fn 结果', async () => {
    await expect(runWithDeadline(1000, async () => 42)).resolves.toBe(42)
  })

  it('没有调用级截止时请求层拿不到外层信号（CLI 路径行为不变）', () => {
    expect(currentAbortSignal()).toBeUndefined()
  })

  it('fn 内能拿到本次调用的信号', async () => {
    const seen = await runWithDeadline(1000, signal => Promise.resolve(signal))
    expect(seen.aborted).toBe(false)
    expect(currentAbortSignal()).toBeUndefined()
  })

  it('到点：fn 的信号中止、以 DeadlineError 拒绝', async () => {
    let inner: AbortSignal | undefined
    const started = Date.now()
    await expect(runWithDeadline(80, (signal) => {
      inner = signal
      return new Promise<never>(() => {})
    })).rejects.toBeInstanceOf(DeadlineError)
    expect(inner?.aborted).toBe(true)
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('到点：进行中的 fetch 立即中止（不等单请求超时），服务端看到连接关闭', async () => {
    const started = Date.now()
    await expect(runWithDeadline(150, () =>
      new NodeFetchHttpClient().request({ url: `${baseUrl}/hang`, timeout: 10_000 }),
    )).rejects.toBeInstanceOf(DeadlineError)
    expect(Date.now() - started).toBeLessThan(3000)
    await expect(Promise.race([hangClosed, new Promise((_, rej) => setTimeout(() => rej(new Error('连接未关闭')), 3000))])).resolves.toBeUndefined()
  })

  it('单请求超时早于截止时仍是 HttpError(timeout)', async () => {
    const err = await runWithDeadline(10_000, async () => {
      try {
        await new NodeFetchHttpClient().request({ url: `${baseUrl}/hang`, timeout: 150 })
        return null
      }
      catch (e) {
        return e
      }
    })
    expect(err).toBeInstanceOf(HttpError)
    expect((err as HttpError).kind).toBe('timeout')
  })

  it('客户端取消：以 CancelledError 拒绝并中止 fn 的信号', async () => {
    const controller = new AbortController()
    let inner: AbortSignal | undefined
    const p = runWithDeadline(10_000, (signal) => {
      inner = signal
      return new Promise<never>(() => {})
    }, { signal: controller.signal })
    setTimeout(() => controller.abort(), 50)
    await expect(p).rejects.toBeInstanceOf(CancelledError)
    expect(inner?.aborted).toBe(true)
  })

  it('进门时已取消：不启动 fn', async () => {
    const controller = new AbortController()
    controller.abort()
    let called = false
    await expect(runWithDeadline(1000, async () => {
      called = true
      return 1
    }, { signal: controller.signal })).rejects.toBeInstanceOf(CancelledError)
    expect(called).toBe(false)
  })
})
