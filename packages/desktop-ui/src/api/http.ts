// apps/desktop/src/api/http.ts
// desktop 端 HTTP 实现：FetchHttpClient（fetch 包装）。Electron 完整 Chromium，无 CORS/ATS，所有请求直连。
// 接口 + 注入点在 @zplayer/shared/core。main.js 调 setPlatformHttp 注入此实现。
//
// desktop 代码 import @/api/http（Task 7 @ alias 改 src/），通过下方兼容 re-export 保持编译连续。

import { HttpError, base64ToBytes, fixVodPicHost, isHttpError, logSizeOf } from '@zplayer/shared/core'
import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
  HttpStreamHandlers,
  HttpStreamRequest,
  HttpStreamRequestOptions,
} from '@zplayer/shared/core'
import { hostNeedsIpc } from '@/platform/host-policy.js'
import { getDesktopPlatform } from '@/platform/current'
import { DesktopPlatformError } from '@/platform/types'

// 兼容 re-export：desktop 代码继续 from '@/api/http' 取这些
export type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'
export { useHttpClient, http } from '@zplayer/shared/core'

// 受限域名分流：渲染层 web fetch 在这些域名上有问题（夸克反爬 Origin 校验等），
// 改委托主进程 Node fetch（ipcMain.handle 'zplayer:fetch'，见 electron/ipc-fetch-service.js）。
// 其他域名继续走渲染层 web fetch —— 保留 session cookie / DevTools 网络面板可见 / HTTP 连接复用。
// 域名策略单一事实源在 electron/host-policy.js（与主进程可选代理、缓存下载 UA/Referer 同表），
// 新增受限源在那里加一行即可（pattern 匹配 hostname）。

export function shouldUseIpc(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return hostNeedsIpc(host)
  }
  catch {
    return false
  }
}

/**
 * 日志脱敏：仅掩码凭据类 query 值（apikey/token/secret，Torznab 源把凭据放 query）。
 * 不掩 sign/SecurityKey/timestamp 等流签名参数——AGENTS 排障工作流依赖完整 URL 诊断过期签名。
 */
export function redactSecretQuery(url: string): string {
  return url.replace(/([?&](?:apikey|api_key|token|secret)=)[^&]*/gi, '$1***')
}

/**
 * fetch 链路异常分类（纯函数，vitest 直测）。
 * 诚实判定：AbortError ≡ 超时（web fetch 路径无用户 abort，见下方 fetchRequest）；
 * 主进程 'Request timeout' 是 main.js 对 IPC 路径 AbortError 的显式映射，同样可靠；
 * TypeError 'Failed to fetch' 与其他一切失败一律 network——渲染层 session 已注 CORS 头、
 * 主进程丢弃了 undici cause，DNS/拒连/证书不可区分，原始文本保留进 raw。
 */
export function classifyFetchRejection(err: unknown, url: string): HttpError {
  if (isHttpError(err)) return err
  // 平台桥错误（Task 6）：适配器已映射稳定错误码；超时由错误消息判定（与 Electron 前缀判定同语义）
  if (err instanceof DesktopPlatformError) {
    const kind = err.message.includes('Request timeout') ? 'timeout' : 'network'
    return new HttpError({ kind, url, raw: err.message })
  }
  const raw = err instanceof Error ? err.message : String(err)
  if (err instanceof DOMException && err.name === 'AbortError') {
    return new HttpError({ kind: 'timeout', url, raw: raw || 'AbortError' })
  }
  // 用 includes 而非全等：Electron ipcRenderer.invoke 会把 handler 抛的错重新包装成
  // `Error invoking remote method 'zplayer:fetch': Error: Request timeout`（带前缀），
  // 全等在生产上永不命中。'Request timeout' 的唯一产出方是 main.js 自家的 AbortError 映射，无误伤面。
  if (raw.includes('Request timeout')) {
    return new HttpError({ kind: 'timeout', url, raw })
  }
  return new HttpError({ kind: 'network', url, raw })
}

// ===== 主进程 IPC fetch（受限域名直走 + DoH 降级重试共用） =====

