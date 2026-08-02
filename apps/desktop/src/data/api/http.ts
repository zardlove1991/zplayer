/**
 * 桌面端 HttpClient：用 fetch 重写传输层（替代主项目 src/api/http.ts 的 uni.request）。
 *
 * 放在 src/data/api 仅为了让 `@/api/http` 别名（@ → src/data）自然解析到此文件，
 * 与主项目 adapters 内 `import { http } from '@/api/http'` 路径保持一致。
 *
 * 桌面端 Electron 是完整 Chromium，无 CORS/ATS 限制，所有请求直连，无需 /__proxy/。
 */

export interface HttpRequestOptions {
  url: string
  method?: 'GET' | 'POST'
  params?: Record<string, any>
  data?: any
  headers?: Record<string, string>
  timeout?: number
}

export interface HttpResponse<T = any> {
  data: T
  statusCode: number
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

export class HttpClient {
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

let _instance: HttpClient | null = null
export function useHttpClient(): HttpClient {
  if (!_instance) _instance = new HttpClient()
  return _instance
}

/**
 * 兼容旧 API：video adapter / WBI sign 工具继续用 http<T>(opts)。
 * 新代码应直接用 HttpClient（get<T> / post<T>）。
 * 对齐主项目 src/api/http.ts line 116。
 */
export function http<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
  return useHttpClient().request<T>(options)
}

export function proxyUrl(url: string): string {
  return url
}

export function proxyResourceUrl(url: string): string {
  return url || ''
}
