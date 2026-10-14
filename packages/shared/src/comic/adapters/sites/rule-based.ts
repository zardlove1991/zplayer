/**
 * 规则驱动漫画源适配器
 *
 * 解释 ComicSourceRule JSON 配置，用 node-html-parser 解析 HTML，零代码添加漫画源。
 * 复用 novel 规则书源（rule-based）的思路，针对漫画差异：
 *   - 正文不是文本，而是「图片 URL 列表」：content 规则从章节页提取图片
 *   - 部分站点正文图集在 window.<var>={...} 裸 JS 对象里（scriptJson 规则，
 *     见 comic adapters/utils 的 extractScriptJson / looseJsonParse）
 *   - 目录按「卷/分组」组织（getChapters(bookId, groupId, page)），详情页即目录页
 *   - 排行（rank）与首页（home）都是「列表页 + 条目提取」，形状与搜索一致
 *
 * 能力门控（capabilities）由规则字段有无推导：search/detail/read/rank/home。
 */
import { parse } from 'node-html-parser'
import type { HTMLElement } from 'node-html-parser'
import type {
  ComicBook, ComicCapabilities, ComicChapter, ComicChapterContent, ComicGroup,
  ComicHomeResult, ComicListItem, IComicAdapter,
} from '../types'
import type {
  ComicContentRule, ComicListInfoRule, ComicRankRule, ComicSearchRule,
  ComicSelectorRule, ComicSourceRule,
} from '../rule-types'
import { extractScriptJson, fetchText, getByPath, looseJsonParse, sanitizeDescription } from '../utils'
import { beginRuleDiag, diagNet, diagNote, endRuleDiag, type RuleDiagSession } from '../../../core/rule-diagnostics'

/** 目录分页大小（getChapters 按此切片，缓存内切片无额外请求） */
const CHAPTER_PAGE_SIZE = 200

