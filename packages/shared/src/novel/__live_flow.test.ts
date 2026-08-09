/**
 * TEMP diagnostic: full flow (search -> detail -> content) for all novel sources.
 * Uses desktop-equivalent Node fetch (GBK re-encode + charset detection).
 */
import { it } from 'vitest'
import { setPlatformHttp } from '../core'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../core'
import { Biquge1Adapter } from './adapters/sites/biquge1'
import { ZdznAdapter } from './adapters/sites/zdzn'
import { FsshuAdapter } from './adapters/sites/fsshu'
import { RuleBasedAdapter } from './adapters/sites/rule-based'
import { builtInRules } from './adapters/rules'
import iconv from 'iconv-lite'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'

function decodeBuffer(buf: ArrayBuffer, contentType: string): string {
  let charset = ''
  const ctMatch = /charset=["']?([^"';\s>]+)/i.exec(contentType || '')
  if (ctMatch) charset = ctMatch[1]
  if (!charset || /^utf-?8$/i.test(charset)) {
    const head = Buffer.from(buf).subarray(0, 2048).toString('latin1')
    const metaMatch = /<meta[^>]+charset=["']?([^"'\s;>]+)/i.exec(head)
    if (metaMatch && !/^utf-?8$/i.test(metaMatch[1])) charset = metaMatch[1]
  }
  if (!charset || /^utf-?8$/i.test(charset)) return Buffer.from(buf).toString('utf-8')
  try { return new TextDecoder(charset).decode(buf) }
  catch { return Buffer.from(buf).toString('utf-8') }
}

class DesktopFetchClient implements HttpClient {
  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    const isPost = (options.method || 'GET') === 'POST'
    const headers: Record<string, string> = { 'User-Agent': UA, ...(options.headers || {}) }
    let body: string | undefined
    if (isPost && options.data !== undefined && options.data !== null) {
      body = typeof options.data === 'string' ? options.data : new URLSearchParams(options.data as any).toString()
    }
    // desktop main.js: X-Target-Charset -> re-encode form body
    let sendBody = body
    const targetCharset = headers['X-Target-Charset'] || headers['x-target-charset']
    if (targetCharset && body) {
      delete headers['X-Target-Charset']
      delete headers['x-target-charset']
      const params = new URLSearchParams(body)
      const parts: string[] = []
      for (const [key, value] of params.entries()) {
        const bytes = iconv.encode(value, targetCharset)
        const encoded = Array.from(bytes).map(b => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('')
        parts.push(`${encodeURIComponent(key)}=${encoded}`)
      }
      sendBody = parts.join('&')
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeout || 20000)
    try {
      const resp = await fetch(options.url, { method: isPost ? 'POST' : 'GET', headers, body: sendBody, signal: controller.signal, redirect: 'follow' })
      const buf = await resp.arrayBuffer()
      const text = decodeBuffer(buf, resp.headers.get('content-type') || '')
      let data: any = text
      const trimmed = text.trim()
      if ((resp.headers.get('content-type') || '').includes('application/json')) { try { data = JSON.parse(text) } catch {} }
      else if (trimmed.startsWith('{') || trimmed.startsWith('[')) { try { data = JSON.parse(trimmed) } catch {} }
      return { data: data as T, statusCode: resp.status }
    }
    finally { clearTimeout(timer) }
  }
  async get<T = any>(url: string, opts?: any): Promise<T> { return (await this.request<T>({ url, method: 'GET', ...opts })).data }
  async post<T = any>(url: string, data?: any, opts?: any): Promise<T> { return (await this.request<T>({ url, method: 'POST', data, ...opts })).data }
}

setPlatformHttp({ client: new DesktopFetchClient(), proxyUrl: (u: string) => u, proxyResourceUrl: (u: string) => u || '' })

const adapters: Array<{ key: string; name: string; adapter: any }> = [
  ...['biquge1', 'zdzn', 'fsshu'].map((k, i) => ({ key: k, name: k, adapter: [new Biquge1Adapter(), new ZdznAdapter(), new FsshuAdapter()][i] })),
  ...builtInRules.map(r => ({ key: r.origin.replace(/^https?:\/\//, '').replace(/[./]/g, '_').replace(/_+$/, ''), name: r.name, adapter: new RuleBasedAdapter(r) })),
]

it('full flow all sources', { timeout: 900000 }, async () => {
  const results: Array<Record<string, any>> = []
  for (const { key, name, adapter } of adapters) {
    const row: Record<string, any> = { key, name }
    try {
      if (adapter.capabilities?.search) {
        const found = await adapter.search('斗破苍穹')
        row.search = found.length
        if (found.length) {
          row.firstBook = { title: found[0].title, author: found[0].author, bookId: found[0].bookId }
          try {
            const detail = await adapter.getBookDetail(found[0].bookId)
            row.detail = { title: detail.title, chapters: detail.chapters.length, totalChapters: detail.totalChapters }
            if (detail.chapters.length && adapter.capabilities?.read) {
              const c = detail.chapters[0]
              try {
                const content = await adapter.getChapterContent(detail.bookId, c.id, c.url)
                row.content = content.length
                row.contentHead = content.slice(0, 50).replace(/\s+/g, ' ')
              }
              catch (e) { row.contentError = (e as Error).message }
            }
          }
          catch (e) { row.detailError = (e as Error).message }
        }
      }
      else {
        row.search = 'n/a (no search capability)'
        // still try detail/read for zdzn
        if (adapter.getBookDetail) {
          try {
            const detail = await adapter.getBookDetail('https://www.zdzn.net/book/77777.html')
            row.detail = { title: detail.title, chapters: detail.chapters.length }
          } catch (e) { row.detailError = (e as Error).message }
        }
      }
    }
    catch (e) { row.error = (e as Error).message }
    results.push(row)
    console.log('FLOW', JSON.stringify(row))
  }
  console.log('=== SUMMARY ===')
  for (const r of results) console.log(JSON.stringify(r))
})

