/**
 * 小说排行榜 composable —— 协调层
 *
 * 职责（**只做这些**）：
 *   1. 选一个具备 rank 能力的 adapter
 *   2. 调 adapter.getRankings() 拿原始榜单条目
 *   3. 并发所有具备 search 能力的 adapter 解析每条 item（title+author → 可读源候选）
 *   4. 缓存解析结果（默认 localStorage 7 天，可通过 cache 选项注入）
 *   5. 并发限流（避免对解析源发起风暴请求）
 *
 * 不做的事（由 adapter / 页面负责）：
 *   - 任何具体站点协议（夸克 / 规则站 / ...）
 *   - UI 展示
 *   - 路由跳转
 *
 * 换源：榜单只负责"发现"，正文由详情页的换源入口决定默认源。
 */
import { getRankableNovelAdapters, getSearchableNovelAdapters } from '../adapters/factory'
import { normalizeNovelKey, novelMergeKey, pickBestMatch } from '../adapters/match'
import { localStorageResolveCache, type ResolveCache } from '../utils/novel-resolve-cache'
import { isSourceGated, reportSourceOutcome, withSourceTimeout, NOVEL_SOURCE_TIMEOUT_MS } from '../utils/novel-source-gate'
import type { Gender, NovelSearchResult, RankEntry, RankKey, RankOptions } from '../adapters/types'
import type { INovelAdapter } from '../adapters/types'
import { parallelWithLimit } from '../utils/concurrency'

// ─── 公共类型 ────────────────────────────────────────────────

/** 榜单 Tab 配置（4 榜单，由调用方决定顺序） */
export const RANK_TABS: Array<{ key: RankKey, name: string }> = [
  { key: 'hot', name: '热搜榜' },
  { key: 'good', name: '好评榜' },
  { key: 'new', name: '新书榜' },
  { key: 'finish', name: '完结榜' },
]

/**
 * 经过协调层处理后的榜单条目：
 *   - 原始字段来自 rank adapter（如夸克）
 *   - resolvedSources 为多源聚合命中的可读源候选（按打分排序）
 *   - resolved 为最优候选（resolvedSources[0]），命中后可点击进入阅读
 */
export interface RankBook extends RankEntry {
  rankIndex: number
  /** 默认（最优）可读源 —— 命中后可点击进入阅读 */
  resolved: NovelSearchResult | null
  /** 所有命中的可读源候选 —— 详情页"换源"用，按打分排序 */
  resolvedSources: NovelSearchResult[]
}

export interface LoadRankingOptions {
  /** 拉取前 N 条（默认 30） */
  topN?: number
  /** 解析并发数（默认 4） */
  resolveConcurrency?: number
  /** 跳过解析步骤（纯展示模式） */
  skipResolve?: boolean
  /** 显式指定 rank adapter（默认取第一个具备 rank 能力的） */
  rankAdapterKey?: string
  /** 注入缓存实现（默认 localStorage） */
  cache?: ResolveCache
}

// ─── 缓存策略（仅 TTL，存储由 cache 抽象提供） ─────────────

const CACHE_TTL = 7 * 24 * 60 * 60 * 1000 // 7 天
// 空结果短 TTL：新导入书源后，换源/兜底不被旧的权威空缓存钉死（对齐 AniSkip 负缓存教训）
const EMPTY_CACHE_TTL = 24 * 60 * 60 * 1000 // 1 天

const _defaultCache = localStorageResolveCache()

/** 缓存键按"书"维度 —— 跨源聚合结果统一缓存 */
function makeKey(title: string, author: string): string {
  return novelMergeKey(title, author)
}

// ─── 并发控制 ──────────────────────────────────────────────
// parallelWithLimit 已迁移到 ../utils/concurrency，跨模块复用避免重复实现

// ─── 跨源候选打分 ──────────────────────────────────────────

/** 单源探测结果：hit=命中候选 / miss=源正常应答但无匹配 / error=源查询失败(网络/改版) */
type SourceProbe = { kind: 'hit', value: NovelSearchResult } | { kind: 'miss' } | { kind: 'error' }

