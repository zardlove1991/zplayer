// packages/shared/src/core/http.ts
// PlatformHttp 注入点 + 兼容旧 API（adapter 进 shared 后不改业务逻辑）。
// mobile 在 main.ts 调 setPlatformHttp({ client: new UniHttpClient(), proxyUrl, proxyResourceUrl })。
// desktop 在 main.js 调 setPlatformHttp({ client: new FetchHttpClient(), ... })。

import type { HttpClient, HttpRequestOptions, HttpResponse, PlatformHttp } from './types'

let _impl: PlatformHttp | null = null

export function setPlatformHttp(impl: PlatformHttp): void {
  _impl = impl
}

/** 读取注入的 PlatformHttp（未注入返回 null，供流式等可选能力做降级判断）。 */
export function getPlatformHttp(): PlatformHttp | null {
  return _impl
}

function impl(): PlatformHttp {
  if (!_impl) {
    throw new Error('PlatformHttp 未注入，请在 main.ts 启动时调 setPlatformHttp()')
  }
  return _impl
}

// 兼容旧签名（adapter 进 shared 后不改 import）。useHttpClient 返回注入的 HttpClient 实例。
export function useHttpClient(): HttpClient {
  return impl().client
}

// 兼容旧 http<T>(opts) 函数签名（bilibili WBI sign 等用）。
export function http<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
  return impl().client.request<T>(options)
}

export function proxyUrl(url: string): string {
  return impl().proxyUrl(url)
}

export function proxyResourceUrl(url: string): string {
  return impl().proxyResourceUrl(url)
}
