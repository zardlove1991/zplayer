// 频道级分片探活（批次 F，对标 LibreTV api/live/probe/route.ts）。
//
// 与 useLiveHealth 的源级探活互补：源级只证明「列表拉得下来 + 抽测线路可达」，
// 频道级逐台回答「现在能不能放」——
// 1. 入口 →（master 穿透第一个 variant）→ media → **最后一个**分片（直播滑动窗口
//    取末位，取第一个分片会撞窗口滑出后的过期 404）；
// 2. 分片用 `Range: bytes=0-1` 只探 1 字节；**manifest 不带 Range**——严格 Range 截断
//    会把 m3u8 回成 2 字节造成误判；
// 3. `^#EXTM3U` 剥 BOM 后前缀校验；content-type 拒 HTML/JSON 错误页（不少源 200 返回错误页）；
// 4. 错误占位资源识别：token 失效 302 到 `error_*.mp4` 等 200 合法媒体，按最终 URL
//    路径特征判死——仅发生重定向时判定，防误伤同路径正常资源；
// 5. 吞吐采样：Range 128KB / 2.5s 估 kbps，识别「可达但 <1Mbps 永远缓冲不起来」的
//    绿点播不了主因 → status 'slow' + 「限速」标注；
// 6. CODECS hvc1/hev1 → H.265 徽章（提醒部分设备/解码器不支持）。
//
// 预算：manifest 10s / variant 5s / segment 4s（+吞吐 2.5s），超时标 timedOut。
// 并发：HostGate 按 host 限 3——同源 IPTV 网关按 host 限速，排队等待不占超时预算
//（定时器在拿到 host 名额后才启动）。
//
// 传输层经注入（ChannelProbeTransport）：探活需要响应头 content-type / 跟随重定向的
// 最终 URL / 读前缀即断流——shared core HttpClient 的 HttpResponse 只有 data+statusCode
// 表达不了，因此像 AppPlatformConfig 一样走端侧注入（desktop 渲染层原生 fetch，TV 不注入
// → Live 页不渲染探活入口）。

/** 探活结论：ok 可播 / slow 可达但吞吐不足（「限速」）/ dead 判死 / unknown 未探或已取消 */
export type ChannelProbeStatus = 'ok' | 'slow' | 'dead' | 'unknown'

export interface ChannelProbeResult {
  status: ChannelProbeStatus
  /** 全链路耗时（含 manifest 穿透），ms */
  latencyMs?: number
  /** 吞吐采样估值（分片 Range 128KB / 2.5s） */
  bitrateKbps?: number
  /** master 清单 CODECS 提取；hvc1/hev1 → 'H.265'（提醒解码兼容） */
  codec?: 'H.265'
  /** dead 的短原因文案（UI title 展示） */
  error?: string
  /** 超预算被掐（源可能只是慢 ≠ 死，UI 展示要区分） */
  timedOut?: boolean
  checkedAt: number
}

/** transport 单次请求的响应形状（各端实现负责填 headers/最终 URL/前缀字节） */
export interface ChannelProbeResponse {
  status: number
  /** 响应体前缀（manifest 全文 / 分片按 range 读到的字节按 UTF-8 丢失解码，只做占位判断用） */
  body: string
  contentType?: string
  /** 跟随重定向后的最终 URL（未重定向可缺省） */
  finalUrl?: string
  /** 本次实际读到的字节数（吞吐采样） */
  bytesRead?: number
  elapsedMs: number
}

export interface ChannelProbeTransport {
  /** 每次一个 GET；预算超时抛 ChannelProbeTimeoutError，用户中断抛 AbortError。 */
  fetch(url: string, opts: {
    /** 分片探活/吞吐采样用；manifest 请求不带（严格 Range 会把 m3u8 截成 2 字节） */
    range?: string
    timeoutMs: number
    signal?: AbortSignal
  }): Promise<ChannelProbeResponse>
}

/** transport 预算超时的标记错误（区别于用户中断的 AbortError）。 */
export class ChannelProbeTimeoutError extends Error {
  constructor(message = 'probe timeout') {
    super(message)
    this.name = 'ChannelProbeTimeoutError'
  }
}

export const PROBE_BUDGET_MANIFEST_MS = 10_000
export const PROBE_BUDGET_VARIANT_MS = 5_000
export const PROBE_BUDGET_SEGMENT_MS = 4_000
/** 吞吐采样：Range 128KB / 2.5s。 */
export const PROBE_THROUGHPUT_BYTES = 128 * 1024
export const PROBE_THROUGHPUT_MS = 2_500
/** 低于该吞吐判 slow（「可达但永远缓冲不起来」）。 */
export const PROBE_SLOW_KBPS = 1024
/** 结果 TTL：成功 30 分钟 / 失败 2 分钟（失败多半是瞬时原因，很快允许重探）。 */
export const CHANNEL_PROBE_TTL_OK_MS = 30 * 60 * 1000
export const CHANNEL_PROBE_TTL_FAIL_MS = 2 * 60 * 1000

