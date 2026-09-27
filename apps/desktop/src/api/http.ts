// apps/desktop/src/api/http.ts
// desktop 端 HTTP 实现：FetchHttpClient（fetch 包装）。Electron 完整 Chromium，无 CORS/ATS，所有请求直连。
// 接口 + 注入点在 @zplayer/shared/core。main.js 调 setPlatformHttp 注入此实现。
//
// desktop 代码 import @/api/http（Task 7 @ alias 改 src/），通过下方兼容 re-export 保持编译连续。

import { HttpError, fixVodPicHost, isHttpError } from '@zplayer/shared/core'
import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
  HttpStreamHandlers,
  HttpStreamRequest,
  HttpStreamRequestOptions,
} from '@zplayer/shared/core'

// 兼容 re-export：desktop 代码继续 from '@/api/http' 取这些
export type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'
export { useHttpClient, http } from '@zplayer/shared/core'

// 受限域名清单：渲染层 web fetch 在这些域名上有问题（夸克反爬 Origin 校验等），
// 改委托主进程 Node fetch（ipcMain.handle 'zplayer:fetch'，见 main.js）。
// 其他域名继续走渲染层 web fetch —— 保留 session cookie / DevTools 网络面板可见 / HTTP 连接复用。
// 新增受限源在此扩展即可（pattern 匹配 hostname）。
const IPC_HOST_PATTERNS = [
  /(^|\.)quark\.cn$/,
  // B站 API：Chromium fetch 把 Origin 强制改写成 localhost，B站 WAF 对 /nav 返回 403。
  // 走 IPC（Node fetch）不注入 Origin，nav 端点即可正常返回 WBI keys。
  /(^|\.)api\.bilibili\.com$/,

  // 腾讯天气 wis.qq.com：WAF 拒绝任何带 Origin 的请求（实测 Origin: localhost / null 均 403，
  // 不带 Origin 200）。渲染层 web fetch 自动带 Origin → 走主进程 Node fetch 不注入 Origin。
  /(^|\.)wis\.qq\.com$/,
  // 酷狗移动端 API（mobilecdn/m/trackercdn/wwwapi.kugou.com）证书 CN/SAN 与域名不匹配，
  // Chromium 渲染层 fetch 强制 TLS 校验 → ERR_CERT_COMMON_NAME_INVALID。走 IPC 在主进程处理。
  /(^|\.)kugou\.com$/,
  // 拷贝漫画 API：主进程 Node fetch 补 UA/Referer，避免渲染层 fetch 差异。
  /(^|\.)2024manga\.com$/,
  // LLM / AI 服务：opencode.ai 等 OpenAI 兼容端点的 CORS preflight 返回非 2xx，
  // 渲染层 fetch 直接 net::ERR_FAILED。走主进程 Node fetch（zplayer:fetch）彻底绕开 CORS。
  /(^|\.)opencode\.ai$/,
  /(^|\.)deepseek\.com$/,
  /(^|\.)moonshot\.cn$/,
  /(^|\.)aliyuncs\.com$/,
  /(^|\.)bigmodel\.cn$/,
  // TMDB API：国内直连被墙（连接超时），走主进程 zplayer:fetch（main.js 自动走本地代理）
  /(^|\.)themoviedb\.org$/,
  // 豆瓣移动端 API（m.douban.com rexxar）：渲染层 web fetch 不能设置 Referer（forbidden header），
  // API 校验 Referer 缺失直接 400；走主进程 Node fetch（zplayer:fetch）带 Referer 请求。
  // 头像图床 doubanio.com 由 <img> 经 Chromium 直连加载（不走 HttpClient/IPC），
  // 此 pattern 仅覆盖极少数经 HttpClient 请求的 doubanio 资源，一并带 Referer 兜底。
  /(^|\.)douban\.com$/,
  /(^|\.)doubanio\.com$/,
  // 音乐 API：网易云/QQ 的 CORS preflight 返回非 2xx（浏览器 POST + 自定义头直接 ERR_FAILED），
  // 且浏览器会丢弃 Referer（forbidden header），QQ client_search_cp 校验 Referer 否则 400。
  // 走主进程 Node fetch 可带 Referer/UA 并彻底绕开 CORS。
  /(^|\.)music\.163\.com$/,
  /(^|\.)c\.y\.qq\.com$/,
  /(^|\.)u\.y\.qq\.com$/,
  // GitHub OAuth Device Flow（github.com/login/*）+ Gist 数据（api.github.com）：
  // 授权端点国内直连不稳，走主进程 Node fetch 跟随系统代理（与用户浏览器同路径）。
  // token 只在 Authorization 头里，[ipc-fetch] 日志只打 URL，无泄露面。
  /(^|\.)github\.com$/,
  // 喜马拉雅 web API（revision/album/*）：页面同源接口不带 CORS 头，
  // 渲染层跨域 fetch 读不了响应；走主进程 Node fetch 免 CORS。
  /(^|\.)ximalaya\.com$/,
  /^localhost$/,
  /^127\.0\.0\.1$/,
]

export function shouldUseIpc(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return IPC_HOST_PATTERNS.some(p => p.test(host))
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

  // 受限域名 → 委托主进程 Node fetch：绕渲染层 forbidden header（Origin/Referer）+ 国内 DNS 污染。
  // window.electronAPI.invoke 走 preload contextBridge 透传到 ipcMain.handle('zplayer:fetch')。
  if (shouldUseIpc(url)) {
    console.log(`[ipc-fetch] ${options.method || 'GET'} ${redactSecretQuery(url).substring(0, 120)}`)
    let result: { data: T, statusCode: number }
    try {
      result = await window.electronAPI.invoke('zplayer:fetch', {
        url,
        method,
        headers,
        body,
        timeout: options.timeout || 12000,
      })
    }
    catch (err) {
      throw classifyFetchRejection(err, url)
    }
    const size = typeof result.data === 'string' ? result.data.length : JSON.stringify(result.data).length
    console.log(`[ipc-fetch] → ${result.statusCode} ${size}b ${redactSecretQuery(url).substring(0, 80)}`)
    return { data: result.data as T, statusCode: result.statusCode }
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
      throw classifyFetchRejection(err, url)
    }
    const contentType = resp.headers.get('content-type') || ''
    let data: any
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
      const result = await window.electronAPI.invoke('zplayer:fetch', {
        url,
        method: 'GET',
        responseType: 'arraybuffer',
        timeout: 15000,
      })
      if (result && result.statusCode >= 200 && result.statusCode < 300 && result.data) {
        const mime = String(result.contentType || '').split(';')[0].trim() || 'image/jpeg'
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
 * 未实现（IPC 不可用）时返回 undefined → shared/ai 自动降级为非流式。
 */
export function streamRequest(
  options: HttpStreamRequestOptions,
  handlers: HttpStreamHandlers,
): HttpStreamRequest | undefined {
  const url = proxyUrl(options.url)
  const headers: Record<string, string> = { ...(options.headers || {}) }
  const body = typeof options.data === 'string' ? options.data : JSON.stringify(options.data)
  const timeout = options.timeout ?? 120000

  if (shouldUseIpc(url)) {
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
  const stop = window.electronAPI.streamFetch(
    { url, method: 'POST', headers, body, timeout },
    {
      onChunk: (chunk: string) => handlers.onChunk(chunk),
      onDone: () => handlers.onDone(),
      onError: (err: Error) => handlers.onError(err),
    },
  )
  return { abort: () => stop() }
}
