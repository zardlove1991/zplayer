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

const isH5 = typeof window !== 'undefined' && typeof document !== 'undefined'

function proxyUrl(url: string): string {
  if (isH5 && url.startsWith('http')) {
    return `/__proxy/${encodeURIComponent(url)}`
  }
  return url
}

export function http<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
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
