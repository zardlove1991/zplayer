/**
 * Novel composable — wraps novel adapters for page consumption.
 *
 * Provides:
 *   - lookupBook: fetch book with cross-source fallback (new, replaces getNovelBookDetail for entry points)
 *   - getNovelBookDetail: fetch book detail from a specific site (legacy, no fallback)
 *   - aggregatedSearch: search across all registered adapters, merge by title+author
 *   - getNovelChapterContent: fetch chapter text from a specific site
 *   - useNovelAdapter: get raw adapter for advanced usage (rankings, categories, etc.)
 */
import { getAllNovelAdapters, getNovelAdapter, getSearchableNovelAdapters } from '../adapters/factory'
import { novelMergeKey, normalizeNovelKey } from '../adapters/match'
import { cleanText } from '../adapters/utils'
import type { INovelAdapter, NovelBook, NovelChapter, NovelSearchResult } from '../adapters/types'
import type { ChapterPage } from '../adapters/types'
import { useNovelSourceStore } from '../stores/novel-source'
import { useNovelSourceHealthStore } from '../stores/novel-source-health'
import { isNovelHealthStale } from '../utils/novel-health'
import { resolveBookSources } from './useNovelRanking'

// ─── 搜索 → 详情 的跨页候选交接（内存态，仅同会话导航有效） ──
// 搜索页把聚合结果里该书命中的全部跨源候选（各源自带 site+bookId）交给详情页：
// 换源列表零延迟上屏、换源兜底优先试已知 bookId，避免一进详情就全源重搜。
// 直链/刷新进入时无交接数据，自然落回原兜底路径；重复读不消费，下次搜索覆盖。

let _bookHandoff: { title: string, author: string, sources: NovelSearchResult[] } | null = null

/** 搜索页跳详情前调用：交接该书全部跨源候选（覆盖上一次交接） */
export function setBookHandoff(sources: NovelSearchResult[], title: string, author: string): void {
  _bookHandoff = { title, author: author || '', sources: sources.filter(s => s?.site && s.bookId) }
}

/** 详情页/兜底读取：title+author 完全一致才返回（非破坏性，可重复读） */
export function peekBookHandoff(title: string, author: string): NovelSearchResult[] {
  if (!_bookHandoff || _bookHandoff.title !== title || _bookHandoff.author !== (author || '')) return []
  return _bookHandoff.sources
}

// ─── 跨源候选探测（列表 hover 预热 / 详情页消费，Promise 级会话 memo） ──
// 用聚合搜索按书名精确匹配取同书合并组的全源候选（全源并行、单源 8s 超时）。
// memo 存 Promise：hover 预热与详情页进页去重共享同一份在途请求，命中即秒出。

const _sourceProbeMemo = new Map<string, Promise<NovelSearchResult[]>>()

export function probeBookSources(title: string, author: string): Promise<NovelSearchResult[]> {
  // 匹配两侧都剥分类前缀：调用方传的书架/榜单原始标题可能带 [玄幻] 前缀，
  // 而聚合结果的合并标题已剥（mergeSourceBooks）——不剥则这类书换源列表退化为仅当前源
  const cleanTitle = stripTitleCategoryTags(title)
  const key = `${normalizeNovelKey(cleanTitle)}::${normalizeNovelKey(author)}`
  if (!normalizeNovelKey(cleanTitle)) return Promise.resolve([])
  let p = _sourceProbeMemo.get(key)
  if (!p) {
    p = (async () => {
      const { results } = await aggregatedSearch(title)
      const t = normalizeNovelKey(cleanTitle)
      const a = normalizeNovelKey(author || '')
      const strippedTitle = (r: MergedSearchResult) => normalizeNovelKey(stripTitleCategoryTags(r.title))
      const group
        = results.find(r => strippedTitle(r) === t && normalizeNovelKey(r.author || '') === a)
          ?? [...results].filter(r => strippedTitle(r) === t).sort((x, y) => y.sourceCount - x.sourceCount)[0]
      return group?.sources ?? []
    })()
    _sourceProbeMemo.set(key, p)
    p.catch(() => _sourceProbeMemo.delete(key)) // 失败不缓存，下次重试
  }
  return p
}

// ─── 作者作品集探测（详情页作者名 hover 预热 / 作者页进页消费，Promise 级 memo） ──
// 作品集 = aggregatedSearch(作者名) 按作者过滤（桌面端 NovelAuthor.vue）。
// 与 probeBookSources 同思路：hover 预热与进页共享同一份在途/已完成的聚合搜索；
// 且渐进快照缓存在 probe 上 —— 晚订阅者（点进作者页时）立即收到最新快照再继续跟进，
// 冷启动也不等全源落定，第一个快照即可上屏。

