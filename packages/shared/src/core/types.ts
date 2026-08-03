// packages/shared/src/core/types.ts
// 跨端 HTTP 抽象接口。mobile/desktop 各自实现，通过 setPlatformHttp() 注入（见 http.ts）。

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

// HttpClient 是接口（mobile src/api/http.ts 的 UniHttpClient / desktop 的 FetchHttpClient 是实现）。
// 各端通过 setPlatformHttp({ client: new XxxHttpClient(), ... }) 注入实例。
export interface HttpClient {
  get<T = any>(url: string, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T>
  post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T>
  request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>>
}

// proxyUrl / proxyResourceUrl 独立于 HttpClient（现状是顶层函数）。
// mobile 依赖 process.env.UNI_PLATFORM（H5 走 /__proxy/ 代理绕 CORS），desktop 原样返回（Electron session.webRequest 绕 CORS）。
export interface PlatformHttp {
  client: HttpClient
  proxyUrl(url: string): string
  proxyResourceUrl(url: string): string
}
