// packages/shared/src/core/types.ts
// 跨端 HTTP 抽象接口。mobile/desktop 各自实现，通过 setPlatformHttp() 注入（见 http.ts）。

export interface HttpRequestOptions {
  url: string
  /** 任意 HTTP method（GET/POST/PUT/DELETE/HEAD…）。底层 uni.request / fetch 均支持。 */
  method?: string
  params?: Record<string, any>
  data?: any
  headers?: Record<string, string>
  timeout?: number
  /**
   * UA 敏感请求的显式 User-Agent（如 LRTS /ajax/* 强校验浏览器 UA）。
   * 实现端约定：APP 端 uni.request 自定义 User-Agent header 存在不生效的已知限制
   * （DCloud 问答 #68308），支持的实现应走 plus.net.XMLHttpRequest 显式 setRequestHeader；
   * H5 端浏览器自带 UA（forbidden header 不可设），desktop 端 Electron session 本就是
   * Chromium UA——不支持该字段的实现直接忽略即可。
   */
  userAgent?: string
  /**
   * 跳过 H5 端的 /__proxy/ 代理包装，直连目标（如 api.github.com——原生支持 CORS，
   * 且生产 H5 没有 /__proxy/ 路由）。不支持该字段的实现忽略即可。
   */
  skipProxy?: boolean
  /**
   * 响应体形态。默认 'text'（保持各端既有 JSON/文本嗅探）。
   * 'arraybuffer' 用于二进制响应（EPG `.xml.gz` 等）：data 为 ArrayBuffer 或
   * Uint8Array（各端实现不同，调用方统一走 `decodeEpgText` 这类解码入口）。
   * 不支持该字段的实现忽略即可（退化回 text）。
   */
  responseType?: 'text' | 'arraybuffer'
  /**
   * 响应体大小上限（字节），防失控响应撑爆内存的兜底（P4 发布门槛「64MiB 窄化」，
   * ADR 0004 第 9 条）。只有 Tauri Rust http_fetch 消费该字段：缺省 8MiB（防失控
   * 兜底），调用方按载荷形态显式放宽（EPG gz 数 MB~数十 MB 显式 64MiB）；硬顶
   * 64MiB。其他端实现（uni.request / Electron IPC / TV fetch）忽略该字段即可。
   */
  maxBodyBytes?: number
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

/** 流式请求参数（OpenAI SSE 等场景）。 */
export interface HttpStreamRequestOptions {
  url: string
  method?: 'GET' | 'POST'
  data?: any
  headers?: Record<string, string>
  timeout?: number
  /** 中断信号（用户停止时触发） */
  signal?: AbortSignal
}

/** 流式请求回调。onChunk 交付原始响应文本片段（可能跨行，由调用方自行按行解析）。 */
export interface HttpStreamHandlers {
  onChunk: (chunk: string) => void
  /** 正常结束（HTTP 2xx 且响应读完） */
  onDone: () => void
  /** 出错 / 中断 / 非 2xx */
  onError: (err: Error) => void
}

/** 流式请求句柄，用于主动中断。 */
export interface HttpStreamRequest {
  abort(): void
}

// proxyUrl / proxyResourceUrl 独立于 HttpClient（现状是顶层函数）。
// mobile 依赖 process.env.UNI_PLATFORM（H5 走 /__proxy/ 代理绕 CORS），desktop 原样返回（Electron session.webRequest 绕 CORS）。
export interface PlatformHttp {
  client: HttpClient
  proxyUrl(url: string): string
  proxyResourceUrl(url: string): string
  /**
   * 可选的流式传输层。AI 聊天 SSE 等需要增量读响应体时使用；
   * 未实现时上层（shared/ai）自动降级为非流式一次性返回。
   */
  streamRequest?(options: HttpStreamRequestOptions, handlers: HttpStreamHandlers): HttpStreamRequest | undefined
}