export interface AuthorWorksProbe {
  /** 最终聚合结果（完成即定格；aggregatedSearch 不会 reject） */
  promise: Promise<AggregatedSearchSnapshot>
  /** 订阅渐进快照：已有快照时立即回调最新值，之后每个源落定继续推（完成后不再推） */
  subscribe(cb: (snapshot: AggregatedSearchSnapshot) => void): void
}

const _authorWorksMemo = new Map<string, AuthorWorksProbe>()
/** 只留最近 20 个作者（LRU 语义简化为 FIFO 淘汰；条目是小对象集合，防会话级无限增长） */
const AUTHOR_WORKS_MEMO_MAX = 20

export function probeAuthorWorks(name: string): AuthorWorksProbe {
  const key = (name || '').trim()
  if (!key) {
    const empty: AggregatedSearchSnapshot = { results: [], warnings: {} }
    return { promise: Promise.resolve(empty), subscribe: () => {} }
  }
  const hit = _authorWorksMemo.get(key)
  if (hit) return hit

  let latest: AggregatedSearchSnapshot | null = null
  let done = false
  const listeners = new Set<(s: AggregatedSearchSnapshot) => void>()
  // 归一化为永不 reject：页面消费方只需 .then（理论路径外异常折叠为空结果 + warning）
  const promise = aggregatedSearch(key, {
    onSourceDone: (snapshot) => {
      latest = snapshot
      for (const cb of listeners) cb(snapshot)
    },
  }).catch((error) => {
    return { results: [], warnings: { 聚合搜索: (error as Error)?.message || '搜索失败' } }
  })
  const probe: AuthorWorksProbe = {
    promise,
    subscribe(cb) {
      if (latest) cb(latest)
      if (!done) listeners.add(cb)
    },
  }
  promise.then(() => {
    done = true
    listeners.clear()
  })
  _authorWorksMemo.set(key, probe)
  if (_authorWorksMemo.size > AUTHOR_WORKS_MEMO_MAX) {
    const oldest = _authorWorksMemo.keys().next().value
    if (oldest !== undefined) _authorWorksMemo.delete(oldest)
  }
  return probe
}

// ─── merged search result (for aggregated cross-site search) ────────

export interface MergedSearchResult {
  /** Composite key for v-for: `${title}::${author}` */
  key: string
  title: string
  author: string
  description?: string
  coverUrl?: string
  latestChapter?: string
  /** 连载状态原文（合并时取首个非空源的结果） */
  status?: string
  /** The site key of the preferred (first) result */
  preferredSite: string
  /** The first (preferred) search result */
  primary: NovelSearchResult
  /** All results across sites for this title+author */
  sources: NovelSearchResult[]
  /** Number of sites that have this book */
  sourceCount: number
}

// ─── lookupBook types（小说换源兜底） ─────────────────────

/** lookupBook 返回值 */
export interface BookLookupResult {
  /** 实际抓到的 book（章节列表是 resolvedSite 的） */
  book: NovelBook
  /** 原请求 site（URL query 里的，用于 store 比对） */
  requestedSite: string
  /** 实际命中 site（== requestedSite 表示没换源） */
  resolvedSite: string
  /** 是否发生过换源（组件按需 toast） */
  switched: boolean
}

/** lookupBook 所需的 hint —— 来自 URL query 的 title/author */
export interface BookLookupHint {
  title: string
  author: string
}

// ─── adapter lookup ─────────────────────────────────────────

/** 测试注入：覆盖 adapter 查找（Set 前为 undefined，走生产路径）。ESM export let 只读，用 setter 改。 */
export let __adapterMapOverride: Map<string, INovelAdapter> | undefined
export let __resolveSourcesOverride: ((title: string, author: string) => Promise<NovelSearchResult[]>) | undefined

export function __setTestAdapters(
  map: Map<string, INovelAdapter>,
  resolveSources?: (title: string, author: string) => Promise<NovelSearchResult[]>,
): void {
  __adapterMapOverride = map
  __resolveSourcesOverride = resolveSources
}

function requireAdapter(site: string): INovelAdapter {
  const adapter = __adapterMapOverride?.get(site) ?? getNovelAdapter(site)
  if (!adapter) throw new Error(`未找到站点适配器: ${site}`)
  return adapter
}

// ─── public API ─────────────────────────────────────────────

