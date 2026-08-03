// apps/desktop/src/api/http.ts
// desktop 端 HTTP 实现：FetchHttpClient（fetch 包装）。Electron 完整 Chromium，无 CORS/ATS，所有请求直连。
// 接口 + 注入点在 @zplayer/shared/core。main.js 调 setPlatformHttp 注入此实现。
//
// desktop 代码 import @/api/http（Task 7 @ alias 改 src/），通过下方兼容 re-export 保持编译连续。

import type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'

// 兼容 re-export：desktop 代码继续 from '@/api/http' 取这些
export type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'
export { useHttpClient, http } from '@zplayer/shared/core'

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

  const controller = new AbortController()
  const timeoutMs = options.timeout || 12000
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const isPost = (options.method || 'GET') === 'POST'
    const headers: Record<string, string> = { ...(options.headers || {}) }
    if (isPost && options.data && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json'
    }

    const resp = await fetch(url, {
      method: isPost ? 'POST' : 'GET',
      headers,
      body: isPost ? (typeof options.data === 'string' ? options.data : JSON.stringify(options.data)) : undefined,
      signal: controller.signal,
    })

    const contentType = resp.headers.get('content-type') || ''
    let data: any
    if (contentType.includes('application/json')) {
      data = await resp.json()
    } else {
      // 很多 CMS API 返回 JSON 但 content-type 是 text/html 或缺失（对齐 H5 uni.request
      // 默认 dataType:'json' 的行为）。先拿文本，若形似 JSON 则手动解析。
      const text = await resp.text()
      const trimmed = text.trim()
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          data = JSON.parse(trimmed)
        } catch {
          data = text
        }
      } else {
        data = text
      }
    }
    return { data, statusCode: resp.status }
  } catch (e: any) {
    throw new Error(e.name === 'AbortError' ? 'Request timeout' : (e.message || 'Request failed'))
  } finally {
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
  return url || ''
}
