// apps/desktop/src/api/__tests__/doh-fallback.test.ts
// DoH 降级重试：web fetch 网络失败 + DoH 开启 → 经平台网络桥重试一次；
// DoH 关闭 / 非网络错误不降级。平台桥与 global fetch 均为本文件内桩（P1 Task 6 起走契约）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FetchHttpClient, resetDohRerouteForTest } from '../http'
import { setDesktopPlatform } from '@/platform/current'
import type { DesktopPlatform } from '@/platform/types'

type InvokePayload = { url: string, method: string, headers: Record<string, string>, body?: string }

function stubEnv(opts: { dohActive: boolean, webFetch: () => Promise<Response>, ipcResult?: { data: any, statusCode: number }, ipcError?: Error }) {
  const invoke = vi.fn(async (channel: string, _payload?: InvokePayload) => {
    if (channel === 'zplayer:doh:get') return { active: opts.dohActive }
    if (opts.ipcError) throw opts.ipcError
    return opts.ipcResult ?? { data: { from: 'ipc' }, statusCode: 200 }
  })
  setDesktopPlatform({
    network: {
      getDohConfig: () => invoke('zplayer:doh:get'),
      request: (options: InvokePayload) => invoke('zplayer:fetch', options),
    },
  } as unknown as DesktopPlatform)
  vi.stubGlobal('fetch', vi.fn(opts.webFetch))
  return { invoke }
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetDohRerouteForTest()
})

describe('DoH 降级重试（fetchRequest web 路径）', () => {
  it('web fetch 网络失败 + DoH 开启 → 经 zplayer:fetch 重试并返回主进程结果', async () => {
    const { invoke } = stubEnv({
      dohActive: true,
      webFetch: async () => { throw new TypeError('Failed to fetch') },
      ipcResult: { data: { ok: 1, via: 'ipc' }, statusCode: 200 },
    })
    const r = await new FetchHttpClient().request<any>({ url: 'https://poisoned.example/api', method: 'GET' })
    expect(r.statusCode).toBe(200)
    expect(r.data).toEqual({ ok: 1, via: 'ipc' })
    const fetchCalls = invoke.mock.calls.filter(c => c[0] === 'zplayer:fetch')
    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0]![1]!.url).toBe('https://poisoned.example/api')
  })

  it('DoH 关闭 → 网络失败直接上抛，不调主进程', async () => {
    const { invoke } = stubEnv({
      dohActive: false,
      webFetch: async () => { throw new TypeError('Failed to fetch') },
    })
    await expect(new FetchHttpClient().request({ url: 'https://a.example/x', method: 'GET' }))
      .rejects.toMatchObject({ kind: 'network' })
    // 只有 doh:get 开关查询，没有 zplayer:fetch 重试
    expect(invoke.mock.calls.filter(c => c[0] === 'zplayer:fetch')).toHaveLength(0)
  })

  it('DoH 开启但主进程也失败 → 上抛 IPC 分类错误（只重试一次）', async () => {
    stubEnv({
      dohActive: true,
      webFetch: async () => { throw new TypeError('Failed to fetch') },
      ipcError: new Error('fetch failed'),
    })
    await expect(new FetchHttpClient().request({ url: 'https://a.example/x', method: 'GET' }))
      .rejects.toMatchObject({ kind: 'network' })
  })

  it('zplayer:doh:get 查询失败 → 视为禁用，不降级', async () => {
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'zplayer:doh:get') throw new Error('handler gone')
      return { data: {}, statusCode: 200 }
    })
    ;(globalThis as any).window = { electronAPI: { invoke } }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(new FetchHttpClient().request({ url: 'https://a.example/x', method: 'GET' }))
      .rejects.toMatchObject({ kind: 'network' })
    expect(invoke.mock.calls.every(c => c[0] === 'zplayer:doh:get')).toBe(true)
  })

  it('electronAPI 不存在（preload 挂了）→ 开关面按禁用处理，网络失败仍抛分类错误而非 undefined.then', async () => {
    ;(globalThis as any).window = {}
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(new FetchHttpClient().request({ url: 'https://a.example/x', method: 'GET' }))
      .rejects.toMatchObject({ kind: 'network' })
  })
})
