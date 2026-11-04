import { describe, it, expect, vi, beforeEach } from 'vitest'
import { FetchHttpClient } from './http'

// http.ts 现在按域名分流：受限域名（见 IPC_HOST_PATTERNS）走 IPC 委托主进程 Node fetch，
// 其他域名走渲染层 web fetch。vitest node 环境无 window/fetch，stub 出来并 mock 两条路径，
// 断言各自被调用 + body 序列化（两条路径共用序列化逻辑）。
beforeEach(() => {
  ;(globalThis as any).window = globalThis
  ;(globalThis as any).electronAPI = {
    invoke: vi.fn(async () => ({ statusCode: 200, data: {} })),
  }
  ;(globalThis as any).fetch = vi.fn(async () => ({
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({}),
    text: async () => '',
  }))
})

describe('FetchHttpClient body 编码', () => {
  it('受限域名（夸克）走 IPC + URLSearchParams', async () => {
    const client = new FetchHttpClient()
    await client.post('https://vt.quark.cn/search', { submit: '', type: 'articlename', s: '斗破苍穹' }, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    const invokeCalls = (globalThis as any).electronAPI.invoke.mock.calls
    const fetchCalls = (globalThis as any).fetch.mock.calls
    expect(invokeCalls.length).toBe(1)
    expect(fetchCalls.length).toBe(0)
    expect(invokeCalls[0][0]).toBe('zplayer:fetch')
    expect(invokeCalls[0][1].body).toBe('submit=&type=articlename&s=%E6%96%97%E7%A0%B4%E8%8B%8D%E7%A9%B9')
  })

  it('腾讯天气（wis.qq.com）走 IPC 绕 Origin 校验', async () => {
    const client = new FetchHttpClient()
    await client.get('https://wis.qq.com/weather/common?source=xw&province=北京&city=北京')
    const invokeCalls = (globalThis as any).electronAPI.invoke.mock.calls
    const fetchCalls = (globalThis as any).fetch.mock.calls
    expect(invokeCalls.length).toBe(1)
    expect(fetchCalls.length).toBe(0)
    expect(invokeCalls[0][0]).toBe('zplayer:fetch')
  })

  it('非受限域名走渲染层 web fetch + JSON', async () => {
    const client = new FetchHttpClient()
    await client.post('https://api.example.com/x', { a: 1 })
    const invokeCalls = (globalThis as any).electronAPI.invoke.mock.calls
    const fetchCalls = (globalThis as any).fetch.mock.calls
    expect(invokeCalls.length).toBe(0)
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
})
