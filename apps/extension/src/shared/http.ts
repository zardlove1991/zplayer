// 扩展端 HttpClient 实现：镜像 desktop FetchHttpClient 的非 IPC 分支。
// 扩展 host_permissions 下 fetch 无 CORS（同 desktop Electron 直连语义），proxyUrl 恒等返回。
// SW 与 options 页（fetchTvboxConfig 走 useHttpClient）都要在入口调 installExtensionHttp()。
import { fixVodPicHost, setPlatformHttp } from '@zplayer/shared/core'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'

async function fetchRequest<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
  let url = options.url
  if (options.params) {
    const qs = Object.entries(options.params)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&')
    if (qs) url += (url.includes('?') ? '&' : '?') + qs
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
      body = new URLSearchParams(options.data as Record<string, string>).toString()
    }
    else {
      body = JSON.stringify(options.data)
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeout || 12000)
  try {
    let resp: Response
    try {
      resp = await fetch(url, { method, headers, body, signal: controller.signal })
    }
    catch (err) {
      // SW/options 环境 AbortError ≡ 超时（无用户 abort 面），其余一律按原始文本上抛给 adapter 的 catch
      const raw = err instanceof Error ? err.message : String(err)
      throw new Error(raw || 'fetch failed')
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

class ExtensionHttpClient implements HttpClient {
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

export function installExtensionHttp(): void {
  setPlatformHttp({
    client: new ExtensionHttpClient(),
    proxyUrl: (url: string) => url,
    proxyResourceUrl: (url: string) => fixVodPicHost(url || ''),
  })
}
