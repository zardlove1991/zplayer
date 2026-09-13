/**
 * so-novel (freeok/so-novel, AGPL-3.0) 规则 → zplayer NovelSourceRule 转换器
 *
 * so-novel 的书源规则是纯 JSON 配置（bundle/rules/main.json 等），描述站点 DOM
 * 结构（Search/Book/Toc/Chapter 四段式）。本转换器把这类规则翻译成 zplayer 的
 * NovelSourceRule（搜索/目录/正文三段式），让用户可以直接导入 so-novel 规则 JSON。
 *
 * 语义对齐（参考 so-novel 源码）：
 *   - SourceUtils.applyDefaultRule：详情字段缺省时回退 OG meta 选择器
 *   - HtmlExtractor：selector@href / selector@src / meta[ ... ] 取 content，
 *     @js: / @java: 为后置 DSL（本转换器只识别已知安全模式，其余丢弃）
 *   - TocParser：book.url 正则提取 id → toc.url 模板 formatted(id)
 *   - ChapterFormatter：paragraphTagClosed / paragraphTag
 *
 * 暂不支持（转换时静默忽略，见各字段注释）：
 *   - search.nextPage（so-novel 聚合搜索分页；zplayer 搜索只取第一页）
 *   - book.latestChapterUrl / status、search.status / wordCount / lastUpdateTime
 *   - toc.isDesc、chapter.nextPageInJs / nextChapterLink
 *   - 任意 @js: / @java: 自定义脚本（无法在浏览器端安全执行）
 */
import type { NovelSourceRule, SearchRule, CatalogRule, ContentRule, SelectorRule } from './rule-types'

/** so-novel 规则 JSON 的原始结构（子集，仅含本转换器关心的字段） */
export interface SoNovelRule {
  url: string
  name: string
  comment?: string
  language?: string
  needProxy?: boolean
  disabled?: boolean
  /** 扩展字段：zplayer 不支持 GBK 自动检测，导入 GBK 源时手动补 */
  charset?: 'utf-8' | 'gbk'
  search?: SoNovelSearch
  book?: SoNovelBook
  toc?: SoNovelToc
  chapter?: SoNovelChapter
}

export interface SoNovelSearch {
  disabled?: boolean
  baseUri?: string
  timeout?: number
  url?: string
  method?: string
  /** POST 表单，JS 对象字面量字符串，如 "{searchkey: %s, searchtype: all}" */
  data?: string
  cookies?: string
  result?: string
  bookName?: string
  author?: string
  category?: string
  latestChapter?: string
  lastUpdateTime?: string
  status?: string
  wordCount?: string
  nextPage?: string
}

export interface SoNovelBook {
  baseUri?: string
  timeout?: number
  /** 从详情页 URL 提取 id 的正则，如 "http://host/book/(.*?)/" */
  url?: string
  bookName?: string
  author?: string
  intro?: string
  category?: string
  coverUrl?: string
  latestChapter?: string
  latestChapterUrl?: string
  lastUpdateTime?: string
  status?: string
}

export interface SoNovelToc {
  baseUri?: string
  timeout?: number
  /** 目录页 URL 模板（%s 替换为 bookId），缺省用 baseUri 模板或详情页 */
  url?: string
  /** 目录容器 selector（so-novel 先提取 list 的 HTML 再在子文档里查 item） */
  list?: string
  item?: string
  isDesc?: boolean
  nextPage?: string
}

export interface SoNovelChapter {
  baseUri?: string
  timeout?: number
  title?: string
  content?: string
  paragraphTagClosed?: boolean
  paragraphTag?: string
  filterTxt?: string
  filterTag?: string
  nextPage?: string
  nextPageInJs?: string
  nextChapterLink?: string
}

// ─── 内部工具 ──────────────────────────────────────────────

/** so-novel 查询串 = selector + 可选 "@..." 后缀（@href/@src/@js:.../@java:...），取第一个 @ 前的内容 */
function stripDsl(query: string | undefined): string {
  if (!query) return ''
  const at = query.indexOf('@')
  return (at > 0 ? query.slice(0, at) : query).trim()
}

/** 判断 DSL 是否为 qsbs / base64 解码（特定规则站正文） */
function hasBase64Dsl(query: string | undefined): boolean {
  if (!query) return false
  return /qsbs|base64\.decode|writeln/i.test(query)
}

/** 把 so-novel 选择器串转成 zplayer SelectorRule */
function toSelector(query: string | undefined): SelectorRule | undefined {
  if (!query) return undefined
  const selector = stripDsl(query)
  if (!selector) return undefined
  const rule: SelectorRule = { selector }
  if (query.includes('@href')) {
    rule.type = 'element'; rule.attr = 'href'
  }
  else if (query.includes('@src')) {
    rule.type = 'element'; rule.attr = 'src'
  }
  return rule
}

/**
 * 解析 coverUrl 常见的 "@js:r='<origin>'+r" 前缀 DSL：
 * 前缀与规则 origin 一致 → subPath: true（zplayer 提取后自动拼 origin）；
 * 前缀是其他域名或复杂脚本 → 丢弃 DSL，仅保留 selector（封面可能变相对路径）。
 */
