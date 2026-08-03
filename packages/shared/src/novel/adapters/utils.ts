/**
 * Shared utilities for novel adapters that need HTML parsing.
 */
import { http } from '@zplayer/shared/core'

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
