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
import type { CategoryResult, INovelAdapter, NovelBook, NovelCapabilities, NovelCategory, NovelChapter, NovelSearchResult, RankEntry, RankOptions } from '../types'
import type { ChapterPage } from '../types'
import { parse } from 'node-html-parser'
import { fetchText, cleanText, sanitizeDescription } from '../utils'
import { parallelWithLimit } from '../../utils/concurrency'

const BASE_URL = 'https://www.biquge1.com'

// 笔趣阁 8 大分类（list1~list8），对应导航栏
export const BIQUEGE1_CATEGORIES: NovelCategory[] = [
  { id: 'list1', name: '玄幻' },
  { id: 'list2', name: '武侠' },
  { id: 'list3', name: '都市' },
  { id: 'list4', name: '历史' },
  { id: 'list5', name: '网游' },
  { id: 'list6', name: '科幻' },
  { id: 'list7', name: '言情' },
  { id: 'list8', name: '其他' },
]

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

/**
 * 从章节页 HTML 提取正文行（article.font_max），过滤站名水印 + 「第(N/M)页」分页标记。
 * 多页长章每页正文都走这个函数。
 */
function extractArticleLines(html: string): string[] {
  if (!html) return []
  const root = parse(html)
  const article = root.querySelector('article.font_max') || root.querySelector('article')
  if (!article) return []
  return textWithBreaks(article)
    .split('\n')
    .map(l => l.trim())
    .filter(l => !!l && !/biquge1|笔趣阁/.test(l) && !/第\s*\(\s*\d+\s*\/\s*\d+\s*\)\s*页/.test(l))
}

/** 从单页 HTML 解析章节列表（目录内联在 .book_list2 ul.row li） */
function parseChaptersFromHtml(html: string): NovelChapter[] {
  const chapters: NovelChapter[] = []
  const seen = new Set<string>()
  const root = parse(html)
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
  return chapters
}

/** 目录分页检测结果 */
interface CatalogPagination {
  /** 总页数（>=1） */
  maxPage: number
  /** 根据页码生成目录分页 URL（maxPage <= 1 时为空函数） */
  pageUrl: (page: number) => string
}

/**
 * 检测 biquge1 目录分页（同 fsshu 的杰奇 CMS：每页 ~100 章，index_N.html）。
 * 总页数优先取分页器文案 "1/N"（.pagination .page-item.disabled .page-link），
 * 再回退扫描 index_N.html 链接（排除 index_99999 这类"跳到末页"异常值）。
 */
function detectCatalogPagination(bookId: string, html: string): CatalogPagination {
  const bookPath = `/${bookId.replace(/^\/+|\/+$/g, '')}`
  const root = parse(html)

  // 1) 分页器文案 "1/N"（与分类列表页同一个 Bootstrap 分页组件）
  let maxFromText = 1
  const pageText = root.querySelector('.pagination .page-item.disabled .page-link')?.textContent || ''
  const textMatch = pageText.match(/(\d+)\s*\/\s*(\d+)/)
  if (textMatch) maxFromText = Number.parseInt(textMatch[2], 10) || 1

  // 2) 分页链接 index_N.html（优先 .pagination 内，回退全文档扫描）
  const indexHrefs: string[] = []
  const paginationEl = root.querySelector('.pagination')
  const paginationAnchors = paginationEl ? paginationEl.querySelectorAll('a') : []
  for (const a of paginationAnchors) {
    const href = a.getAttribute('href') || ''
    if (/index_\d+\.html$/.test(href)) indexHrefs.push(href)
  }
  if (!indexHrefs.length) {
    for (const m of html.matchAll(/index_(\d+)\.html/g)) {
      if (Number(m[1]) > 1 && Number(m[1]) < 9999) indexHrefs.push(m[0])
    }
  }

  let maxFromHrefs = 1
  for (const href of indexHrefs) {
    const m = href.match(/index_(\d+)\.html$/)
    if (m) maxFromHrefs = Math.max(maxFromHrefs, Number(m[1]))
  }

  const maxPage = Math.max(maxFromText, maxFromHrefs)
  if (maxPage <= 1) return { maxPage: 1, pageUrl: () => '' }

  const base = `${BASE_URL}${bookPath}/`
  return {
    maxPage: Math.min(maxPage, 9998),
    pageUrl: (page: number) => `${base}index_${page}.html`,
  }
}