export function isChannelProbeFresh(result: ChannelProbeResult | undefined, now = Date.now()): boolean {
  if (!result) return false
  const ttl = result.status === 'dead' ? CHANNEL_PROBE_TTL_FAIL_MS : CHANNEL_PROBE_TTL_OK_MS
  return now - result.checkedAt < ttl
}

// ─── 纯函数判定层 ───

/** 剥 UTF-8 BOM（部分源在 #EXTM3U 前塞 ﻿/￾，startsWith 直接判会误杀）。 */
export function stripBom(s: string): string {
  return s.replace(/^(﻿|￾)/, '')
}

export function isM3u8Body(body: string): boolean {
  return stripBom(body).trimStart().startsWith('#EXTM3U')
}

/** HTML/JSON 错误页判定（m3u8 的 content-type 五花八门：x-mpegurl/vnd.apple/text 都合法，只拒已知错误页形态）。 */
export function isErrorContentType(contentType?: string): boolean {
  if (!contentType) return false
  const ct = contentType.toLowerCase()
  return ct.includes('text/html') || ct.includes('application/json')
}

/** 是否 m3u8 地址（路径判；query 带 .m3u8 的转发 URL 也当清单试——body 校验兜底）。 */
export function isM3u8Url(url: string): boolean {
  try {
    const u = new URL(url)
    return /\.m3u8?($|[?#])/i.test(u.pathname + u.search)
  }
  catch {
    return /\.m3u8?($|[?#])/i.test(url)
  }
}

/**
 * 错误占位资源：部分上游 token 失效时 302 到 `error_*.mp4` 等 200 合法媒体。
 * 仅在发生重定向（finalUrl ≠ 请求 URL）时判定，防误伤同名正常路径。
 */
export function isPlaceholderUrl(finalUrl: string | undefined, requestedUrl: string): boolean {
  if (!finalUrl || finalUrl === requestedUrl) return false
  const path = finalUrl.split(/[?#]/)[0] ?? ''
  return /\/error[_\-a-z0-9]*\.(mp4|m3u8?|ts)$/i.test(path)
}

export function isMasterPlaylist(body: string): boolean {
  return stripBom(body).includes('#EXT-X-STREAM-INF')
}

/** 相对 URL 解析（base 缺失或 URL 非法时原样返回，交给上层按失败处理）。 */
export function resolveUrl(base: string, rel: string): string {
  try {
    return new URL(rel, base).href
  }
  catch {
    return rel
  }
}

/** master 清单：第一个 #EXT-X-STREAM-INF 的下一行 URI（穿透第一档，够判活）。 */
export function parseFirstVariantUrl(body: string, baseUrl: string): string | null {
  const lines = stripBom(body).split('\n').map(l => l.trim())
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.startsWith('#EXT-X-STREAM-INF')) {
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j]!
        if (!l || l.startsWith('#')) continue
        return resolveUrl(baseUrl, l)
      }
      return null
    }
  }
  return null
}

/**
 * media 清单：最后一个分片 URI（直播滑动窗口末位 = 最新分片；取第一个分片
 * 会撞窗口滑出后的过期 404）。
 */
export function parseLastSegmentUrl(body: string, baseUrl: string): string | null {
  const lines = stripBom(body).split('\n').map(l => l.trim())
  let last: string | null = null
  for (const l of lines) {
    if (!l || l.startsWith('#')) continue
    last = l
  }
  return last ? resolveUrl(baseUrl, last) : null
}

/** master 的 STREAM-INF CODECS 提取：hvc1/hev1 → 'H.265'（其余不标）。 */
export function extractCodecBadge(body: string): 'H.265' | undefined {
  const m = stripBom(body).match(/CODECS="([^"]*)"/i)
  if (!m) return undefined
  return /hvc1|hev1/i.test(m[1]!) ? 'H.265' : undefined
}

/** 吞吐估值（kbps = bytes*8 / 秒 / 1000）。 */
export function estimateKbps(bytes: number, elapsedMs: number): number {
  if (elapsedMs <= 0 || bytes <= 0) return 0
  return Math.round((bytes * 8) / (elapsedMs / 1000) / 1000)
}

/** 同 host 并发闸门（LibreTV host-gate 同款）：限 3，排队等待不占超时预算。 */
export class HostGate {
  private active = new Map<string, number>()
  private waiters = new Map<string, Array<() => void>>()

  constructor(private readonly limit = 3) {}

  async acquire(host: string): Promise<void> {
    const n = this.active.get(host) ?? 0
    if (n < this.limit) {
      this.active.set(host, n + 1)
      return
    }
    await new Promise<void>((resolve) => {
      const q = this.waiters.get(host) ?? []
      q.push(resolve)
      this.waiters.set(host, q)
    })
  }

  /** 释放（有等待者时直接移交名额，计数不变）。 */
  release(host: string): void {
    const q = this.waiters.get(host)
    const next = q?.shift()
    if (next) {
      next()
      return
    }
    if (q && q.length === 0) this.waiters.delete(host)
    const n = (this.active.get(host) ?? 1) - 1
    if (n <= 0) this.active.delete(host)
    else this.active.set(host, n)
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  }
  catch {
    return url
  }
}

// ─── 探活编排（唯一实现；纯函数层之上，transport 注入之下） ───

export interface ChannelProber {
  probe(routeUrl: string, opts?: { signal?: AbortSignal }): Promise<ChannelProbeResult>
  /** 供批量编排取消后快速检查 */
  readonly gate: HostGate
}

/**
 * 创建频道探活器。三级判定 + 吞吐采样 + host 闸门都在这里；
 * 传输层差异（desktop 渲染层 fetch / 未来 TV CapacitorHttp）经 transport 注入。
 */
export function createChannelProber(transport: ChannelProbeTransport, opts: { gate?: HostGate } = {}): ChannelProber {
  const gate = opts.gate ?? new HostGate(3)

  /** 单段请求：超预算 → ChannelProbeTimeoutError 由 transport 抛；此处只收敛 HTTP 判定。 */
  async function fetchOne(url: string, budgetMs: number, signal: AbortSignal | undefined, range?: string) {
    return transport.fetch(url, { timeoutMs: budgetMs, signal, ...(range ? { range } : {}) })
  }

  /** 通用 HTTP 层判定（占位重定向 / content-type / 状态码），通过返回 null。 */
  function httpVerdict(resp: ChannelProbeResponse, url: string): ChannelProbeResult | null {
    if (isPlaceholderUrl(resp.finalUrl, url))
      return { status: 'dead', error: '鉴权失效（跳转错误占位资源）', checkedAt: 0 }
    if (resp.status < 200 || resp.status >= 300)
      return { status: 'dead', error: `HTTP ${resp.status}`, checkedAt: 0 }
    if (isErrorContentType(resp.contentType))
      return { status: 'dead', error: `错误页（${resp.contentType?.split(';')[0] || '未知类型'}）`, checkedAt: 0 }
    return null
  }

  /** 吞吐采样：对分片 Range 128KB / 2.5s。失败不判死（分片探活已过，只是测不出吞吐）。 */
  async function sampleThroughput(url: string, signal: AbortSignal | undefined): Promise<number | undefined> {
    try {
      const resp = await fetchOne(
        url,
        PROBE_THROUGHPUT_MS + 1_000, // 外层预算多留 1s 给连接建立
        signal,
        `bytes=0-${PROBE_THROUGHPUT_BYTES - 1}`,
      )
      if (!(resp.status === 200 || resp.status === 206)) return undefined
      const bytes = resp.bytesRead ?? resp.body.length
      if (!bytes || resp.elapsedMs <= 0) return undefined
      return estimateKbps(bytes, Math.min(resp.elapsedMs, PROBE_THROUGHPUT_MS))
    }
    catch {
      return undefined
    }
  }

  async function probe(routeUrl: string, popts: { signal?: AbortSignal } = {}): Promise<ChannelProbeResult> {
    const signal = popts.signal
    const host = hostOf(routeUrl)
    // 排队不占超时预算：拿到 host 名额后才起表
    await gate.acquire(host)
    const start = Date.now()
    const finish = (r: Omit<ChannelProbeResult, 'checkedAt'>): ChannelProbeResult => ({ ...r, checkedAt: Date.now() })
    try {
      if (signal?.aborted) return finish({ status: 'unknown', error: '已取消' })

      if (!isM3u8Url(routeUrl)) {
        // 非 m3u8 直链（ts/mp4/rtmp 转发等）：只测可达性 + 吞吐
        const resp = await fetchOne(routeUrl, PROBE_BUDGET_SEGMENT_MS, signal, 'bytes=0-1')
        if (signal?.aborted) return finish({ status: 'unknown', error: '已取消' })
        const verdict = httpVerdict(resp, routeUrl)
        if (verdict) return finish({ ...verdict, latencyMs: Date.now() - start })
        const kbps = await sampleThroughput(routeUrl, signal)
        return finish(kbps == null
          ? { status: 'ok', latencyMs: Date.now() - start }
          : { status: kbps < PROBE_SLOW_KBPS ? 'slow' : 'ok', latencyMs: Date.now() - start, bitrateKbps: kbps })
      }

      // —— 一级：入口 manifest（不带 Range——严格 Range 会把 m3u8 截成 2 字节）——
      let manifestUrl = routeUrl
      let manifest = await fetchOne(manifestUrl, PROBE_BUDGET_MANIFEST_MS, signal)
      if (signal?.aborted) return finish({ status: 'unknown', error: '已取消' })
      let verdict = httpVerdict(manifest, manifestUrl)
      if (verdict) return finish({ ...verdict, latencyMs: Date.now() - start })
      if (!isM3u8Body(manifest.body))
        return finish({ status: 'dead', error: '清单内容不是 m3u8', latencyMs: Date.now() - start })
      const codec = extractCodecBadge(manifest.body)

      // —— 二级：master 穿透第一个 variant ——
      if (isMasterPlaylist(manifest.body)) {
        const variantUrl = parseFirstVariantUrl(manifest.body, manifestUrl)
        if (!variantUrl)
          return finish({ status: 'dead', error: '清单无可播放线路', latencyMs: Date.now() - start })
        manifestUrl = variantUrl
        manifest = await fetchOne(variantUrl, PROBE_BUDGET_VARIANT_MS, signal)
        if (signal?.aborted) return finish({ status: 'unknown', error: '已取消' })
        verdict = httpVerdict(manifest, manifestUrl)
        if (verdict) return finish({ ...verdict, latencyMs: Date.now() - start })
        if (!isM3u8Body(manifest.body))
          return finish({ status: 'dead', error: '线路清单不是 m3u8', latencyMs: Date.now() - start })
      }

      // —— 三级：最后一个分片（滑动窗口末位，第一个分片会撞过期 404）——
      const segmentUrl = parseLastSegmentUrl(manifest.body, manifestUrl)
      if (!segmentUrl)
        return finish({ status: 'slow', error: '清单暂无分片', latencyMs: Date.now() - start, codec })

      const seg = await fetchOne(segmentUrl, PROBE_BUDGET_SEGMENT_MS, signal, 'bytes=0-1')
      if (signal?.aborted) return finish({ status: 'unknown', error: '已取消' })
      verdict = httpVerdict(seg, segmentUrl)
      if (verdict) return finish({ ...verdict, latencyMs: Date.now() - start, codec })

      const kbps = await sampleThroughput(segmentUrl, signal)
      const base = { latencyMs: Date.now() - start, ...(codec ? { codec } : {}) }
      if (kbps == null) return finish({ status: 'ok', ...base })
      return finish({ status: kbps < PROBE_SLOW_KBPS ? 'slow' : 'ok', bitrateKbps: kbps, ...base })
    }
    catch (e: unknown) {
      if (signal?.aborted) return finish({ status: 'unknown', error: '已取消' })
      const latencyMs = Date.now() - start
      if (e instanceof ChannelProbeTimeoutError)
        return finish({ status: 'dead', timedOut: true, error: '探活超时', latencyMs })
      const msg = e instanceof Error ? e.message : String(e)
      return finish({ status: 'dead', error: msg || '请求失败', latencyMs })
    }
    finally {
      gate.release(host)
    }
  }

  return { probe, gate }
}

// ─── transport 注入点（与 core 的 setPlatformHttp 同模式）───
// desktop 渲染层原生 fetch 注入（apps/desktop/src/utils/channel-probe-transport.ts）；
// mobile/TV 暂不注入 → useChannelProbe 探活入口对 UI 隐藏（行为可预期降级）。

let _transport: ChannelProbeTransport | null = null

export function setChannelProbeTransport(impl: ChannelProbeTransport): void {
  _transport = impl
}

export function getChannelProbeTransport(): ChannelProbeTransport | null {
  return _transport
}

// ─── 导出 M3U（供 PotPlayer / VLC 等外部播放器） ───

/** M3U 属性值转义：`"` 在 QUOTED-STRING 里没标准转义，换 `'` 最稳。 */
function escapeAttr(v: string): string {
  return v.replace(/"/g, "'")
}

/** 频道列表 → 标准 m3u 文本（tvg-* 属性重建、多线路每条一个条目）。 */
export function serializeM3u(channels: Array<{
  name: string
  group: string
  tvgId?: string
  logo?: string
  routes: Array<{ url: string, logo?: string }>
}>): string {
  const lines: string[] = ['#EXTM3U']
  for (const ch of channels) {
    const logo = ch.logo || ch.routes[0]?.logo
    const attrs = [
      ch.tvgId ? `tvg-id="${escapeAttr(ch.tvgId)}"` : '',
      logo ? `tvg-logo="${escapeAttr(logo)}"` : '',
      `group-title="${escapeAttr(ch.group)}"`,
    ].filter(Boolean).join(' ')
    lines.push(`#EXTINF:-1 ${attrs},${ch.name}`)
    for (const route of ch.routes) {
      lines.push(route.url)
    }
  }
  return `${lines.join('\n')}\n`
}
