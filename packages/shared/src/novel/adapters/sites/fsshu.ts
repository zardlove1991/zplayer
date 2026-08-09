/**
 * 笔趣阁 fsshu (fsshu.com) novel adapter — pure HTML crawling.
 *
 * 移植自 go-novel-dl/internal/site/fsshu.go，DOM 解析用 node-html-parser。
 *
 * 站点结构（bookPrefix = biquge）：
 *   搜索: GET  https://www.fsshu.com/search.php?q={keyword}
 *   书页: GET  https://www.fsshu.com/biquge/{id}/            （含目录，可分页 index_N.html）
 *   章节: GET  https://www.fsshu.com/biquge/{id}/{cid}.html  （正文可分页 {cid}_N.html）
 *
 * 与 biquge22/345 的差异：目录和正文都可能跨页，需分别翻页拼接。
 */
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import { parse } from 'node-html-parser'
import { fetchText, cleanText, metaProperty, sanitizeDescription } from '../utils'
import { parallelWithLimit } from '../../utils/concurrency'

const BASE_URL = 'https://www.fsshu.com'
const PREFIX = 'biquge'

function bookUrl(bookId: string): string {
  return `${BASE_URL}/${PREFIX}/${bookId}/`
}

function absUrl(href: string): string {
  if (!href) return ''
  if (href.startsWith('http')) return href
  if (href.startsWith('//')) return `https:${href}`
  return `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`
}

/** 从单页 HTML 解析章节列表 (.book_list2 下的 <a>) */
function parseChaptersFromHtml(html: string): NovelChapter[] {
  const chapters: NovelChapter[] = []
  const seen = new Set<string>()
  const root = parse(html)
  for (const a of root.querySelectorAll('.book_list2 a')) {
    const href = a.getAttribute('href') || ''
    if (!href) continue
    const cid = href.replace(/\.html$/, '').split('/').pop() || ''
    if (!cid || seen.has(cid)) continue
    const chTitle = cleanText(a.textContent || '')
    if (!chTitle) continue
    seen.add(cid)
    chapters.push({ id: cid, title: chTitle, url: absUrl(href) })
  }
  return chapters
}