/** 由 origin 推导规则源唯一 key（与 novel factory 的 ruleKeyFromOrigin 一致） */
export function ruleKeyFromOrigin(origin: string): string {
  return origin
    .replace(/^https?:\/\//, '')
    .replace(/[./]/g, '_')
    .replace(/_+$/, '')
}

export class RuleBasedComicAdapter implements IComicAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: ComicCapabilities
  /** 规则 origin（保真协议，可能为 http://） */
  readonly origin: string

  /** 章节列表缓存（bookId → chapters），详情页即目录页时避免重复抓取 */
  private chaptersCache = new Map<string, ComicChapter[]>()

  constructor(private rule: ComicSourceRule) {
    this.origin = rule.origin
    this.key = ruleKeyFromOrigin(rule.origin)
    this.name = rule.name
    this.capabilities = {
      search: !!rule.search,
      detail: !!rule.catalogs,
      read: !!rule.content,
      home: !!rule.home,
      rank: !!rule.rank,
      category: false,
    }
  }

  // ─── 诊断（批次 D）：text() 网络扼点 + withDiag 操作包装 + extract 未命中计数 ───

  private _diag: RuleDiagSession | null = null

  private text(url: string, options?: Parameters<typeof fetchText>[1]): Promise<string> {
    const s = this._diag
    if (!s) return fetchText(url, options)
    const t0 = Date.now()
    return fetchText(url, options).then(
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

  /** 操作级诊断包装（同源并发时 session 单槽可能混记，诊断粒度可接受——与 novel 引擎同款）。 */
  private async withDiag<T>(op: string, fn: () => Promise<T>): Promise<T> {
    const s = beginRuleDiag({ domain: 'comic', source: this.key, sourceName: this.name, op })
    const prev = this._diag
    this._diag = s
    try {
      const r = await fn()
      const detail = Array.isArray(r) ? `${r.length} 项`
        : r && typeof r === 'object' && 'pages' in (r as Record<string, unknown>)
          ? `${(r as unknown as { pages: unknown[] }).pages.length} 图`
          : '完成'
      endRuleDiag(s, true, detail)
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

  private miss(key: string): void {
    diagNote(this._diag, key)
  }

  // ─── Search ────────────────────────────────────────────────

  async search(keyword: string, page = 1): Promise<ComicListItem[]> {
    if (!this.rule.search) return []
    return this.withDiag('search', () => this.searchImpl(keyword, page))
  }

  private async searchImpl(keyword: string, page: number): Promise<ComicListItem[]> {
    const { pathname, method, query, rules, cookies, pageParam } = this.rule.search!
    let url = this.buildUrl(pathname, query, keyword)
    if (pageParam && page > 1) url = this.appendQuery(url, pageParam, String(page))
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
    return this.extractListItems(root, rules.wrapContainer.selector, rules.infomation)
  }

  // ─── Detail ────────────────────────────────────────────────

  async getBookDetail(bookId: string): Promise<ComicBook> {
    if (!this.rule.catalogs) throw new Error(`${this.name}: 不支持详情查询`)
    return this.withDiag('detail', () => this.getBookDetailImpl(bookId))
  }

  private async getBookDetailImpl(bookId: string): Promise<ComicBook> {
    const { rules, urlTemplate, idRegex } = this.rule.catalogs!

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

    const infoUrl = detailUrl || tocUrl

    // 并行抓详情页 + 目录页；单页失败不阻塞整体
    const [detailHtml, tocHtml] = await Promise.all([
      infoUrl ? this.text(infoUrl).catch(() => '') : Promise.resolve(''),
      tocUrl !== infoUrl ? this.text(tocUrl).catch(() => '') : Promise.resolve(''),
    ])

    if (!detailHtml && !tocHtml) throw new Error(`${this.name}: 获取详情页失败`)

    const infoRoot = detailHtml ? parse(detailHtml) : null
    const tocRoot = tocHtml ? parse(tocHtml) : infoRoot

    // 目录优先从目录页提；目录页为空时回退详情页（部分站点详情页即目录页）
    let chapters: ComicChapter[] = []
    if (tocRoot) chapters = await this.extractChapters(tocRoot, tocUrl || infoUrl, [], 0)
    if (chapters.length === 0 && tocRoot !== infoRoot && infoRoot) {
      chapters = await this.extractChapters(infoRoot, infoUrl, [], 0)
    }
    this.chaptersCache.set(bookId, chapters)

    const root = infoRoot || tocRoot
    const info = rules.infomation

    const bookName = root ? this.extractMetaOrEl(root, info.bookName) : ''
    const author = root ? this.extractMetaOrEl(root, info.author) : ''
    const categories = root ? this.extractMetaOrEl(root, info.categories) : ''
    const status = root ? this.extractMetaOrEl(root, info.status) : ''

    return {
      site: this.key,
      bookId,
      title: bookName || bookId,
      authors: author ? [author] : undefined,
      coverUrl: root ? this.extractImage(root, info.image) : undefined,
      lastChapter: root ? this.extractMetaOrEl(root, info.latestChapter) : undefined,
      description: root ? sanitizeDescription(this.extractMetaOrEl(root, info.description)) || undefined : undefined,
      tags: categories ? categories.split(/\s+/).filter(Boolean) : undefined,
      status: status || undefined,
      region: root ? this.extractMetaOrEl(root, info.region) || undefined : undefined,
      groups: this.extractGroups(root, rules, chapters.length),
      sourceUrl: infoUrl || tocUrl || undefined,
    }
  }

  // ─── Chapters ──────────────────────────────────────────────

  async getChapters(bookId: string, groupId: string, page = 1): Promise<ComicChapter[]> {
    if (!this.rule.catalogs) return []
    return this.withDiag('chapters', () => this.getChaptersImpl(bookId, groupId, page))
  }

  private async getChaptersImpl(bookId: string, groupId: string, page: number): Promise<ComicChapter[]> {
    let all = this.chaptersCache.get(bookId)
    if (!all) {
      // 未缓存：先拉详情（详情页即目录页），失败返回空
      try {
        await this.getBookDetail(bookId)
      }
      catch {
        return []
      }
      all = this.chaptersCache.get(bookId) || []
    }

    const gid = groupId || 'default'
    const filtered = all.filter(c => (c.groupId || 'default') === gid)
    const start = (page - 1) * CHAPTER_PAGE_SIZE
    return filtered.slice(start, start + CHAPTER_PAGE_SIZE)
  }

  // ─── Content ───────────────────────────────────────────────

  async getChapterContent(bookId: string, chapterId: string): Promise<ComicChapterContent> {
    if (!this.rule.content) throw new Error(`${this.name}: 不支持阅读`)
    return this.withDiag('content', () => this.getChapterContentImpl(bookId, chapterId))
  }

  private async getChapterContentImpl(bookId: string, chapterId: string): Promise<ComicChapterContent> {
    const content = this.rule.content!
    const chapterUrl = this.resolveChapterUrl(chapterId, content)

    const html = await this.text(chapterUrl).catch((e: any) => {
      throw new Error(`${this.name}: 获取正文失败：${e?.message || e}`)
    })
    if (!html) throw new Error(`${this.name}: 获取正文失败`)

    const scriptJson = content.rules.scriptJson
    if (scriptJson) {
      const varName = scriptJson.varName || 'comicInfo'
      const raw = extractScriptJson(html, varName)
      if (!raw) {
        throw new Error(`${this.name}: 章节页未找到 window.${varName} 数据（URL 失效或站点改版）`)
      }
      const obj = looseJsonParse<any>(raw)
      const comicId = scriptJson.comicIdPath ? String(getByPath(obj, scriptJson.comicIdPath) ?? '') : ''
      const title = scriptJson.titlePath
        ? String(getByPath(obj, scriptJson.titlePath) ?? '').trim()
        : ''

      const prevVal = scriptJson.prevPath ? getByPath(obj, scriptJson.prevPath) : undefined
      const nextVal = scriptJson.nextPath ? getByPath(obj, scriptJson.nextPath) : undefined

      const pages = this.extractScriptPages(obj, scriptJson.imagesPath, chapterUrl)
      return {
        chapter: {
          // id 保持请求的 chapterId，历史/书架按此稳定 upsert
          id: chapterId,
          title: title || this.titleFromUrl(chapterUrl),
          prevId: prevVal == null || prevVal === '' ? undefined : this.resolveScriptChapterUrl(String(prevVal), comicId, scriptJson.prevUrlTemplate),
          nextId: nextVal == null || nextVal === '' ? undefined : this.resolveScriptChapterUrl(String(nextVal), comicId, scriptJson.nextUrlTemplate),
        },
        pages,
      }
    }

    // DOM 图片规则（含章内分页递归）
    const root = parse(html)
    const pages = await this.extractDomImagesRecursive(chapterUrl, content.rules, 0, new Set())
    const title = this.extractContentTitle(root, content.rules, chapterUrl)
    const prevId = this.resolveDomChapterId(root, content.rules.prev, chapterUrl)
    const nextId = this.resolveDomChapterId(root, content.rules.next, chapterUrl)

    return {
      chapter: {
        id: chapterId,
        title,
        prevId,
        nextId,
      },
      pages,
    }
  }

  // ─── Ranking ───────────────────────────────────────────────

  async getRanking(page = 1): Promise<ComicListItem[]> {
    if (!this.rule.rank) return []
    // 无分页配置的榜单：第一页即全部，第二页返回空（停止「加载更多」）
    if (page > 1 && !this.rule.rank.pageParam && !this.rule.rank.pathname.includes('%p')) return []
    return this.withDiag('rank', () => this.getRankingImpl(page))
  }

  private async getRankingImpl(page: number): Promise<ComicListItem[]> {
    const url = this.buildRankUrl(this.rule.rank!, page)
    const html = await this.text(url).catch(() => '')
    if (!html) return []

    const root = parse(html)
    const rankRule = this.rule.rank!
    return this.extractListItems(root, rankRule.rules.wrapContainer.selector, rankRule.rules.infomation)
  }

  // ─── Home ──────────────────────────────────────────────────

  async getHome(): Promise<ComicHomeResult> {
    const home: ComicHomeResult = { weeklyFree: [], weeklyUpdates: [] }
    if (!this.rule.home) return home
    return this.withDiag('home', () => this.getHomeImpl(home))
  }

  private async getHomeImpl(home: ComicHomeResult): Promise<ComicHomeResult> {
    for (const section of this.rule.home!.sections) {
      const pathname = section.pathname.startsWith('/') ? section.pathname : `/${section.pathname}`
      const url = `${this.origin}${pathname}`
      const html = await this.text(url).catch(() => '')
      if (!html) continue
      const root = parse(html)
      home[section.key] = this.extractListItems(root, section.rules.wrapContainer.selector, section.rules.infomation)
    }
    return home
  }

  // ─── Private: URL / 文本提取 ──────────────────────────────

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

  private appendQuery(url: string, key: string, value: string): string {
    const sep = url.includes('?') ? '&' : '?'
    return `${url}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`
  }

  private buildRankUrl(rank: ComicRankRule, page: number): string {
    let pathname = rank.pathname.includes('%p')
      ? rank.pathname.replace('%p', String(page))
      : rank.pathname
    const path = pathname.startsWith('/') ? pathname : `/${pathname}`
    let url = `${this.rule.origin}${path}`
    if (rank.pageParam && page > 1) url = this.appendQuery(url, rank.pageParam, String(page))
    return url
  }

  private resolveChapterUrl(chapterId: string, content: ComicContentRule): string {
    if (chapterId.startsWith('http')) return chapterId
    if (content.chapterUrlTemplate) return content.chapterUrlTemplate.replace('%s', chapterId)
    return `${this.rule.origin}/${chapterId}`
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
    return this.text(url, { method: 'POST', data, headers })
  }

  /** 解析 so-novel 风格 cookies：{k: v} → k=v; ...；原始 Cookie 串去引号 */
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
        const m = new RegExp(idRegex).exec(bookId)
        if (m?.[1]) return m[1]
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

  private resolvePath(href: string): string {
    if (!href) return ''
    if (href.startsWith('http')) return href
    if (href.startsWith('//')) return `https:${href}`
    return `${this.rule.origin}${href.startsWith('/') ? '' : '/'}${href}`
  }

  /** 统一 URL 拼接：处理绝对 URL、协议相对 URL、站内相对路径 */
  private resolveUrl(val: string, subPath?: boolean): string {
    if (!val || !subPath) return val
    if (val.startsWith('http')) return val
    if (val.startsWith('//')) return `https:${val}`
    return `${this.rule.origin}${val.startsWith('/') ? '' : '/'}${val}`
  }

  private extractText(parent: HTMLElement, rule?: ComicSelectorRule): string {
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

  private extractAttr(parent: HTMLElement, rule: ComicSelectorRule, attr: string): string {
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

  private extractImage(parent: HTMLElement, rule?: ComicSelectorRule): string {
    if (!rule) return ''
    return this.extractAttr(parent, rule, rule.attr || 'src')
  }

  private extractMetaOrEl(root: HTMLElement, rule?: ComicSelectorRule): string {
    if (!rule) return ''
    const el = root.querySelector(rule.selector)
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

  private applyHandler(text: string, rule: ComicSelectorRule): string {
    if (!rule.handler) return text
    if (rule.handler.replace)
      return text.replace(new RegExp(rule.handler.replace, 'g'), rule.handler.replaceValue || '')
    return text
  }

  private toAuthors(text: string): string[] | undefined {
    if (!text) return undefined
    return text
      .split(/[\/、,，;；]/)
      .map(s => s.trim())
      .filter(Boolean)
  }

  private parsePopular(text: string): number | undefined {
    if (!text) return undefined
    const n = Number(text.replace(/[^\d]/g, ''))
    return Number.isFinite(n) && n > 0 ? n : undefined
  }

  private titleFromUrl(url: string): string {
    const seg = url.replace(/\/+$/, '').split('/').pop() || ''
    return decodeURIComponent(seg).replace(/\.html?$/, '') || url
  }

  // ─── Private: 列表条目 ────────────────────────────────────

  private extractListItems(
    root: HTMLElement,
    wrapSelector: string,
    info: ComicListInfoRule,
  ): ComicListItem[] {
    const results: ComicListItem[] = []
    for (const el of root.querySelectorAll(wrapSelector)) {
      const href = this.extractAttr(el, info.pathname, 'href')
      if (!href) continue
      results.push({
        site: this.key,
        bookId: this.resolvePath(href),
        title: this.extractText(el, info.bookName),
        authors: this.toAuthors(this.extractText(el, info.author)),
        coverUrl: this.extractImage(el, info.image),
        lastChapter: this.extractText(el, info.latestChapter),
        popular: this.parsePopular(this.extractText(el, info.popular)),
      })
    }
    return results
  }

  // ─── Private: 目录 ────────────────────────────────────────

  private async extractChapters(
    root: HTMLElement,
    currentUrl: string,
    collected: ComicChapter[],
    depth: number,
  ): Promise<ComicChapter[]> {
    if (depth >= 20) return collected
    const { wrapContainer, pagination, redirect, group, pageCount } = this.rule.catalogs!.rules

    this.collectChapterLinks(root, wrapContainer.selector, currentUrl, collected, group, pageCount)

    if (redirect) {
      const redirectEl = root.querySelector(redirect.selector)
      const redirectHref = redirectEl?.getAttribute('href')
      if (redirectHref) {
        const nextUrl = this.resolveUrlRelative(redirectHref, currentUrl)
        const nextHtml = await this.text(nextUrl).catch(() => '')
        if (nextHtml) {
          const nextRoot = parse(nextHtml)
          return this.extractChapters(nextRoot, nextUrl, collected, depth + 1)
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
        const unique = [...new Set(pageUrls)].filter(u => u && u !== currentUrl)
        if (unique.length > 0) {
          const pages = await this.fetchPages(unique, 4)
          for (const page of pages) {
            this.collectChapterLinks(page.root, wrapContainer.selector, page.url, collected, group, pageCount)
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
        if (nextUrl && nextUrl !== currentUrl) {
          const nextHtml = await this.text(nextUrl).catch(() => '')
          if (nextHtml) {
            const nextRoot = parse(nextHtml)
            return this.extractChapters(nextRoot, nextUrl, collected, depth + 1)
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
    collected: ComicChapter[],
    groupRule?: ComicSelectorRule,
    pageCountRule?: ComicSelectorRule,
  ): void {
    for (const el of root.querySelectorAll(selector)) {
      const href = el.getAttribute('href') || ''
      const title = el.textContent?.trim() || ''
      if (!href || !title) continue

      // 漫画章节 id 用完整 URL：getChapterContent 只需 chapterId 即可直连
      const fullUrl = this.resolveUrlRelative(href, currentUrl)
      if (!fullUrl) continue

      const groupId = groupRule ? this.extractText(el, groupRule) || 'default' : 'default'
      const pageCountText = pageCountRule ? this.extractText(el, pageCountRule) : ''
      const pageCount = pageCountText ? Number(pageCountText.replace(/[^\d]/g, '')) || undefined : undefined

      if (!collected.some(c => c.id === fullUrl)) {
        collected.push({
          id: fullUrl,
          title,
          groupId,
          pageCount,
        })
      }
    }
  }

  private extractGroups(root: HTMLElement | null, rules: NonNullable<ComicSourceRule['catalogs']>['rules'], chapterCount: number): ComicGroup[] {
    const groupRule = rules.group
    if (!groupRule) {
      return [{ id: 'default', name: '主线', chapterCount }]
    }
    // 有分组规则：从目录元素上收集出现的分组名
    const groupNames = new Set<string>()
    for (const el of root?.querySelectorAll(rules.wrapContainer.selector) || []) {
      const name = this.extractText(el, groupRule)
      if (name) groupNames.add(name)
    }
    if (groupNames.size === 0) return [{ id: 'default', name: '主线', chapterCount }]
    const groups: ComicGroup[] = []
    for (const name of groupNames) {
      const id = name.trim() || 'default'
      groups.push({ id, name, chapterCount: -1 })
    }
    return groups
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

  // ─── Private: 正文（script JSON / DOM） ──────────────────

  /** 从 script JSON 提取图片 URL 数组（相对 URL 按章节页解析） */
  private extractScriptPages(obj: any, imagesPath: string | undefined, chapterUrl: string): Array<{ url: string; index: number }> {
    if (!imagesPath) return []
    const urls = getByPath(obj, imagesPath)
    if (!Array.isArray(urls)) return []
    const seen = new Set<string>()
    const pages: Array<{ url: string; index: number }> = []
    for (const u of urls) {
      const full = u == null ? '' : this.resolveUrlRelative(String(u), chapterUrl)
      if (!full || seen.has(full)) continue
      seen.add(full)
      pages.push({ url: full, index: pages.length })
    }
    return pages
  }

  /** 解析 script JSON 里的 prev/next 章节 id 为可 fetch 的 URL */
  private resolveScriptChapterUrl(value: string, comicId: string, template?: string): string {
    if (!value) return ''
    if (template) {
      if (template.includes('%c') && !comicId) return value
      return template.replace('%c', comicId).replace('%s', value)
    }
    if (/^https?:\/\//i.test(value)) return value
    if (value.startsWith('//')) return `https:${value}`
    return this.resolvePath(value)
  }

  private extractContentTitle(root: HTMLElement, rules: ComicContentRule['rules'], chapterUrl: string): string {
    if (rules.titleContainer) {
      const el = root.querySelector(rules.titleContainer.selector)
      const text = el?.textContent?.trim()
      if (text) return text
    }
    return this.titleFromUrl(chapterUrl)
  }

  private resolveDomChapterId(root: HTMLElement, rule: { selector: string } | undefined, chapterUrl: string): string | undefined {
    if (!rule) return undefined
    const el = root.querySelector(rule.selector)
    const href = el?.getAttribute('href')
    if (!href) return undefined
    return this.resolveUrlRelative(href, chapterUrl)
  }

  /** DOM 图片提取（含章内"下一页"递归，最多 10 页） */
  private async extractDomImagesRecursive(
    url: string,
    rules: ComicContentRule['rules'],
    depth: number,
    seen: Set<string>,
  ): Promise<Array<{ url: string; index: number }>> {
    if (depth >= 10 || seen.has(url)) return []
    seen.add(url)

    let html = ''
    try {
      html = await this.text(url)
    }
    catch {
      return []
    }
    if (!html) return []

    const root = parse(html)
    const pages: Array<{ url: string; index: number }> = []
    const containerSel = rules.wrapContainer?.selector
    const imageSel = rules.image?.selector || 'img'
    const attrs = Array.isArray(rules.attr)
      ? rules.attr
      : rules.attr
        ? [rules.attr]
        : ['data-src', 'data-original', 'data-lazy-src', 'data-url', 'src']

    const containers = containerSel ? root.querySelectorAll(containerSel) : [root]
    const seenUrls = new Set<string>()
    for (const container of containers) {
      for (const img of container.querySelectorAll(imageSel)) {
        let raw = ''
        for (const a of attrs) {
          raw = img.getAttribute(a) || ''
          if (raw) break
        }
        if (!raw) continue
        if (rules.skipUrl && new RegExp(rules.skipUrl).test(raw)) continue
        if (rules.urlFilter && rules.urlFilterReplace)
          raw = raw.replace(new RegExp(rules.urlFilter, 'g'), rules.urlFilterReplace)
        const full = this.resolveUrlRelative(raw, url)
        if (!full || seenUrls.has(full)) continue
        seenUrls.add(full)
        pages.push({ url: full, index: pages.length })
      }
    }

    if (rules.pagination && pages.length) {
      const nextUrl = this.resolveDomNextUrl(root, rules.pagination.selector, url)
      if (nextUrl) {
        const nextPages = await this.extractDomImagesRecursive(nextUrl, rules, depth + 1, seen)
        pages.push(...nextPages.map(p => ({ ...p, index: pages.length + p.index })))
      }
    }
    return pages
  }

  /** 章内"下一页"链接：从后往前跳过"上一页/上一章"，href 非空且不等于当前页 */
  private resolveDomNextUrl(root: HTMLElement, selector: string, currentUrl: string): string {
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
}

