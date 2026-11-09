// 画质探测器单测（批次 C）：master 解析 / 内容嗅探 / 超时与防盗链 / 直链短路 / 前缀截断 / 播放实测回写。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useVideoQualityStore } from '@zplayer/shared/video'
import {
  QUALITY_PROBE_TIMEOUT_MS,
  bindPlaybackQuality,
  probeMasterQuality,
  probeQualityEntry,
  setQualityProbeTransport,
} from '../quality-probe'

/** 造 Response：text 版 + 流式版（可指定 chunk 切分以测 readPrefix 截断）。 */
function makeResponse(opts: {
  status?: number
  text?: string
  chunks?: Uint8Array[]
  onCancel?: () => void
}): Response {
  const status = opts.status ?? 200
  if (opts.chunks) {
    let i = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i >= opts.chunks!.length) {
          controller.close()
          return
        }
        controller.enqueue(opts.chunks![i++]!)
      },
      cancel() {
        opts.onCancel?.()
      },
    })
    return new Response(stream, { status })
  }
  return new Response(opts.text ?? '', { status })
}

const MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
  '360.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
  '1080.m3u8',
  '',
].join('\n')

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('probeMasterQuality', () => {
  it('master 多档取最高短边；请求带 Range 头', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).Range).toMatch(/^bytes=0-/)
      return makeResponse({ text: MASTER })
    })
    vi.stubGlobal('fetch', fetchMock)
    const out = await probeMasterQuality('https://cdn.example.com/v/index.m3u8')
    expect(out).toEqual({ kind: 'height', height: 1080 })
  })

  it('BOM 前缀的 master 仍解析', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ text: `﻿${MASTER}` })))
    expect(await probeMasterQuality('https://x.example.com/index.m3u8')).toEqual({ kind: 'height', height: 1080 })
  })

  it('播放页 HTML / 错误页（非 #EXTM3U）→ error 非播放列表内容', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ text: '<html><body>share page</body></html>' })))
    expect(await probeMasterQuality('https://x.example.com/share/abc123'))
      .toEqual({ kind: 'error', error: '非播放列表内容' })
  })

  it('防盗链 403 → HTTP 403（徽标层归因「防盗链」）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status: 403, text: '' })))
    expect(await probeMasterQuality('https://x.example.com/index.m3u8'))
      .toEqual({ kind: 'error', error: 'HTTP 403' })
  })

  it('单码率媒体列表（#EXTM3U 但无 STREAM-INF）→ unknown', async () => {
    const media = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:5,\n1.ts\n'
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ text: media })))
    expect(await probeMasterQuality('https://x.example.com/index.m3u8')).toEqual({ kind: 'unknown' })
  })

  it('超时：8s 死线 abort → 请求超时', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })))
    const p = probeMasterQuality('https://slow.example.com/index.m3u8')
    await vi.advanceTimersByTimeAsync(QUALITY_PROBE_TIMEOUT_MS + 50)
    const out = await p
    expect(out).toMatchObject({ kind: 'error' })
    expect((out as { error: string }).error).toContain('超时')
  })

  it('外层 signal abort → 已中止', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })))
    const p = probeMasterQuality('https://x.example.com/index.m3u8', controller.signal)
    controller.abort()
    expect(await p).toEqual({ kind: 'error', error: '已中止' })
  })

  it('readPrefix：服务器忽略 Range 回整包时读够 64KB 即断流（cancel 被调）', async () => {
    const chunk = new TextEncoder().encode('x'.repeat(48 * 1024)) // 3 块 = 144KB > 64KB
    let cancelled = false
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({
      chunks: [chunk, chunk, chunk],
      onCancel: () => { cancelled = true },
    })))
    // 整包是 x…，非 m3u8 → error；重点断言的是断流行为
    const out = await probeMasterQuality('https://x.example.com/big.m3u8')
    expect(out).toEqual({ kind: 'error', error: '非播放列表内容' })
    expect(cancelled).toBe(true)
  })

  it('readPrefix：单个超大 chunk（2MB）先截再解码，单次解码量 ≤ 64KB', async () => {
    const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode')
    const big = new TextEncoder().encode('x'.repeat(2 * 1024 * 1024))
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ chunks: [big] })))
    const out = await probeMasterQuality('https://x.example.com/big.m3u8')
    expect(out).toEqual({ kind: 'error', error: '非播放列表内容' })
    // 断流（cancel）不适用于单 chunk 已 close 的流；这里锁的是解码成本
    const sizes = decodeSpy.mock.calls.map(([src]) => (src as Uint8Array).byteLength)
    expect(sizes.length).toBeGreaterThan(0)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(64 * 1024)
  })
})