/** innerHTML 里 <br>/</p>/</div> 转换行后取纯文本 */
function textWithBreaks(el: { innerHTML?: string } | null): string {
  if (!el) return ''
  const html = (el.innerHTML || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
  return parse(html).textContent || ''
}

/** 广告/页码行过滤：对齐 Go 的 isBiqugeAdLine（笔趣阁小说网/biquge/第(/页） */
function isAdLine(line: string): boolean {
  return /笔趣阁小说网|biquge|第\(|页/.test(line)
}

export class FsshuAdapter implements INovelAdapter {
  readonly key = 'fsshu'
  readonly origin = BASE_URL
  readonly name = '笔趣阁'
  readonly capabilities: NovelCapabilities = { search: true, detail: true, read: true, rank: false, category: false }

  async search(keyword: string): Promise<NovelSearchResult[]> {
    keyword = keyword?.trim()
    if (!keyword) return []

    const html = await fetchText(`${BASE_URL}/search.php?q=${encodeURIComponent(keyword)}`)
    if (!html) return []

    const root = parse(html)
    const results: NovelSearchResult[] = []
    const seen = new Set<string>()

    // 杰奇 CMS 搜索：含 <dt> 的 <dl> 为一条结果，标题在 <h3><a>，作者/最新章节在 <dd class="book_other">
    for (const dl of root.querySelectorAll('dl')) {
      if (!dl.querySelector('dt')) continue
      const titleLink = dl.querySelector('h3 a')
      if (!titleLink) continue
      const href = titleLink.getAttribute('href') || ''
      const m = href.match(new RegExp(`/${PREFIX}/([\\w-]+)/`))
      if (!m) continue
      const bookId = m[1]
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
        url: bookUrl(bookId),
      })
    }
    return results
  }

  async getBookDetail(bookId: string): Promise<NovelBook> {
    bookId = bookId?.trim().replace(/^\//, '').replace(/\/$/, '')
    if (!bookId) throw new Error('fsshu: bookId is required')

    const firstUrl = bookUrl(bookId)
    const firstHtml = await fetchText(firstUrl)
    if (!firstHtml) throw new Error('fsshu: 获取详情页失败')

    const title = metaProperty(firstHtml, 'og:novel:book_name') || '未知书名'
    const author = metaProperty(firstHtml, 'og:novel:author') || ''
    const description = sanitizeDescription(metaProperty(firstHtml, 'og:description'))
    let coverUrl = metaProperty(firstHtml, 'og:image')
    if (coverUrl && coverUrl.startsWith('//')) coverUrl = `https:${coverUrl}`

    // 仅解析首页章节；剩余分页由 detail 阶段调 preloadAllChapters 后台预加载
    const chapters = parseChaptersFromHtml(firstHtml)

    // 检测是否有目录分页 (index_N.html)。fsshu 末尾的"跳到末页"链接
    // 形如 index_99999.html，应排除（> 9999 视为异常值）
    let maxPage = 1
    if (firstHtml.includes('book_list2') && /index_\d+\.html/.test(firstHtml)) {
      const matches = firstHtml.match(/index_(\d+)\.html/g) || []
      for (const pm of matches) {
        const n = Number(pm.match(/\d+/)?.[0] || 0)
        if (n > maxPage && n < 9999) maxPage = n
      }
    }

    return {
      site: this.key,
      bookId,
      title,
      author,
      description,
      coverUrl,
      tags: [],
      sourceUrl: firstUrl,
      chapters,
      totalPages: maxPage,
    }
  }

  /**
   * 后台并发预加载全部分页 (首页 + index_2..maxPage)。
   * 用 parallelWithLimit 限流 3 并发，避免一次性 17 个请求打爆源站。
   * 返回完整 chapters 列表（按 server 端顺序 = 倒序：最新章节在前）。
   */
  async preloadAllChapters(bookId: string): Promise<NovelChapter[]> {
    bookId = bookId?.trim().replace(/^\//, '').replace(/\/$/, '')
    if (!bookId) return []
    const firstHtml = await fetchText(bookUrl(bookId)).catch(() => '')
    if (!firstHtml) return []

    const firstChapters = parseChaptersFromHtml(firstHtml)

    let maxPage = 1
    if (firstHtml.includes('book_list2') && /index_\d+\.html/.test(firstHtml)) {
      const matches = firstHtml.match(/index_(\d+)\.html/g) || []
      for (const pm of matches) {
        const n = Number(pm.match(/\d+/)?.[0] || 0)
        if (n > maxPage && n < 9999) maxPage = n
      }
    }
    if (maxPage <= 1) return firstChapters

    const pageNums = Array.from({ length: maxPage - 1 }, (_, i) => i + 2)
    const rest = await parallelWithLimit(pageNums, 3, async (pageNum) => {
      const html = await fetchText(`${bookUrl(bookId)}index_${pageNum}.html`).catch(() => '')
      return html && html.includes('book_list2') ? parseChaptersFromHtml(html) : []
    })

    const seen = new Set(firstChapters.map(c => c.id))
    const all = [...firstChapters]
    for (const list of rest) {
      for (const ch of list) {
        if (!seen.has(ch.id)) {
          seen.add(ch.id)
          all.push(ch)
        }
      }
    }
    return all
  }

  /**
   * 拉取目录某一页章节（index_N.html，第 1 页即书页内联目录）。
   * 目录页 UI 分页用，避免一次性全量返回。
   */
  async getCatalogPage(bookId: string, page: number): Promise<NovelChapter[]> {
    bookId = bookId?.trim().replace(/^\/+|\/+$/g, '')
    if (!bookId || page < 1) return []
    const url = page <= 1 ? bookUrl(bookId) : `${bookUrl(bookId)}index_${page}.html`
    const html = await fetchText(url).catch(() => '')
    return html && html.includes('book_list2') ? parseChaptersFromHtml(html) : []
  }

  async getChapterContent(bookId: string, chapterId: string, chapterUrl?: string): Promise<string> {
    if (!chapterUrl) throw new Error('fsshu: chapter URL is required')

    const blocks: string[] = []
    // 正文可分页：{cid}.html → {cid}_2.html → {cid}_3.html ...
    // 下一页存在条件：当前页 markup 里含下一页路径
    for (let idx = 0; idx < 12; idx++) {
      const pageUrl = idx === 0 ? chapterUrl : chapterUrl.replace(/\.html$/, `_${idx + 1}.html`)
      const html = await fetchText(pageUrl).catch(() => '')
      if (!html) {
        if (idx === 0) throw new Error('fsshu: 获取章节失败')
        break
      }

      const root = parse(html)
      const article = root.querySelector('article')
      if (!article) {
        if (idx === 0) throw new Error('fsshu: 正文 <article> 未找到')
        break
      }

      const lines = textWithBreaks(article)
        .split('\n')
        .map(l => l.trim())
        .filter(l => !!l && !isAdLine(l))
      if (lines.length) blocks.push(lines.join('\n'))

      // 检测下一页
      const nextPagePath = `/${PREFIX}/${bookId}/${chapterId}_${idx + 2}.html`
      if (!html.includes(nextPagePath)) break
    }

    if (!blocks.length) throw new Error('fsshu: 章节内容为空')
    return blocks.join('\n')
  }
}