/**
 * 给一个搜索候选打分，用于跨源排序选最优。
 *   - 作者精确匹配权重最高（防同名书误选）
 *   - 标题精确 > 包含
 *   - 有封面/简介/最新章节小幅加分
 */
function scoreSource(r: NovelSearchResult, title: string, author: string): number {
  let s = 0
  const t = normalizeNovelKey(title)
  const a = normalizeNovelKey(author)
  if (normalizeNovelKey(r.author) === a) s += 10
  if (normalizeNovelKey(r.title) === t) s += 5
  else if (normalizeNovelKey(r.title).includes(t)) s += 1
  if (r.coverUrl) s += 2
  if (r.description) s += 1
  if (r.latestChapter) s += 1
  return s
}

// ─── 跨源解析（书名+作者 → 可读源候选列表） ────────────────

/**
 * 跨源解析：给定书名+作者，返回所有命中的可读源候选（带缓存 + 打分排序）。
 *
 * 并发所有 searchable adapter：每个源内部 pickBestMatch 选最佳候选——
 * 先按"书名+作者"整串搜，同质规则站站点对整串基本返回空，故落空后降级为纯书名搜。
 * 跨源去重后按打分排序。空数组 = 搜过但无任何源命中。
 *
 * 排行榜（resolveOneAggregated）与阅读页换源（novel-reader）共用此实现。
 */
export async function resolveBookSources(
  title: string,
  author: string,
  cache: ResolveCache = _defaultCache,
): Promise<NovelSearchResult[]> {
  const key = makeKey(title, author)
  const cached = cache.getEntry(key)
  // 兼容旧版单值缓存（result 非数组视为未命中，触发重新搜索）
  if (cached !== undefined && Array.isArray(cached.result)) {
    // 空结果（权威「无书」）用短 TTL，有命中仍 7 天
    const ttl = cached.result.length > 0 ? CACHE_TTL : EMPTY_CACHE_TTL
    if (Date.now() - cached.cachedAt <= ttl) return cached.result
  }

  const adapters = getSearchableNovelAdapters().filter(a => a.search)

  // 源并发限流 (P0): 避免 6 源无脑并发打爆 API 限流 → 排队/重试/超时
  // 实测 2 并发即可跑满带宽, 且不被限流; 6 并发反而因排队更慢
  // 单源探测三态(2026-09 审计 2.2):hit=命中 / miss=源正常应答但无匹配 /
  // error=源查询失败(网络/改版) —— 旧实现把 error 和 miss 都折叠成 null,
  // 导致「全源断网」与「确实无书」无法区分,断网一次就写 7 天权威负缓存。
  const settledRaw = await parallelWithLimit(adapters, 2, async (adapter): Promise<SourceProbe> => {
    // 共享 gate（超时/熔断/健康门控与引擎 B aggregatedSearch 同源，2026-10 收编）：
    // 每次源尝试先过 gate。被门控的源计为 error 而不是从列表剔除 —— 这样
    // errorCount>0 会阻止「部分源被门控时的瘦结果」落权威缓存（29798cac5 教训：
    // 瘦结果冻结 7 天 = 换源列表只剩单源），缓存写条件语义与收编前完全一致。
    // 单次查询 8s 超时（旧实现无超时，移动阅读页换源曾被单个挂死源阻塞几十秒以上）。
    if (isSourceGated(adapter.key)) return { kind: 'error' }
    // 候选查询：书名+作者 完整串优先，失败降级仅书名
    const candidates = [`${title} ${author}`.trim(), title].filter(Boolean)
    // 注意必须经 adapter.search(q) 绑定调用：抽引用裸调 search(q) 丢 this，
    // class 形态 adapter（RuleBasedAdapter）会在 this.rule 处抛 TypeError，
    // 被 candidate catch 吞成 error → 规则书源跨源解析静默全灭（2026-11-29 冒烟实锤）。
    const searchFn = adapter.search?.bind(adapter)
    if (!searchFn) return { kind: 'miss' }
    let errored = false
    for (const q of candidates) {
      try {
        const results = await withSourceTimeout(searchFn(q), NOVEL_SOURCE_TIMEOUT_MS, '搜索超时')
        // 正常应答（含空结果）即复位熔断；是否命中由 pickBestMatch 决定
        reportSourceOutcome(adapter.key, true)
        const match = pickBestMatch(results, title, author)
        if (match) return { kind: 'hit', value: match }
      }
      catch {
        // 单源失败不影响其他源,但必须记账（同时上报共享熔断，10 分钟内引擎 A/B 均跳过）
        errored = true
        reportSourceOutcome(adapter.key, false)
      }
    }
    return errored ? { kind: 'error' } : { kind: 'miss' }
  })

  // 收集命中候选，跨源去重
  // 按 (site, bookId) 去重而非 (title, author)：同一本书在同一源的搜索结果应只保留一条，
  // 但不同源对"同一本书"的命名/作者写法可能有差异，必须保留多源候选。
  const dedup = new Map<string, NovelSearchResult>()
  let errorCount = 0
  for (const r of settledRaw) {
    if (r.kind === 'hit') {
      const k = `${r.value.site}:${r.value.bookId}`
      if (!dedup.has(k)) dedup.set(k, r.value)
    } else if (r.kind === 'error') {
      errorCount++
    }
  }

  const sorted = Array.from(dedup.values()).sort(
    (a, b) => scoreSource(b, title, author) - scoreSource(a, title, author),
  )

  // 缓存防污染（AGENTS 2026-08-29 AniSkip 教训：持久化结果写错比不缓存还糟）：
  // 「有源失败」一律不落缓存 —— 命中结果本次照常返回（可用），但落 7 天会把
  // 瘦结果冻结一周（源恢复/新导入书源后不再补全，榜单/分类点进详情永远只有
  // 当前源）；「0 命中 + 有源失败」是假阴性同理不落；「全源正常应答」（无论
  // 有无命中）才是权威快照，可缓存。
  if (errorCount === 0) {
    cache.set(key, sorted)
  }
  return sorted
}

