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

/**
 * HttpClient：统一的网络传输模块（接口在 base 端，实现集中在一处）。
 *
 * 设计的 seam：
 * - 7 个 music adapter 通过基类拿到 protected http: HttpClient
 * - 老的 http<T>(opts) 函数保留，供 video adapter / WBI sign 等非 music 模块使用
 * - 未来加 retry / mock / metrics 时只需改这一处
 */
export class HttpClient {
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

/**
 * 工厂：lazy 单例。adapter 内部通过 base class 访问；测试可通过 override 替换。
 */
let _defaultClient: HttpClient | null = null
export function useHttpClient(): HttpClient {
  if (!_defaultClient) _defaultClient = new HttpClient()
  return _defaultClient
}

/**
 * 兼容旧 API：video adapter / WBI sign 工具继续用 http<T>(opts)。
 * 新代码应直接用 HttpClient（get<T> / post<T>）。
 */
export function http<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
  return useHttpClient().request<T>(options)
}