export class Biquge1Adapter implements INovelAdapter {
  readonly key = 'biquge1'
  readonly origin = BASE_URL
  readonly name = '笔趣阁'
  readonly capabilities: NovelCapabilities = { search: true, detail: true, read: true, rank: true, category: true }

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

    const description = sanitizeDescription(root.querySelector('#intro_pc')?.textContent || root.querySelector('#intro_m')?.textContent || '')

    // 封面优先 og:image（最稳），回退详情页内联封面图。
    // 注意真实 DOM 是 <div class="row book_info">，class 为 book_info 而非 book，
    // 旧选择器 .book img 匹配不到 → 封面丢失。
    const ogImg = root.querySelector('meta[property="og:image"]')?.getAttribute('content') || ''
    const elImg = root.querySelector('.book_info img, .book img, img.img-thumbnail')?.getAttribute('src') || ''
    let coverUrl = ogImg || elImg
    if (coverUrl && coverUrl.startsWith('//')) coverUrl = `https:${coverUrl}`
    else if (coverUrl && !coverUrl.startsWith('http')) coverUrl = `${BASE_URL}${coverUrl.startsWith('/') ? '' : '/'}${coverUrl}`

    // 仅解析首页章节；剩余分页由目录页 getCatalogPage / 阅读器 preloadAllChapters 按需获取
    const chapters = parseChaptersFromHtml(html)
    const { maxPage } = detectCatalogPagination(bookId, html)

    // 页面头部有"共 N 章"文案（如"章节列表，第1章~100章/共1057章"），用于展示总数
    let totalChapters: number | undefined
    for (const h2 of root.querySelectorAll('h2')) {
      const totalMatch = (h2.textContent || '').match(/共(\d+)章/)
      if (totalMatch) {
        totalChapters = Number(totalMatch[1]) || undefined
        break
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
      sourceUrl: url,
      chapters,
      totalPages: maxPage,
      totalChapters,
    }
  }

