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
}

/**
 * 探针专用轻量 GET（L0/L3/频道探活/WebDAV）：带 Range: bytes=0-0，读一个 chunk 即 cancel
 * （防忽略 Range 的上游把整段媒体拉进内存）。判定所需字段与 HttpClient 接口解耦
 * （HttpResponse 没有 headers/finalUrl，与 quality-probe / channel-probe-transport 同款取舍）。
 * redirect: 'follow'（fetch 默认），只看最终响应。
 */
export async function httpProbe(
  url: string,
  opts: { headers?: Record<string, string>, timeoutMs?: number } = {},
): Promise<HttpProbeResult> {
  const started = Date.now()
  const headers = { 'User-Agent': DEFAULT_UA, Range: 'bytes=0-0', ...(opts.headers ?? {}) }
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
  try {
    const reader = resp.body?.getReader()
    if (reader) {
      await reader.read()
      reader.cancel().catch(() => {})
    }
  }
  catch { /* 头已到手，读体失败不影响判定 */ }
  return {
    status: resp.status,
    contentType: (resp.headers.get('content-type') ?? '').toLowerCase(),
    finalUrl: resp.url || url,
    latencyMs: Date.now() - started,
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