/**
 * 带 fallback 的取书：先试原 site，失败时按 title+author 跨源搜索等价书。
 *
 * 失败链路：
 *   - 原 site 抛错 + 无 hint → 直接 throw（上层走全失败兜底）
 *   - 原 site 抛错 + 有 hint + fallback 全 0 命中 → throw
 *   - 原 site 抛错 + 有 hint + fallback ≥1 命中 → 返回 switched=true
 *
 * 快乐路径（原 site 成功）不做额外缓存（mobile 无此需求；desktop 在调用层包 novel-book-cache）。
 *
 * 不做的事：
 *   - 不缓存"原 site 不健康"
 *   - 不重试原 site（adapter 内 withRetry 已处理）
 *   - 不做章节级 fallback（章节 ID 跨源不通用）
 */
export async function lookupBook(
  site: string,
  bookId: string,
  hint?: BookLookupHint,
): Promise<BookLookupResult> {
  // 1. 先试原 site（快乐路径）
  try {
    const adapter = requireAdapter(site)
    if (!adapter.getBookDetail) throw new Error(`站点 ${site} 不支持详情查询`)
    const book = await adapter.getBookDetail(bookId)
    return { book, requestedSite: site, resolvedSite: site, switched: false }
  }
  catch (e) {
    if (!hint) throw e // 无 hint 直接抛，上层走全失败兜底
  }

  // 2. 原 site 失败 + 有 hint → 先试搜索页交接的已知候选（免全源重搜）
  //    候选各源自带 bookId；单个候选失败继续试下一个，全失败再走全源重搜
  const handoffSources = peekBookHandoff(hint.title, hint.author).filter(s => s.site !== site)
  for (const cand of handoffSources) {
    try {
      const adapter = requireAdapter(cand.site)
      if (!adapter.getBookDetail) continue
      const book = await adapter.getBookDetail(cand.bookId)
      return { book, requestedSite: site, resolvedSite: cand.site, switched: true }
    }
    catch { /* 候选源失败，继续下一个 */ }
  }

  // 3. 交接候选未命中 → resolveBookSources 全源重搜
  //    resolveBookSources 内部：并发搜索 → pickBestMatch → 去重排序 → 缓存（空结果短 TTL）
  const resolve = __resolveSourcesOverride ?? resolveBookSources
  const sources = await resolve(hint.title, hint.author)
  // 排除原 site（避免同源重试）
  const fallbackSources = sources.filter(s => s.site !== site)

  if (!fallbackSources.length) {
    throw new Error(`所有源均不可用：${site} 失败，fallback 0 命中`)
  }

  // 4. 取第一个候选拉详情
  const best = fallbackSources[0]
  const adapter = requireAdapter(best.site)
  if (!adapter.getBookDetail) {
    throw new Error(`fallback 源 ${best.site} 不支持详情查询`)
  }
  const book = await adapter.getBookDetail(best.bookId)

  return {
    book,
    requestedSite: site,
    resolvedSite: best.site,
    switched: true,
  }
}

/**
 * Search across all registered novel adapters and merge results by (title, author).
 */
// ─── 会话级源熔断（不依赖手动健康检测的自动止血层） ──
// 请求层失败（超时/网络错误/HTTP≥400 —— fetchText 已把 4xx/5xx 转为抛错）一次即跳过
// 该源 10 分钟；成功即复位。空结果不算失败（正常现象）。小说首页/作者页 hover 逐本
// 预热都会触发全源搜索，不让死路径源每本书都刷一轮报错。健康门控（1h、手动检测）
// 之上的一层短冷却；两者任一生效即不发请求。
const _sourceBreaker = new Map<string, { skipUntil: number }>()
const SOURCE_BREAKER_COOLDOWN_MS = 10 * 60 * 1000

function sourceBreakerTripped(key: string): boolean {
  const until = _sourceBreaker.get(key)?.skipUntil || 0
  if (until <= Date.now()) {
    if (until) _sourceBreaker.delete(key)
    return false
  }
  return true
}

function sourceBreakerReport(key: string, ok: boolean): void {
  if (ok) _sourceBreaker.delete(key)
  else _sourceBreaker.set(key, { skipUntil: Date.now() + SOURCE_BREAKER_COOLDOWN_MS })
}

/** 聚合搜索快照（渐进回调与最终返回共用形态；结果对象跨快照共享，消费方整块替换展示数据） */
export interface AggregatedSearchSnapshot {
  results: MergedSearchResult[]
  warnings: Record<string, string>
}

export interface AggregatedSearchOptions {
  /** 每个源落定后回调当前合并快照（渐进上屏用）；不传则与一次性返回行为完全一致 */
  onSourceDone?: (snapshot: AggregatedSearchSnapshot) => void
}

