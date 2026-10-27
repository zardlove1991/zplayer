// 频道级分片探活单测（批次 F）：纯函数判定层 + createChannelProber 编排（fake transport）。
// fake transport 按 URL 路由预置响应，不真发网络；超时路径直接抛 ChannelProbeTimeoutError。
import { describe, it, expect, vi } from 'vitest'
import {
  ChannelProbeTimeoutError,
  createChannelProber,
  estimateKbps,
  extractCodecBadge,
  extractCodecBadge as codecBadge,
  HostGate,
  isChannelProbeFresh,
  isErrorContentType,
  isM3u8Body,
  isM3u8Url,
  isPlaceholderUrl,
  parseFirstVariantUrl,
  parseLastSegmentUrl,
  serializeM3u,
  stripBom,
} from '../channel-probe'
import type { ChannelProbeResponse, ChannelProbeTransport } from '../channel-probe'

// ─── 纯函数判定层 ───

describe('m3u8 判定', () => {
  it('isM3u8Body：剥 BOM + 前导空白后校验 #EXTM3U', () => {
    expect(isM3u8Body('#EXTM3U\n#EXT-X...')).toBe(true)
    expect(isM3u8Body('﻿#EXTM3U\n')).toBe(true)
    expect(isM3u8Body('  \n﻿#EXTM3U')).toBe(true)
    expect(isM3u8Body('<html>502</html>')).toBe(false)
    expect(isM3u8Body('')).toBe(false)
  })

  it('stripBom 剥 UTF-8/UTF-16 BOM', () => {
    expect(stripBom('﻿abc')).toBe('abc')
    expect(stripBom('￾abc')).toBe('abc')
    expect(stripBom('abc')).toBe('abc')
  })

  it('isM3u8Url：路径/ query 两种形态', () => {
    expect(isM3u8Url('https://a.com/live/index.m3u8')).toBe(true)
    expect(isM3u8Url('https://a.com/live/index.m3u8?token=x')).toBe(true)
    expect(isM3u8Url('https://a.com/live/chunk.ts')).toBe(false)
    // query 转发的 m3u8（?src=…s.m3u8）也当清单试——误判由 body 校验兜底
    expect(isM3u8Url('https://a.com/play?src=http%3A%2F%2Fb%2Fs.m3u8')).toBe(true)
  })

  it('isErrorContentType：只拒 HTML/JSON（x-mpegurl/text 都合法）', () => {
    expect(isErrorContentType('text/html; charset=utf-8')).toBe(true)
    expect(isErrorContentType('application/json')).toBe(true)
    expect(isErrorContentType('application/vnd.apple.mpegurl')).toBe(false)
    expect(isErrorContentType('audio/x-mpegurl')).toBe(false)
    expect(isErrorContentType(undefined)).toBe(false)
  })
})

describe('错误占位资源', () => {
  it('仅发生重定向时判死；同路径/无重定向不误伤', () => {
    expect(isPlaceholderUrl('https://cdn.com/error_404.mp4', 'https://cdn.com/live.m3u8')).toBe(true)
    expect(isPlaceholderUrl('https://cdn.com/error-token.m3u8', 'https://cdn.com/live.m3u8')).toBe(true)
    // 未重定向（finalUrl 缺省或相等）→ 不判
    expect(isPlaceholderUrl(undefined, 'https://cdn.com/live.m3u8')).toBe(false)
    expect(isPlaceholderUrl('https://cdn.com/live.m3u8', 'https://cdn.com/live.m3u8')).toBe(false)
    // 重定向但路径正常
    expect(isPlaceholderUrl('https://edge.com/live.m3u8', 'https://cdn.com/live.m3u8')).toBe(false)
  })
})