/** 排行榜专用：RankEntry → 可读源候选（委托给 resolveBookSources）。 */
async function resolveOneAggregated(
  entry: RankEntry,
  cache: ResolveCache,
): Promise<NovelSearchResult[]> {
  return resolveBookSources(entry.title, entry.author, cache)
}

/**
 * 拉取榜单：依次尝试具备 rank 能力的 adapter（单个失败/无数据时回退下一个）。
 * 规则书源里 sourceD 是唯一实测可用的榜单源；坏源被跳过而不是阻塞整个榜单。
 */
async function raceRankings(
  adapters: INovelAdapter[],
  opts: RankOptions,
): Promise<{ adapter: INovelAdapter, entries: RankEntry[] } | null> {
  for (const adapter of adapters) {
    if (!adapter.getRankings) continue
    try {
      const entries = await adapter.getRankings(opts)
      if (entries.length) return { adapter, entries }
      console.warn(`[novel] 榜单 ${adapter.key} 无数据，尝试下一个`)
    }
    catch (e) {
      console.warn(`[novel] 榜单 ${adapter.key} 失败，尝试下一个:`, (e as Error)?.message || e)
    }
  }
  return null
}

// ─── 公共 API：加载一个榜单 ────────────────────────────────

/**
 * 加载一个榜单：rank adapter 并发竞速拉数据 + 多源聚合解析。
 *
 * @throws 当没有任何具备 rank 能力的 adapter 时
 */
