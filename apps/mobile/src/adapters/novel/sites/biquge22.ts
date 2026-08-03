/**
 * 笔趣阁 (22biqu.com) novel adapter — pure HTML crawling, no backend needed.
 *
 * Ported from go-novel-dl/internal/site/biquge_common.go logic,
 * adapted for uni-app (DOMParser on H5, regex fallback on APP).
 *
 * Site structure:
 *   Search:     POST https://www.22biqu.com/ss  { Submit=搜索, searchkey=keyword }
 *   Book page:  https://www.22biqu.com/biquXXXXX/
 *   Chapter:    https://www.22biqu.com/biquXXXXX/NNNNNN.html
 *   Paged idx:  https://www.22biqu.com/biquXXXXX/index_2.html
 *
 * Key HTML patterns:
 *   Book meta:  <meta property="og:novel:book_name|author|category|image|description">
 *   Chapter list: .section-list li a  or  #list dl dd a
 *   Chapter content: <div id="content"> contains <p> tags
 */
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import { fetchText, stripTags, cleanText, metaProperty } from '../utils'

const BASE_URL = 'https://www.22biqu.com'

// Note: Must use HTTPS. HTTP redirects to HTTPS with 301,
// and uni.request may not follow redirects automatically.

// ─── helpers ────────────────────────────────────────────────

/**
 * Extract chapter links for a specific book by matching /{bookId}/NNNN.html pattern.
 *
 * 只取"《书名》正文"标题之后的链接，排除页面顶部的"最新章节"区。
 * 笔趣阁每本书页都有两块同为 <ul class="section-list"> 的列表，仅靠前面的
 * <h2>《书名》正文</h2> 区分；不截取的话最新章节（倒序12条）会排在正文前面，
 * 导致详情页目录预览展示成"最新章节"。
 * 找不到"正文"标记时（如纯续章分页页）回退到整页。
 */
function extractChapterLinks(html: string, bookId: string): Array<{ href: string, title: string }> {
  const bodyMark = html.match(/《[^》]*》正文/)
  const region = bodyMark?.index !== undefined
    ? html.slice(bodyMark.index + bodyMark[0].length)
    : html

  const results: Array<{ href: string, title: string }> = []
  const seen = new Set<string>()
  // Match exactly: /biqu104969/12345678.html
  const escaped = bookId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`<a[^>]*href=["'](\\/${escaped}\\/\\d+\\.html)["'][^>]*>([\\s\\S]*?)<\\/a>`, 'gi')
  let match: RegExpExecArray | null
  while ((match = re.exec(region)) !== null) {
    const href = match[1]
    const title = cleanText(stripTags(match[2]))
    if (href && title && !seen.has(href)) {
      seen.add(href)
      results.push({ href, title })
    }
  }
  return results
}

