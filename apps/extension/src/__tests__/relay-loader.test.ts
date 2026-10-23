// RelayLoader 测试（P0-1 CORS 修复，spec docs/EXT-CORS-STREAM-RELAY-SPEC.md §3.3）：
// 拉流请求全部经 chrome.runtime.sendMessage 转发 SW fetch（mock 通道），断言消息映射、
// 广告剥离、错误降级与 abort 竞态。段请求不再回退 DefaultLoader——它同样是 content
// script 的 fetch，照样被宿主页 CORS 拦（spec 硬约定：不留双路径）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stripM3u8Ads } from '@zplayer/m3u8-strip'

import { createAdStripLoader, setAdStripEnabled } from '../content/ad-strip-loader'

const sendMessageMock = vi.fn()

/** ffzy 广告块样例：前 3 段时长签名 4.87/3.33/6.37 命中（blockLen=5 整块剥） */
const AD_M3U8 = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXTINF:10,',
  'seg0.ts',
  '#EXTINF:4.87,',
  'ad1.ts',
  '#EXTINF:3.33,',
  'ad2.ts',
  '#EXTINF:6.37,',
  'ad3.ts',
  '#EXTINF:2.10,',
  'ad4.ts',
  '#EXTINF:2.97,',
  'ad5.ts',
  '#EXTINF:10,',
  'seg1.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n')
const AD_URL = 'https://vip.ffzy-play.com/20260101/abc/2000k/hls/mixed.m3u8'

interface Ctx {
  url: string
  responseType: string
}

function driveLoad(ctx: Ctx) {
  const callbacks = {
    onSuccess: vi.fn(),
    onError: vi.fn(),
    onTimeout: vi.fn(),
  }
  const Loader = createAdStripLoader() as any
  const loader = new Loader({})
  loader.load(ctx, {}, callbacks)
  return { loader, callbacks }
}

