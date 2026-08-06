/**
 * 笔趣阁 (biquga.com) novel adapter — HTML crawling.
 *
 * biquga.com 与 biquge345 模板完全不同：
 *   书页: https://www.biquga.com/{cid}_{bid}/
 *   章节: https://www.biquga.com/{cid}_{bid}/{ch}.html
 *   章节分页: https://www.biquga.com/{cid}_{bid}/{ch}_{page}.html
 *   目录: https://www.biquga.com/{cid}_{bid}/index_{page}.html
 *   搜索: POST /search.html (s=keyword)，基本不可用（多数查询返回"未找到"），故关闭
 *   正文: `<script>document.writeln(qsbs.bb('base64'))` 混淆，需解码拼接
 *
 * 替代已挂的 biquge345，同作为笔趣阁系备用源。
 */
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import { parse } from 'node-html-parser'
import { fetchText, cleanText, sanitizeDescription } from '../utils'

const BASE_URL = 'https://www.biquga.com'

// bookId 格式：{cid}_{bid}，如 "15_15556"
const BOOK_ID_RE = /^\d+_\d+$/

function bookPath(bookId: string): string {
  return `/${bookId}/`
}

function absUrl(href: string): string {
  if (!href) return ''
  if (href.startsWith('http')) return href
  if (href.startsWith('//')) return `https:${href}`
  return `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`
}

/** base64 -> UTF-8 字符串（跨平台：H5 + APP + Electron） */
function b64Utf8(b64: string): string {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes)
  // fallback: 手动 UTF-8 解码（uni-app APP webview 可能没有 TextDecoder）
  let r = '', i = 0
  while (i < bytes.length) {
    const b0 = bytes[i++]
    let cp: number
    if (b0 < 0x80) { cp = b0 }
    else if ((b0 & 0xe0) === 0xc0) { cp = ((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f) }
    else if ((b0 & 0xf0) === 0xe0) { cp = ((b0 & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f) }
    else { cp = ((b0 & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f) }
    r += String.fromCodePoint(cp)
  }
  return r
}

export class BiqugaAdapter implements INovelAdapter {
  readonly key = 'biquga'
  readonly name = '笔趣阁'
  // biquga 的 /search.html 几乎总是返回"未找到"，不作为搜索源
  readonly capabilities: NovelCapabilities = { search: false, detail: true, read: true, rank: false, category: false }

  async search(_keyword: string): Promise<NovelSearchResult[]> {
    return []
  }

  async getBookDetail(bookId: string): Promise<NovelBook> {
    bookId = bookId?.trim().replace(/^\//, '').replace(/\/$/, '')
    if (!bookId || !BOOK_ID_RE.test(bookId)) throw new Error('biquga: bookId 格式需为 {cid}_{bid}')

    const url = `${BASE_URL}${bookPath(bookId)}`
    const html = await fetchText(url)
    if (!html) throw new Error('biquga: 获取详情页失败')

    const root = parse(html)

    // 标题/作者/简介/封面/分类 从 og: meta 提取
    const title = cleanText(root.querySelector('meta[property="og:title"]')?.getAttribute('content') || '')
      || cleanText(root.querySelector('meta[property="og:novel:book_name"]')?.getAttribute('content') || '')
      || '未知书名'
    const author = cleanText(root.querySelector('meta[property="og:novel:author"]')?.getAttribute('content') || '')
      || '未知作者'
    const description = sanitizeDescription(root.querySelector('meta[property="og:description"]')?.getAttribute('content') || '')
    const category = cleanText(root.querySelector('meta[property="og:novel:category"]')?.getAttribute('content') || '')

    let coverUrl = root.querySelector('meta[property="og:image"]')?.getAttribute('content') || ''
    if (coverUrl && coverUrl.startsWith('/')) coverUrl = `${BASE_URL}${coverUrl}`

    // 目录：从各分页抓取（index_1.html, index_2.html, ...）
    const chapters = await this.fetchAllChapters(bookId, html)

    return {
      site: this.key,
      bookId,
      title,
      author,
      description,
      coverUrl,
      tags: category ? [category] : [],
      sourceUrl: url,
      chapters,
      totalPages: 1,
    }
  }

  /** 后台预加载所有目录分页 */
  async preloadAllChapters(bookId: string): Promise<NovelChapter[]> {
    const url = `${BASE_URL}${bookPath(bookId)}`
    const html = await fetchText(url)
    if (!html) return []
    return this.fetchAllChapters(bookId, html)
  }

  private async fetchAllChapters(bookId: string, firstPageHtml: string): Promise<NovelChapter[]> {
    const chapters: NovelChapter[] = []
    const seen = new Set<string>()

    // 解析首页目录
    const root = parse(firstPageHtml)
    const maxPage = this.extractMaxIndexPage(root)

    // 抓所有分页
    for (let p = 1; p <= maxPage; p++) {
      const pageHtml = p === 1 ? firstPageHtml : await fetchText(`${BASE_URL}/${bookId}/index_${p}.html`)
      if (!pageHtml) break

      const pageRoot = p === 1 ? root : parse(pageHtml)
      // 章节链接：/{cid}_{bid}/{num}.html
      const chapterRe = new RegExp(`/${bookId.replace(/\//g, '\\/')}/(\\d+)\\.html$`)

      for (const a of pageRoot.querySelectorAll('a')) {
        const href = a.getAttribute('href') || ''
        const m = href.match(chapterRe)
        if (!m) continue
        const cid = m[1]
        if (seen.has(cid)) continue
        const chTitle = cleanText(a.textContent || '')
        if (!chTitle) continue
        seen.add(cid)
        chapters.push({ id: cid, title: chTitle, url: absUrl(href) })
      }

      if (p < maxPage) {
        // 透传限流：每页间隔 100ms
        await new Promise(r => setTimeout(r, 100))
      }
    }

    return chapters
  }

  private extractMaxIndexPage(root: ReturnType<typeof parse>): number {
    let max = 1
    for (const a of root.querySelectorAll('a')) {
      const href = a.getAttribute('href') || ''
      const m = href.match(/index_(\d+)\.html$/)
      if (m) {
        const n = Number(m[1])
        if (n > max) max = n
      }
    }
    return max
  }

  async getChapterContent(_bookId: string, _chapterId: string, chapterUrl?: string): Promise<string> {
    if (!chapterUrl) throw new Error('biquga: chapter URL is required')

    const html = await fetchText(chapterUrl)
    if (!html) throw new Error('biquga: 获取章节失败')

    // 内容在 script 里：document.writeln(qsbs.bb('base64'))
    const root = parse(html)
    const scripts = root.querySelectorAll('script')
    const parts: string[] = []

    for (const s of scripts) {
      const text = s.textContent || ''
      // 匹配 qsbs.bb('...') 调用，提取 base64 字符串
      const matches = text.matchAll(/qsbs\.bb\('([^']*)'\)/g)
      for (const m of matches) {
        try {
          const decoded = b64Utf8(m[1])
          // qsbs.bb 解码结果是 HTML（含 <p> 标签），提取纯文本
          const textContent = parse(decoded).textContent || ''
          if (textContent.trim()) parts.push(textContent.trim())
        }
        catch {
          // 解码失败，跳过
        }
      }
    }

    if (!parts.length) throw new Error('biquga: 章节内容为空')

    // 按空行分段，过滤广告行
    const lines = parts.join('\n')
      .split('\n')
      .map(l => l.trim())
      .filter(l => !!l && !/biquga|笔趣阁小说网|请收藏.*本站/.test(l))

      
    if (!lines.length) throw new Error('biquga: 章节内容为空')
    return lines.join('\n')
  }
}