/** Extract chapter content text from chapter page HTML */
function extractChapterBody(html: string): string {
  // Find <div id="content"> ... </div>
  const contentMatch = html.match(/<div[^>]*id=["']content["'][^>]*>([\s\S]*?)<\/div>/i)
  if (!contentMatch) return ''

  let content = contentMatch[1]
  // Replace <br> with newlines
  content = content.replace(/<br\s*\/?>/gi, '\n')
  // Replace </p> with newlines
  content = content.replace(/<\/p>/gi, '\n')
  // Strip remaining tags
  content = stripTags(content)
  // Clean up
  content = content
    .replace(/\r/g, '')
    .split('\n')
    .map(line => line.trim())
    .filter((line) => {
      if (!line) return false
      // Filter ad lines (from go-novel-dl isBiqugeAdLine)
      if (/笔趣阁|biquge|最新网址|请记住本书首发域名/.test(line)) return false
      return true
    })
    .join('\n')
  return content
}

/** Find max index page number from book page HTML (e.g. index_2.html) */
function maxPageIndex(html: string): number {
  let max = 1
  const re = /index_(\d+)\.html/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const page = Number(m[1])
    if (page > max) max = page
  }
  return max
}

/** Build book URL from bookId */
function bookURL(bookId: string): string {
  return `${BASE_URL}/${bookId}/`
}

/** Build chapter URL */
function chapterURL(bookId: string, chapterHref: string): string {
  if (chapterHref.startsWith('http')) return chapterHref
  return `${BASE_URL}${chapterHref.startsWith('/') ? '' : '/'}${chapterHref}`
}

// ─── adapter ────────────────────────────────────────────────

export class Biquge22Adapter implements INovelAdapter {
  readonly key = 'biquge22'
  readonly name = '笔趣阁'
  readonly capabilities: NovelCapabilities = { search: true, detail: true, read: true, rank: false }

  async search(keyword: string, _page?: number): Promise<NovelSearchResult[]> {
    keyword = keyword?.trim()
    if (!keyword) return []

    // GET search (avoids POST body not being forwarded through the proxy)
    const html = await fetchText(`${BASE_URL}/ss?searchkey=${encodeURIComponent(keyword)}`)

    if (!html) return []

    // Parse search results
    // HTML structure:
    //   <ul class="txt-list ...">
    //     <li>
    //       <span class="s1">[分类]</span>
    //       <span class="s2"><a href="/biquXXX/">书名</a></span>
    //       <span class="s3"><a href="...">最新章节</a></span>
    //       <span class="s4">作者</span>
    //       <span class="s5">更新时间</span>
    //     </li>
    //   </ul>
    const results: NovelSearchResult[] = []

    // Extract all <span class="s2"><a href="/biquXXX/">title</a></span> blocks
    const s2Re = /<span[^>]*class=["']s2["'][^>]*>[\s\S]*?<a[^>]*href=["']([^"']*?)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/span>/gi
    const s4Re = /<span[^>]*class=["']s4["'][^>]*>([\s\S]*?)<\/span>/gi
    const s3Re = /<span[^>]*class=["']s3["'][^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/span>/gi

    // Collect all s2 matches (book link + title)
    const s2Matches: Array<{ href: string, title: string }> = []
    let m: RegExpExecArray | null
    while ((m = s2Re.exec(html)) !== null) {
      const href = m[1]
      const title = cleanText(stripTags(m[2]))
      if (href && title && /^\/[^/]+\/$/.test(href)) {
        s2Matches.push({ href, title })
      }
    }

    // Collect all s4 matches (authors)
    const s4Matches: string[] = []
    while ((m = s4Re.exec(html)) !== null) {
      s4Matches.push(cleanText(stripTags(m[1])))
    }

    // Collect all s3 matches (latest chapters)
    const s3Matches: string[] = []
    while ((m = s3Re.exec(html)) !== null) {
      s3Matches.push(cleanText(stripTags(m[1])))
    }

    for (let i = 0; i < s2Matches.length; i++) {
      const { href, title } = s2Matches[i]
      const bookId = href.replace(/^\//, '').replace(/\/$/, '')
      const author = s4Matches[i] || ''
      const latestChapter = s3Matches[i] || ''

      results.push({
        site: this.key,
        bookId,
        title,
        author,
        coverUrl: '',
        latestChapter,
        url: `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`,
      })
    }

    return results
  }

  async getBookDetail(bookId: string): Promise<NovelBook> {
    bookId = bookId?.trim().replace(/^\//, '').replace(/\/$/, '')
    if (!bookId) throw new Error('biquge22: bookId is required')

    // Fetch first page to get meta + max page count
    const firstPage = await fetchText(bookURL(bookId))
    if (!firstPage) throw new Error('biquge22: failed to fetch book page')

    // Extract metadata from og:novel:* meta tags
    const title = metaProperty(firstPage, 'og:novel:book_name') || metaProperty(firstPage, 'og:title')
    const author = metaProperty(firstPage, 'og:novel:author')
    const description = metaProperty(firstPage, 'og:description')
    let coverUrl = metaProperty(firstPage, 'og:image')
    if (coverUrl && coverUrl.startsWith('//')) coverUrl = `https:${coverUrl}`
    const category = metaProperty(firstPage, 'og:novel:category')

    // 仅解析首页章节；目录分页由上层按需调用 getMoreChapters 加载
    const maxPage = maxPageIndex(firstPage)
    const chapters = this.extractChaptersFromPage(firstPage, bookId)

    // 去重 (首页自身可能因 vip/章节补丁有重复锚点)
    const seen = new Set<string>()
    const deduped: NovelChapter[] = []
    for (const ch of chapters) {
      if (ch.url && !seen.has(ch.url)) {
        seen.add(ch.url)
        deduped.push(ch)
      }
    }

    return {
      site: this.key,
      bookId,
      title: title || '未知书名',
      author: author || '未知作者',
      description,
      coverUrl,
      tags: category ? [category] : [],
      sourceUrl: bookURL(bookId),
      chapters: deduped,
      totalPages: maxPage,
    }
  }

  /**
   * 后台并发预加载全部分页（首页 + index_2..maxPage）。
   * 与 fsshu 同样限流 3 并发，返回完整 chapters 列表。
   */
  async preloadAllChapters(bookId: string): Promise<NovelChapter[]> {
    bookId = bookId?.trim().replace(/^\//, '').replace(/\/$/, '')
    if (!bookId) return []
    const firstHtml = await fetchText(bookURL(bookId)).catch(() => '')
    if (!firstHtml) return []

    const firstChapters = this.extractChaptersFromPage(firstHtml, bookId)
    const maxPage = maxPageIndex(firstHtml)
    if (maxPage <= 1) return firstChapters

    const { parallelWithLimit } = await import('@/composables/useNovelRanking')
    const pageNums = Array.from({ length: maxPage - 1 }, (_, i) => i + 2)
    const rest = await parallelWithLimit(pageNums, 3, async (pageNum) => {
      const html = await fetchText(`${bookURL(bookId)}index_${pageNum}.html`).catch(() => '')
      if (!html) return []
      return this.extractChaptersFromPage(html, bookId)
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

  async getChapterContent(bookId: string, _chapterId: string, chapterUrl?: string): Promise<string> {
    if (!chapterUrl) throw new Error('biquge22: chapter URL is required')

    // Fetch chapter page
    const html = await fetchText(chapterUrl)
    if (!html) throw new Error('biquge22: failed to fetch chapter page')

    const content = extractChapterBody(html)
    if (!content.trim()) throw new Error('biquge22: chapter content is empty')

    return content
  }

  // ─── private ─────────────────────────────────────────────

  private extractChaptersFromPage(html: string, bookId: string): NovelChapter[] {
    const links = extractChapterLinks(html, bookId)
    return links.map((link, i) => ({
      id: link.href.replace(/\.html$/, '').split('/').pop() || String(i),
      title: link.title,
      url: chapterURL(bookId, link.href),
    }))
  }
}