  /**
   * 后台并发预加载全部分页 (首页 + index_2..maxPage)。
   * 限流 3 并发，避免一次性十几页请求打爆源站。
   * 返回完整 chapters 列表（按 server 端顺序 = 倒序：最新章节在前）。
   */
  async preloadAllChapters(bookId: string): Promise<NovelChapter[]> {
    bookId = bookId?.trim().replace(/^\/+|\/+$/g, '')
    if (!bookId) return []

    const url = `${BASE_URL}/${bookId}/`
    const html = await fetchText(url).catch(() => '')
    if (!html) return []

    const firstChapters = parseChaptersFromHtml(html)
    const { maxPage, pageUrl } = detectCatalogPagination(bookId, html)
    if (maxPage <= 1) return firstChapters

    const pageNums = Array.from({ length: maxPage - 1 }, (_, i) => i + 2)
    const rest = await parallelWithLimit(pageNums, 3, async (pageNum) => {
      const pageHtml = await fetchText(pageUrl(pageNum)).catch(() => '')
      return pageHtml ? parseChaptersFromHtml(pageHtml) : []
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
   * 拉取目录某一页章节（index_N.html，第 1 页即详情页内联目录）。
   * 目录页 UI 分页用，避免一次性全量返回。
   */
  async getCatalogPage(bookId: string, page: number): Promise<NovelChapter[]> {
    bookId = bookId?.trim().replace(/^\/+|\/+$/g, '')
    if (!bookId || page < 1) return []
    const url = page <= 1
      ? `${BASE_URL}/${bookId}/`
      : `${BASE_URL}/${bookId}/index_${page}.html`
    const html = await fetchText(url).catch(() => '')
    return html ? parseChaptersFromHtml(html) : []
  }

  async getChapterContent(_bookId: string, _chapterId: string, chapterUrl?: string): Promise<string> {
    if (!chapterUrl) throw new Error('biquge1: chapter URL is required')

    // biquge1 长章分页：第(1/M)页 ~ 第(M/M)页，子页 URL = base.html -> base_2.html ... base_M.html。
    // 先从原始 HTML 解析总页数（extractArticleLines 会过滤掉分页标记），再依次抓剩余页拼接。
    const html = await fetchText(chapterUrl)
    if (!html) throw new Error('biquge1: 获取章节失败')

    // 总页数 M 取自首页正文末尾「第(1/M)页」标记；无标记视为单页。
    let totalPages = 1
    const pageMatch = html.match(/第\s*\(\s*1\s*\/\s*(\d+)\s*\)\s*页/)
    if (pageMatch) totalPages = Math.min(Number(pageMatch[1]) || 1, 30)

    const allLines = [...extractArticleLines(html)]
    if (totalPages > 1) {
      const base = chapterUrl.replace(/\.html$/, '')
      for (let n = 2; n <= totalPages; n++) {
        const pageHtml = await fetchText(`${base}_${n}.html`).catch(() => '')
        if (!pageHtml) break
        allLines.push(...extractArticleLines(pageHtml))
      }
    }

    if (!allLines.length) throw new Error('biquge1: 章节内容为空')
    return allLines.join('\n')
  }

  /**
   * 章内分页懒加载：返回某一页正文 + 本章总页数。
   * 阅读器先取第 1 页渲染，滚到底再加载后续页（base_2.html … base_M.html）。
   * 第 1 页直接抓 chapterUrl；第 n 页（n≥2）抓 base_n.html。
   */
  async getChapterPage(chapterUrl: string, page: number): Promise<ChapterPage> {
    if (!chapterUrl) throw new Error('biquge1: chapter URL is required')
    const url = page <= 1 ? chapterUrl : `${chapterUrl.replace(/\.html$/, '')}_${page}.html`
    const html = await fetchText(url)
    if (!html) throw new Error('biquge1: 获取章节失败')
    // 总页数 M 取自正文「第(N/M)页」分母；任意页都能解析到
    let totalPages = 1
    const m = html.match(/第\s*\(\s*\d+\s*\/\s*(\d+)\s*\)\s*页/)
    if (m) totalPages = Math.min(Number(m[1]) || 1, 30)
    return { content: extractArticleLines(html).join('\n'), totalPages }
  }


  // ─── 同源排行榜 ───────────────────────────────────────────
  // 策略：优先 /top/ 排行页（30 条），失败则用首页推荐兜底。
  // 同源数据：榜单来自 biquge1，阅读也在 biquge1，无需跨源解析。
  async getRankings(opts: RankOptions): Promise<RankEntry[]> {
    const { rank, topN = 30 } = opts

    const periodMap: Record<string, string> = {
      hot: 'all',
      good: 'month',
      new: 'week',
    }

    const rankPages: string[] = []
    if (rank === 'finish') {
      rankPages.push(`${BASE_URL}/full/`)
    }
    else {
      const period = periodMap[rank] || periodMap.hot
      rankPages.push(`${BASE_URL}/top/${period}_0_1.html`)
    }

    const rankHtmls = await Promise.all(rankPages.map(async (p) => {
      try { return await fetchText(p) }
      catch (e) {
        console.warn(`[biquge1] 排行页失败 ${p}:`, (e as Error)?.message || e)
        return ''
      }
    }))

    const rankEntries = parseRankList(rankHtmls.filter(Boolean).join('\n'), topN)
    if (rankEntries.length >= 5) return rankEntries

    // 排行页失败或数据太少时，用首页推荐兜底
    console.warn('[biquge1] 排行页数据不足，回退首页推荐')
    const homeHtml = await fetchText(BASE_URL).catch((e) => {
      console.warn('[biquge1] 首页也失败:', (e as Error)?.message || e)
      return ''
    })
    const homeEntries = parseRankList(homeHtml, topN)
    return homeEntries.length ? homeEntries : rankEntries
  }

  // ─── 分类浏览 ─────────────────────────────────────────────
  async getCategoryBooks(categoryId: string, page = 1): Promise<CategoryResult> {
    // 分类列表页 URL: /listN/ 或 /listN/page.html
    const url = page <= 1
      ? `${BASE_URL}/${categoryId}/`
      : `${BASE_URL}/${categoryId}/${page}.html`

    const html = await fetchText(url)
    if (!html) throw new Error(`biquge1: 获取分类页失败 ${categoryId} p${page}`)

    const root = parse(html)

    // 解析总页数：分页器 <ul class="pagination"> 内 <a class="page-link">1/855</a>
    let totalPages = 1
    const pageText = root.querySelector('.pagination .page-item.disabled .page-link')?.textContent || ''
    const m = pageText.match(/(\d+)\s*\/\s*(\d+)/)
    if (m) totalPages = Number.parseInt(m[2], 10) || 1

    // 解析书籍列表（结构同排行页 <dl>）
    const categoryName = BIQUEGE1_CATEGORIES.find(c => c.id === categoryId)?.name || ''
    const books = parseRankList(html, 999).map(b => ({
      ...b,
      category: b.category || categoryName,
    }))

    return { books, totalPages, page }
  }

  // ─── 分类列表 ─────────────────────────────────────────────
  getCategories(): NovelCategory[] {
    return BIQUEGE1_CATEGORIES
  }
}

// ─── biquge1 排行页解析 ─────────────────────────────────────

/**
 * 解析 biquge1 排行/完本页。
 *
 * 每本书结构：
 *   <dl>
 *     <dt><a href="/cid/bid/"><img src="封面" alt="书名"></a></dt>
 *     <dd><h3><a href="/cid/bid/">[分类]书名</a></h3></dd>
 *     <dd class="book_other">作者：<span><a>作者名</a></span></dd>
 *     <dd class="book_other">状态：完本/连载</dd>
 *     <dd class="book_other">最新章节：<a>章节名</a></dd>
 *   </dl>
 */
function parseRankList(html: string, topN: number): RankEntry[] {
  const root = parse(html)
  const entries: RankEntry[] = []
  const seen = new Set<string>()

  for (const dl of root.querySelectorAll('dl')) {
    if (!dl.querySelector('dt')) continue

    const linkEl = dl.querySelector('dt a') || dl.querySelector('h3 a')
    const href = linkEl?.getAttribute('href') || ''
    const m = href.match(BOOK_RE)
    if (!m) continue
    const bookId = `${m[1]}/${m[2]}`
    if (seen.has(bookId)) continue
    seen.add(bookId)

    // 封面图
    const img = dl.querySelector('dt img')
    let coverUrl = img?.getAttribute('src') || ''
    if (coverUrl.startsWith('//')) coverUrl = `https:${coverUrl}`
    else if (coverUrl && !coverUrl.startsWith('http')) coverUrl = absUrl(coverUrl)

    // 标题（去掉 [分类] 前缀）
    const titleLink = dl.querySelector('h3 a') || linkEl
    let title = cleanText(titleLink?.textContent || img?.getAttribute('alt') || '')
    const catMatch = title.match(/^\[(.+?)\]/)
    title = title.replace(/^\[.+?\]/, '')
    if (!title || title.length < 2) continue

    // 作者、状态、最新章节
    let author = ''
    let status = ''
    let latest = ''
    for (const dd of dl.querySelectorAll('dd.book_other')) {
      const t = cleanText(dd.textContent || '')
      if (t.startsWith('作者：'))
        author = cleanText(dd.querySelector('span a')?.textContent || dd.querySelector('span')?.textContent || t.replace(/^作者：/, ''))
      else if (t.startsWith('状态：'))
        status = t.replace(/^状态：/, '').trim()
      else if (t.startsWith('最新章节：'))
        latest = cleanText(dd.querySelector('a')?.textContent || '')
    }

    entries.push({
      id: bookId,
      title,
      author,
      coverUrl,
      description: '',
      category: catMatch ? catMatch[1] : '',
      status,
      score: '',
      tags: [],
      latestChapter: latest,
      sourceUrl: absUrl(href),
    })

    if (entries.length >= topN) break
  }

  return entries
}
