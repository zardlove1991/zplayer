/**
 * 笔趣阁345 (biquge345.com) novel adapter — pure HTML crawling.
 *
 * 移植自 go-novel-dl/internal/site/biquge345.go，DOM 解析用 node-html-parser
 * （Go 用 golang.org/x/net/html，选择器口径一致）。
 *
 * 站点结构：
 *   搜索: POST https://www.biquge345.com/s.php  { type=articlename, s=keyword }
 *   书页: https://www.biquge345.com/book/{id}/        （含目录）
 *   章节: https://www.biquge345.com/chapter/{bookId}/{cid}.html
 */
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import { parse } from 'node-html-parser'
import { fetchText, cleanText } from '../utils'

const BASE_URL = 'https://www.biquge345.com'

const BOOK_RE = /\/book\/(\d+)\/?$/
const CHAPTER_RE = /\/chapter\/(\d+)\/(\d+)\.html/

/** 取元素 innerHTML，把 <br>/</p> 转成换行后再提取纯文本（保留段落分行） */
function textWithBreaks(el: { innerHTML?: string } | null): string {
  if (!el) return ''
  const html = (el.innerHTML || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
  return parse(html).textContent || ''
}

/** 规范化为绝对 URL */
function absUrl(href: string): string {
  if (!href) return ''
  if (href.startsWith('http')) return href
  if (href.startsWith('//')) return `https:${href}`
  return `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`
}

export class Biquge345Adapter implements INovelAdapter {
  readonly key = 'biquge345'
  readonly name = '笔趣阁345'
  readonly capabilities: NovelCapabilities = { search: true, detail: true, read: true, rank: false }

  async search(keyword: string): Promise<NovelSearchResult[]> {
    keyword = keyword?.trim()
    if (!keyword) return []

    // POST 表单搜索；uni.request 按 Content-Type 自动序列化 data
    const html = await fetchText(`${BASE_URL}/s.php`, {
      method: 'POST',
      data: { type: 'articlename', s: keyword },
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    if (!html) return []

    const root = parse(html)
    const results: NovelSearchResult[] = []
    const seen = new Set<string>()

    // <ul class="search"><li>... 跳过 <li class="fen">（分页/分隔项）
    for (const li of root.querySelectorAll('ul.search li')) {
      if (li.classList.contains('fen')) continue
      const a = li.querySelector('.name a')
      if (!a) continue
      const href = a.getAttribute('href') || ''
      const m = href.match(BOOK_RE)
      if (!m) continue
      const bookId = m[1]
      if (seen.has(bookId)) continue
      seen.add(bookId)

      results.push({
        site: this.key,
        bookId,
        title: cleanText(a.textContent || ''),
        author: cleanText(li.querySelector('.zuo a')?.textContent || ''),
        coverUrl: '',
        latestChapter: cleanText(li.querySelector('.jie a')?.textContent || ''),
        url: `${BASE_URL}/book/${bookId}/`,
      })
    }
    return results
  }

  async getBookDetail(bookId: string): Promise<NovelBook> {
    bookId = bookId?.trim().replace(/^\//, '').replace(/\/$/, '')
    if (!bookId) throw new Error('biquge345: bookId is required')

    const url = `${BASE_URL}/book/${bookId}/`
    const html = await fetchText(url)
    if (!html) throw new Error('biquge345: 获取详情页失败')

    const root = parse(html)

    const title = cleanText(root.querySelector('.right_border h1')?.textContent || '') || '未知书名'
    const author = cleanText(root.querySelector('.x1 a')?.textContent || '') || '未知作者'
    const description = cleanText(root.querySelector('.x3')?.textContent || '')

    let coverUrl = root.querySelector('.zhutu img')?.getAttribute('src') || ''
    if (coverUrl && !coverUrl.startsWith('http'))
      coverUrl = coverUrl.startsWith('//') ? `https:${coverUrl}` : `${BASE_URL}${coverUrl}`

    // 目录内联在书页 .info 容器里；按 /chapter/{bookId}/{cid}.html 过滤章节链接
    const chapters: NovelChapter[] = []
    const seen = new Set<string>()
    for (const a of root.querySelectorAll('.info a')) {
      const href = a.getAttribute('href') || ''
      const m = href.match(CHAPTER_RE)
      if (!m || m[1] !== bookId) continue
      const cid = m[2]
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
    if (!chapterUrl) throw new Error('biquge345: chapter URL is required')

    const html = await fetchText(chapterUrl)
    if (!html) throw new Error('biquge345: 获取章节失败')

    const root = parse(html)
    const txt = root.querySelector('#txt')
    if (!txt) throw new Error('biquge345: 正文容器 #txt 未找到')

    // cleanLooseTexts：换行切分、去空行；isBiquge345Ad：空行 / 含 biquge345 / 笔趣阁小说网
    const lines = textWithBreaks(txt)
      .split('\n')
      .map(l => l.trim())
      .filter(l => !!l && !/biquge345|笔趣阁小说网/.test(l))

    if (!lines.length) throw new Error('biquge345: 章节内容为空')
    return lines.join('\n')
  }
}
