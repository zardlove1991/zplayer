// packages/shared/src/core/http-error.ts
// 类型化 HTTP 错误（设计：docs/STREMIO-STUDY-DETAIL-DESIGN.md §4）。
// 形态刻意选「Error 子类 + kind 判别字段」而非裸判别联合对象：
// 全仓现存 catch 要么吞异常要么读 (e as Error).message——instanceof Error 必须成立才能零破坏。
// 判定诚实度约定：只标机器可可靠判定的 kind；判不了的归 network 并把原始错误文本留进 raw，
// 宁可 kind 粗也不要错误的 kind（AGENTS「request:fail 无具体原因」教训的类型化收口）。

// 'body-too-large'：客户端设了响应体读取上限且已超出（目前只有 CLI 的 MCP 进程会设）。
// 与 network 分开是为了不被重试——同一个地址再拉一次还是这么大。
export type HttpErrorKind = 'cleartext-blocked' | 'cors' | 'timeout' | 'http' | 'network' | 'body-too-large'

const KIND_HINTS: Record<HttpErrorKind, string> = {
  'cleartext-blocked': 'APP 端明文 HTTP 被系统拦截（ATS/cleartext），改用 https 端点',
  'cors': '跨域被拦（仅浏览器形态）',
  'timeout': '请求超时',
  'http': '上游返回非 2xx',
  'network': '网络失败（DNS/连接失败/原因未知），原始错误文本见末尾',
  'body-too-large': '响应体超过客户端的读取上限',
}

export interface HttpErrorShape {
  kind: HttpErrorKind
  url: string
  /** 仅 kind 'http' 携带 */
  status?: number
  /** 平台原始错误文本（errMsg / TypeError message / 主进程 message），永不丢弃 */
  raw?: string
}

export class HttpError extends Error {
  readonly kind: HttpErrorKind
  readonly url: string
  readonly status?: number
  readonly raw: string

  constructor(shape: HttpErrorShape, message?: string) {
    super(message ?? `[${shape.kind}] ${shape.url}${shape.status != null ? ` (HTTP ${shape.status})` : ''}`)
    this.name = 'HttpError'
    this.kind = shape.kind
    this.url = shape.url
    this.status = shape.status
    this.raw = shape.raw || ''
  }

  /** 未知异常统一兜底为 network（raw 保留原 message）；已是 HttpError 则原样返回。 */
  static from(err: unknown, url: string): HttpError {
    if (isHttpError(err)) return err
    const raw = err instanceof Error ? err.message : String(err)
    return new HttpError({ kind: 'network', url, raw })
  }

  /** 日志一行可判读：{ kind, url, status, raw } */
  toLogObject(): { kind: HttpErrorKind, url: string, status?: number, raw: string } {
    return { kind: this.kind, url: this.url, status: this.status, raw: this.raw }
  }
}

export function isHttpError(err: unknown): err is HttpError {
  return err instanceof HttpError
}

/** 健康检查等 UI 直接拼展示文案用；非 HttpError 兜底返回原 message / String(err)。 */
export function describeHttpError(err: unknown): string {
  if (!isHttpError(err)) {
    return err instanceof Error ? err.message : String(err)
  }
  const status = err.status != null ? ` HTTP ${err.status}` : ''
  const raw = err.raw ? `（${err.raw}）` : ''
  return `[${err.kind}] ${err.url}${status} —— ${KIND_HINTS[err.kind]}${raw}`
}