/**
 * 经主进程 Node fetch 发请求（undici 已挂 DoH lookup，见 electron/doh-service.js）。
 * 返回 { data, statusCode }；网络/超时错误经 classifyFetchRejection 包装上抛。
 */
async function viaIpcFetch<T = any>(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
  options: HttpRequestOptions,
): Promise<HttpResponse<T>> {
  let result: { data: T, statusCode: number }
  try {
    result = await getDesktopPlatform().network.request({
      url,
      method,
      headers,
      data: body,
      timeout: options.timeout || 12000,
      responseType: options.responseType,
      maxBodyBytes: options.maxBodyBytes,
    }) as { data: T, statusCode: number }
  }
  catch (err) {
    throw classifyFetchRejection(err, url)
  }
  if (options.responseType === 'arraybuffer' && typeof result.data === 'string') {
    result.data = base64ToBytes(result.data) as any
  }
  return { data: result.data as T, statusCode: result.statusCode }
}

// DoH 开关面：模块级懒取一次（进程生命周期内配置只随重启变），失败按禁用处理
let dohReroutePromise: Promise<boolean> | null = null
function isDohRerouteEnabled(): Promise<boolean> {
  // 平台桥未注入（preload 挂载失败/纯浏览器）时按禁用处理，与旧 electronAPI 缺失语义一致
  dohReroutePromise ??= getDesktopPlatform().network.getDohConfig()
    .then(cfg => !!cfg?.active)
    .catch(() => false)
  return dohReroutePromise
}

/** 测试专用：清掉 DoH 开关面的懒取缓存（配置随重启变，生产路径无需重置）。 */
export function resetDohRerouteForTest(): void {
  dohReroutePromise = null
}

async function fetchRequest<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
  let url = options.url
  if (options.params) {
    const qs = Object.entries(options.params)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&')
    if (qs) {
      url += (url.includes('?') ? '&' : '?') + qs
    }
  }

  const method = (options.method || 'GET').toUpperCase()
  const headers: Record<string, string> = { ...(options.headers || {}) }
  // 请求 Content-Type（区分大小写：接受 Content-Type 和 content-type）；响应头解析在下方 const contentType
  const reqContentType = headers['Content-Type'] || headers['content-type'] || ''
  if (method !== 'GET' && method !== 'HEAD' && options.data && !reqContentType) {
    headers['Content-Type'] = 'application/json'
  }

  let body: string | undefined
  if (method !== 'GET' && method !== 'HEAD' && options.data !== undefined && options.data !== null) {
    if (typeof options.data === 'string') {
      body = options.data
    }
    else if ((headers['Content-Type'] || '').toLowerCase().includes('application/x-www-form-urlencoded')) {
      // 规则书源 POST form 搜索。uni.request 会自动序列化，
      // 这里显式 URLSearchParams，否则对象会被 JSON.stringify 成错误 body。
      body = new URLSearchParams(options.data as Record<string, string>).toString()
    }
    else {
      body = JSON.stringify(options.data)
    }
  }

  // 受限域名 → 委托平台网络桥：绕渲染层 forbidden header（Origin/Referer）+ DNS 污染 +
  // CORS（Tauri 等 forceNetworkBridge 壳无 ACAO 注入，全部请求走 Rust fetch）。
  // Electron 走 preload contextBridge 透传到 ipcMain.handle('zplayer:fetch')。
  if (shouldUseIpc(url) || getDesktopPlatform().capabilities?.forceNetworkBridge === true) {
    console.log(`[ipc-fetch] ${options.method || 'GET'} ${redactSecretQuery(url).substring(0, 120)}`)
    const result = await viaIpcFetch<T>(url, method, headers, body, options)
    const size = logSizeOf(result.data)
    console.log(`[ipc-fetch] → ${result.statusCode} ${size}b ${redactSecretQuery(url).substring(0, 80)}`)
    return result
  }

  // 其他域名 → 渲染层 web fetch：cookie 自带、DevTools 网络面板可见、HTTP 连接复用。
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeout || 12000)
  try {
    let resp: Response
    try {
      resp = await fetch(url, {
        method,
        headers,
        body,
        signal: controller.signal,
      })
    }
    catch (err) {
      // 只包连接建立；resp.json()/text() 的解析错误不属于网络分类，保持原样上抛
      const classified = classifyFetchRejection(err, url)
      // DoH 开启时网络层失败 → 降级主进程重试一次：渲染层 fetch 走 Chromium network
      // service 的系统解析，污染域名在这层 connection refused（Chromium DoH 命令行开关
      // 实测空操作，见 electron/doh-service.js 文件头），主进程 undici 带 DoH 能救回。
      if (classified.kind === 'network' && await isDohRerouteEnabled()) {
        console.log(`[ipc-fetch] doh-fallback ${options.method || 'GET'} ${redactSecretQuery(url).substring(0, 120)}`)
        return viaIpcFetch<T>(url, method, headers, body, options)
      }
      throw classified
    }
    const contentType = resp.headers.get('content-type') || ''
    let data: any
    if (options.responseType === 'arraybuffer') {
      // 二进制响应（EPG .xml.gz 等）：不经文本嗅探，直接交字节
      data = new Uint8Array(await resp.arrayBuffer())
    }
    else if (contentType.includes('application/json')) {
      data = await resp.json()
    }
    else {
      const text = await resp.text()
      const trimmed = text.trim()
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try { data = JSON.parse(trimmed) }
        catch { data = text }
      }
      else {
        data = text
      }
    }
    return { data: data as T, statusCode: resp.status }
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * FetchHttpClient：desktop 端 HttpClient 实现（fetch 包装）。
 * 实现 @zplayer/shared/core 的 HttpClient 接口；main.js 通过 setPlatformHttp 注入实例。
 * Electron 完整 Chromium，无 CORS/ATS，所有请求直连，无需 /__proxy/。
 */
