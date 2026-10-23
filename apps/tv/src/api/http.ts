// apps/tv/src/api/http.ts
// TV 端 HTTP 实现：双态。
// - 浏览器 dev（含 Capacitor live-reload）：fetch + /__proxy/（vite dev server 中间件转发，
//   Node 侧无 CORS、可补 Referer/UA），结构照抄 mobile H5 的 UniHttpClient 模式。
// - Capacitor 原生态（打包进 APK）：CapacitorHttp 原生层发请求 —— 无 CORS、可设 Referer/UA，
//   等价替代 desktop 的 'zplayer:fetch' IPC（desktop 靠 Electron 主进程 Node fetch 绕 CORS，
//   WebView 里没有这个白嫖）。
// 不开 capacitor.config 的 CapacitorHttp.enabled 全局 patch —— 会劫持 window.fetch/XHR，
// hls.js 的段请求和播放器逻辑会被打进原生桥，性能与行为都不可控。只在本 client 内定点调用。
//
// 接口 + 注入点在 @zplayer/shared/core。main.js 调 setPlatformHttp 注入此实现。

import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '@zplayer/shared/core'
import { fixVodPicHost } from '@zplayer/shared/core'

// 兼容 re-export：从 desktop 复制过来的视图/组件继续 from '@/api/http' 取这些
export type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'
export { useHttpClient, http } from '@zplayer/shared/core'

function detectCapacitorNative(): boolean {
  try {
    return typeof window !== 'undefined' && !!(window as any).Capacitor?.isNativePlatform?.()
  }
  catch {
    return false
  }
}

// 原生 HTTP 仅在「真打包进 APK」时启用。Capacitor live-reload（server.url 指向 vite dev server）
// 时 import.meta.env.DEV 为 true → 走浏览器 fetch + /__proxy/，与纯浏览器开发同一网络路径。
const USE_NATIVE_HTTP = detectCapacitorNative() && !import.meta.env.DEV

/**
 * 把外部 URL 转成 /__proxy/ 前缀（浏览器 dev 绕 CORS）；原生态原样返回。
 * 幂等：已是 /__proxy/ 前缀的 URL 原样透传（mobile 同款防双包装约定）。
 */
export function proxyUrl(url: string): string {
  if (!USE_NATIVE_HTTP && url && url.startsWith('http')) {
    return `/__proxy/${encodeURIComponent(url)}`
  }
  return url
}

/**
 * 图片等展示资源：浏览器 dev 也走 /__proxy/（顺带解决豆瓣图床等防盗链）；
 * 原生态原样返回（<img>/CSS background 不受 CORS 限制，防盗链图降级占位）。
 */
export function proxyResourceUrl(url: string): string {
  if (!url) return ''
  // 非凡系图床换域救老数据（shared/core pic-host-fix），改写后再走 /__proxy/ 包装
  return proxyUrl(fixVodPicHost(url))
}

export function shouldUseNativeImageFetch(url: string): boolean {
  return USE_NATIVE_HTTP && /^https?:\/\//i.test(url)
}

