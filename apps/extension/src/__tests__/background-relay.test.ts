// SW relay-fetch 流转发测试（P0-1 CORS 修复，spec docs/EXT-CORS-STREAM-RELAY-SPEC.md §3.1-3.2）：
// content script 的 hls.js 拉流受宿主页 CORS/mixed-content 约束，统一转发 SW fetch（豁免）。
// 从真实 chrome.runtime.onMessage listener 入口打，mock 全局 fetch。锁四态：
// text / arraybuffer / 非 2xx / fetch 抛错（SW 直连失败如实上抛 raw）。
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

let listener: ((msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown) | undefined
const fetchMock = vi.fn()

function invokeRelay(msg: Record<string, unknown>): Promise<any> {
  const fn = listener
  if (!fn) throw new Error('listener 未注册')
  return new Promise((resolve) => {
    fn({ type: 'relay-fetch', ...msg }, {}, (r) => resolve(r))
  })
}

describe('background relay-fetch（SW 流转发）', () => {
  beforeAll(async () => {
    ;(globalThis as any).chrome = {
      runtime: {
        onMessage: { addListener: (fn: typeof listener) => { listener = fn } },
        onConnect: { addListener: () => {} },
      },
      contextMenus: { removeAll: (cb?: () => void) => cb?.(), create: () => {}, onClicked: { addListener: () => {} } },
      action: { openPopup: async () => {} },
      tabs: { sendMessage: async () => {} },
      storage: {
        local: { get: async () => ({}) },
      },
    }
    vi.stubGlobal('fetch', fetchMock)
    await import('../background/index')
    if (!listener) throw new Error('background 模块未注册 onMessage listener')
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    fetchMock.mockReset()
  })

  it('responseType text：回传字符串体', async () => {
    fetchMock.mockResolvedValue(new Response('#EXTM3U\n#EXT-X-ENDLIST\n', { status: 200 }))

    const reply = await invokeRelay({ url: 'https://cdn.example.com/index.m3u8', responseType: 'text' })

    expect(fetchMock).toHaveBeenCalledWith('https://cdn.example.com/index.m3u8', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(reply.ok).toBe(true)
    expect(reply.status).toBe(200)
    expect(reply.data).toBe('#EXTM3U\n#EXT-X-ENDLIST\n')
  })

  it('responseType arraybuffer：data 以 base64 字符串回传（MV3 消息通道 JSON 序列化，ArrayBuffer 会化成 {}）', async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 }))

    const reply = await invokeRelay({ url: 'https://cdn.example.com/seg0.ts', responseType: 'arraybuffer' })

    expect(reply.ok).toBe(true)
    expect(typeof reply.data).toBe('string')
    // 0x47 0x40 0x00 → base64 "R0AA"
    expect(reply.data).toBe('R0AA')
  })

  it('非 2xx：ok=false + status 原样上抛（保留 hls.js 重试语义）', async () => {
    fetchMock.mockResolvedValue(new Response('forbidden', { status: 403 }))

    const reply = await invokeRelay({ url: 'https://cdn.example.com/x.m3u8', responseType: 'text' })

    expect(reply.ok).toBe(false)
    expect(reply.status).toBe(403)
    expect(reply.error).toContain('403')
  })

  it('SW fetch 抛错（DNS/拒连/超时 abort）：ok=false + 原始文本进 error', async () => {
    fetchMock.mockRejectedValue(new Error('This operation was aborted'))

    const reply = await invokeRelay({ url: 'http://mirror.example.com/e.xml.gz', responseType: 'arraybuffer' })

    expect(reply.ok).toBe(false)
    expect(reply.status).toBe(0)
    expect(reply.error).toContain('aborted')
  })
})
