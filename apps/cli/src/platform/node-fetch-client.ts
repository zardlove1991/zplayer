// apps/cli/src/platform/node-fetch-client.ts
// Node 传输层：与 desktop FetchHttpClient（apps/desktop/src/api/http.ts）语义对齐 ——
// 非 2xx 不抛（返回 {data, statusCode}）、JSON 嗅探预 parse、params 跳 undefined/null/''、
// AbortSignal.timeout 超时、arraybuffer 回 Uint8Array。差异只有两点：默认显式 UA
// （Node 无 Chromium 自带 UA，大量 CMS/IPTV 对空 UA 403，spec §7.2）、无 electron 分流。
import { HttpError, setPlatformHttp } from '@zplayer/shared/cli-kit'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/cli-kit'
import { redactUrl } from '../redact'

export const DEFAULT_UA
  = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

export function buildRequestUrl(url: string, params?: Record<string, any>): string {
  if (!params) return url
  const qs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
  return qs ? url + (url.includes('?') ? '&' : '?') + qs : url
}

function isTimeoutError(err: unknown, raw: string): boolean {
  return (typeof DOMException !== 'undefined' && err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError'))
    || /timed out|abort/i.test(raw)
}

export class NodeFetchHttpClient implements HttpClient {
  get<T = any>(url: string, opts?: { params?: Record<string, any>, headers?: Record<string, string>, timeout?: number }): Promise<T> {
    return this.request<T>({ url, method: 'GET', ...opts }).then(r => r.data)
  }

  post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>, headers?: Record<string, string>, timeout?: number }): Promise<T> {
    return this.request<T>({ url, method: 'POST', data, ...opts }).then(r => r.data)
  }

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    const url = buildRequestUrl(options.url, options.params)
    const method = (options.method ?? 'GET').toUpperCase()
    // UA 优先级（spec §7.2「adapter 显式传 userAgent 时覆盖」）：userAgent 选项 > 调用方 headers > 默认
    const headers: Record<string, string> = { ...(options.headers ?? {}) }
    headers['User-Agent'] = options.userAgent ?? headers['User-Agent'] ?? DEFAULT_UA

    let body: string | undefined
    const reqContentType = headers['Content-Type'] ?? headers['content-type'] ?? ''
    if (method !== 'GET' && method !== 'HEAD' && options.data !== undefined && options.data !== null) {
      if (typeof options.data === 'string') {
        body = options.data
      }
      else if (reqContentType.toLowerCase().includes('application/x-www-form-urlencoded')) {
        body = new URLSearchParams(options.data as Record<string, string>).toString()
      }
      else {
        if (!reqContentType) headers['Content-Type'] = 'application/json'
        body = JSON.stringify(options.data)
      }
    }

    let resp: Response
    try {
      resp = await fetch(url, { method, headers, body, redirect: 'follow', signal: AbortSignal.timeout(options.timeout ?? 10_000) })
    }
    catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      if (isTimeoutError(err, raw)) throw new HttpError({ kind: 'timeout', url, raw })
      throw HttpError.from(err, url)
    }
    logRequest(method, url, resp.status)

    let data: any
    if (options.responseType === 'arraybuffer') {
      data = new Uint8Array(await resp.arrayBuffer())
    }
    else {
      const contentType = resp.headers.get('content-type') ?? ''
      if (contentType.includes('application/json')) {
        data = await resp.json()
      }
      else {
        const text = await resp.text()
        const trimmed = text.trim()
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try { data = JSON.parse(trimmed) }
          catch { data = text }
        }
        else data = text
      }
    }
    return { data: data as T, statusCode: resp.status }
  }
}

export interface HttpProbeResult {
  status: number
  contentType: string
  finalUrl: string
  latencyMs: number
  /** 首块原始字节：累积读至多 16KB（批次 F readPrefix 同模式，防慢滴/分块 flush 上游单块不足前缀）。
   *  成功读到 body 时恒为数组（空 body = 空数组，清单嗅探按 fail，与批次 F 一致）；
   *  undefined = 读体失败或无 body（消费方跳过内容嗅探，仅凭头判定）。媒体请求无语义。 */
  firstChunk?: Uint8Array
}

/**
 * 探针专用轻量 GET（L0/L3/频道探活/WebDAV）：读一个 chunk 即 cancel
 * （防忽略 Range 的上游把整段媒体拉进内存）。判定所需字段与 HttpClient 接口解耦
 * （HttpResponse 没有 headers/finalUrl/首块语义，与 quality-probe / channel-probe-transport 同款取舍）。
 * redirect: 'follow'（fetch 默认），只看最终响应。
 * range 默认 true（直链媒体防整段拉取）；清单探活传 false——严格 Range 截断会把 m3u8
 * 回成 1-2 字节让 #EXTM3U 嗅探失效（批次 F 结论），不带 Range 时靠累积读前缀（≤16KB）即断流兜住内存。
 */
function concatChunks(parts: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

export async function httpProbe(
  url: string,
  opts: { headers?: Record<string, string>, timeoutMs?: number, range?: boolean } = {},
): Promise<HttpProbeResult> {
  const started = Date.now()
  const headers = { ...(opts.range === false ? {} : { Range: 'bytes=0-0' }), 'User-Agent': DEFAULT_UA, ...(opts.headers ?? {}) }
  let resp: Response
  try {
    resp = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) })
  }
  catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    if (isTimeoutError(err, raw)) throw new HttpError({ kind: 'timeout', url, raw })
    throw HttpError.from(err, url)
  }
  logRequest('GET', url, resp.status)
  let firstChunk: Uint8Array | undefined
  try {
    const reader = resp.body?.getReader()
    if (reader) {
      // 累积读前缀至 16KB 或流结束（单块可能不足 #EXTM3U 前缀——动态生成清单先吐几字节、
      // gzip flush 边界、慢滴服务器）；中途 abort/重置保留已到手的部分，全失败 = undefined
      const parts: Uint8Array[] = []
      let total = 0
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (value?.length) {
            parts.push(value)
            total += value.length
          }
          if (done || total >= 16_384) break
        }
        firstChunk = concatChunks(parts, total)
      }
      catch {
        if (total) firstChunk = concatChunks(parts, total)
      }
      reader.cancel().catch(() => {})
    }
  }
  catch { /* 头已到手，读体失败不影响判定：firstChunk 缺省，消费方跳过嗅探仅凭头判定 */ }
  return {
    status: resp.status,
    contentType: (resp.headers.get('content-type') ?? '').toLowerCase(),
    finalUrl: resp.url || url,
    latencyMs: Date.now() - started,
    firstChunk,
  }
}

let installed = false
let verbose = false

/** --verbose：打印每个请求一行（URL 经 redactUrl 脱敏，stderr）。 */
export function setVerboseLogging(on: boolean): void {
  verbose = on
}

function logRequest(method: string, url: string, status: number): void {
  if (!verbose) return
  console.error(`[http] ${method} ${redactUrl(url)} → ${status}`)
}

/** main 启动第一件事；重复调用幂等。 */
export function installNodePlatformHttp(): void {
  if (installed) return
  setPlatformHttp({
    client: new NodeFetchHttpClient(),
    proxyUrl: u => u, // Node 无 CORS，不需要 /__proxy/
    proxyResourceUrl: u => u,
  })
  installed = true
}