export class FetchHttpClient implements HttpClient {
  async get<T = any>(url: string, opts?: { params?: Record<string, any>, headers?: Record<string, string>, timeout?: number }): Promise<T> {
    return (await fetchRequest<T>({ url, method: 'GET', ...opts })).data
  }

  async post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>, headers?: Record<string, string>, timeout?: number }): Promise<T> {
    return (await fetchRequest<T>({ url, method: 'POST', data, ...opts })).data
  }

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    return fetchRequest<T>(options)
  }
}

// proxyUrl/proxyResourceUrl：desktop 原样返回（Electron session.webRequest 绕 CORS，无需 /__proxy/）
export function proxyUrl(url: string): string {
  return url
}

export function proxyResourceUrl(url: string): string {
  // 非凡系图床整域轮换但路径不变：收藏/历史持久化的旧域 URL 在渲染期改写救回（见 shared/core pic-host-fix）
  return fixVodPicHost(url || '')
}
// 受限域名图片（如酷狗封面）：走主进程 IPC（zplayer:fetch）拉二进制 → base64 data URL。
// <img> 直连 Chromium 会撞 DNS 失效 / 证书不匹配 / 防盗链；IPC 路径复用主进程
// UA/Referer + TLS 放行 + 代理能力。非受限域名图片仍由 <img> 直连，保持原行为。
const IMAGE_DATA_URL_CACHE_MAX = 300
const imageDataUrlCache = new Map<string, Promise<string>>()

