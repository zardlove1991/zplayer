/**
 * Axios shim for plugin sandbox.
 *
 * MusicFree plugins use `axios` directly. This shim provides an axios-compatible
 * API that delegates to zplayer's HttpClient, preserving the platform abstraction
 * (H5 proxy via /__proxy/, APP direct request, desktop fetch).
 *
 * Supported axios features (subset used by most MusicFree plugins):
 * - axios(config) / axios.get(url, config) / axios.post(url, data, config)
 * - config: { url, method, params, data, headers, timeout, responseType }
 * - response: { data, status, headers }
 */

import type { HttpClient, HttpResponse } from '@zplayer/shared/core'

interface AxiosRequestConfig {
  url?: string
  method?: string
  params?: Record<string, any>
  data?: any
  /** any 以容纳 axios 风格的嵌套结构（如 defaults.headers.common / .get / .post） */
  headers?: Record<string, any>
  timeout?: number
  responseType?: string
  baseURL?: string
  [key: string]: any
}

interface AxiosResponse<T = any> {
  data: T
  status: number
  statusText: string
  headers: Record<string, string>
  config: AxiosRequestConfig
}

interface AxiosInstance {
  (config: AxiosRequestConfig): Promise<AxiosResponse>
  get<T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>
  post<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>
  put<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>
  delete<T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>
  defaults: AxiosRequestConfig
  interceptors: {
    request: { use: (onFulfilled?: any, onRejected?: any) => number }
    response: { use: (onFulfilled?: any, onRejected?: any) => number }
  }
}

/**
 * Build the full URL by appending params as query string.
 */
function buildUrl(url: string, params?: Record<string, any>): string {
  if (!params || Object.keys(params).length === 0) return url

  const queryString = Object.entries(params)
    .filter(([_, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&')

  if (!queryString) return url
  const separator = url.includes('?') ? '&' : '?'
  return `${url}${separator}${queryString}`
}

/**
 * Merge headers, ensuring Content-Type is set for POST with object data.
 */
function normalizeHeaders(data: any, headers?: Record<string, string>): Record<string, string> {
  const merged = { ...headers }
  if (data && typeof data === 'object' && !merged['Content-Type']) {
    merged['Content-Type'] = 'application/json'
  }
  return merged
}

/**
 * Serialize data based on Content-Type.
 */
function serializeData(data: any, headers?: Record<string, string>): any {
  if (!data) return data
  const contentType = headers?.['Content-Type'] ?? ''
  if (typeof data === 'string') return data
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.entries(data)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&')
  }
  // Default: JSON
  return JSON.stringify(data)
}

/**
 * Create an axios-compatible instance backed by zplayer's HttpClient.
 *
 * @param httpClient - The injected HttpClient instance
 * @param defaults - Default config applied to every request
 */
export function createAxiosShim(httpClient: HttpClient, defaults: AxiosRequestConfig = {}): AxiosInstance {
  // Interceptor support (simplified: stored but not deeply integrated)
  const requestInterceptors: Array<{ onFulfilled?: any; onRejected?: any }> = []
  const responseInterceptors: Array<{ onFulfilled?: any; onRejected?: any }> = []

  async function request(config: AxiosRequestConfig): Promise<AxiosResponse> {
    const mergedConfig = { ...defaults, ...config }
    const method = (mergedConfig.method ?? 'GET').toUpperCase()
    const url = buildUrl(mergedConfig.url ?? '', mergedConfig.params)
    const headers = normalizeHeaders(mergedConfig.data, mergedConfig.headers)
    const data = serializeData(mergedConfig.data, headers)

    // Run request interceptors
    let finalConfig = { ...mergedConfig, url, headers, data }
    for (const interceptor of requestInterceptors) {
      if (interceptor.onFulfilled) {
        finalConfig = interceptor.onFulfilled(finalConfig)
      }
    }

    try {
      let response: HttpResponse

      if (method === 'GET') {
        response = await httpClient.request({
          url: finalConfig.url,
          method: 'GET',
          headers: finalConfig.headers,
          timeout: finalConfig.timeout,
        })
      } else {
        // POST, PUT, DELETE, etc. — HttpClient.request accepts any method string
        response = await httpClient.request({
          url: finalConfig.url,
          method: method,
          data: finalConfig.data,
          headers: finalConfig.headers,
          timeout: finalConfig.timeout,
        })
      }

      const axiosResponse: AxiosResponse = {
        data: response.data,
        status: response.statusCode,
        statusText: response.statusCode >= 200 && response.statusCode < 300 ? 'OK' : 'Error',
        headers: {},
        config: mergedConfig,
      }

      // Run response interceptors
      let finalResponse = axiosResponse
      for (const interceptor of responseInterceptors) {
        if (interceptor.onFulfilled) {
          finalResponse = interceptor.onFulfilled(finalResponse)
        }
      }

      return finalResponse
    } catch (error: any) {
      // Run response error interceptors
      for (const interceptor of responseInterceptors) {
        if (interceptor.onRejected) {
          return interceptor.onRejected(error)
        }
      }
      throw error
    }
  }

  // Create the axios-compatible function
  const axiosInstance = function (config: AxiosRequestConfig): Promise<AxiosResponse> {
    return request(config)
  } as AxiosInstance

  // HTTP method shortcuts
  axiosInstance.get = function <T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
    return request({ ...config, url, method: 'GET' })
  }

  axiosInstance.post = function <T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
    return request({ ...config, url, data, method: 'POST' })
  }

  axiosInstance.put = function <T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
    return request({ ...config, url, data, method: 'PUT' })
  }

  axiosInstance.delete = function <T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
    return request({ ...config, url, method: 'DELETE' })
  }

  // Defaults
  axiosInstance.defaults = {
    headers: {
      common: {},
      get: {},
      post: {},
    },
    timeout: 10000,
    ...defaults,
  }

  // Interceptors (basic support — most plugins don't use these, but MusicFree's runtime defines them)
  axiosInstance.interceptors = {
    request: {
      use: (onFulfilled?: any, onRejected?: any) => {
        requestInterceptors.push({ onFulfilled, onRejected })
        return requestInterceptors.length - 1
      },
    },
    response: {
      use: (onFulfilled?: any, onRejected?: any) => {
        responseInterceptors.push({ onFulfilled, onRejected })
        return responseInterceptors.length - 1
      },
    },
  }

  return axiosInstance
}

export type { AxiosRequestConfig, AxiosResponse, AxiosInstance }
