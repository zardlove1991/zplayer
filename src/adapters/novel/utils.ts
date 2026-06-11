/**
 * Shared utilities for novel adapters that need HTML parsing.
 *
 * Uses DOMParser on H5, regex-based extraction on APP where DOMParser
 * is not available.  This gives a unified API across both platforms.
 */
import { http } from '@/api/http'

// ─── platform detection ────────────────────────────────────

const isH5 = typeof window !== 'undefined' && typeof document !== 'undefined'
const hasDOMParser = isH5 && typeof DOMParser !== 'undefined'

// ─── HTTP helpers ──────────────────────────────────────────

export interface FetchOptions {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  data?: any
  timeout?: number
}

/** Fetch a page and return its text content. */
export async function fetchText(url: string, options?: FetchOptions): Promise<string> {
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

// ─── HTML parsing (H5: DOMParser / APP: regex fallback) ────

export interface HtmlNode {
  type: 'element' | 'text'
  tag?: string
  attrs?: Record<string, string>
  children?: HtmlNode[]
  text?: string
}

/**
 * Extract text content from HTML using platform-appropriate method.
 * On H5 uses DOMParser; on APP uses regex stripping.
 */
export function extractText(html: string): string {
  if (!html)
    return ''
  if (hasDOMParser) {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      return (doc.body?.textContent || '').replace(/\s+/g, ' ').trim()
    }
    catch {}
  }
  // Fallback: strip tags with regex
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Extract paragraphs from HTML content — split by <p> and <br> tags.
 * Returns cleaned text lines.
 */
export function extractParagraphs(html: string): string[] {
  if (!html)
    return []

  // Replace <br> variants with newline placeholder
  const normalized = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')

  if (hasDOMParser) {
    try {
      const doc = new DOMParser().parseFromString(normalized, 'text/html')
      const paragraphs: string[] = []
      for (const p of doc.querySelectorAll('p')) {
        const text = (p.textContent || '').trim()
        if (text)
          paragraphs.push(text)
      }
      if (paragraphs.length > 0)
        return paragraphs
    }
    catch {}
  }

  // Regex fallback: split by <p>...</p>
  const results: string[] = []
  const pRegex = /<p[^>]*>([\s\S]*?)<\/p>/gi
  let match: RegExpExecArray | null
  while ((match = pRegex.exec(normalized)) !== null) {
    const text = stripTags(match[1]).trim()
    if (text)
      results.push(text)
  }
  if (results.length > 0)
    return results

  // Last resort: strip all tags and split by lines
  return stripTags(normalized)
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
}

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

// ─── Regex-based HTML helpers (for APP where no DOM) ───────

/** Get attribute value from the first element matching a regex pattern. */
export function matchAttr(html: string, tagPattern: string, attr: string): string {
  const re = new RegExp(`<${tagPattern}[^>]*?\\s${attr}=["']([^"']*)["']`, 'i')
  const m = re.exec(html)
  return m ? decodeHTMLEntities(m[1]) : ''
}

/** Get the text content of the first matching element by class. */
export function textByClass(html: string, className: string): string {
  const re = new RegExp(`<[^>]*class=["'][^"']*\\b${escapeRegex(className)}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/\\w+>`, 'i')
  const m = re.exec(html)
  return m ? cleanText(stripTags(m[1])) : ''
}

/** Get the text content of the first <h1>, <h2>, etc. */
export function textByTag(html: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i')
  const m = re.exec(html)
  return m ? cleanText(stripTags(m[1])) : ''
}

/** Get a meta[property] content value. */
export function metaProperty(html: string, property: string): string {
  const re = new RegExp(`<meta[^>]*property=["']${escapeRegex(property)}["'][^>]*content=["']([^"']*)["']`, 'i')
  let m = re.exec(html)
  if (!m) {
    // Try reversed attribute order
    const re2 = new RegExp(`<meta[^>]*content=["']([^"']*)["'][^>]*property=["']${escapeRegex(property)}["']`, 'i')
    m = re2.exec(html)
  }
  return m ? decodeHTMLEntities(m[1]) : ''
}

/** Extract all links (<a href="...">text</a>) matching a regex filter. */
export function extractLinks(html: string, hrefFilter?: RegExp): Array<{ href: string, text: string }> {
  const results: Array<{ href: string, text: string }> = []
  const re = /<a[^>]*\shref=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const href = decodeHTMLEntities(match[1])
    const text = cleanText(stripTags(match[2]))
    if (!hrefFilter || hrefFilter.test(href)) {
      results.push({ href, text })
    }
  }
  return results
}

/** Extract all img src attributes. */
export function extractImgSrc(html: string): string {
  const re = /<img[^>]*\s(?:data-original|data-src|src)=["']([^"']*)["']/i
  const m = re.exec(html)
  return m ? decodeHTMLEntities(m[1]) : ''
}

// ─── String helpers ────────────────────────────────────────

/** Clean up whitespace in extracted text. */
export function cleanText(text: string): string {
  if (!text)
    return ''
  return text.replace(/\s+/g, ' ').trim()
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

/** Normalize URL — prepend protocol if needed. */
export function normalizeUrl(url: string, base?: string): string {
  if (!url)
    return ''
  url = url.trim()
  if (url.startsWith('//'))
    url = `https:${url}`
  if (!url.startsWith('http') && base) {
    const b = base.replace(/\/+$/, '')
    url = url.startsWith('/') ? `${b}${url}` : `${b}/${url}`
  }
  return url
}

/** Escape a string for use in RegExp. */
export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
