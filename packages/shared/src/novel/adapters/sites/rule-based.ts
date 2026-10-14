/**
 * 规则驱动书源适配器
 *
 * 解释 NovelSourceRule JSON 配置，用 node-html-parser 解析 HTML，
 * 无需为每个书源写代码。
 *
 * 能力对齐 so-novel 规则引擎（移植自 freeok/so-novel main.json）：
 *   - 搜索：POST/GET + cookies（{k: v, ...} 或原始 Cookie 字符串）
 *   - 目录：urlTemplate + idRegex（so-novel book.url / toc.url）、
 *           select/option 下拉分页一次性抓取、"下一页"按钮递归
 *   - 正文：filterTxt（作用于原始 HTML 串）→ filterTag（CSS 删元素）
 *           → paragraphTag / paragraphTagClosed 段落归一 → 剥标签成纯文本，
 *           qsbs base64 解码、章内分页 nextPage 拼接
 */
import { parse } from 'node-html-parser'
import type { HTMLElement } from 'node-html-parser'
import type { CategoryResult, ChapterPage, INovelAdapter, NovelBook, NovelCapabilities, NovelCategory, NovelChapter, NovelSearchResult, RankEntry, RankOptions } from '../types'
import type { ListPageRule, NovelSourceRule, SelectorRule } from '../rule-types'
import { cleanText, fetchText as platformFetchText, sanitizeDescription } from '../utils'
import { beginRuleDiag, diagNet, diagNote, endRuleDiag, type RuleDiagSession } from '../../../core/rule-diagnostics'
import { NOVEL_STATUS_WORDS } from '../../utils/novel-status'
import { applyFilterTxt, decodeQsbsBase64, normalizeParagraphHtml, stripScriptStyle } from '../text-utils'
import { parallelWithLimit } from '../../utils/concurrency'

/** 杰奇 CMS 系详情页 OG meta 惯例（与 so-novel 转换器 META.status 同款选择器） */
const OG_NOVEL_STATUS_META = 'meta[property="og:novel:status"]'

