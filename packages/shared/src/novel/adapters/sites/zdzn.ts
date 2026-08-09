/**
 * 笔趣阁 (zdzn.net) novel adapter — pure HTML crawling.
 *
 * 备用适配器：搜索 /api/search 接口被 JS 混淆（vw/abw/.../sign 字段）+ 限速，
 * 桌面端无法直接复用。仅实现 detail + read，搜索交给主适配器（biquge1），
 * 用户从书架/历史/榜单点进来直接进详情页。
 *
 * 站点结构：
 *   书页: GET https://www.zdzn.net/xiaoshuo/{cid}/{bid}/        （含目录）
 *   章节: GET https://www.zdzn.net/xiaoshuo/{cid}/{bid}/{ch}.html （正文 <div id="htmlContent"><p>...</p></div>）
 */
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import { parse } from 'node-html-parser'
import { fetchText, cleanText, sanitizeDescription } from '../utils'

const BASE_URL = 'https://www.zdzn.net'

// bookId 形如 "15/15707" —— 顶层分类 + 小说 ID，章节 "{cid}/{bid}/{ch}.html" 形如 "15/15707/11673123"
const BOOK_RE = /^\d+\/\d+$/

function absUrl(href: string): string {
  if (!href) return ''
  if (href.startsWith('http')) return href
  if (href.startsWith('//')) return `https:${href}`
  return `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`
}

export class ZdznAdapter implements INovelAdapter {
  readonly key = 'zdzn'
  readonly origin = BASE_URL
  readonly name = '笔趣阁 ZD'
  readonly capabilities: NovelCapabilities = { search: false, detail: true, read: true, rank: false, category: false }

  // 不实现 search：站点 /api/search 要 JS 生成的 30+ 混淆字段 + 3s 限速，
  // 桌面端 Node 环境复现不了。搜索走 biquge1，详情/阅读走 zdzn 兜底。

  async getBookDetail(bookId: string): Promise<NovelBook> {
    bookId = bookId?.trim().replace(/^\//, '').replace(/\/$/, '')
    if (!bookId || !BOOK_RE.test(bookId)) throw new Error('zdzn: invalid bookId (expect "cid/bid")')

    const url = `${BASE_URL}/xiaoshuo/${bookId}/`
    const html = await fetchText(url)
    if (!html) throw new Error('zdzn: 获取详情页失败')

    const root = parse(html)

    // 标题：<meta property="og:novel:book_name"> 内容
    const title = (() => {
      const m = html.match(/<meta[^>]*property=["']og:novel:book_name["'][^>]*content=["']([^"']*)["']/i)
      if (m) return cleanText(m[1])
      return cleanText(root.querySelector('h1')?.textContent || root.querySelector('.title')?.textContent || '')
    })() || '未知书名'

    const author = (() => {
      const m = html.match(/<meta[^>]*property=["']og:novel:author["'][^>]*content=["']([^"']*)["']/i)
      return m ? sanitizeDescription(m[1]) : ''
    })() || ''

    const description = (() => {
      const m = html.match(/<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']*)["']/i)
      return m ? sanitizeDescription(m[1]) : ''
    })()

    let coverUrl = (() => {
      const m = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']*)["']/i)
      return m ? m[1] : ''
    })()
    if (coverUrl && coverUrl.startsWith('//')) coverUrl = `https:${coverUrl}`
    else if (coverUrl && !coverUrl.startsWith('http')) coverUrl = `${BASE_URL}${coverUrl.startsWith('/') ? '' : '/'}${coverUrl}`

    // 目录：详情页里 <a href="/xiaoshuo/{cid}/{bid}/{ch}.html"> 形
    const chapters: NovelChapter[] = []
    const seen = new Set<string>()
    for (const a of root.querySelectorAll('a[href*="/xiaoshuo/"]')) {
      const href = a.getAttribute('href') || ''
      const m = href.match(/\/(\d+)\/(\d+)\/(\d+)\.html$/)
      if (!m || `${m[1]}/${m[2]}` !== bookId) continue
      const cid = m[3]
      if (seen.has(cid)) continue
      const chTitle = cleanText(a.textContent || '')
      if (!chTitle) continue
      seen.add(cid)
      chapters.push({ id: cid, title: chTitle, url: absUrl(href) })
    }

    return {
      site: this.key,
      bookId,
      title,
      author,
      description,
      coverUrl,
      tags: [],
      sourceUrl: url,
      chapters,
    }
  }

  async getChapterContent(_bookId: string, _chapterId: string, chapterUrl?: string): Promise<string> {
    if (!chapterUrl) throw new Error('zdzn: chapter URL is required')

    const html = await fetchText(chapterUrl)
    if (!html) throw new Error('zdzn: 获取章节失败')

    // 正文：<div id="htmlContent"><p>...</p></div>，每段 <p>
    const root = parse(html)
    const box = root.querySelector('#htmlContent')
    if (!box) throw new Error('zdzn: 正文 #htmlContent 未找到')

    const paragraphs = box.querySelectorAll('p')
      .map(p => cleanText(p.textContent || ''))
      .filter(l => !!l && !/zdzn|笔趣阁|本页/.test(l))

    if (!paragraphs.length) throw new Error('zdzn: 章节内容为空')
    return paragraphs.join('\n')
  }
}
