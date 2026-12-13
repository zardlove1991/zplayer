/**
 * Shared utilities for novel adapters that need HTML parsing.
 */
// 精确模块而非 @zplayer/shared/core barrel：后者带 abort-shim / persist-migrations
// 副作用，会把 cli-kit（esbuild gate-2）拖进 Not-App 模块图（同音乐步的做法）。
import { http } from '../../core/http'

// ─── HTTP helpers ──────────────────────────────────────────

export interface FetchOptions {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  data?: any
  timeout?: number
  /** 最大重试次数（默认 2），仅对网络错误重试 */
  retries?: number
}

/** 判断错误是否值得重试（网络超时、DNS 失败、连接重置等瞬态错误） */
function isRetryableError(e: unknown): boolean {
  const msg = (e as Error)?.message || ''
  return /timeout|ENOTFOUND|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|aborted|network|socket hang up/i.test(msg)
}

/** 延时工具 */
function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

/** Fetch a page and return its text content. */
export async function fetchText(url: string, options?: FetchOptions): Promise<string> {
  const maxRetries = options?.retries ?? 2
  let lastError: unknown

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await http<string>({
        url,
        method: options?.method || 'GET',
        headers: options?.headers,
        data: options?.data,
        timeout: options?.timeout || 15000,
      })
      // HTTP 错误状态直接抛：404（路径死亡/站点变身）/403（反爬）/5xx（限流）的 HTML
      // 响应对规则解析毫无价值——当数据用只会静默解析出 0 结果，失败还不可感知
      // （熔断/健康检测/跨源兜底全瞎）。三端实现都填 statusCode，undefined 时 >= 判定自然放行。
      if (resp.statusCode >= 400) {
        throw new Error(`HTTP ${resp.statusCode}`)
      }
      if (typeof resp.data === 'string')
        return resp.data
      return String(resp.data)
    }
    catch (e) {
      lastError = e
      // 最后一次尝试或不可重试的错误 → 直接抛
      if (attempt >= maxRetries || !isRetryableError(e))
        throw e
      // 指数退避：500ms → 1000ms → 2000ms
      const delay = 500 * 2 ** attempt
      await sleep(delay)
    }
  }

  throw lastError
}

/** Fetch JSON from a URL. */
export async function fetchJSON<T = any>(url: string, options?: FetchOptions): Promise<T> {
  const resp = await http<T>({
    url,
    method: options?.method || 'GET',
    headers: {
      Accept: 'application/json, text/plain, */*',
      ...options?.headers,
    },
    data: options?.data,
    timeout: options?.timeout || 15000,
  })
  return resp.data
}

// ─── HTML / string helpers ─────────────────────────────────

/** Strip all HTML tags from a string. */
export function stripTags(html: string): string {
  if (!html)
    return ''
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
}

/** Clean up whitespace in extracted text. */
export function cleanText(text: string): string {
  if (!text)
    return ''
  return text.replace(/\s+/g, ' ').trim()
}

/** 清洗小说简介：剥离残留 HTML 标签（如误入正文的 <meta>/<img> 片段）并折叠空白。 */
export function sanitizeDescription(text: string): string {
  // 先解码实体（&lt;meta…&gt; → <meta…>）再剥标签，兼容「转义形式」和「真实标签」两种残留
  return cleanText(stripTags(decodeHTMLEntities(text)))
}

/** Decode common HTML entities. */
export function decodeHTMLEntities(text: string): string {
  if (!text)
    return ''
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}

/** Get a meta[property] content value. */
export function metaProperty(html: string, property: string): string {
  const re = new RegExp(`<meta[^>]*property=["']${escapeRegex(property)}["'][^>]*content=["']([^"']*)["']`, 'i')
  let m = re.exec(html)
  if (!m) {
    const re2 = new RegExp(`<meta[^>]*content=["']([^"']*)["'][^>]*property=["']${escapeRegex(property)}["']`, 'i')
    m = re2.exec(html)
  }
  return m ? decodeHTMLEntities(m[1]) : ''
}

/** Escape a string for use in RegExp. */
export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