describe('probeQualityEntry（候选探测入口）', () => {
  it('直链（mp4/ts 等）短路判「未知」，不发请求', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    for (const url of ['https://x.example.com/a.mp4', 'https://x.example.com/a.mp4?sign=1', undefined]) {
      const entry = await probeQualityEntry(url)
      expect(entry.height).toBeUndefined()
      expect(entry.error).toBeUndefined()
      expect(entry.from).toBe('probe')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('master 解析出档位 → entry 带 height', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ text: MASTER })))
    const entry = await probeQualityEntry('https://x.example.com/index.m3u8')
    expect(entry).toMatchObject({ from: 'probe', height: 1080 })
  })
})

describe('bindPlaybackQuality（播放实测回写）', () => {
  function makeVideo(height: number) {
    const listeners = new Map<string, () => void>()
    return {
      videoHeight: height,
      addEventListener: (_t: string, fn: () => void) => listeners.set('resize', fn),
      removeEventListener: () => listeners.delete('resize'),
      fireResize: () => listeners.get('resize')?.(),
    } as any
  }

  it('loadedmetadata 即上报 from:play；resize（ABR 升档）追报取 max', () => {
    const store = useVideoQualityStore()
    const video = makeVideo(720)
    const detach = bindPlaybackQuality(video, () => ({ siteId: 's1', vodId: 'v1' }))
    expect(store.get('s1', 'v1')).toMatchObject({ from: 'play', height: 720 })

    video.videoHeight = 1080
    video.fireResize()
    expect(store.get('s1', 'v1')).toMatchObject({ from: 'play', height: 1080 })

    // 降档不回退（merge 取 max）
    video.videoHeight = 480
    video.fireResize()
    expect(store.get('s1', 'v1')).toMatchObject({ from: 'play', height: 1080 })

    detach()
    video.videoHeight = 2160
    video.fireResize()
    expect(store.get('s1', 'v1')?.height).toBe(1080)
  })

  it('videoHeight 为 0（未就绪）/上下文缺失时不上报', () => {
    const store = useVideoQualityStore()
    const video = makeVideo(0)
    const detach = bindPlaybackQuality(video, () => ({ siteId: '', vodId: 'v1' }))
    expect(store.get('', 'v1')).toBeUndefined()
    detach()
  })
})

// P4 探测传输缝：setQualityProbeTransport 注入臂优先，null 复位回渲染层缺省臂
describe('P4 probe transport injection', () => {
  afterEach(() => setQualityProbeTransport(null))

  it('注入臂接管探测（Tauri Rust 桥形态）', async () => {
    const seen: Array<Record<string, unknown>> = []
    setQualityProbeTransport(async (req) => {
      seen.push(req as unknown as Record<string, unknown>)
      return {
        status: 200,
        bodyText: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080\nv1.m3u8',
        contentType: 'application/vnd.apple.mpegurl',
        finalUrl: req.url,
        bytesRead: 64,
        elapsedMs: 5,
      }
    })
    const out = await probeMasterQuality('https://cdn.example.com/master.m3u8')
    expect(out).toEqual({ kind: 'height', height: 1080 })
    expect(seen[0]).toMatchObject({ url: 'https://cdn.example.com/master.m3u8', maxBytes: 64 * 1024 })
  })

  it('注入臂非 2xx 如实报错；null 复位回渲染层臂', async () => {
    setQualityProbeTransport(async () => ({
      status: 403,
      bodyText: '',
      contentType: undefined,
      finalUrl: 'x',
      bytesRead: 0,
      elapsedMs: 1,
    }))
    expect(await probeMasterQuality('https://x/m3u8')).toEqual({ kind: 'error', error: 'HTTP 403' })
    setQualityProbeTransport(null)
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ text: MASTER })))
    expect(await probeMasterQuality('https://x/m3u8')).toEqual({ kind: 'height', height: 1080 })
    vi.unstubAllGlobals()
  })
})