function applyCoverDsl(query: string | undefined, origin: string, rule: SelectorRule): void {
  if (!query || !query.includes('@')) return
  const m = /r\s*=\s*['"]([^'"]+)['"]\s*\+\s*r/.exec(query)
  if (m && m[1].replace(/\/+$/, '') === origin.replace(/\/+$/, '')) {
    rule.subPath = true
  }
}

/** OG meta 兜底（SourceUtils.META_*） */
const META = {
  bookName: 'meta[property="og:novel:book_name"]',
  author: 'meta[property="og:novel:author"]',
  intro: 'meta[name="description"]',
  coverUrl: 'meta[property="og:image"]',
  category: 'meta[property="og:novel:category"]',
  latestChapter: 'meta[property="og:novel:latest_chapter_name"]',
  latestChapterUrl: 'meta[property="og:novel:latest_chapter_url"]',
  lastUpdateTime: 'meta[property="og:novel:update_time"]',
  status: 'meta[property="og:novel:status"]',
} as const

/** 解析 POST data 的 JS 对象字面量："{searchkey: %s, Submit: 搜索}" → Record */
function parseFormData(data: string | undefined): SearchRule['query'] {
  const query: SearchRule['query'] = {}
  if (!data) return query
  const inner = data.trim().replace(/^\{/, '').replace(/\}$/, '')
  for (const raw of inner.split(',')) {
    const idx = raw.indexOf(':')
    if (idx < 0) continue
    const k = raw.slice(0, idx).trim()
    let v = raw.slice(idx + 1).trim()
    v = v.replace(/^['"]|['"]$/g, '')
    query[k] = v === '%s' ? { type: 'query' } : v
  }
  return query
}

/** 解析 GET URL 里的查询串："...search.php?q=%s" → { q: { type: 'query' } } */
function parseUrlQuery(url: string | undefined): { pathname: string; query: SearchRule['query'] } {
  if (!url) return { pathname: '', query: {} }
  const qIdx = url.indexOf('?')
  if (qIdx < 0) return { pathname: url, query: {} }
  const pathname = url.slice(0, qIdx)
  const query: SearchRule['query'] = {}
  for (const pair of url.slice(qIdx + 1).split('&')) {
    if (!pair) continue
    const eq = pair.indexOf('=')
    const k = eq < 0 ? pair : pair.slice(0, eq)
    const v = eq < 0 ? '' : pair.slice(eq + 1)
    query[k] = v === '%s' ? { type: 'query' } : v
  }
  return { pathname, query }
}

/** 把绝对 URL 相对化成 "/path"（origin 前缀剥离） */
function toPathname(url: string | undefined, origin: string): string {
  if (!url) return ''
  let u = url.replace(/\/+$/, '')
  const o = origin.replace(/\/+$/, '')
  if (u.startsWith(o)) u = u.slice(o.length)
  return u.startsWith('/') ? u : `/${u}`
}

// ─── 转换入口 ──────────────────────────────────────────────

/**
 * 把 so-novel 规则 JSON 转换为 zplayer NovelSourceRule。
 *
 * 用法：
 *   const z = convertSoNovelRule(JSON.parse(soNovelRuleJson))
 *   // 导入到 novel-source store 或直接 new RuleBasedAdapter(z)
 */
export function convertSoNovelRule(input: SoNovelRule): NovelSourceRule {
  const origin = input.url.replace(/\/+$/, '')
  const { search: s, book: b, toc: t, chapter: c } = input

  const rule: NovelSourceRule = {
    name: input.name,
    origin,
  }
  if (input.charset) rule.charset = input.charset

  // ── Search ──────────────────────────────────────────────
  if (s && !s.disabled && s.url) {
    const { pathname, query } = parseUrlQuery(toPathname(s.url, origin))
    const search: SearchRule = {
      pathname,
      method: (s.method || 'get').toLowerCase() === 'post' ? 'post' : 'get',
      query,
      rules: {
        wrapContainer: { selector: stripDsl(s.result) || 'body' },
        infomation: {
          bookName: toSelector(s.bookName)!,
          author: toSelector(s.author)!,
          pathname: toSelector(s.bookName)!,
        },
      },
    }
    if (s.data) Object.assign(search.query, parseFormData(s.data))
    if (s.cookies) search.cookies = s.cookies
    if (s.category) search.rules.infomation.categories = toSelector(s.category)
    if (s.latestChapter) search.rules.infomation.latestChapter = toSelector(s.latestChapter)
    if (s.status) search.rules.infomation.status = toSelector(s.status)
    rule.search = search
  }

  // ── Catalogs（so-novel Book + Toc）──────────────────────
  if (t && t.item) {
    const catalogs: CatalogRule = {
      rules: {
        wrapContainer: { selector: stripDsl(t.item) },
        infomation: {},
      },
    }

    // book.url 正则 → idRegex；toc.url / toc.baseUri 模板 → urlTemplate
    const idRegex = b?.url ? stripDsl(b.url) : undefined
    if (idRegex) catalogs.idRegex = idRegex
    const tocTemplate = (t.url || (t.baseUri && t.baseUri.includes('%s') ? t.baseUri : '')) || ''
    if (tocTemplate) catalogs.urlTemplate = tocTemplate

    if (t.nextPage) {
      catalogs.rules.pagination = { selector: stripDsl(t.nextPage) }
    }

    const info = catalogs.rules.infomation
    // 详情字段：规则优先，缺省回退 OG meta（SourceUtils.applyDefaultRule 语义）
    if (b) {
      info.bookName = toSelector(b.bookName) ?? { selector: META.bookName }
      info.author = toSelector(b.author) ?? { selector: META.author }
      if (b.intro) info.description = toSelector(b.intro)
      else info.description = { selector: META.intro }
      if (b.category) info.categories = toSelector(b.category)
      else info.categories = { selector: META.category }
      if (b.latestChapter) info.latestChapter = toSelector(b.latestChapter)
      else info.latestChapter = { selector: META.latestChapter }
      // so-novel book.latestChapterUrl 单独声明最新章链接（通常为 @href）；若未声明，
      // 且 latestChapter 本身带 @href，则复用同一选择器取链接
      const latestChapterUrlSel = toSelector(b.latestChapterUrl) || (b.latestChapter?.includes('@href') ? toSelector(b.latestChapter) : undefined)
      if (latestChapterUrlSel) {
        info.latestChapterUrl = { ...latestChapterUrlSel, type: 'element', attr: 'href', subPath: true }
      }
      // 连载状态：仅规则显式声明时映射；缺省不设选择器，交给适配器的 OG meta + 兜底扫描
      if (b.status) info.status = toSelector(b.status)
      // 最后更新时间：规则声明优先，缺省回退 OG meta（此前被耦合在 latestChapterUrl 的 else 分支）
      info.latestUpdateTime = toSelector(b.lastUpdateTime) ?? { selector: META.lastUpdateTime }
      if (b.coverUrl) {
        const cover = toSelector(b.coverUrl)!
        // so-novel 部分规则封面用 img 选择器但漏写 @src（如 sourceImage），统一取 src
        if (!cover.type && /img(?:\\[[^\\]]*\\])?$/i.test(cover.selector.trim())) {
          cover.type = 'element'
          cover.attr = 'src'
        }
        applyCoverDsl(b.coverUrl, origin, cover)
        info.image = cover
      }
      else {
        info.image = { selector: META.coverUrl }
      }
    }
    else {
      // so-novel 无 book 段时（理论不存在）给全量 OG meta 兜底
      info.bookName = { selector: META.bookName }
      info.author = { selector: META.author }
      info.description = { selector: META.intro }
      info.categories = { selector: META.category }
      info.latestChapter = { selector: META.latestChapter }
      info.latestUpdateTime = { selector: META.lastUpdateTime }
      info.status = { selector: META.status }
      info.image = { selector: META.coverUrl }
    }

    rule.catalogs = catalogs
  }

  // ── Content ─────────────────────────────────────────────
  if (c && c.content) {
    const content: ContentRule = {
      rules: {
        wrapContainer: { selector: stripDsl(c.content) },
      },
    }
    if (c.title) content.rules.titleContainer = { selector: stripDsl(c.title) }
    if (c.paragraphTagClosed) content.rules.paragraphTagClosed = true
    if (c.paragraphTag) content.rules.paragraphTag = c.paragraphTag
    if (c.filterTxt) content.rules.filterTxt = c.filterTxt
    if (c.filterTag) content.rules.filterTag = c.filterTag
    if (c.nextPage) content.rules.pagination = { selector: stripDsl(c.nextPage) }
    if (hasBase64Dsl(c.content)) {
      content.handler = { ...content.handler, decodeQsbsBase64: true }
    }
    rule.content = content
  }

  return rule
}


// --- Import helpers (zplayer / so-novel auto-detection) ---

/**
 * Detect whether an imported object is a raw so-novel rule (has `url` but no `origin`)
 * or a zplayer NovelSourceRule (has `origin`).
 */
export function isSoNovelRule(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false
  const o = input as Record<string, unknown>
  return typeof o.url === 'string' && !('origin' in o)
}

/**
 * Parse a JSON string that may contain zplayer rules, so-novel rules, or a mix.
 * - Single object or array are both accepted.
 * - so-novel items are converted via convertSoNovelRule() (disabled ones skipped).
 * - Invalid entries (missing name/origin) are skipped.
 * Throws on invalid JSON so the caller can show a parse error.
 */
export function parseImportRules(json: string): NovelSourceRule[] {
  const parsed: unknown = JSON.parse(json)
  const items = Array.isArray(parsed) ? parsed : [parsed]
  const rules: NovelSourceRule[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (isSoNovelRule(item)) {
      const raw = item as SoNovelRule
      if (raw.disabled) continue
      const rule = convertSoNovelRule(raw)
      if (rule.name && rule.origin) rules.push(rule)
    }
    else {
      const rule = item as NovelSourceRule
      if (rule && rule.name && rule.origin) rules.push(rule)
    }
  }
  return rules
}
