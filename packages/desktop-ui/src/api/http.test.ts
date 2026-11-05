import { describe, it, expect, vi, beforeEach } from 'vitest'
import { FetchHttpClient } from './http'
import { setDesktopPlatform } from '@/platform/current'
import type { DesktopPlatform } from '@/platform/types'

// http.ts 按域名分流：受限域名（host-policy needsIpc）走平台网络桥（Task 6 起经
// getDesktopPlatform().network，Electron 适配器再映射 zplayer:fetch 通道——通道映射
// 断言在 apps/desktop/src/platform/electron.test.ts），其他域名走渲染层 web fetch。
// vitest node 环境无 window/fetch，stub 平台与 fetch 并断言各自被调用 + body 序列化。
const networkRequest = vi.fn(async (_options?: Record<string, unknown>) => ({ statusCode: 200, data: {} }))

beforeEach(() => {
  networkRequest.mockClear()
  setDesktopPlatform({
    network: { request: networkRequest },
  } as unknown as DesktopPlatform)
  ;(globalThis as any).fetch = vi.fn(async () => ({
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({}),
    text: async () => '',
  }))
})

describe('FetchHttpClient body 编码', () => {
  it('受限域名（夸克）走平台网络桥 + URLSearchParams', async () => {
    const client = new FetchHttpClient()
    await client.post('https://vt.quark.cn/search', { submit: '', type: 'articlename', s: '斗破苍穹' }, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    const calls = networkRequest.mock.calls
    expect(calls.length).toBe(1)
    expect(calls[0]![0]!.url).toBe('https://vt.quark.cn/search')
    expect(calls[0]![0]!.data).toBe('submit=&type=articlename&s=%E6%96%97%E7%A0%B4%E8%8B%8D%E7%A9%B9')
  })

  it('腾讯天气（wis.qq.com）走平台网络桥绕 Origin 校验', async () => {
    const client = new FetchHttpClient()
    await client.get('https://wis.qq.com/weather/common?source=xw&province=北京&city=北京')
    expect(networkRequest.mock.calls.length).toBe(1)
  })

  it('非受限域名走渲染层 web fetch + JSON', async () => {
    const client = new FetchHttpClient()
    await client.post('https://api.example.com/x', { a: 1 })
    const fetchCalls = (globalThis as any).fetch.mock.calls
    expect(networkRequest.mock.calls.length).toBe(0)
    expect(fetchCalls.length).toBe(1)
    const [, init] = fetchCalls[0]
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"a":1}')
  })

  it('HEAD 请求不会被降级成 GET', async () => {
    const client = new FetchHttpClient()
    await client.request({ url: 'https://api.example.com/live.m3u8', method: 'HEAD' })

    const fetchCalls = (globalThis as any).fetch.mock.calls
    expect(fetchCalls.length).toBe(1)
    expect(fetchCalls[0][1].method).toBe('HEAD')
    expect(fetchCalls[0][1].body).toBeUndefined()
  })

  it('forceNetworkBridge（Tauri 等无 ACAO 壳）→ 非 policy 域也全量走网络桥（P2 审核 R3-P0 回归锁）', async () => {
    setDesktopPlatform({
      capabilities: { forceNetworkBridge: true },
      network: { request: networkRequest },
    } as unknown as DesktopPlatform)
    const client = new FetchHttpClient()
    await client.get('https://no-acao.example.com/api') // 不在 host-policy 表内的域
    expect(networkRequest.mock.calls.length).toBe(1)
    expect((globalThis as any).fetch.mock.calls.length).toBe(0)
  })
})
