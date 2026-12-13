/**
 * Shared utilities for comic adapters that need HTML parsing.
 *
 * 与 novel adapters/utils 对齐（fetchText/fetchJSON 带重试），另加漫画特有的
 * 内嵌 script JSON 提取助手（looseJsonParse / extractScriptJson / getByPath）：
 * 部分漫画站正文图集不在 DOM <img> 里，而是挂在 window.<var>={...} 的裸 JS 对象上
 * （key 无引号、!0/!1、尾逗号、数字后缀 e3 等，不能直接 JSON.parse）。
 */
// 精确模块而非 @zplayer/shared/core barrel：后者带 abort-shim / persist-migrations
// 副作用，会把 cli-kit（esbuild gate-2）拖进 Not-App 模块图（novel utils 同款改法）。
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

/** 清洗简介：剥离残留 HTML 标签并折叠空白。 */
export function sanitizeDescription(text: string): string {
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

// ─── 内嵌 script JSON 助手（漫画正文图集） ──────────────────

/**
 * 从 HTML 中提取 `window.<varName>=<裸 JS 对象>` 的花括号区间。
 *
 * 为什么不能用正则：目标 script 常是「多赋值」形式
 *   window.$definitions={...},window.comicInfo={...},window.hideguide="false"
 * 非贪婪 `{...}</script>` 无法确定对象结束位置。这里从起点 `{` 开始逐字符
 * 扫描花括号深度（跳过字符串与转义），遇到深度 0 的 `}` 即截取。
 */
export function extractScriptJson(html: string, varName: string): string {
  const marker = `window.${varName}=`
  const start = html.indexOf(marker)
  if (start < 0) return ''
  const objStart = html.indexOf('{', start + marker.length)
  if (objStart < 0) return ''

  let depth = 0
  let inStr = false
  let esc = false
  for (let i = objStart; i < html.length; i++) {
    const ch = html[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') {
      inStr = true
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return html.slice(objStart, i + 1)
    }
  }
  return ''
}

/**
 * 解析「裸 JS 对象」为普通对象：
 *   - `!0` / `!1` → true / false
 *   - 尾逗号 `,}` / `,]` 删除
 *   - 未加引号的 key 补引号
 *   - 单引号字符串转双引号
 * JSON.parse 本身接受数字指数形式（如 1733367604e3），无需额外处理。
 */
export function looseJsonParse<T = any>(str: string): T {
  const cleaned = str
    .replace(/!0\b/g, 'true')
    .replace(/!1\b/g, 'false')
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
    .replace(/'/g, '"')
  return JSON.parse(cleaned) as T
}

/** 点分隔路径取值：getByPath({ a: { b: [1, 2] } }, 'a.b') → [1, 2]。 */
export function getByPath(obj: any, path: string): any {
  if (!obj || !path) return undefined
  return path.split('.').reduce<any>((acc, key) => (acc == null ? undefined : acc[key]), obj)
}
