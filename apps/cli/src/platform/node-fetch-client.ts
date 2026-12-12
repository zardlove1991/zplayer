// apps/cli/src/platform/node-fetch-client.ts
// Node 传输层：与 desktop FetchHttpClient（apps/desktop/src/api/http.ts）语义对齐 ——
// 非 2xx 不抛（返回 {data, statusCode}）、JSON 嗅探预 parse、params 跳 undefined/null/''、
// 单请求超时（并入调用级截止信号，见 core/deadline.ts）、arraybuffer 回 Uint8Array。差异只有三点：
// 默认显式 UA（Node 无 Chromium 自带 UA，大量 CMS/IPTV 对空 UA 403，spec §7.2）、无 electron 分流、
// 可选的响应体上限（只有 MCP 进程设，见 setMaxBodyBytes）。
import { HttpError, setPlatformHttp } from '@zplayer/shared/cli-kit'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/cli-kit'
import { installNodePlatformStorage } from '../config/store'
import { abortSignalFor } from '../core/deadline'
import { redactUrl } from '../redact'
import { isHostBlocked } from './host-gate'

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

/** 地址门禁拒绝时把原因带进错误文本（否则上层只看到「fetch failed」）。只有装了门禁的 MCP 进程会出现。 */
function blockedReason(err: unknown): string | undefined {
  const cause = (err as { cause?: unknown } | null)?.cause
  return isHostBlocked(cause) ? cause.message : undefined
}

/** fetch 失败 → HttpError：门禁拒绝带原因，超时 / 中止归 timeout，其余兜底 network。 */
function toHttpError(err: unknown, url: string): HttpError {
  const gate = blockedReason(err)
  if (gate) return new HttpError({ kind: 'network', url, raw: gate }, `[host-blocked] ${url} —— ${gate}`)
  const raw = err instanceof Error ? err.message : String(err)
  if (isTimeoutError(err, raw)) return new HttpError({ kind: 'timeout', url, raw })
  return HttpError.from(err, url)
}

/** MCP 进程的响应体上限。必须小于门禁的传输层兜底（DEFAULT_MAX_RESPONSE_BYTES，见 host-gate.ts）：
 *  两者相等时分块传输先撞兜底，模型看到的是「连接中断」而不是这里的明确错误。 */
export const MCP_MAX_BODY_BYTES = 16 * 1024 * 1024

let maxBodyBytes = Number.POSITIVE_INFINITY

/**
 * 设响应体上限（按解压后的内容计）；Infinity = 不限。
 * CLI 不调——地址是用户自己给的，行为保持原样。MCP 入口启动时调一次：URL 由模型给出，
 * 清单 / 订阅 / 播放页都是整包读进内存的，没有上限时一个超大文件就能把进程内存吃光。
 */
export function setMaxBodyBytes(limit: number): void {
  maxBodyBytes = Number.isFinite(limit) && limit >= 0 ? limit : Number.POSITIVE_INFINITY
}

function bodyTooLargeError(url: string, limit: number, observed: number, declared: boolean): HttpError {
  const detail = declared ? `响应头声明 ${observed} 字节` : `已读到 ${observed} 字节`
  const raw = `${detail}，超过上限 ${limit} 字节。MCP 不处理这么大的清单 / 订阅，请改用 CLI（zplayer probe）`
  return new HttpError({ kind: 'body-too-large', url, raw }, `[body-too-large] ${url} —— ${raw}`)
}

/**
 * 给响应体加上限：响应头照常返回，读体时累计字节数一超过 limit 就以 body-too-large 失败。
 * 有 content-length 且声明值已超限时不读直接失败；声明值没超限不能信（压缩后的大小，
 * gzip 炸弹就靠解压后的计数兜），真正的计数在读的过程中。
 * 返回的是新 Response，不带 url / redirected——httpProbe 要用 resp.url，所以不走这里（它本来只读 16KB 前缀）。
 */
function limitResponseBody(resp: Response, url: string, limit: number): Response {
  if (!resp.body) return resp
  const init = { status: resp.status, statusText: resp.statusText, headers: resp.headers }
  const reader = resp.body.getReader()
  const declared = Number(resp.headers.get('content-length'))
  if (declared > limit) {
    // 取消让上游停止发送，不等整个响应体下完
    reader.cancel().catch(() => {})
    const failed = new ReadableStream<Uint8Array>({ start: controller => controller.error(bodyTooLargeError(url, limit, declared, true)) })
    return new Response(failed, init)
  }
  let received = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) return controller.close()
        received += value.byteLength
        if (received > limit) {
          await reader.cancel().catch(() => {})
          return controller.error(bodyTooLargeError(url, limit, received, false))
        }
        controller.enqueue(value)
      }
      catch (err) {
        controller.error(err)
      }
    },
    cancel: reason => reader.cancel(reason),
  })
  return new Response(body, init)
}

/**
 * 带响应体上限的 fetch（上限见 setMaxBodyBytes；没设上限时就是传入的函数）。
 * 给绕过 HttpClient 直接调 fetch 的调用方用（resolveMediaFromPlayPage 的 fetchImpl）——
 * 这类调用方自己整包 resp.text()，不包一层就没有上限。
 */
export function boundedFetch(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): (url: string, init?: RequestInit) => Promise<Response> {
  if (!Number.isFinite(maxBodyBytes)) return fetchImpl
  return async (url, init) => limitResponseBody(await fetchImpl(url, init), url, maxBodyBytes)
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
      resp = await boundedFetch()(url, { method, headers, body, redirect: 'follow', signal: abortSignalFor(options.timeout ?? 10_000) })
    }
    catch (err) {
      throw toHttpError(err, url)
    }
    logRequest(method, url, resp.status)

    let data: any
    try {
      data = await readBody(resp, options.responseType)
    }
    catch (err) {
      // 读体阶段的超时 / 中止（头已到、体卡住）与请求阶段同一口径归 timeout，
      // 否则上层拿到的是裸 DOMException 的英文文本，和别的超时长得不一样
      const raw = err instanceof Error ? err.message : String(err)
      if (isTimeoutError(err, raw)) throw new HttpError({ kind: 'timeout', url, raw })
      throw err
    }
    return { data: data as T, statusCode: resp.status }
  }
}

/** 响应体 → data：arraybuffer 回 Uint8Array，JSON 嗅探预 parse，其余保持文本。 */
async function readBody(resp: Response, responseType: HttpRequestOptions['responseType']): Promise<any> {
  if (responseType === 'arraybuffer') return new Uint8Array(await resp.arrayBuffer())
  if ((resp.headers.get('content-type') ?? '').includes('application/json')) return resp.json()
  const text = await resp.text()
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed)
    }
    catch {
      return text
    }
  }
  return text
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
    resp = await fetch(url, { headers, redirect: 'follow', signal: abortSignalFor(opts.timeoutMs ?? 10_000) })
  }
  catch (err) {
    throw toHttpError(err, url)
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
  installNodePlatformStorage()
  setPlatformHttp({
    client: new NodeFetchHttpClient(),
    proxyUrl: u => u, // Node 无 CORS，不需要 /__proxy/
    proxyResourceUrl: u => u,
  })
  installed = true
}
