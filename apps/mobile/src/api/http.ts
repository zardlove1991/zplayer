// apps/mobile/src/api/http.ts
// mobile 端 HTTP 实现：UniHttpClient（uni.request 包装）+ proxyUrl/proxyResourceUrl（/__proxy/ 代理）。
// 接口 + 注入点在 @zplayer/shared/core（跨端抽象）。main.ts 调 setPlatformHttp 注入此实现。
//
// 26 个文件 import @/api/http（adapter/stores/pages），通过下方兼容 re-export 保持它们的 import 不变
// （Task 6 搬 video 到 shared 后，video adapter 改 import @zplayer/shared/*，其余仍走 @/api/http）。

import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
  HttpStreamHandlers,
  HttpStreamRequest,
  HttpStreamRequestOptions,
} from '@zplayer/shared/core'

// 兼容 re-export：未迁移代码继续 from '@/api/http' 取这些（Task 5 阶段保持 26 个引用方编译）
export type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'
export { useHttpClient, http } from '@zplayer/shared/core'

// 仅 H5 构建走代理；APP-PLUS 虽然在 webview 里跑（有 window/document），
// 但 webview 内没有 Vite dev server 的 /__proxy/ 中间件，所以 APP 必须原样返回 URL。
// process.env.UNI_PLATFORM 在构建时被 uni-app 替换为 'h5' | 'app' | 'mp-xxx' 等。
const isH5 = process.env.UNI_PLATFORM === 'h5'

/**
 * 把外部 URL 转成 /__proxy/ 前缀（H5 下绕 CORS），APP 端原样返回。
 * 公开：供 adapter base 复用，去重原本散落在 7 个 adapter 里的副本。
 */
export function proxyUrl(url: string): string {
  if (isH5 && url.startsWith('http')) {
    return `/__proxy/${encodeURIComponent(url)}`
  }
  return url
}

/**
 * 为外部资源 URL（图片、音频流等）添加代理前缀。
 * H5 环境下外部 URL 会走 /__proxy/ 绕过 CORS；
 * APP 环境下原样返回。
 */
export function proxyResourceUrl(url: string): string {
  if (!url) return ''
  return proxyUrl(url)
}

// #ifdef APP-PLUS
declare const plus: any
// #endif

/**
 * 流式请求传输层（AI SSE 用）：按平台选择实现。
 * - H5：fetch + ReadableStream，浏览器原生增量
 * - APP-PLUS：plus.net.XMLHttpRequest（原生网络，绕 CORS），onprogress 增量读 responseText
 * - 其他平台：返回 undefined → shared/ai 抛错提示「当前平台不支持流式请求」
 */
export function streamRequest(
  options: HttpStreamRequestOptions,
  handlers: HttpStreamHandlers,
): HttpStreamRequest | undefined {
  const url = proxyUrl(options.url)
  const headers: Record<string, string> = { ...(options.headers || {}) }
  const body = typeof options.data === 'string' ? options.data : JSON.stringify(options.data)
  const timeout = options.timeout ?? 120000

  // #ifdef H5
  return h5StreamRequest(url, headers, body, timeout, options.signal, handlers)
  // #endif

  // #ifdef APP-PLUS
  return appStreamRequest(url, headers, body, timeout, handlers)
  // #endif

  return undefined
}

// #ifdef H5
function h5StreamRequest(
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
// #endif

// #ifdef APP-PLUS
function appStreamRequest(
  url: string,
  headers: Record<string, string>,
  body: string,
  timeout: number,
  handlers: HttpStreamHandlers,
): HttpStreamRequest {
  const xhr = new plus.net.XMLHttpRequest()
  let lastLength = 0
  let finished = false

  xhr.open('POST', url)
  for (const [key, value] of Object.entries(headers)) {
    xhr.setRequestHeader(key, value)
  }
  xhr.timeout = timeout

  xhr.onprogress = () => {
    if (finished) return
    const text = xhr.responseText || ''
    if (text.length > lastLength) {
      handlers.onChunk(text.slice(lastLength))
      lastLength = text.length
    }
  }

  xhr.onreadystatechange = () => {
    if (xhr.readyState !== 4 || finished) return
    finished = true
    const status = xhr.status || 0
    if (status >= 200 && status < 300) {
      const text = xhr.responseText || ''
      if (text.length > lastLength) {
        handlers.onChunk(text.slice(lastLength))
        lastLength = text.length
      }
      handlers.onDone()
    }
    else {
      handlers.onError(new Error(`AI 请求失败（HTTP ${status}）`))
    }
  }

  xhr.ontimeout = () => {
    if (finished) return
    finished = true
    handlers.onError(new Error('AI 请求超时'))
  }

  xhr.onerror = () => {
    if (finished) return
    finished = true
    handlers.onError(new Error('AI 流式请求失败'))
  }

  xhr.send(body)

  return {
    abort() {
      finished = true
      xhr.abort()
    },
  }
}
// #endif

/**
 * UniHttpClient：mobile 端 HttpClient 实现（uni.request 包装）。
 * 实现 @zplayer/shared/core 的 HttpClient 接口；main.ts 通过 setPlatformHttp 注入实例。
 */
export class UniHttpClient implements HttpClient {
  /**
   * GET 请求。params 自动拼成 query string，忽略 undefined/null/''。
   */
  async get<T = any>(url: string, opts?: { params?: Record<string, any>, headers?: Record<string, string>, timeout?: number }): Promise<T> {
    const res = await this.request<T>({ url, method: 'GET', ...opts })
    return res.data
  }

  /**
   * POST 请求。body 走 uni.request 的 data 字段（按 Content-Type 序列化由 uni 决定）。
   */
  async post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>, headers?: Record<string, string>, timeout?: number }): Promise<T> {
    const res = await this.request<T>({ url, method: 'POST', data, ...opts })
    return res.data
  }

  /**
   * 底层 uni.request 包装。返回完整 {data, statusCode} 给需要 status 的调用者。
   * 业务调用者（adapter）应使用 get<T> / post<T>；本方法主要供兼容性用途。
   */
  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    return new Promise((resolve, reject) => {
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

      uni.request({
        url: proxyUrl(url),
        method: options.method || 'GET',
        data: options.data,
        header: options.headers,
        timeout: options.timeout || 15000,
        success: (res) => {
          resolve({
            data: res.data as T,
            statusCode: res.statusCode,
          })
        },
        fail: (err) => {
          reject(new Error(err.errMsg || 'Request failed'))
        },
      })
    })
  }
}