export class RuleBasedAdapter implements INovelAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: NovelCapabilities
  /** 规则 origin（保真协议，可能为 http://） */
  readonly origin: string

  constructor(private rule: NovelSourceRule) {
    this.origin = rule.origin
    this.key = rule.origin
      .replace(/^https?:\/\//, '')
      .replace(/[./]/g, '_')
      .replace(/_+$/, '')
    this.name = rule.name
    this.capabilities = {
      search: !!rule.search,
      detail: !!rule.catalogs,
      read: !!rule.content,
      rank: !!rule.rank,
      category: !!rule.category,
    }

  }

  /**
   * GBK 书源解码守卫(2026-09 审计 2.5.1):GBK 响应的正确解码发生在平台 http 层 ——
   * desktop 主进程 iconv 支持;H5 的 XHR 遵守上游 Content-Type 声明;mobile APP 的
   * uni.request 按 UTF-8 强解,且 APP 逻辑层无 TextDecoder(AGENTS 9-6),纯 JS GBK
   * 解码表不值得打包。因此 APP 端对声明 gbk 的书源 fail loudly(明确报错),
   * 好过目录/正文整页乱码。全站类内请求统一走本方法。
   */
  private text(url: string, options?: Parameters<typeof platformFetchText>[1]): Promise<string> {
    if (this.rule.charset === 'gbk' && typeof TextDecoder === 'undefined') {
      return Promise.reject(new Error(`书源「${this.rule.name}」要求 GBK 编码，当前环境（APP 端）不支持 GBK 解码，请使用桌面端或更换 UTF-8 书源`))
    }
    // 诊断 net 通道（批次 D）：无活跃 session 时零开销直通
    const s = this._diag
    if (!s) return platformFetchText(url, options)
    const t0 = Date.now()
    return platformFetchText(url, options).then(
      (html) => {
        diagNet(s, url, Date.now() - t0, true, `${html.length}B`)
        return html
      },
      (e) => {
        diagNet(s, url, Date.now() - t0, false, (e as Error)?.message)
        throw e
      },
    )
  }

  // ─── 诊断 session（批次 D）：withDiag 包公开操作，extract 未命中计数进 session ───

  private _diag: RuleDiagSession | null = null

  /**
   * 操作级诊断包装：session 生命周期 = 本次调用；net 事件即时推、未命中聚合成
   * 结束 summary。同源并发操作时 session 单槽可能混记（同源同规则，诊断粒度可接受）。
   */
  private async withDiag<T>(op: string, fn: () => Promise<T>): Promise<T> {
    const s = beginRuleDiag({ domain: 'novel', source: this.key, sourceName: this.name, op })
    const prev = this._diag
    this._diag = s
    try {
      const r = await fn()
      endRuleDiag(s, true, this.describeDiagResult(op, r))
      return r
    }
    catch (e) {
      endRuleDiag(s, false, (e as Error)?.message || String(e))
      throw e
    }
    finally {
      this._diag = prev
    }
  }

  private describeDiagResult(op: string, r: unknown): string {
    if (Array.isArray(r)) return `${r.length} 项`
    if (typeof r === 'string') return `${r.length} 字`
    if (r && typeof r === 'object' && 'totalPages' in (r as Record<string, unknown>)) {
      return `共 ${(r as { totalPages: number }).totalPages} 页`
    }
    if (r && typeof r === 'object' && 'chapters' in (r as Record<string, unknown>)) {
      return `${(r as { chapters: unknown[] }).chapters.length} 章`
    }
    return '完成'
  }

  private miss(key: string): void {
    diagNote(this._diag, key)
  }

  // ─── Search ────────────────────────────────────────────────

  async search(keyword: string): Promise<NovelSearchResult[]> {
    if (!this.rule.search) return []
    return this.withDiag('search', () => this.searchImpl(keyword))
  }

  private async searchImpl(keyword: string): Promise<NovelSearchResult[]> {
    const { pathname, method, query, rules, cookies } = this.rule.search!
    const url = this.buildUrl(pathname, query, keyword)
    const headers = cookies ? { Cookie: this.parseCookies(cookies) } : undefined

    let html: string
    if (method === 'post') {
      html = await this.fetchPost(url, query, keyword, headers)
    }
    else {
      html = await this.text(url, { headers })
    }

    if (!html) return []

    const root = parse(html)
    const results: NovelSearchResult[] = []

    const wrapEls = root.querySelectorAll(rules.wrapContainer.selector)
    for (const el of wrapEls) {
      const info = rules.infomation

      const href = this.extractAttr(el, info.pathname, 'href')
      if (!href) continue

      results.push({
        site: this.key,
        bookId: this.resolvePath(href),
        title: this.extractText(el, info.bookName),
        author: this.extractText(el, info.author),
        coverUrl: this.extractImage(el, info.image),
        latestChapter: this.extractText(el, info.latestChapter),
        status: cleanText(this.extractText(el, info.status)) || undefined,
        url: this.resolvePath(href),
      })
    }

    return results
  }

  // ─── Detail ────────────────────────────────────────────────

  async getBookDetail(bookId: string): Promise<NovelBook> {
    if (!this.rule.catalogs) throw new Error(`${this.name}: 不支持详情查询`)
    return this.withDiag('detail', () => this.getBookDetailImpl(bookId))
  }

  private async getBookDetailImpl(bookId: string): Promise<NovelBook> {
    const { rules } = this.rule.catalogs!
    const { tocUrl, infoUrl } = this.resolveCatalogUrls(bookId)

    // 并行抓详情页 + 目录页；单页失败不阻塞整体
    const [detailHtml, tocHtml] = await Promise.all([
      infoUrl ? this.text(infoUrl).catch(() => '') : Promise.resolve(''),
      tocUrl !== infoUrl ? this.text(tocUrl).catch(() => '') : Promise.resolve(''),
    ])

    if (!detailHtml && !tocHtml) throw new Error(`${this.name}: 获取详情页失败`)

    const infoRoot = detailHtml ? parse(detailHtml) : null
    const tocRoot = tocHtml ? parse(tocHtml) : infoRoot

    // 目录优先从目录页提；目录页为空时回退详情页（部分站点详情页即目录页）
    let chapters: NovelChapter[] = []
    if (tocRoot) chapters = await this.extractChapters(tocRoot, tocUrl, rules)
    if (chapters.length === 0 && tocRoot !== infoRoot && infoRoot) {
      chapters = await this.extractChapters(infoRoot, infoUrl, rules)
    }

    const root = infoRoot ?? tocRoot
    const info = rules.infomation

    // 目录分页（杰奇 CMS index_N.html）：解析 totalPages，供目录页/缓存/阅读器判断是否需要
    // 后台预加载全部分页。只认 index_N.html 数字链接，select 下拉 / "下一页" 递归源不受影响。
    let totalPages: number | undefined
    if (rules.pagination) {
      const pagRoot = tocRoot ?? infoRoot
      if (pagRoot) {
        const pag = this.detectCatalogPagination(pagRoot, tocUrl, rules.pagination)
        if (pag.maxPage > 1) totalPages = pag.maxPage
      }
    }
    // 页面头部 "共 N 章" 文案（杰奇 CMS），用于详情/目录总数展示
    let totalChapters: number | undefined
    const chaptersText = (tocHtml || detailHtml || '')
    const totalMatch = chaptersText.match(/共\s*(\d+)\s*章/)
    if (totalMatch) totalChapters = Number.parseInt(totalMatch[1], 10) || undefined

    let coverUrl = root && info.image ? this.extractMetaOrEl(root, info.image) : ''
    if (coverUrl && !coverUrl.startsWith('http')) coverUrl = `${this.rule.origin}${coverUrl}`

    // 最新章：文本取标题，latestChapterUrl 取 href 并统一拼成绝对 URL
    const latestChapter = root && info.latestChapter ? this.extractMetaOrEl(root, info.latestChapter) : ''
    let latestChapterUrl = root && info.latestChapterUrl ? this.extractMetaOrEl(root, info.latestChapterUrl) : ''
    if (latestChapterUrl) latestChapterUrl = this.resolvePath(latestChapterUrl)

    // 连载状态：显式选择器优先；未配置或值不可信时，依次尝试杰奇系 OG meta 惯例
    // 与「状态：」前缀兜底扫描，词表校验对整条链路生效
    const statusCandidate = (root && info.status ? this.extractMetaOrEl(root, info.status) : '')
      || (root ? this.extractMetaOrEl(root, { selector: OG_NOVEL_STATUS_META }) : '')
    const status = statusCandidate && NOVEL_STATUS_WORDS.test(statusCandidate)
      ? statusCandidate
      : (root ? this.extractStatusFallback(root) : '')
    // 最后更新时间：断更判定的数据源（schema 既有字段，此前未接通）
    const lastUpdateTime = root && info.latestUpdateTime ? this.extractMetaOrEl(root, info.latestUpdateTime) : ''

    return {
      site: this.key,
      bookId,
      title: root && info.bookName ? this.extractMetaOrEl(root, info.bookName) : '未知书名',
      author: root && info.author ? this.extractMetaOrEl(root, info.author) : '',
      description: root && info.description
        ? sanitizeDescription(this.extractMetaOrEl(root, info.description))
        : undefined,
      coverUrl,
      tags: root && info.categories ? [this.extractMetaOrEl(root, info.categories)].filter(Boolean) : [],
      sourceUrl: infoUrl || tocUrl,
      latestChapter: latestChapter || undefined,
      latestChapterUrl: latestChapterUrl || undefined,
      status: cleanText(status) || undefined,
      lastUpdateTime: cleanText(lastUpdateTime) || undefined,
      chapters,
      totalPages,
      totalChapters,
    }
  }

  /**
   * 详情页状态兜底扫描（无 status 选择器的规则源用）：
   * 遍历短文本节点（≤40 字符）找「状态：」前缀标签，值必须命中连载/完结词表才采信。
   * 词表校验挡掉「授权状态：VIP」「验证状态：已通过」这类同形不同义的字段，
   * 简介长段落因长度上限天然被排除。
   */
  private extractStatusFallback(root: HTMLElement): string {
    try {
      for (const el of root.querySelectorAll('*')) {
        let own = ''
        for (const n of el.childNodes) {
          if (n.nodeType === 3) own += (n as { text?: string }).text || ''
        }
        if (!own || own.length > 40) continue
        const m = own.match(/(?:作品|文章|本书)?状态\s*[：:]\s*([^\s，,。;；、]{1,12})/)
        if (m && NOVEL_STATUS_WORDS.test(m[1])) return m[1]
      }
    }
    catch { /* 兜底解析失败不影响详情返回 */ }
    return ''
  }

  // ─── 目录分页（杰奇 CMS index_N.html） ──────────────────────

  /**
   * 检测目录分页 index_N.html：从分页器容器推导 URL 模板 + 最大页数。
   * 只认 index_ 数字链接（窗口化分页 + "尾页" &raquo; 链接都会命中），
   * 并用 "1/N" 文案补全窗口看不到的末页。无 index_N 链接时返回 { maxPage: 1 }，
   * 不影响 select 下拉 / "下一页" 递归类源。
   */
  private detectCatalogPagination(
    root: HTMLElement,
    currentUrl: string,
    pagination: { selector: string },
  ): { maxPage: number, pageUrl: (page: number) => string } {
    const empty = { maxPage: 1, pageUrl: () => '' }
    try {
      const container = root.querySelector(pagination.selector)
      if (!container) return empty

      let maxPage = 1
      let template = ''
      for (const a of container.querySelectorAll('a')) {
        const href = a.getAttribute('href') || ''
        const m = href.match(/(.*?)index_(\d+)\.html$/i)
        if (!m) continue
        const n = Number.parseInt(m[2], 10)
        if (!template) template = `${m[1]}index_%s.html`
        if (n > maxPage) maxPage = n
      }
      if (!template) return empty

      // "1/N" 文案（.page-item.disabled .page-link），窗口化链接看不到末页时补全
      const textMatch = (container.textContent || '').replace(/\s+/g, ' ').match(/(\d+)\s*\/\s*(\d+)/)
      if (textMatch) maxPage = Math.max(maxPage, Number.parseInt(textMatch[2], 10) || 1)

      if (maxPage <= 1) return empty
      return {
        maxPage: Math.min(maxPage, 9998),
        pageUrl: (page) => this.resolveUrlRelative(template.replace('%s', String(page)), currentUrl),
      }
    }
    catch {
      return empty
    }
  }

  /**
   * 拉取目录某一页的章节列表（目录页 UI 分页用，index_N.html 源）。
   * 第 1 页即目录页本身；后续页从分页器推导 index_N.html 模板。
   */
  async getCatalogPage(bookId: string, page: number): Promise<NovelChapter[]> {
    if (!this.rule.catalogs) return []
    const { rules } = this.rule.catalogs
    const { tocUrl } = this.resolveCatalogUrls(bookId)

    const fetchPage = async (url: string): Promise<NovelChapter[]> => {
      const html = await this.text(url).catch(() => '')
      if (!html) return []
      const out: NovelChapter[] = []
      this.collectChapterLinks(parse(html), rules.wrapContainer.selector, url, out)
      return out
    }

    if (page <= 1) return fetchPage(tocUrl)

    // 后续页：先抓第 1 页拿分页器推导 index_N.html 模板
    if (!rules.pagination) return []
    const page1Html = await this.text(tocUrl).catch(() => '')
    if (!page1Html) return []
    const pag = this.detectCatalogPagination(parse(page1Html), tocUrl, rules.pagination)
    if (!pag.pageUrl) return []
    return fetchPage(pag.pageUrl(page))
  }

  /**
   * 后台并发预加载全部分页（index_N.html 源），返回完整 chapters 列表。
   * 限流 3 并发，避免一次性十几页请求打爆源站；单页失败跳过不中断。
   */
  async preloadAllChapters(bookId: string): Promise<NovelChapter[]> {
    if (!this.rule.catalogs) return []
    return this.withDiag('catalog-preload', () => this.preloadAllChaptersImpl(bookId))
  }

  private async preloadAllChaptersImpl(bookId: string): Promise<NovelChapter[]> {
    const { rules } = this.rule.catalogs!
    const { tocUrl } = this.resolveCatalogUrls(bookId)

    const page1Html = await this.text(tocUrl).catch(() => '')
    if (!page1Html) return []
    const root = parse(page1Html)
    const collected: NovelChapter[] = []
    // 共享 Set 贯穿全部分页去重(2026-09 审计 5.6)
    const seen = new Set<string>()
    this.collectChapterLinks(root, rules.wrapContainer.selector, tocUrl, collected, seen)

    if (!rules.pagination) return collected
    const pag = this.detectCatalogPagination(root, tocUrl, rules.pagination)
    if (pag.maxPage <= 1 || !pag.pageUrl) return collected

    const pageNums = Array.from({ length: pag.maxPage - 1 }, (_, i) => i + 2)
    const rest = await parallelWithLimit(pageNums, 3, async (pageNum) => {
      const pageUrl = pag.pageUrl(pageNum)
      // 空页重试一次（源站限流/瞬断），避免整页章节静默丢失
      let pageHtml = await this.text(pageUrl).catch(() => '')
      if (!pageHtml) {
        await new Promise(r => setTimeout(r, 400))
        pageHtml = await this.text(pageUrl).catch(() => '')
      }
      if (!pageHtml) return []
      const out: NovelChapter[] = []
      this.collectChapterLinks(parse(pageHtml), rules.wrapContainer.selector, pageUrl, out, seen)
      return out
    })

    for (const list of rest) {
      // worker 内 collectChapterLinks 已用共享 seen 判重（并把 url 记入 seen）——
      // 这里若再用 !seen.has 过滤会恒 false，把第 2 页起的章节全部丢掉
      // （2026-09 审查 P0-1），直接合并即可
      for (const ch of list) {
        collected.push(ch)
      }
    }
    return collected
  }

  // ─── Content ───────────────────────────────────────────────

  async getChapterContent(_bookId: string, _chapterId: string, chapterUrl?: string): Promise<string> {
    if (!this.rule.content) throw new Error(`${this.name}: 不支持阅读`)
    if (!chapterUrl) throw new Error(`${this.name}: chapter URL is required`)

    return this.withDiag('content', () => this.extractContentRecursive(chapterUrl, this.rule.content!.rules, 0, new Set()))
  }

  /**
   * 章内分页懒加载：返回某一页正文 + 本章总页数。
   * 配置了 subPageUrl/pageCountPattern 的源（如 sourceA 长章拆 base.html / base_N.html）
   * 按页抓取，阅读器滚到底再拉下一页；未配置的源整章一次返回（totalPages=1）。
   * options 透传给 fetchText（阅读器探测第 1 页传短超时快失败，离线快速回退缓存）。
   */
  async getChapterPage(chapterUrl: string, page: number, options?: { timeout?: number, retries?: number }): Promise<ChapterPage> {
    if (!this.rule.content) throw new Error(`${this.name}: 不支持阅读`)
    if (!chapterUrl) throw new Error(`${this.name}: chapter URL is required`)
    return this.withDiag('content', () => this.getChapterPageImpl(chapterUrl, page, options))
  }

  private async getChapterPageImpl(chapterUrl: string, page: number, options?: { timeout?: number, retries?: number }): Promise<ChapterPage> {
    const { rules } = this.rule.content!

    // 未配置章内分页字段 → 整章返回（等价 getChapterContent，阅读器整章渲染）
    if (!rules.subPageUrl) {
      const content = await this.extractContentRecursive(chapterUrl, rules, 0, new Set(), options)
      return { content, totalPages: 1 }
    }

    const url = page <= 1 ? chapterUrl : this.buildSubPageUrl(chapterUrl, page, rules.subPageUrl)
    const html = await this.text(url, options)
    if (!html) throw new Error(`${this.name}: 获取章节失败`)

    // 总页数 M 取自页面「第(N/M)页」标记分母（任意页都能解析到）
    let totalPages = 1
    if (rules.pageCountPattern) {
      const m = html.match(new RegExp(rules.pageCountPattern))
      if (m?.[1]) totalPages = Math.min(Math.max(1, Number.parseInt(m[1], 10) || 1), 30)
      else this.miss(`正则未匹配 pageCountPattern ${rules.pageCountPattern}`)
    }
    return { content: this.extractPageText(html, rules), totalPages }
  }

  /** 按 subPageUrl 模板拼第 n 页 URL（{base}=去掉 .html 的章节 URL，{page}=页码）。 */
  private buildSubPageUrl(chapterUrl: string, page: number, template: string): string {
    const base = chapterUrl.replace(/\.html?$/i, '')
    return template.replace(/\{base\}/g, base).replace(/\{page\}/g, String(page))
  }

  // ─── 分类浏览 ─────────────────────────────────────────────

  getCategories(): NovelCategory[] {
    return this.rule.category?.categories ?? []
  }

  // ─── 排行榜 ───────────────────────────────────────────────

  async getRankings(opts: RankOptions): Promise<RankEntry[]> {
    const rule = this.rule.rank
    if (!rule) return []
    return this.withDiag('rank', () => this.getRankingsImpl(opts))
  }

  private async getRankingsImpl(opts: RankOptions): Promise<RankEntry[]> {
    const rule = this.rule.rank!
    const { rank, topN = 30 } = opts
    const page = rule.pages[rank as keyof typeof rule.pages] || rule.pages.hot
    const url = this.resolvePath(page)

    let html = ''
    try {
      html = await this.text(url)
    }
    catch (e) {
      console.warn(`[${this.name}] 排行页失败 ${url}:`, (e as Error)?.message || e)
    }

    let entries = parseRuleListPage(html, rule.rules, topN, this.rule.origin)
    if (entries.length < 5 && rule.fallback) {
      const fallbackUrl = this.resolvePath(rule.fallback)
      const fbHtml = await this.text(fallbackUrl).catch(() => '')
      const fb = parseRuleListPage(fbHtml, rule.rules, topN, this.rule.origin)
      if (fb.length) entries = fb
    }
    return entries
  }

  // ─── 分类书籍列表 ─────────────────────────────────────────

  async getCategoryBooks(categoryId: string, page = 1, topN?: number): Promise<CategoryResult> {
    const rule = this.rule.category
    if (!rule) throw new Error(`${this.name}: 不支持分类浏览`)
    return this.withDiag('category', () => this.getCategoryBooksImpl(categoryId, page, topN))
  }

  private async getCategoryBooksImpl(categoryId: string, page: number, topN?: number): Promise<CategoryResult> {
    const rule = this.rule.category!

    // 兼容旧版规则：早期分类 id 带 'list' 前缀（如 'list1'），模板 /list{s}/ 需要纯数字路径片段
    const sid = normalizeCategoryId(categoryId)

    const url = page <= 1
      ? this.resolvePath(rule.listUrl.replace('{s}', sid))
      : this.resolvePath((rule.pageUrl || rule.listUrl).replace('{s}', sid).replace('{page}', String(page)))

    const html = await this.text(url)
    if (!html) throw new Error(`${this.name}: 获取分类页失败 ${categoryId} p${page}`)

    // 分页总数：分页器文案 "1/855"（杰奇 CMS Bootstrap 分页组件）
    let totalPages = 1
    const pag = rule.rules.pagination
    if (pag) {
      const root = parse(html)
      const text = root.querySelector(pag.selector)?.textContent || ''
      const m = text.match(pag.pattern || /(\d+)\s*\/\s*(\d+)/)
      if (m) totalPages = Number.parseInt(m[2], 10) || 1
    }

    const categoryName = rule.categories.find(c => c.id === categoryId || normalizeCategoryId(c.id) === sid)?.name || ''
    const books = parseRuleListPage(html, rule.rules, topN ?? 999, this.rule.origin)
      .map(b => ({ ...b, category: b.category || categoryName }))

    return { books, totalPages, page }
  }

  // ─── Private helpers ───────────────────────────────────────

  private buildUrl(
    pathname: string,
    query: Record<string, string | { type: string }>,
    keyword: string,
  ): string {
    const base = this.rule.origin.replace(/\/+$/, '')
    const path = pathname.startsWith('/') ? pathname : `/${pathname}`
    const qs = Object.entries(query)
      .map(([k, v]) => {
        const val = typeof v === 'string' ? v : v.type === 'query' ? keyword : String(Date.now())
        return `${encodeURIComponent(k)}=${encodeURIComponent(val)}`
      })
      .join('&')
    return `${base}${path}?${qs}`
  }

  private async fetchPost(
    url: string,
    query: Record<string, string | { type: string }>,
    keyword: string,
    extraHeaders?: Record<string, string>,
  ): Promise<string> {
    const data: Record<string, string> = {}
    for (const [k, v] of Object.entries(query)) {
      data[k] = typeof v === 'string' ? v : v.type === 'query' ? keyword : String(Date.now())
    }
    const headers: Record<string, string> = {
      'Content-Type': this.rule.search!.queryType === 'FormData'
        ? 'application/x-www-form-urlencoded'
        : 'application/json',
      ...extraHeaders,
    }
    // GBK 源：通过自定义头提示主进程 iconv-lite 重编码 POST body
    if (this.rule.charset === 'gbk') {
      headers['X-Target-Charset'] = 'gbk'
    }
    return this.text(url, {
      method: 'POST',
      data,
      headers,
    })
  }

  /**
   * 解析 so-novel 风格 cookies：
   *   "{k1: v1, k2: v2}" → "k1=v1; k2=v2"
   *   "k1=''; k2=v2"（原始 Cookie 串）→ 去引号原样返回
   */
  private parseCookies(cookies: string): string {
    const s = cookies.trim()
    if (s.startsWith('{') && s.endsWith('}')) {
      return s.slice(1, -1)
        .split(',')
        .map(pair => {
          const idx = pair.indexOf(':')
          if (idx < 0) return pair.trim()
          const k = pair.slice(0, idx).trim()
          let v = pair.slice(idx + 1).trim()
          v = v.replace(/^['"]|['"]$/g, '')
          return `${k}=${v}`
        })
        .join('; ')
    }
    return s.replace(/['"]/g, '')
  }

  /** 从完整 book URL / bookId 提取目录模板用的 id */
  private extractBookId(bookId: string, idRegex?: string): string {
    if (idRegex) {
      try {
        const m = bookId.match(new RegExp(idRegex))
        if (m?.[1]) return m[1]
        this.miss(`正则未匹配 idRegex ${idRegex}`)
      }
      catch { /* 非法正则回退 */ }
    }
    if (bookId.startsWith('http')) {
      const seg = bookId.replace(/\/+$/, '').split('/').pop() || ''
      if (seg) {
        try { return decodeURIComponent(seg) }
        catch { return seg }
      }
    }
    return bookId
  }

  /** 解析目录页 URL（与详情页共用 bookId 页面或 urlTemplate 模板）。 */
  private resolveCatalogUrls(bookId: string): { tocUrl: string, infoUrl: string } {
    const { urlTemplate, idRegex } = this.rule.catalogs!
    // 详情页 URL：bookId 是完整 URL 直接用；否则尝试按目录模板拼
    const detailUrl = bookId.startsWith('http')
      ? bookId
      : urlTemplate
        ? ''
        : this.resolvePath(bookId)
    // 目录页 URL：有 urlTemplate 时用 idRegex 抽 id 后替换 %s
    const tocUrl = urlTemplate
      ? urlTemplate.replace('%s', this.extractBookId(bookId, idRegex))
      : detailUrl
    return { tocUrl, infoUrl: detailUrl || tocUrl }
  }

  /** 相对 URL 解析：绝对 URL / 协议相对 // / 站内相对路径（相对 currentUrl 解析） */
  private resolveUrlRelative(href: string, currentUrl: string): string {
    if (!href) return ''
    if (/^https?:\/\//i.test(href)) return href
    if (href.startsWith('//')) return `https:${href}`
    try {
      return new URL(href, currentUrl).href
    }
    catch {
      return this.resolvePath(href)
    }
  }

  private extractText(parent: HTMLElement, rule?: SelectorRule): string {
    if (!rule) return ''
    let el = parent.querySelector(rule.selector)
    if (rule.nthchild !== undefined) {
      const all = parent.querySelectorAll(rule.selector)
      if (all.length > rule.nthchild)
        el = all[rule.nthchild]
    }
    if (!el) this.miss(`选择器未命中 ${rule.selector}`)
    let text = el?.textContent?.trim() || ''
    text = this.applyHandler(text, rule)
    return text
  }

  private extractAttr(parent: HTMLElement, rule: SelectorRule, attr: string): string {
    let el = parent.querySelector(rule.selector)
    if (rule.nthchild !== undefined) {
      const all = parent.querySelectorAll(rule.selector)
      if (all.length > rule.nthchild)
        el = all[rule.nthchild]
    }
    if (!el) this.miss(`选择器未命中 ${rule.selector}`)
    let val = el?.getAttribute(attr) || ''
    if (el && !val) this.miss(`attr 空 ${attr} @${rule.selector}`)
    if (rule.subPath && val && !val.startsWith('http'))
      val = `${this.rule.origin}${val}`
    return val
  }

  private extractImage(parent: HTMLElement, rule?: SelectorRule): string {
    if (!rule) return ''
    return this.extractAttr(parent, rule, rule.attr || 'src')
  }

  private extractMetaOrEl(root: HTMLElement, rule: SelectorRule): string {
    let el = root.querySelector(rule.selector)
    // 与 extractText 对齐：详情字段（catalogs.infomation）也支持 nthchild
    // （站点详情页作者/状态等是 .bookdmore 里无标记的第 N 个 <p>，只能按序号取）
    if (rule.nthchild !== undefined) {
      const all = root.querySelectorAll(rule.selector)
      if (all.length > rule.nthchild)
        el = all[rule.nthchild]
    }
    if (!el) {
      this.miss(`选择器未命中 ${rule.selector}`)
      return ''
    }

    if (rule.type === 'element') {
      let val = rule.attr ? (el.getAttribute(rule.attr) || '') : (el.textContent || '')
      val = this.resolveUrl(val, rule.subPath)
      val = val.trim()
      return this.applyHandler(val, rule)
    }

    // meta 标签优先取 content 属性
    let val = el.getAttribute('content') || el.textContent || ''
    val = this.resolveUrl(val, rule.subPath)
    val = val.trim()
    return this.applyHandler(val, rule)
  }

  private applyHandler(text: string, rule: SelectorRule): string {
    if (!rule.handler) return text
    if (rule.handler.replace)
      return text.replace(new RegExp(rule.handler.replace, 'g'), rule.handler.replaceValue || '')
    return text
  }

  private resolvePath(href: string): string {
    if (!href) return ''
    if (href.startsWith('http')) return href
    if (href.startsWith('//')) return `https:${href}`
    return `${this.rule.origin}${href.startsWith('/') ? '' : '/'}${href}`
  }

  /** 统一 URL 拼接：处理绝对 URL、协议相对 URL (//host/...)、站内相对路径 */
  private resolveUrl(val: string, subPath?: boolean): string {
    if (!val || !subPath) return val
    if (val.startsWith('http')) return val
    // 协议相对 URL（//www.sourceB.test/...）：镜像站 OG meta 常出现跨域 URL
    if (val.startsWith('//')) return `https:${val}`
    return `${this.rule.origin}${val.startsWith('/') ? '' : '/'}${val}`
  }

  // ─── 目录 ──────────────────────────────────────────────────

  private async extractChapters(
    root: HTMLElement,
    currentUrl: string,
    rules: NonNullable<NovelSourceRule['catalogs']>['rules'],
    collected: NovelChapter[] = [],
    depth = 0,
    seen: Set<string> = new Set(),
  ): Promise<NovelChapter[]> {
    // 防止无限递归（最多 20 页目录）
    if (depth >= 20) return collected
    const { wrapContainer, pagination, redirect } = rules

    this.collectChapterLinks(root, wrapContainer.selector, currentUrl, collected, seen)

    if (redirect) {
      const redirectEl = root.querySelector(redirect.selector)
      const redirectHref = redirectEl?.getAttribute('href')
      if (redirectHref) {
        const nextUrl = this.resolveUrlRelative(redirectHref, currentUrl)
        const nextHtml = await this.text(nextUrl).catch(() => '')
        if (nextHtml) {
          const nextRoot = parse(nextHtml)
          return this.extractChapters(nextRoot, nextUrl, rules, collected, depth + 1, seen)
        }
      }
    }

    if (pagination) {
      const els = root.querySelectorAll(pagination.selector)

      // select/option 模式：option 有 value 属性 → 一次性收集全部分页 URL
      const options = els.filter(el => el.getAttribute('value') !== null)
      if (options.length > 0) {
        const pageUrls = options
          .map(el => el.getAttribute('href') || el.getAttribute('value') || '')
          .filter(Boolean)
          .map(p => this.resolveUrlRelative(p, currentUrl))
        const all = [currentUrl, ...pageUrls]
        const unique = [...new Set(all)].filter(u => u !== currentUrl)
        if (unique.length > 0) {
          const pages = await this.fetchPages(unique, 4)
          for (const page of pages) {
            // select/option 是跨页场景,必须传共享 seen —— 缺省新建会退化为页内判重,
            // 分页边界的重复章节会重复入目录(2026-09 审查 P1-1)
            this.collectChapterLinks(page.root, wrapContainer.selector, page.url, collected, seen)
          }
          return collected
        }
      }

      // "下一页"按钮递归模式
      const $next = els[els.length - 1]
      const nextPath = $next?.getAttribute('href') || ''
      const nextText = $next?.textContent?.trim() || ''
      if (nextPath && /下一页|下页/.test(nextText)) {
        const nextUrl = pagination.fullpath
          ? `${this.rule.origin}${new URL(currentUrl).pathname}${nextPath}`
          : this.resolveUrlRelative(nextPath, currentUrl)
        if (nextUrl !== currentUrl) {
          const nextHtml = await this.text(nextUrl).catch(() => '')
          if (nextHtml) {
            const nextRoot = parse(nextHtml)
            return this.extractChapters(nextRoot, nextUrl, rules, collected, depth + 1, seen)
          }
        }
      }
    }

    return collected
  }

  private collectChapterLinks(
    root: HTMLElement,
    selector: string,
    currentUrl: string,
    collected: NovelChapter[],
    seen: Set<string> = new Set(),
  ): void {
    const wrapEls = root.querySelectorAll(selector)
    for (const el of wrapEls) {
      const href = el.getAttribute('href') || ''
      const title = el.textContent?.trim() || ''
      if (!href || !title) continue

      const fullUrl = this.resolveUrlRelative(href, currentUrl)

      // Set 判重替代 collected.some 线性扫:万级章节 O(n²) → O(n)(2026-09 审计 5.6)
      if (seen.has(fullUrl)) continue
      seen.add(fullUrl)
      collected.push({
        id: href.replace(/\.html$/, '').split('/').pop() || String(collected.length),
        title,
        url: fullUrl,
      })
    }
  }

  /** 并发抓取多个页面（单页失败不抛错），保持输入顺序 */
  private async fetchPages(
    urls: string[],
    concurrency = 4,
  ): Promise<Array<{ url: string; root: HTMLElement }>> {
    const results: Array<{ url: string; root: HTMLElement } | undefined> = []
    let i = 0
    const workers = Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
      while (i < urls.length) {
        const idx = i++
        const url = urls[idx]
        try {
          const html = await this.text(url)
          results[idx] = html ? { url, root: parse(html) } : undefined
        }
        catch {
          results[idx] = undefined
        }
      }
    })
    await Promise.all(workers)
    return results.filter((r): r is { url: string; root: HTMLElement } => !!r)
  }

  // ─── 正文 ──────────────────────────────────────────────────

  /** 提取单页正文（steps 1-6 + 清理空白）：供 getChapterPage 单页懒加载与整章递归拼接复用。 */
  private extractPageText(
    html: string,
    rules: NonNullable<NovelSourceRule['content']>['rules'],
  ): string {
    const root = parse(html)
    const {
      wrapContainer,
      lineBreak,
      paragraphTag,
      paragraphTagClosed,
      filterTxt,
      filterTag,
    } = rules

    // 1. 取容器原始 HTML（多元素拼接，与 so-novel els.html() 语义一致）
    const els = root.querySelectorAll(wrapContainer.selector)
    let raw = els.length > 0
      ? els.map(el => el.innerHTML || '').join('')
      : root.querySelector(wrapContainer.selector)?.innerHTML || ''

    // 2. qsbs base64 解码（特定规则站正文）
    if (raw && (this.rule.content?.handler?.decodeQsbsBase64 || raw.includes('qsbs.bb'))) {
      raw = decodeQsbsBase64(raw)
    }

    // 3. filterTxt：正则作用于含标签的原始 HTML 串（与 so-novel 一致）
    raw = applyFilterTxt(raw, filterTxt)

    // 4. filterTag：CSS 选择器删除元素
    if (raw && filterTag) {
      try {
        const froot = parse(raw)
        froot.querySelectorAll(filterTag).forEach(el => el.remove())
        raw = froot.innerHTML || raw
      }
      catch { /* 非法选择器忽略 */ }
    }

    // 4.5 剥残余 script/style：node-html-parser 的 textContent 会把脚本代码当作文本返回
    if (raw)
      raw = stripScriptStyle(raw)

    // 5. 段落归一化：paragraphTag > paragraphTagClosed > br
    let text = raw ? normalizeParagraphHtml(raw, { paragraphTag, paragraphTagClosed, lineBreak }) : ''

    // 6. 剥标签成纯文本
    if (text) {
      const tRoot = parse(text)
      text = tRoot.textContent || ''
      text = text.replace(/ /g, ' ').replace(/&nbsp;/gi, ' ')
    }

    // 8. 清理空白 + 兼容旧 handler.replace 删行
    const lines = text.split(/\n/).map(l => l.trim().replace(/\s+/g, ' ')).filter(Boolean)

    if (this.rule.content?.handler?.replace) {
      for (const r of this.rule.content.handler.replace) {
        if (r.type === 'Array' && lines.length > r.value)
          lines.splice(r.value, 1)
      }
    }

    return lines.join('\n')
  }

  private async extractContentRecursive(
    url: string,
    rules: NonNullable<NovelSourceRule['content']>['rules'],
    depth = 0,
    seen: Set<string> = new Set(),
    options?: { timeout?: number, retries?: number },
  ): Promise<string> {
    // 防止无限递归（最多 10 页拼接）
    if (depth >= 10 || seen.has(url)) return ''
    seen.add(url)

    let html: string
    try {
      html = await this.text(url, options)
    }
    catch {
      if (depth === 0) throw new Error(`${this.name}: 获取正文失败`)
      return ''
    }
    if (!html) {
      if (depth === 0) throw new Error(`${this.name}: 获取正文失败`)
      return ''
    }

    let text = this.extractPageText(html, rules)

    // 7. 章内分页拼接（"下一页"链接递归）
    if (rules.pagination && text) {
      const root = parse(html)
      const nextUrl = this.resolveContentNextUrl(root, rules.pagination.selector, url)
      if (nextUrl && !this.isContentLastPage(root, rules.pagination.selector, nextUrl)) {
        const nextContent = await this.extractContentRecursive(nextUrl, rules, depth + 1, seen, options)
        if (nextContent) text += `\n${nextContent}`
      }
    }

    return text
  }


  /** 找章内"下一页"链接：从后往前跳过"上一页/上一章"，href 非空且不等于当前页 */
  private resolveContentNextUrl(root: HTMLElement, selector: string, currentUrl: string): string {
    const els = root.querySelectorAll(selector)
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i]
      const href = el.getAttribute('href') || el.getAttribute('value') || ''
      const text = el.textContent?.trim() || ''
      if (!href) continue
      if (/(上一页|上一章|上章|prev)/i.test(text)) continue
      const nextUrl = this.resolveUrlRelative(href, currentUrl)
      if (nextUrl && nextUrl !== currentUrl) return nextUrl
    }
    return ''
  }

  /**
   * 判断分页是否已到最后一页（对齐 so-novel ChapterParser.isLastPage 通用规则）：
   * nextUrl 不以 "[-_]\d.html" 结尾 && 链接文本含 下一章/没有了/书末页/>> → 是最后一页
   */
  private isContentLastPage(root: HTMLElement, selector: string, nextUrl: string): boolean {
    const els = root.querySelectorAll(selector)
    const text = els.map(el => el.textContent?.trim() || '').join(' ')
    return !/[-_]\d\.html$/i.test(nextUrl) && /(下一章|没有了|书末页|>>)/.test(text)
  }
}

/** 兼容旧版规则：分类 id 曾带 'list' 前缀（如 'list1'），模板 /list{s}/ 需要纯数字路径片段。 */
export function normalizeCategoryId(id: string): string {
  return id.replace(/^list/i, '')
}

// ─── 通用列表页解析（榜单/分类共用） ────────────────────────

/**
 * 解析杰奇 CMS 系列表页（榜单/分类/完本共用同一 <dl> 结构）。
 *
 * 每本书结构：
 *   <dl>
 *     <dt><a href="/.../"><img src="封面" alt="书名"></a></dt>
 *     <dd><h3><a href="/.../">[分类]书名</a></h3></dd>
 *     <dd class="book_other">作者：<span><a>作者名</a></span></dd>
 *     <dd class="book_other">状态：完本/连载</dd>
 *     <dd class="book_other">最新章节：<a>章节名</a></dd>
 *   </dl>
 *
 * @param html    页面 HTML（空串返回 []）
 * @param rules   列表解析规则（缺省字段按杰奇 CMS 结构回退）
 * @param topN    最多返回条数
 * @param origin  站点根 URL（相对链接拼接）
 */
export function parseRuleListPage(html: string, rules: ListPageRule, topN: number, origin: string): RankEntry[] {
  if (!html) return []
  const root = parse(html)
  const entries: RankEntry[] = []
  const seen = new Set<string>()

  const absUrl = (href: string): string => {
    if (!href) return ''
    if (/^https?:\/\//i.test(href)) return href
    if (href.startsWith('//')) return `https:${href}`
    return `${origin}${href.startsWith('/') ? '' : '/'}${href}`
  }

  const extractText = (parent: HTMLElement, rule?: SelectorRule): string => {
    if (!rule) return ''
    let el = parent.querySelector(rule.selector)
    if (rule.nthchild !== undefined) {
      const all = parent.querySelectorAll(rule.selector)
      if (all.length > rule.nthchild) el = all[rule.nthchild]
    }
    const text = el?.textContent?.trim() || ''
    // 与搜索/详情解析路径对齐：SelectorRule.handler 后处理（如剥「作者：」前缀）在列表页同样生效
    if (!rule.handler) return text
    if (rule.handler.replace)
      return text.replace(new RegExp(rule.handler.replace, 'g'), rule.handler.replaceValue || '')
    return text
  }

  const extractAttr = (parent: HTMLElement, rule: SelectorRule, attr: string): string => {
    let el = parent.querySelector(rule.selector)
    if (rule.nthchild !== undefined) {
      const all = parent.querySelectorAll(rule.selector)
      if (all.length > rule.nthchild) el = all[rule.nthchild]
    }
    return el?.getAttribute(attr) || ''
  }

  const wrapSelector = rules.wrapContainer?.selector || 'dl'
  for (const el of root.querySelectorAll(wrapSelector)) {
    // 详情链接：显式选择器优先，缺省回退 <dt a>（封面链接）
    let href = extractAttr(el, rules.pathname, 'href')
    if (!href) href = el.querySelector('dt a')?.getAttribute('href') || ''
    if (!href) continue
    const sourceUrl = absUrl(href)
    if (seen.has(sourceUrl)) continue
    seen.add(sourceUrl)

    // 封面
    let coverUrl = rules.image ? extractAttr(el, rules.image, 'src') : ''
    if (coverUrl && !coverUrl.startsWith('http')) coverUrl = absUrl(coverUrl)

    // 标题 + [分类] 前缀剥离
    let title = extractText(el, rules.bookName)
    if (!title) title = el.querySelector('dt img')?.getAttribute('alt') || ''
    let category = rules.category ? extractText(el, rules.category) : ''
    if (rules.stripCategoryPrefix !== false) {
      const m = title.match(/^\[(.+?)\]/)
      if (m) {
        if (!category) category = m[1]
        title = title.replace(/^\[.+?\]/, '')
      }
    }
    title = cleanText(title)
    if (!title || title.length < 2) continue

    // 作者/状态/最新章节：显式选择器优先；缺省扫描 dd.book_other 前缀
    let author = cleanText(extractText(el, rules.author))
    let status = cleanText(extractText(el, rules.status))
    let latest = cleanText(extractText(el, rules.latestChapter))
    if (!rules.author || !rules.status || !rules.latestChapter) {
      for (const dd of el.querySelectorAll('dd.book_other')) {
        const t = cleanText(dd.textContent || '')
        if (t.startsWith('作者：') && !author) {
          author = cleanText(dd.querySelector('span a')?.textContent || dd.querySelector('span')?.textContent || t.replace(/^作者：/, ''))
        }
        else if (t.startsWith('状态：') && !status) {
          status = t.replace(/^状态：/, '').trim()
        }
        else if (t.startsWith('最新章节：') && !latest) {
          latest = cleanText(dd.querySelector('a')?.textContent || '')
        }
      }
    }

    entries.push({
      id: sourceUrl,
      title,
      author,
      coverUrl,
      description: '',
      category,
      status,
      score: '',
      tags: [],
      latestChapter: latest || undefined,
      sourceUrl,
    })
    if (entries.length >= topN) break
  }

  return entries
}
