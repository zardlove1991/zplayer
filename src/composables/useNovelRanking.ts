/**
 * 小说排行榜 composable —— 协调层
 *
 * 职责（**只做这些**）：
 *   1. 选一个具备 rank 能力的 adapter
 *   2. 调 adapter.getRankings() 拿原始榜单条目
 *   3. 用具备 search 能力的 adapter 解析每条 item（title+author → 可读源）
 *   4. 缓存解析结果（默认 localStorage 7 天，可通过 cache 选项注入）
 *   5. 并发限流（避免对解析源发起风暴请求）
 *
 * 不做的事（由 adapter / 页面负责）：
 *   - 任何具体站点协议（夸克 / 笔趣阁 / ...）
 *   - UI 展示
 *   - 路由跳转
 *
 * 换源：注册新 adapter 即可，composable 不需要改。
 */
import { getNovelAdapter, getRankableNovelAdapters, getSearchableNovelAdapters } from '@/adapters/novel/factory'
import { normalizeNovelKey, pickBestMatch } from '@/adapters/novel/match'
import { localStorageResolveCache, type ResolveCache } from '@/utils/novel-resolve-cache'
import type { Gender, NovelSearchResult, RankEntry, RankKey, RankOptions } from '@/adapters/novel/types'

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
 *   - resolved 由 search adapter 解析得到（命中的可读源）
 */
export interface RankBook extends RankEntry {
  rankIndex: number
  /** 关联到的可读源搜索结果 —— 命中后可点击进入阅读 */
  resolved: NovelSearchResult | null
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
  /** 显式指定解析用的 search adapter（默认取第一个具备 search 能力的） */
  resolveAdapterKey?: string
  /** 注入缓存实现（默认 localStorage） */
  cache?: ResolveCache
}

// ─── 缓存策略（仅 TTL，存储由 cache 抽象提供） ─────────────

const CACHE_TTL = 7 * 24 * 60 * 60 * 1000 // 7 天

const _defaultCache = localStorageResolveCache()

function makeKey(adapterKey: string, title: string, author: string): string {
  return `${adapterKey}::${normalizeNovelKey(title)}::${normalizeNovelKey(author)}`
}

// ─── 并发控制 ──────────────────────────────────────────────

/** 限制并发数的并行执行器 */
async function parallelWithLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++
      results[i] = await worker(items[i])
    }
  })
  await Promise.all(workers)
  return results
}

// ─── 单条解析（entry → 可读源搜索结果） ────────────────────

/** 把一条 RankEntry 解析为可读源的搜索结果（带缓存） */
async function resolveOne(
  entry: RankEntry,
  resolveAdapterKey: string,
  cache: ResolveCache,
): Promise<NovelSearchResult | null> {
  const key = makeKey(resolveAdapterKey, entry.title, entry.author)
  const cached = cache.getEntry(key)
  if (cached !== undefined) {
    // 命中：未过期直接返回
    if (Date.now() - cached.cachedAt <= CACHE_TTL) return cached.result
    // 过期：落到下面"实际搜索"路径，搜索成功后再 set 覆盖（不静默删除）
  }

  const adapter = getNovelAdapter(resolveAdapterKey)
  if (!adapter?.search) {
    cache.set(key, null)
    return null
  }

  try {
    // 搜索源对"书名+作者"完整查询命中率最高；先试完整字符串，失败再降级到仅书名。
    const candidates = [
      `${entry.title} ${entry.author}`.trim(),
      entry.title,
    ]
    for (const q of candidates) {
      if (!q) continue
      const results = await adapter.search(q)
      const match = pickBestMatch(results, entry.title, entry.author)
      if (match) {
        cache.set(key, match)
        return match
      }
    }
  }
  catch {
    // 网络错误或被限流 —— 不写缓存，下次进入会重试。
    return null
  }

  cache.set(key, null)
  return null
}

// ─── 公共 API：加载一个榜单 ────────────────────────────────

/**
 * 加载一个榜单：rank adapter 拉数据 + search adapter 解析。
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
    resolveAdapterKey,
  } = options

  // 1. 选择 rank adapter
  const rankKey = rankAdapterKey ?? getRankableNovelAdapters()[0]?.key
  if (!rankKey) throw new Error('没有可用的排行榜 adapter')
  const rankAdapter = getNovelAdapter(rankKey)
  if (!rankAdapter?.getRankings) {
    throw new Error(`adapter "${rankKey}" 不支持 getRankings`)
  }

  // 2. 拉榜单
  const entries = await rankAdapter.getRankings({ gender, rank, topN } satisfies RankOptions)

  // 3. 映射为 RankBook 形状
  const mapped: RankBook[] = entries.map((e, i) => ({
    ...e,
    rankIndex: i + 1,
    resolved: null,
  }))

  // 4. 并发解析（带缓存 + 并发限流）
  if (skipResolve) return mapped

  const resolveKey = resolveAdapterKey ?? getSearchableNovelAdapters()[0]?.key
  if (!resolveKey) return mapped // 没有解析源也能展示，只是不能跳详情

  const cache = options.cache ?? _defaultCache

  const resolved = await parallelWithLimit(mapped, resolveConcurrency, entry =>
    resolveOne(entry, resolveKey, cache),
  )

  for (let i = 0; i < mapped.length; i++) {
    mapped[i].resolved = resolved[i]
  }

  return mapped
}