export function fetchResourceAsDataUrl(url: string): Promise<string> {
  if (!url) return Promise.resolve('')
  const cached = imageDataUrlCache.get(url)
  if (cached) return cached
  // FIFO 淘汰最旧 1/3（不全清，避免一次性丢掉所有 IPC 拉取结果触发图片闪屏重发）
  if (imageDataUrlCache.size > IMAGE_DATA_URL_CACHE_MAX) {
    const drop = Math.floor(IMAGE_DATA_URL_CACHE_MAX / 3)
    let i = 0
    for (const key of imageDataUrlCache.keys()) {
      imageDataUrlCache.delete(key)
      if (++i >= drop) break
    }
  }
  const task = (async (): Promise<string> => {
    try {
      const result = await getDesktopPlatform().network.request({
        url,
        method: 'GET',
        data: undefined,
        headers: {},
        responseType: 'arraybuffer',
        timeout: 15000,
      })
      if (result && result.statusCode >= 200 && result.statusCode < 300 && result.data) {
        const mime = String((result as any).contentType || '').split(';')[0].trim() || 'image/jpeg'
        return `data:${mime};base64,${result.data}`
      }
      // 非 2xx：从缓存移除，下次重新尝试 IPC（避免一次 404 永久占槽）
      imageDataUrlCache.delete(url)
      return url // 降级让 <img> 直连再试（404 等由占位图兜底）
    }
    catch {
      // 瞬时错误降级：从缓存移除让下次重试，<img> 直连兜底
      imageDataUrlCache.delete(url)
      return url
    }
  })()
  imageDataUrlCache.set(url, task)
  return task
}

/**
 * 流式请求传输层（AI SSE 用）：受限域名走主进程 Node fetch 流式转发（IPC），
 * 其余域名走渲染层 web fetch（Electron 完整 Chromium，session.webRequest 已注入 CORS 头）。
 * 本函数只应在 stream 桥真实可用的壳注入（createDesktopApp 按 legacyServices 门控）：
 * 「未注入」shared/ai 才自动降级非流式；注入后返回 undefined 是硬失败（client.ts 契约）。
 */
export function streamRequest(
  options: HttpStreamRequestOptions,
  handlers: HttpStreamHandlers,
): HttpStreamRequest | undefined {
  const url = proxyUrl(options.url)
  const headers: Record<string, string> = { ...(options.headers || {}) }
  const body = typeof options.data === 'string' ? options.data : JSON.stringify(options.data)
  const timeout = options.timeout ?? 120000

  if (shouldUseIpc(url) || getDesktopPlatform().capabilities?.forceNetworkBridge === true) {
    return ipcStreamRequest(url, headers, body, timeout, handlers)
  }
  return webStreamRequest(url, headers, body, timeout, options.signal, handlers)
}

function webStreamRequest(
  url: string,
  headers: Record<string, string>,
  body: string,
  timeout: number,
  signal: AbortSignal | undefined,
  handlers: HttpStreamHandlers,
): HttpStreamRequest {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  let stopped = false

  ;(async () => {
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      })
      if (resp.status < 200 || resp.status >= 300) {
        const text = await resp.text().catch(() => '')
        let message = `AI 请求失败（HTTP ${resp.status}）`
        try {
          const parsed = JSON.parse(text)
          const errMessage = parsed?.error?.message || parsed?.message
          if (typeof errMessage === 'string' && errMessage) message = errMessage
        }
        catch {
          if (text) message = `${message}：${text.slice(0, 200)}`
        }
        handlers.onError(new Error(message))
        return
      }
      const reader = resp.body?.getReader()
      if (!reader) {
        handlers.onError(new Error('当前环境不支持流式响应'))
        return
      }
      const decoder = new TextDecoder()
      while (!stopped) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && value.byteLength > 0) {
          handlers.onChunk(decoder.decode(value, { stream: true }))
        }
      }
      if (stopped) return
      const tail = decoder.decode()
      if (tail) handlers.onChunk(tail)
      handlers.onDone()
    }
    catch (err) {
      if (!stopped) {
        handlers.onError(err instanceof Error ? err : new Error('AI 流式请求失败'))
      }
    }
    finally {
      clearTimeout(timer)
    }
  })()

  return {
    abort() {
      stopped = true
      controller.abort()
    },
  }
}

function ipcStreamRequest(
  url: string,
  headers: Record<string, string>,
  body: string,
  timeout: number,
  handlers: HttpStreamHandlers,
): HttpStreamRequest {
  const stop = getDesktopPlatform().stream.streamFetch(
    { url, method: 'POST', headers, body, timeout },
    {
      onChunk: (chunk: string) => handlers.onChunk(chunk),
      onDone: () => handlers.onDone(),
      onError: (err: Error) => handlers.onError(err),
    },
  )
  return { abort: () => stop.abort() }
}