export async function loadRanking(
  gender: Gender,
  rank: RankKey,
  options: LoadRankingOptions = {},
): Promise<RankBook[]> {
  const {
    topN = 30,
    resolveConcurrency = 4,
    skipResolve = false,
    rankAdapterKey,
  } = options

  const rankAdapters = getRankableNovelAdapters()
  if (!rankAdapters.length) throw new Error('没有可用的排行榜 adapter')

  const opts = { gender, rank, topN } satisfies RankOptions

  // 1. 并发竞速拉榜单（指定 adapter 时只跑那一个）
  let result: { adapter: INovelAdapter, entries: RankEntry[] } | null = null

  if (rankAdapterKey) {
    // 用户手动指定源：命中则只跑它；失败（404/无数据）时回退自动竞速，避免选中的坏源阻塞榜单
    const picked = rankAdapters.find(a => a.key === rankAdapterKey)
    if (picked?.getRankings) {
      try {
        const entries = await picked.getRankings(opts)
        if (entries.length) {
          result = { adapter: picked, entries }
        }
        else {
          console.warn(`[novel] 指定榜单源 ${rankAdapterKey} 无数据，回退自动选择`)
        }
      }
      catch (e) {
        console.warn(`[novel] 指定榜单源 ${rankAdapterKey} 失败，回退自动选择:`, (e as Error)?.message || e)
      }
    }
    else {
      console.warn(`[novel] 指定榜单源 ${rankAdapterKey} 不支持 getRankings，回退自动选择`)
    }
    if (!result) {
      result = await raceRankings(rankAdapters, opts)
    }
  }
  else {
    result = await raceRankings(rankAdapters, opts)
  }

  if (!result) return []
  const { adapter, entries } = result
  console.log(`[novel] loadRanking: ${adapter.key} 胜出, ${entries.length} 条`)

  // 3. 映射为 RankBook 形状
  const mapped: RankBook[] = entries.map((e, i) => ({
    ...e,
    rankIndex: i + 1,
    resolved: null,
    resolvedSources: [],
  }))

  // 2. 同源快路径：rank adapter 支持 detail+read → 跳过跨源解析
  if (adapter.capabilities.detail && adapter.capabilities.read) {
    for (const item of mapped) {
      const entry = entries[item.rankIndex - 1]
      item.resolved = {
        site: adapter.key,
        bookId: entry.id,
        title: entry.title,
        author: entry.author,
        url: entry.sourceUrl,
      }
      item.resolvedSources = [item.resolved]
    }
    return mapped
  }

  // 3. 跨源解析路径（夸克等纯 rank adapter）
  if (skipResolve) return mapped

  if (!getSearchableNovelAdapters().length) return mapped

  const cache = options.cache ?? _defaultCache

  const resolved = await parallelWithLimit(mapped, resolveConcurrency, entry =>
    resolveOneAggregated(entry, cache),
  )

  for (let i = 0; i < mapped.length; i++) {
    mapped[i].resolvedSources = resolved[i]
    mapped[i].resolved = resolved[i][0] ?? null
  }

  return mapped
}

/**
 * 仅拉榜单条目, 不解析 (供渐进展示: 先展示未解析榜单, 后台渐进解析)。
 */
export async function fetchRankingEntries(
  gender: Gender,
  rank: RankKey,
  options: LoadRankingOptions = {},
): Promise<RankBook[]> {
  return loadRanking(gender, rank, { ...options, skipResolve: true })
}

/**
 * 渐进式解析榜单: 并发限流解析。
 *
 * entry 与 rankingData 内的对象是同一引用 (rawBooks 赋值给 rankingData 后变 reactive),
 * 修改 entry.resolvedSources 即触发 Vue 响应式更新 → UI 逐条显示"已关联", 无需额外回调。
 */
export async function resolveRankingProgressive(
  books: RankBook[],
  options: LoadRankingOptions = {},
): Promise<void> {
  const cache = options.cache ?? _defaultCache
  await parallelWithLimit(books, options.resolveConcurrency ?? 4, async (entry) => {
    // 同源已 resolved 的不需要跨源解析——跨源增强由详情页换源时按需聚合搜索补全
    // （30 条榜单 × 全源双查的扫描在几十个规则源下是打爆上游，得不偿失）
    if (entry.resolved && entry.resolvedSources.length) return
    try {
      const sources = await resolveOneAggregated(entry, cache)
      entry.resolvedSources = sources
      entry.resolved = sources[0] ?? null
    }
    catch (e) {
      console.warn('[resolveRankingProgressive] 单条解析失败:', (e as Error)?.message || e)
    }
  })
}
