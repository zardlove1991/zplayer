// apps/mobile/src/api/http.ts
// mobile 端 HTTP 实现：UniHttpClient（uni.request 包装）+ proxyUrl/proxyResourceUrl（/__proxy/ 代理）。
// 接口 + 注入点在 @zplayer/shared/core（跨端抽象）。main.ts 调 setPlatformHttp 注入此实现。
//
// 26 个文件 import @/api/http（adapter/stores/pages），通过下方兼容 re-export 保持它们的 import 不变
// （Task 6 搬 video 到 shared 后，video adapter 改 import @zplayer/shared/*，其余仍走 @/api/http）。

import type {
  HttpClient,
  HttpErrorShape,
  HttpRequestOptions,
  HttpResponse,
  HttpStreamHandlers,
  HttpStreamRequest,
  HttpStreamRequestOptions,
} from '@zplayer/shared/core'
import { HttpError, fixVodPicHost } from '@zplayer/shared/core'

// 兼容 re-export：未迁移代码继续 from '@/api/http' 取这些（Task 5 阶段保持 26 个引用方编译）
export type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'
export { http, useHttpClient } from '@zplayer/shared/core'

// 仅 H5 构建走代理；APP-PLUS 虽然在 webview 里跑（有 window/document），
// 但 webview 内没有 Vite dev server 的 /__proxy/ 中间件，所以 APP 必须原样返回 URL。
// process.env.UNI_PLATFORM 在构建时被 uni-app 替换为 'h5' | 'app' | 'mp-xxx' 等。
const isH5 = process.env.UNI_PLATFORM === 'h5'
// 仅 H5 **dev** 走 /__proxy/ —— /__proxy/ 是 vite dev server 的中间件,H5 生产构建
// 没有 dev server,拼了前缀只会 404(2026-09 审计 4.5)
export const isH5Dev = isH5 && process.env.NODE_ENV === 'development'

/**
 * 把外部 URL 转成 /__proxy/ 前缀（H5 dev 下绕 CORS），APP / H5 生产端原样返回。
 * 公开：供 adapter base 复用，去重原本散落在 7 个 adapter 里的副本。
 */