describe('清单解析', () => {
  const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080,CODECS="hvc1.1.6.L120.90,mp4a.40.2"
/hls/1080/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1000000
https://other.cdn/720/index.m3u8
`
  it('parseFirstVariantUrl：第一个 variant，相对/绝对各自解析', () => {
    expect(parseFirstVariantUrl(master, 'https://a.com/live/master.m3u8'))
      .toBe('https://a.com/hls/1080/index.m3u8')
    const absoluteOnly = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://x/y.m3u8\n'
    expect(parseFirstVariantUrl(absoluteOnly, 'https://a.com/m.m3u8')).toBe('https://x/y.m3u8')
  })

  it('parseFirstVariantUrl：STREAM-INF 后全是注释 → null', () => {
    expect(parseFirstVariantUrl('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n#FOO\n', 'https://a.com/m.m3u8')).toBeNull()
  })

  it('parseLastSegmentUrl：最后一行 URI（滑动窗口末位）+ 相对解析', () => {
    const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\nseg101.ts\n#EXTINF:6,\nseg102.ts\n#EXT-X-ENDLIST\n'
    expect(parseLastSegmentUrl(media, 'https://a.com/media/index.m3u8')).toBe('https://a.com/media/seg102.ts')
    expect(parseLastSegmentUrl('#EXTM3U\n', 'https://a.com/m.m3u8')).toBeNull()
  })

  it('extractCodecBadge：hvc1/hev1 → H.265；avc1 不标', () => {
    expect(codecBadge(master)).toBe('H.265')
    expect(extractCodecBadge('#EXTM3U\n#EXT-X-STREAM-INF:CODECS="hev1.1.6.L93.B0"\nx.m3u8\n')).toBe('H.265')
    expect(extractCodecBadge('#EXTM3U\n#EXT-X-STREAM-INF:CODECS="avc1.64001f,mp4a.40.2"\nx.m3u8\n')).toBeUndefined()
    expect(extractCodecBadge('#EXTM3U\n')).toBeUndefined()
  })

  it('estimateKbps：bytes*8/秒/1000', () => {
    expect(estimateKbps(125_000, 1000)).toBe(1000)
    expect(estimateKbps(128 * 1024, 2500)).toBe(Math.round((128 * 1024 * 8) / 2.5 / 1000))
    expect(estimateKbps(0, 1000)).toBe(0)
    expect(estimateKbps(100, 0)).toBe(0)
  })
})

describe('HostGate 同 host 并发闸门', () => {
  it('同 host 最多 3 个在飞，排队等待；不同 host 互不影响', async () => {
    const gate = new HostGate(3)
    // 计数按 host 分开（不同 host 的并发是闸门允许的）
    const inflight: Record<string, number> = {}
    const maxInflight: Record<string, number> = {}
    const job = async (host: string) => {
      await gate.acquire(host)
      inflight[host] = (inflight[host] ?? 0) + 1
      maxInflight[host] = Math.max(maxInflight[host] ?? 0, inflight[host]!)
      await new Promise(r => setTimeout(r, 20))
      inflight[host]!--
      gate.release(host)
    }
    await Promise.all([
      ...Array.from({ length: 5 }, () => job('a.com')),
      ...Array.from({ length: 2 }, () => job('b.com')),
    ])
    expect(maxInflight['a.com']).toBe(3)
    expect(maxInflight['b.com']).toBe(2)
  })
})

describe('isChannelProbeFresh：成功 30min / 失败 2min', () => {
  const now = 1_700_000_000_000
  it('ok/slow/unknown 走 30 分钟；dead 走 2 分钟', () => {
    expect(isChannelProbeFresh({ status: 'ok', checkedAt: now - 29 * 60_000 }, now)).toBe(true)
    expect(isChannelProbeFresh({ status: 'ok', checkedAt: now - 31 * 60_000 }, now)).toBe(false)
    expect(isChannelProbeFresh({ status: 'dead', checkedAt: now - 90_000 }, now)).toBe(true)
    expect(isChannelProbeFresh({ status: 'dead', checkedAt: now - 3 * 60_000 }, now)).toBe(false)
    expect(isChannelProbeFresh(undefined, now)).toBe(false)
  })
})

// ─── createChannelProber 编排（fake transport 按 URL 路由） ───

interface RouteStub {
  url: string
  status?: number
  body?: string
  contentType?: string
  finalUrl?: string
  bytesRead?: number
  /** 命中即抛超时（预置超时路径） */
  timeout?: boolean
}

function fakeTransport(routes: RouteStub[]): { transport: ChannelProbeTransport, hits: string[] } {
  const hits: string[] = []
  const transport: ChannelProbeTransport = {
    async fetch(url, opts) {
      hits.push(opts.range ? `${url}|${opts.range}` : url)
      const stub = routes.find(r => r.url === url)
      if (!stub) throw new Error(`no stub for ${url}`)
      if (stub.timeout) throw new ChannelProbeTimeoutError()
      const resp: ChannelProbeResponse = {
        status: stub.status ?? 200,
        body: stub.body ?? '',
        contentType: stub.contentType,
        finalUrl: stub.finalUrl,
        bytesRead: stub.bytesRead ?? (stub.body?.length ?? 0),
        elapsedMs: 100,
      }
      return resp
    },
  }
  return { transport, hits }
}

const ENTRY = 'https://cdn.com/live/master.m3u8'
const VARIANT = 'https://cdn.com/live/1080/index.m3u8'
const SEG = 'https://cdn.com/live/1080/seg102.ts'

const MEDIA_VARIANT = `#EXTM3U
#EXT-X-TARGETDURATION:6
seg101.ts
seg102.ts
`
const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="hvc1.1.6.L120.90"
1080/index.m3u8
`

describe('createChannelProber 三级判定', () => {
  it('master → variant → 最后分片全通 + 吞吐充足 → ok + H.265 + bitrate', async () => {
    const { transport, hits } = fakeTransport([
      { url: ENTRY, body: MASTER },
      { url: VARIANT, body: MEDIA_VARIANT },
      // 分片 1 字节探活 + 128KB 吞吐采样（2.5s 读满 128KB ≈ 419kbps 不可行，预置大 bytesRead 模拟快线路）
      { url: SEG, bytesRead: 128 * 1024, body: '\u0000\u0000' },
    ])
    const r = await createChannelProber(transport).probe(ENTRY)
    expect(r.status).toBe('ok')
    expect(r.codec).toBe('H.265')
    expect(r.bitrateKbps).toBeGreaterThan(1024)
    expect(r.latencyMs).toBeGreaterThanOrEqual(0)
    // 三级各一次 + 分片吞吐采样一次；manifest/variant 请求不带 Range，分片带
    expect(hits).toContain(ENTRY)
    expect(hits).toContain(VARIANT)
    expect(hits).toContain(`${SEG}|bytes=0-1`)
    expect(hits).toContain(`${SEG}|bytes=0-131071`)
    expect(hits.filter(h => h.includes('|')).length).toBe(2)
  })

  it('吞吐不足（<1Mbps）→ slow + bitrateKbps', async () => {
    const { transport } = fakeTransport([
      { url: ENTRY, body: MEDIA_VARIANT },
      // 100ms 只回 10KB → ~800kbps < 1024
      { url: 'https://cdn.com/live/seg102.ts', bytesRead: 10_000, body: '' },
    ])
    const r = await createChannelProber(transport).probe(ENTRY)
    expect(r.status).toBe('slow')
    expect(r.bitrateKbps).toBeLessThan(1024)
  })

  it('吞吐采样失败不判死（分片可达即可）', async () => {
    // 分片可达性（bytes=0-1）命中；吞吐采样（128KB）抛错 → ok + 无吞吐
    const selective: ChannelProbeTransport = {
      async fetch(_url, opts) {
        if (opts.range === 'bytes=0-1')
          return { status: 206, body: '', bytesRead: 1, elapsedMs: 50 }
        if (opts.range)
          throw new Error('throughput boom')
        return { status: 200, body: MEDIA_VARIANT, elapsedMs: 10 }
      },
    }
    const r = await createChannelProber(selective).probe(ENTRY)
    expect(r.status).toBe('ok')
    expect(r.bitrateKbps).toBeUndefined()
  })

  it('media 直连清单（非 master）也走分片级校验', async () => {
    // media 挂在入口 URL：seg 相对 ENTRY 解析 → /live/seg102.ts
    const { transport, hits } = fakeTransport([
      { url: ENTRY, body: MEDIA_VARIANT },
      { url: 'https://cdn.com/live/seg102.ts', body: '', bytesRead: 128 * 1024 },
    ])
    const r = await createChannelProber(transport).probe(ENTRY)
    expect(r.status).toBe('ok')
    expect(r.codec).toBeUndefined() // media 清单无 STREAM-INF/CODECS
    expect(hits).not.toContain(VARIANT)
  })

  it('manifest 回 HTML 错误页（200）→ dead 错误页', async () => {
    const { transport } = fakeTransport([
      { url: ENTRY, body: '<html>502</html>', contentType: 'text/html' },
    ])
    const r = await createChannelProber(transport).probe(ENTRY)
    expect(r.status).toBe('dead')
    expect(r.error).toContain('错误页')
  })

  it('入口内容不是 m3u8（无 content-type 线索）→ dead', async () => {
    const { transport } = fakeTransport([
      { url: ENTRY, body: 'random bytes not a playlist', contentType: 'application/octet-stream' },
    ])
    const r = await createChannelProber(transport).probe(ENTRY)
    expect(r.status).toBe('dead')
    expect(r.error).toContain('不是 m3u8')
  })

  it('token 失效 302 到 error_*.mp4（200 合法媒体）→ dead 鉴权失效', async () => {
    const { transport } = fakeTransport([
      { url: ENTRY, body: MASTER },
      { url: VARIANT, body: MEDIA_VARIANT },
      { url: SEG, status: 200, body: '', finalUrl: 'https://cdn.com/error_token.mp4', bytesRead: 1 },
    ])
    const r = await createChannelProber(transport).probe(ENTRY)
    expect(r.status).toBe('dead')
    expect(r.error).toContain('鉴权失效')
  })

  it('分片 404（滑动窗口滑出的旧分片等）→ dead HTTP 404', async () => {
    const { transport } = fakeTransport([
      { url: ENTRY, body: MEDIA_VARIANT },
      { url: 'https://cdn.com/live/seg102.ts', status: 404, body: '' },
    ])
    const r = await createChannelProber(transport).probe(ENTRY)
    expect(r.status).toBe('dead')
    expect(r.error).toBe('HTTP 404')
  })

  it('media 清单暂无分片 → slow（不判死，等流恢复）', async () => {
    const { transport } = fakeTransport([
      { url: ENTRY, body: '#EXTM3U\n#EXT-X-TARGETDURATION:6\n' },
    ])
    const r = await createChannelProber(transport).probe(ENTRY)
    expect(r.status).toBe('slow')
    expect(r.error).toContain('暂无分片')
  })

  it('预算超时 → dead + timedOut（源可能只是慢 ≠ 死）', async () => {
    const { transport } = fakeTransport([
      { url: ENTRY, timeout: true },
    ])
    const r = await createChannelProber(transport).probe(ENTRY)
    expect(r.status).toBe('dead')
    expect(r.timedOut).toBe(true)
    expect(r.error).toContain('超时')
  })

  it('非 m3u8 直链：Range 可达 + 吞吐充足 → ok', async () => {
    const direct = 'https://cdn.com/live/stream.ts'
    const selective: ChannelProbeTransport = {
      async fetch(url, opts) {
        return { status: 206, body: '', bytesRead: opts.range === 'bytes=0-1' ? 1 : 128 * 1024, elapsedMs: 200 }
      },
    }
    const r = await createChannelProber(selective).probe(direct)
    expect(r.status).toBe('ok')
    expect(r.bitrateKbps).toBeGreaterThan(1024)
  })

  it('用户 abort → unknown（不落库的信号）', async () => {
    const controller = new AbortController()
    controller.abort()
    const { transport } = fakeTransport([])
    const r = await createChannelProber(transport).probe(ENTRY, { signal: controller.signal })
    expect(r.status).toBe('unknown')
    expect(r.error).toBe('已取消')
  })

  it('manifest 请求不携带 Range（严格截断会把 m3u8 回成 2 字节）', async () => {
    let sawManifestRange = false
    const transport: ChannelProbeTransport = {
      async fetch(url, opts) {
        if (opts.range && url === ENTRY) sawManifestRange = true
        if (url === ENTRY) return { status: 200, body: MASTER, elapsedMs: 10 }
        if (url === VARIANT) return { status: 200, body: MEDIA_VARIANT, elapsedMs: 10 }
        return { status: 206, body: '', bytesRead: 128 * 1024, elapsedMs: 100 }
      },
    }
    await createChannelProber(transport).probe(ENTRY)
    expect(sawManifestRange).toBe(false)
  })
})

describe('serializeM3u', () => {
  it('tvg 属性重建 + `"` 转义 + 多线路每条一个条目', () => {
    const text = serializeM3u([
      {
        name: 'CCTV-1"综合',
        group: '央视',
        tvgId: 'CCTV1',
        logo: 'https://logo/cctv1.png',
        routes: [{ url: 'https://a/1.m3u8' }, { url: 'https://b/2.m3u8', logo: 'https://logo/2.png' }],
      },
      { name: '湖南卫视', group: '卫视', routes: [{ url: 'https://c/3.m3u8' }] },
    ])
    const lines = text.split('\n')
    expect(lines[0]).toBe('#EXTM3U')
    // 属性值里的 `"` 转义成 `'`；标题段非引号上下文，`"` 原样合法
    expect(lines[1]).toBe('#EXTINF:-1 tvg-id="CCTV1" tvg-logo="https://logo/cctv1.png" group-title="央视",CCTV-1"综合')
    expect(lines[2]).toBe('https://a/1.m3u8')
    expect(lines[3]).toBe('https://b/2.m3u8')
    expect(lines[4]).toBe('#EXTINF:-1 group-title="卫视",湖南卫视')
    expect(lines[5]).toBe('https://c/3.m3u8')
    expect(text.endsWith('\n')).toBe(true)
  })
})

describe('transport 注入点', () => {
  it('setChannelProbeTransport / getChannelProbeTransport', async () => {
    const { setChannelProbeTransport, getChannelProbeTransport } = await import('../channel-probe')
    const before = getChannelProbeTransport()
    const stub = { fetch: async () => ({ status: 200, body: '', elapsedMs: 1 }) }
    setChannelProbeTransport(stub)
    expect(getChannelProbeTransport()).toBe(stub)
    setChannelProbeTransport(before!) // 还原，避免污染其他用例
  })
})