/** 二进制响应（responseType='arraybuffer'）：CapacitorHttp 原生层回 base64 字符串，还原成字节。 */
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function nativeRequest<T>(url: string, method: string, headers: Record<string, string>, body: string | undefined, timeout: number, responseType?: 'text' | 'arraybuffer'): Promise<HttpResponse<T>> {
  const { CapacitorHttp } = await import('@capacitor/core')
  const resp = await CapacitorHttp.request({
    url,
    method,
    headers,
    ...(responseType === 'arraybuffer' ? { responseType: 'arraybuffer' as const } : {}),
    // GET 带 data 在部分原生实现里会报错，只在有 body 的方法上传
    ...(method !== 'GET' && method !== 'HEAD' && body !== undefined ? { data: body } : {}),
    connectTimeout: timeout,
    readTimeout: timeout,
  })
  // CapacitorHttp 按 content-type 自动解析：application/json → 对象，其余 → string；
  // responseType='arraybuffer' 时回 base64 字符串（见 nativeResourceAsDataUrl 同款），还原成字节
  if (responseType === 'arraybuffer' && typeof resp.data === 'string')
    return { data: base64ToBytes(resp.data) as any, statusCode: resp.status }
  return { data: resp.data as T, statusCode: resp.status }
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
      // 规则书源 POST form 搜索（desktop 同款处理）
      body = new URLSearchParams(options.data as Record<string, string>).toString()
    }
    else {
      body = JSON.stringify(options.data)
    }
  }

  const timeout = options.timeout || 12000

  // 原生态：CapacitorHttp 直连（无 CORS，Referer/UA 可设）
  if (USE_NATIVE_HTTP) {
    console.log(`[tv-http] ${method} ${url.substring(0, 120)}`)
    return nativeRequest<T>(url, method, headers, body, timeout, options.responseType)
  }

  // 浏览器 dev：/__proxy/ 转发（幂等，adapter 已包过前缀的 URL 不会二次包装）
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const resp = await fetch(proxyUrl(url), {
      method,
      headers,
      body,
      signal: controller.signal,
    })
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
 * TvHttpClient：TV 端 HttpClient 实现（双态 fetch/CapacitorHttp 包装）。
 * 实现 @zplayer/shared/core 的 HttpClient 接口；main.js 通过 setPlatformHttp 注入实例。
 */
export class TvHttpClient implements HttpClient {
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

/**
 * 防盗链图片 → data URL：
 * 浏览器 dev 走 /__proxy/（Node 侧补 Referer）；原生态走 CapacitorHttp arraybuffer，
 * 失败降级原 URL（<img>/背景图直连兜底 + 占位图）。FIFO 缓存 300 条（desktop 同款策略）。
 */
const IMAGE_DATA_URL_CACHE_MAX = 300
const imageDataUrlCache = new Map<string, Promise<string>>()

export function fetchResourceAsDataUrl(url: string): Promise<string> {
  if (!url) return Promise.resolve('')
  const cached = imageDataUrlCache.get(url)
  if (cached) return cached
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
      if (USE_NATIVE_HTTP) {
        return await nativeResourceAsDataUrl(url)
      }
      const resp = await fetch(proxyResourceUrl(url), { mode: 'cors' })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const blob = await resp.blob()
      return await new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onloadend = () => resolve(reader.result as string || url)
        reader.onerror = () => resolve(url)
        reader.readAsDataURL(blob)
      })
    }
    catch {
      imageDataUrlCache.delete(url)
      return url
    }
  })()
  imageDataUrlCache.set(url, task)
  return task
}

function responseContentType(headers: Record<string, unknown> | undefined): string {
  if (!headers) return ''
  const normalized = Object.entries(headers).find(([key]) => key.toLowerCase() === 'content-type')
  const value = normalized?.[1]
  return typeof value === 'string' ? value : ''
}

async function nativeResourceAsDataUrl(url: string): Promise<string> {
  const { CapacitorHttp } = await import('@capacitor/core')
  const resp = await CapacitorHttp.request({
    url,
    method: 'GET',
    headers: {},
    responseType: 'arraybuffer',
    connectTimeout: 15000,
    readTimeout: 15000,
  })
  if (resp.status < 200 || resp.status >= 300) throw new Error(`HTTP ${resp.status}`)
  return resourceToDataUrl(resp.data, responseContentType(resp.headers))
}

async function resourceToDataUrl(data: unknown, contentType: string): Promise<string> {
  const mime = contentType.split(';')[0].trim() || 'image/jpeg'

  if (typeof data === 'string') {
    if (data.startsWith('data:')) return data
    return `data:${mime};base64,${data}`
  }

  if (data instanceof Blob) {
    return await new Promise<string>((resolve) => {
      const reader = new FileReader()
      reader.onloadend = () => resolve(reader.result as string)
      reader.onerror = () => resolve('')
      reader.readAsDataURL(data)
    })
  }

  const bytes
    = data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : null
  if (!bytes) return ''

  let binary = ''
  const chunkSize = 8192
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return `data:${mime};base64,${btoa(binary)}`
}

/**
 * 流式请求（AI SSE 用）：MVP 不实现。返回 undefined → shared/ai 自动降级非流式。
 */
export function streamRequest(): undefined {
  return undefined
}