export function proxyUrl(url: string): string {
  if (isH5Dev && url.startsWith('http')) {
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
  // 非凡系图床换域救老数据（shared/core pic-host-fix），改写后再走 /__proxy/ 包装
  return proxyUrl(fixVodPicHost(url))
}

// #ifdef APP-PLUS
declare const plus: any
// #endif

// 平台标记（构建期常量，UNI_PLATFORM 被 uni-app 构建时替换；vitest 下为 undefined=false）：
// cleartext-blocked 判定只在 APP 构建生效——H5 直连 http:// 撞的是 CORS/DNS，
// errMsg 与 APP 的明文拦截不可区分，不能照搬该规则。不用 #ifdef（vitest 的 esbuild 不认它）。
const IS_APP_PLATFORM = process.env.UNI_PLATFORM === 'app' || process.env.UNI_PLATFORM === 'app-plus'

/**
 * uni.request fail 错误分类（纯函数，vitest 直测）。
 * 诚实判定：只有 timeout 和「APP + http:// 明文」两个高置信组合给专门 kind，
 * 其余（含 H5 的 CORS 与 DNS 失败——errMsg 同为 request:fail 无 reason）一律 network，
 * 原始 errMsg 保留进 raw，绝不猜。
 */
export function classifyUniRequestError(errMsg: string, url: string, isAppPlatform: boolean): HttpErrorShape {
  const raw = errMsg || 'request:fail'
  if (raw.includes('timeout')) {
    return { kind: 'timeout', url, raw }
  }
  if (isAppPlatform && raw.startsWith('request:fail') && url.startsWith('http://')) {
    return { kind: 'cleartext-blocked', url, raw }
  }
  return { kind: 'network', url, raw }
}

// #ifdef APP-PLUS
/**
 * APP 端 plus.net.XMLHttpRequest 通道：UA 敏感请求专用（options.userAgent 存在时走此路径）。
 *
 * 背景：uni.request 在安卓端自定义 User-Agent header 存在不生效的已知限制
 * （DCloud 问答 #68308），而部分上游（LRTS /ajax/* 与 SSR 页）强校验浏览器 UA——
 * 非浏览器 UA 时 AJAX 返回 483「请求验证失败」、SSR 直接 404。
 * plus.net.XMLHttpRequest 是更裸的原生栈，setRequestHeader 逐个设置（含 User-Agent），
 * 与 streamRequest 的 appStreamRequest 同款先例。
 */
function plusXhrRequest<T>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
  return new Promise((resolve, reject) => {
    const xhr = new plus.net.XMLHttpRequest()
    let settled = false
    // EPG .xml.gz 等二进制响应：responseText 在 arraybuffer 模式下不可读（会抛 InvalidStateError）
    const wantBinary = options.responseType === 'arraybuffer'
    const timeout = options.timeout || 15000
    // 诊断：UA 通道是 APP 端 LRTS 可用的关键路径。真机排障靠这行区分
    // 「请求走了哪个通道 / UA 是否 setRequestHeader 成功 / 上游返回什么」，
    // 483=上游校验 UA 失败（UA 没设上），HTTP 0=网络层失败。
    const tag = `[http:plusXhr] ${options.method || 'GET'} ${String(options.url).slice(0, 120)}`
    console.log(tag)

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const timer = setTimeout(() => {
      finish(() => {
        try { xhr.abort() } catch { /* noop */ }
        console.warn('[http:plusXhr] timeout:', tag)
        reject(new HttpError({ kind: 'timeout', url: options.url, raw: 'plusXhr timeout' }))
      })
    }, timeout)

    xhr.onreadystatechange = () => {
      if (xhr.readyState !== 4) return
      const status = xhr.status || 0
      finish(() => {
        if (status >= 200 && status < 300) {
          if (wantBinary) {
            resolve({ data: xhr.response as T, statusCode: status })
            return
          }
          // 与 uni.request 默认 dataType:'json' 行为对齐：能 parse 就 parse，失败保持文本
          let data: any = xhr.responseText
          try { data = JSON.parse(data) } catch { /* 保持文本 */ }
          resolve({ data: data as T, statusCode: status })
        }
        else {
          console.warn('[http:plusXhr] HTTP', status, '←', tag)
          reject(new HttpError({ kind: 'http', url: options.url, status, raw: `HTTP ${status}` }))
        }
      })
    }
    xhr.onerror = () => finish(() => {
      console.warn('[http:plusXhr] network error:', tag)
      reject(new HttpError({ kind: 'network', url: options.url, raw: 'plusXhr network error' }))
    })
    xhr.ontimeout = () => finish(() => {
      console.warn('[http:plusXhr] timeout:', tag)
      reject(new HttpError({ kind: 'timeout', url: options.url, raw: 'plusXhr timeout' }))
    })

    try {
      xhr.open(options.method || 'GET', options.url)
      if (wantBinary) {
        try { xhr.responseType = 'arraybuffer' }
        catch (e: any) {
          // 老 WebView 不支持 arraybuffer：静默退化成文本乱码会 resolve 出不可诊断的空结果
          // （EPG gz 整单为空且无 error），显式 reject 让错误可见。真机专属路径，vitest 不可达。
          finish(() => {
            console.warn('[http:plusXhr] responseType arraybuffer unsupported:', tag)
            reject(new HttpError({ kind: 'network', url: options.url, raw: `arraybuffer unsupported: ${e?.message || ''}` }))
          })
          return
        }
      }
      for (const [k, v] of Object.entries(options.headers || {})) {
        try { xhr.setRequestHeader(k, v) } catch (e: any) {
          // 单个 header 失败不阻断请求，但必须留痕——UA 丢失会导致上游 483
          console.warn('[http:plusXhr] setRequestHeader 失败:', k, e?.message || '')
        }
      }
      if (options.data !== undefined && (options.method || 'GET') !== 'GET') {
        xhr.send(typeof options.data === 'string' ? options.data : JSON.stringify(options.data))
      }
      else {
        xhr.send()
      }
    }
    catch (e: any) {
      finish(() => {
        console.warn('[http:plusXhr] open/send 异常:', tag, e?.message || '')
        reject(new Error(e?.message || 'Request failed'))
      })
    }
  })
}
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
      // stopped 由 abort() 跨闭包置位,置位后 controller.abort() 让 read() reject 跳出循环;
      // 规则看不到跨函数变更
      // eslint-disable-next-line no-unmodified-loop-condition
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
   *
   * APP 端 options.userAgent 存在时改走 plus.net.XMLHttpRequest 通道（UA 敏感请求，
   * 见 plusXhrRequest 注释）；H5 端浏览器自带 UA（forbidden header 不可设置），忽略该字段。
   */
  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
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
    const merged = { ...options, url }

    // #ifdef APP-PLUS
    if (merged.userAgent) {
      return plusXhrRequest<T>(merged)
    }
    // #endif

    return new Promise((resolve, reject) => {
      uni.request({
        // skipProxy：目标自带 CORS（api.github.com），生产 H5 没有 /__proxy/ 路由，必须直连
        url: merged.skipProxy ? merged.url : proxyUrl(merged.url),
        method: merged.method || 'GET',
        data: merged.data,
        header: merged.headers,
        timeout: merged.timeout || 15000,
        responseType: merged.responseType === 'arraybuffer' ? 'arraybuffer' : 'text',
        success: (res) => {
          // 非 2xx 不 reject（业务层按 statusCode 处理），但留痕供真机排查
          if (res.statusCode < 200 || res.statusCode >= 300) {
            console.warn(`[http-non2xx] ${res.statusCode} ${merged.method || 'GET'} ${merged.url}`)
          }
          resolve({
            data: res.data as T,
            statusCode: res.statusCode,
          })
        },
        fail: (err) => {
          // APP 端明文 HTTP 被系统拦截时 errMsg 往往只有模糊的 request:fail，靠 URL 前缀定位
          const httpErr = new HttpError(classifyUniRequestError(err.errMsg || '', merged.url, IS_APP_PLATFORM))
          console.error(`[http-fail] ${merged.method || 'GET'} ${merged.url} →`, httpErr.toLogObject())
          reject(httpErr)
        },
      })
    })
  }
}
