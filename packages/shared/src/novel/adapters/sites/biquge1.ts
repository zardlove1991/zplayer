/**
 * 笔趣阁 (biquge1.com) novel adapter — pure HTML crawling.
 *
 * 替代原 biquge345（站点已挂：Cloudflare CDN IP 被 GFW 间歇封锁 + DNS 污染）。
 * biquge1.com 是杰奇 CMS 皮肤搜索结构（同 fsshu 网），结构稳定、无反爬、内容直出。
 *
 * 站点结构：
 *   搜索: GET  https://www.biquge1.com/search.php?q={keyword}&p=1
 *   书页: GET  https://www.biquge1.com/{cid}/{bid}/            （含目录）
 *   章节: GET  https://www.biquge1.com/{cid}/{bid}/{ch}.html   （正文 <article class="font_max">）
 */
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import { parse } from 'node-html-parser'
import { fetchText, cleanText } from '../utils'

const BASE_URL = 'https://www.biquge1.com'

// 详情页 href 形如 /43/43715/、章节 href 形如 /43/43715/711353.html
const BOOK_RE = /\/(\d+)\/(\d+)\/?$/
const CHAPTER_RE = /\/(\d+)\/(\d+)\/(\d+)\.html$/

function absUrl(href: string): string {
  if (!href) return ''
  if (href.startsWith('http')) return href
  if (href.startsWith('//')) return `https:${href}`
  return `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`
}

function textWithBreaks(el: { innerHTML?: string } | null): string {
  if (!el) return ''
  const html = (el.innerHTML || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
  return parse(html).textContent || ''
}

export class Biquge1Adapter implements INovelAdapter {
  readonly key = 'biquge1'
  readonly name = '笔趣阁'
  readonly capabilities: NovelCapabilities = { search: true, detail: true, read: true, rank: false }

  async search(keyword: string): Promise<NovelSearchResult[]> {
    keyword = keyword?.trim()
    if (!keyword) return []

    const html = await fetchText(`${BASE_URL}/search.php?q=${encodeURIComponent(keyword)}&p=1`)
    if (!html) return []

    const root = parse(html)
    const results: NovelSearchResult[] = []
    const seen = new Set<string>()

    // 杰奇 CMS 搜索结果：<dl> 含 <dt> 为一条，标题在 <h3><a>，作者/最新章节在 <dd class="book_other">
    for (const dl of root.querySelectorAll('dl')) {
      if (!dl.querySelector('dt')) continue
      const titleLink = dl.querySelector('h3 a')
      if (!titleLink) continue
      const href = titleLink.getAttribute('href') || ''
      const m = href.match(BOOK_RE)
      if (!m) continue
      const bookId = `${m[1]}/${m[2]}`
      if (seen.has(bookId)) continue
      seen.add(bookId)

      let author = ''
      let latest = ''
      for (const dd of dl.querySelectorAll('dd.book_other')) {
        const t = cleanText(dd.textContent || '')
        if (t.startsWith('作者：')) {
          const span = dd.querySelector('span')
          author = cleanText(span?.textContent || t.replace(/^作者：/, ''))
        }
        else if (t.startsWith('最新章节：')) {
          latest = cleanText(dd.querySelector('a')?.textContent || '')
        }
      }

      results.push({
        site: this.key,
        bookId,
        title: cleanText(titleLink.textContent || ''),
        author,
        coverUrl: '',
        latestChapter: latest,
        url: absUrl(href),
      })
    }
    return results
  }

  async getBookDetail(bookId: string): Promise<NovelBook> {
    bookId = bookId?.trim().replace(/^\//, '').replace(/\/$/, '')
    if (!bookId) throw new Error('biquge1: bookId is required')

    const url = `${BASE_URL}/${bookId}/`
    const html = await fetchText(url)
    if (!html) throw new Error('biquge1: 获取详情页失败')

    const root = parse(html)

    // 标题在第一张图的 alt / meta og:novel:book_name，详情页顶部 h2/.title；biquge1 的标题节点是 <h2>标题
    const title = cleanText(root.querySelector('h2')?.textContent || '')
      || cleanText(root.querySelector('.title')?.textContent || '')
      || '未知书名'
    const author = cleanText(root.querySelector('dd.book_other span a')?.textContent || '')
      || '未知作者'
    const description = cleanText(root.querySelector('#intro_pc')?.textContent || root.querySelector('#intro_m')?.textContent || '')

    let coverUrl = root.querySelector('.book img')?.getAttribute('src') || ''
    if (coverUrl && coverUrl.startsWith('//')) coverUrl = `https:${coverUrl}`
    else if (coverUrl && !coverUrl.startsWith('http')) coverUrl = `${BASE_URL}${coverUrl.startsWith('/') ? '' : '/'}${coverUrl}`

    // 目录内联在 .book_list2 ul.row li
    const chapters: NovelChapter[] = []
    const seen = new Set<string>()
    for (const a of root.querySelectorAll('.book_list2 ul.row li a')) {
      const href = a.getAttribute('href') || ''
      const m = href.match(CHAPTER_RE)
      if (!m) continue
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
    if (!chapterUrl) throw new Error('biquge1: chapter URL is required')

    const html = await fetchText(chapterUrl)
    if (!html) throw new Error('biquge1: 获取章节失败')

    // 正文在 <article class="font_max">，纯文本按 <br> 换行
    const root = parse(html)
    const article = root.querySelector('article.font_max') || root.querySelector('article')
    if (!article) throw new Error('biquge1: 正文 <article> 未找到')

    const lines = textWithBreaks(article)
      .split('\n')
      .map(l => l.trim())
      .filter(l => !!l && !/biquge1|笔趣阁小说网/.test(l))

    if (!lines.length) throw new Error('biquge1: 章节内容为空')
    return lines.join('\n')
  }
}