describe('RelayLoader（relay-fetch 流转发 + 广告剥离）', () => {
  beforeEach(() => {
    setAdStripEnabled(true)
    vi.stubGlobal('chrome', { runtime: { sendMessage: sendMessageMock } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    setAdStripEnabled(true)
  })

  it('playlist 请求：经 relay-fetch text 拉取，广告块剥离后喂 onSuccess', async () => {
    sendMessageMock.mockResolvedValue({ ok: true, status: 200, data: AD_M3U8 })
    const { callbacks } = driveLoad({ url: AD_URL, responseType: '' }) // hls.js 1.x playlist 是空串

    await vi.waitFor(() => expect(callbacks.onSuccess).toHaveBeenCalled())
    expect(sendMessageMock).toHaveBeenCalledWith({ type: 'relay-fetch', url: AD_URL, responseType: 'text' })

    const [response, stats, context] = callbacks.onSuccess.mock.calls[0]
    expect(response.url).toBe(AD_URL)
    // 7 段 EXTINF（2 正常 + 5 广告）→ 2 段（ffzy 广告块整块剥）+ ENDLIST 保留
    expect((response.data.match(/^#EXTINF:/gm) || []).length).toBe(2)
    expect(response.data).toContain('#EXT-X-ENDLIST')
    // hls.js 1.x 契约：stats 必须完整结构（传 {} 会抛 Cannot set properties of undefined）
    expect(stats.loading).toBeDefined()
    expect(context.url).toBe(AD_URL)
  })

  it('段请求（arraybuffer）：base64 过通道、解码回 ArrayBuffer 透传，不进 strip 路径', async () => {
    const segBytes = new Uint8Array([0x47, 0x40, 0x00, 0x10])
    sendMessageMock.mockResolvedValue({ ok: true, status: 200, data: btoa(String.fromCharCode(...segBytes)) })
    const { callbacks } = driveLoad({ url: `${AD_URL}.replace/seg0.ts`, responseType: 'arraybuffer' })

    await vi.waitFor(() => expect(callbacks.onSuccess).toHaveBeenCalled())
    expect(sendMessageMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'relay-fetch', responseType: 'arraybuffer' }))
    const [response] = callbacks.onSuccess.mock.calls[0]
    expect(response.data).toBeInstanceOf(ArrayBuffer)
    expect(new Uint8Array(response.data)).toEqual(segBytes)
  })

  it('SW 拒绝（ok:false）：转 onError，code 带 HTTP status（保留 hls.js 重试语义）', async () => {
    sendMessageMock.mockResolvedValue({ ok: false, status: 403, error: 'HTTP 403' })
    const { callbacks } = driveLoad({ url: AD_URL, responseType: '' })

    await vi.waitFor(() => expect(callbacks.onError).toHaveBeenCalled())
    const [err, context] = callbacks.onError.mock.calls[0]
    expect(err.code).toBe(403)
    expect(err.text).toContain('403')
    expect(context.url).toBe(AD_URL)
  })

  it('通道断（sendMessage reject，SW 被杀）：转 onError 不抛', async () => {
    sendMessageMock.mockRejectedValue(new Error('Attempting to use a disconnected port'))
    const { callbacks } = driveLoad({ url: AD_URL, responseType: '' })

    await vi.waitFor(() => expect(callbacks.onError).toHaveBeenCalled())
    const [err] = callbacks.onError.mock.calls[0]
    expect(err.text).toContain('disconnected')
  })

  it('abort() 后迟到的成功不再喂 hls.js（换集/seek 竞态）', async () => {
    let resolveRelay: (v: any) => void = () => {}
    sendMessageMock.mockReturnValue(new Promise(r => (resolveRelay = r)))
    const { loader, callbacks } = driveLoad({ url: AD_URL, responseType: '' })

    loader.abort() // hls.js 在响应前 abort
    resolveRelay({ ok: true, status: 200, data: AD_M3U8 })
    await new Promise(r => setTimeout(r, 20))

    expect(callbacks.onSuccess).not.toHaveBeenCalled()
    expect(callbacks.onError).not.toHaveBeenCalled()
  })

  it('广告过滤关闭：不剥段，URI 照常重写（EXTINF 数不变）', async () => {
    setAdStripEnabled(false)
    sendMessageMock.mockResolvedValue({ ok: true, status: 200, data: AD_M3U8 })
    const { callbacks } = driveLoad({ url: AD_URL, responseType: '' })

    await vi.waitFor(() => expect(callbacks.onSuccess).toHaveBeenCalled())
    const [response] = callbacks.onSuccess.mock.calls[0]
    expect((response.data.match(/^#EXTINF:/gm) || []).length).toBe(7)
  })

  it('hls.js 包装层契约：实例暴露 stats/context（FragmentLoader get stats() 透传，abandon 检查读 loading.start）', async () => {
    sendMessageMock.mockResolvedValue({ ok: true, status: 200, data: AD_M3U8 })
    const Loader = createAdStripLoader() as any
    const loader = new Loader({})
    const ctx = { url: AD_URL, responseType: '' }

    loader.load(ctx, {}, { onSuccess: vi.fn(), onError: vi.fn() })

    // load 即暴露（加载进行中 abandon 检查就要读 loading.start，不是等响应回来）
    expect(loader.context).toBe(ctx)
    expect(typeof loader.stats?.loading?.start).toBe('number')
    await vi.waitFor(() => expect(loader.stats.loading.end).toBeGreaterThan(0))
    expect(loader.stats.loaded).toBeGreaterThan(0) // 成功后字节量真实（abandon 检查用 loaded===total 退出）
  })

  it('stripM3u8Ads 真实输出对照（算法一致性锚点，非 mock）', () => {
    const expected = stripM3u8Ads(AD_M3U8, {
      baseUrl: AD_URL,
      hostname: 'vip.ffzy-play.com',
      rewriteUri: (l: string) => l,
    })
    expect((expected.match(/^#EXTINF:/gm) || []).length).toBe(2)
  })
})