/**
 * 标题前置分类标签剥离：'[玄幻]斗罗大陆' / '【玄幻】斗罗大陆' → '斗罗大陆'（可连续多段）。
 * 源站把分类写进书名会破坏跨源合并（同一本 《神澜奇域无双珠》 因 [玄幻]/[盲鱼] 前缀分裂成两卡）
 * 并污染展示。全剥光时回退原标题（防纯标签型标题变空串）。
 */
export function stripTitleCategoryTags(title: string): string {
  const raw = (title || '').trim()
  let t = raw
  while (/^[\[【][^\]】]*[\]】]/.test(t)) t = t.replace(/^[\[【][^\]】]*[\]】]\s*/, '').trim()
  return t || raw
}

/** 最新章文案清洗：剥离源站解析残留的 HTML 属性垃圾（实测形态 'target= _blank尾声'）。 */
export function sanitizeLatestChapterText(text: string): string {
  return cleanText((text || '').replace(/target\s*=\s*["']?_blank["']?/gi, ''))
}

/** 单源书籍合并进共享 Map（按 title+author 合并组原地去重补字段） */
function mergeSourceBooks(mergedMap: Map<string, MergedSearchResult>, site: string, books: NovelSearchResult[]): void {
  for (const book of books) {
    // 标题剥分类前缀后再参与合并键 —— 前缀不同的同书跨源聚成一组，展示用干净标题
    const title = stripTitleCategoryTags(book.title)
    const mergeKey = novelMergeKey(title, book.author)
    const existing = mergedMap.get(mergeKey)
    if (existing) {
      existing.sources.push(book)
      existing.sourceCount++
      // Prefer a result that has a cover if the first one doesn't
      if (!existing.coverUrl && book.coverUrl) {
        existing.coverUrl = book.coverUrl
      }
      if (!existing.status && book.status) {
        existing.status = book.status
      }
      if (!existing.latestChapter && book.latestChapter) {
        existing.latestChapter = sanitizeLatestChapterText(book.latestChapter)
      }
    }
    else {
      mergedMap.set(mergeKey, {
        key: mergeKey,
        title,
        author: book.author,
        description: book.description,
        coverUrl: book.coverUrl,
        latestChapter: book.latestChapter ? sanitizeLatestChapterText(book.latestChapter) : book.latestChapter,
        status: book.status,
        preferredSite: site,
        primary: book,
        sources: [book],
        sourceCount: 1,
      })
    }
  }
}

/** 首选源置顶 + sourceCount 排序，产出快照/最终结果 */
function finalizeMergedResults(mergedMap: Map<string, MergedSearchResult>, preferredKey: string): MergedSearchResult[] {
  // 首选源置顶：源管理选定的当前书源（currentSourceKey）在该书合并组内有候选时，
  // 优先作为搜索结果入口（preferredSite/primary）——例如把较快的书源排在慢源前。
  // 幂等：渐进快照反复套用无副作用（置顶后命中 skip 分支）。
  if (preferredKey) {
    for (const merged of mergedMap.values()) {
      if (merged.preferredSite === preferredKey) continue
      const hit = merged.sources.find(s => s.site === preferredKey)
      if (!hit) continue
      merged.primary = hit
      merged.preferredSite = hit.site
      merged.sources = [hit, ...merged.sources.filter(s => s !== hit)]
    }
  }

  // Sort by source count (more sources = more popular), then alphabetically
  return Array.from(mergedMap.values()).sort((a, b) => {
    if (b.sourceCount !== a.sourceCount) return b.sourceCount - a.sourceCount
    return a.title.localeCompare(b.title)
  })
}

export async function aggregatedSearch(keyword: string, options?: AggregatedSearchOptions): Promise<AggregatedSearchSnapshot> {
  // 健康门控：源管理健康检测判「连通失败」或「搜索失败」且结果未过期（1h）的源
  // 直接跳过，不再每次搜索都白打请求（实测：22biqu 域名停泊 404、wxsy 搜索 403
  // 反爬、shuhaige 502 限流、xbiquwk 站点变身阶段性 404）。search=fail 也门控是因为
  // 这类源对聚合搜索零贡献但会刷控制台报错；连通/搜索恢复后重跑健康检测即自动回归。
  // 健康数据缺失/过期不门控保持原行为；Pinia 未就绪（Node 测试）不门控。
  let deadSiteIds: Set<string> | undefined
  try {
    const healthResults = useNovelSourceHealthStore().results
    deadSiteIds = new Set(
      Object.values(healthResults)
        .filter(h => !isNovelHealthStale(h.siteId, healthResults))
        .filter(h => h.capabilities?.connect === 'fail' || h.capabilities?.search === 'fail')
        .map(h => h.siteId),
    )
  }
  catch { /* Pinia 未就绪 */ }

  const adapters = getAllNovelAdapters()
    .filter(a => a.capabilities.search)
    .filter(a => !deadSiteIds?.has(a.key))
  const warnings: Record<string, string> = {}

  // 每个源设 8s 超时，避免单个慢源阻塞整个搜索
  const SOURCE_TIMEOUT = 8000

  let preferredKey = ''
  try {
    preferredKey = useNovelSourceStore().currentSourceKey || ''
  }
  catch { /* Pinia 未就绪（Node 测试环境） */ }

  const mergedMap = new Map<string, MergedSearchResult>()
  const emit = () => {
    options?.onSourceDone?.({
      results: finalizeMergedResults(mergedMap, preferredKey),
      warnings: { ...warnings },
    })
  }

  await Promise.allSettled(
    adapters.map(async (adapter) => {
      try {
        // 熔断中：静默跳过（不发请求、不进 warnings —— 报错刷屏正是要消掉的东西）
        if (sourceBreakerTripped(adapter.key)) return
        if (!adapter.search) return
        const books = await Promise.race([
          adapter.search(keyword),
          new Promise<NovelSearchResult[]>((_, reject) =>
            setTimeout(() => reject(new Error('搜索超时')), SOURCE_TIMEOUT),
          ),
        ])
        mergeSourceBooks(mergedMap, adapter.key, books)
        sourceBreakerReport(adapter.key, true)
      }
      catch (error) {
        warnings[adapter.name] = (error as Error)?.message || '搜索失败'
        sourceBreakerReport(adapter.key, false)
      }
      emit()
    }),
  )

  return { results: finalizeMergedResults(mergedMap, preferredKey), warnings }
}

/**
 * Get book detail with chapter list from a specific site.
 */
export async function getNovelBookDetail(site: string, bookId: string): Promise<NovelBook> {
  const adapter = requireAdapter(site)
  if (!adapter.getBookDetail) {
    throw new Error(`站点 ${site} 不支持详情查询`)
  }
  return adapter.getBookDetail(bookId)
}

/**
 * Get chapter text content from a specific site.
 * Requires chapterUrl from the chapter list.
 */
export async function getNovelChapterContent(site: string, bookId: string, chapterId: string, chapterUrl?: string): Promise<string> {
  const adapter = requireAdapter(site)
  if (!adapter.getChapterContent) {
    throw new Error(`站点 ${site} 不支持章节阅读`)
  }
  return adapter.getChapterContent(bookId, chapterId, chapterUrl)
}

/**
 * 后台并发预加载全部分页（detail 页面用）。适配器需实现 preloadAllChapters。
 * 拉取失败 / 适配器不支持时返回空数组（catalog 仍显示首页）。
 */
export async function preloadNovelAllChapters(site: string, bookId: string): Promise<NovelChapter[]> {
  const adapter = getNovelAdapter(site)
  if (!adapter?.preloadAllChapters) return []
  return adapter.preloadAllChapters(bookId)
}

/**
 * 拉取目录某一页章节（服务端分页源用，目录页 UI 分页）。
 * 适配器不支持 / 失败时返回空数组。
 */
export async function getNovelCatalogPage(site: string, bookId: string, page: number): Promise<NovelChapter[]> {
  const adapter = getNovelAdapter(site)
  if (!adapter?.getCatalogPage) return []
  return adapter.getCatalogPage(bookId, page)
}

/**
 * 拉取章内分页某一页（章内分页源懒加载用，如 sourceA 长章分多页）。
 * 返回 { content, totalPages }；适配器不支持分页时返回 null（调用方走 getNovelChapterContent 整章）。
 * options 透传传输参数（timeout/retries），阅读器探测第 1 页时传短超时快失败。
 */
export async function getNovelChapterPage(
  site: string,
  chapterUrl: string,
  page: number,
  options?: { timeout?: number, retries?: number },
): Promise<ChapterPage | null> {
  const adapter = getNovelAdapter(site)
  if (!adapter?.getChapterPage) return null
  return adapter.getChapterPage(chapterUrl, page, options)
}

/** 取 raw adapter。默认取第一个已注册的 search-capable adapter。 */
export function useNovelAdapter(site?: string): INovelAdapter {
  const key = site ?? getSearchableNovelAdapters()[0]?.key
  if (!key) throw new Error('没有可用的小说适配器')
  return requireAdapter(key)
}

// ─── helpers ────────────────────────────────────────────────
// 字符串归一化与跨源合并键已迁移到 ../adapters/match
