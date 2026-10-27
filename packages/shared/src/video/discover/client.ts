// 发现层 client：60s 影视榜（主备实例回退）+ 豆瓣分类浏览（头三件套）。
// 解析是纯函数（fixtures 单测）；请求经 shared HttpClient（desktop 上 douban.com 命中
// host-policy needsIpc 走主进程 Node fetch，Referer/UA 头由请求透传——与 video/douban.ts
// 短评同一条链路，host-policy 已有 douban/doubanio 行，本批次零 host-policy 改动）。
import { proxyUrl, useHttpClient } from '../../core'
import type { DiscoverBoardId, DiscoverDoubanType, DiscoverItem } from './types'
import { DISCOVER_60S_TTL_MS, DISCOVER_BOARDS, DISCOVER_DOUBAN_TTL_MS } from './types'

/** 60s 实例：主 + 备（实测双双 200；news 模块的用户自部署实例地址不共享——发现层独立配）。 */
export const DISCOVER_60S_BASES = ['https://60s.viki.moe', 'https://60s-api.viki.moe'] as const

const DISCOVER_TIMEOUT = 15_000
const DOUBAN_SEARCH_URL = 'https://movie.douban.com/j/search_subjects'
/** 头三件套（实测缺一 400）：豆瓣域 Referer + Chrome UA（tag 的 URL 编码在 URL 拼装处做）。 */
const DOUBAN_HEADERS: Record<string, string> = {
  Referer: 'https://movie.douban.com/explore',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
}

/** discover 请求失败（全部实例/端点都失败时抛；调用方静默降级隐藏区块即可）。 */
export class DiscoverError extends Error {
  constructor(message: string, readonly kind: 'network' | 'http' | 'parse') {
    super(message)
    this.name = 'DiscoverError'
  }
}

// ─── 解析纯函数（fixtures 锁契约） ───

function toNum(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    if (Number.isFinite(n)) return n
  }
  return undefined
}

function textOf(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
}

function safeHttpUrl(raw: unknown): string | undefined {
  const s = typeof raw === 'string' ? raw.trim() : ''
  return /^https?:\/\//.test(s) ? s : undefined
}

/** 脏数据丢弃：无标题的条目直接丢（LibreTV 同款纪律）；rank 缺失按序补不算脏。 */
function keepItem(item: Partial<DiscoverItem>): item is DiscoverItem {
  return typeof item.title === 'string' && item.title.trim() !== ''
}

/** 60s douban 周榜条目 → DiscoverItem。 */
export function parseDoubanWeeklyItem(raw: any, index: number): DiscoverItem | null {
  const item: Partial<DiscoverItem> = {
    rank: toNum(raw?.rank) ?? index + 1,
    title: textOf(raw?.title),
    doubanId: textOf(raw?.id),
    rating: toNum(raw?.rating),
    subtitle: textOf(raw?.card_subtitle),
    cover: safeHttpUrl(raw?.cover),
    coverProxy: safeHttpUrl(raw?.cover_proxy),
    url: safeHttpUrl(raw?.url),
  }
  return keepItem(item) ? (item as DiscoverItem) : null
}

/** baidu/teleplay 条目 → DiscoverItem（无豆瓣 id/评分，score_desc 做热度文案）。 */
export function parseBaiduTeleplayItem(raw: any, index: number): DiscoverItem | null {
  const item: Partial<DiscoverItem> = {
    rank: toNum(raw?.rank) ?? index + 1,
    title: textOf(raw?.title),
    hotDesc: textOf(raw?.score_desc) ?? textOf(raw?.score),
    cover: safeHttpUrl(raw?.cover),
  }
  return keepItem(item) ? (item as DiscoverItem) : null
}

/** 豆瓣分类条目 → DiscoverItem（rate 是字符串，''=未评分）。 */
export function parseDoubanSubjectItem(raw: any, index: number): DiscoverItem | null {
  const rate = typeof raw?.rate === 'string' && raw.rate.trim() !== ''
    ? toNum(raw.rate)
    : undefined
  const item: Partial<DiscoverItem> = {
    rank: index + 1,
    title: textOf(raw?.title),
    doubanId: textOf(raw?.id),
    rating: rate,
    episodesInfo: textOf(raw?.episodes_info),
    cover: safeHttpUrl(raw?.cover),
    url: safeHttpUrl(raw?.url),
    isNew: raw?.is_new === true,
  }
  return keepItem(item) ? (item as DiscoverItem) : null
}

function parseEnvelopeItems(
  payload: unknown,
  mapper: (raw: any, index: number) => DiscoverItem | null,
): DiscoverItem[] {
  // 60s 信封：{code:200, message, data: [...]}；code 非 200 或 data 非数组按 parse 失败处理
  const env = payload as any
  if (!env || typeof env !== 'object' || !Array.isArray(env.data)) return []
  if (toNum(env.code) !== 200) return []
  return env.data
    .map((raw: any, i: number) => mapper(raw, i))
    .filter((x: DiscoverItem | null): x is DiscoverItem => x !== null)
}

/** 60s 榜单响应（信封）→ 条目列表（纯函数，fixtures 单测）。 */
export function parseDiscoverBoardPayload(boardId: DiscoverBoardId, payload: unknown): DiscoverItem[] {
  const meta = DISCOVER_BOARDS.find(b => b.id === boardId)
  if (!meta) return []
  return parseEnvelopeItems(
    payload,
    meta.kind === 'baidu' ? parseBaiduTeleplayItem : parseDoubanWeeklyItem,
  )
}

/** 豆瓣分类响应（{subjects:[...]}）→ 条目列表（纯函数，fixtures 单测）。 */
export function parseDoubanSubjectsPayload(payload: unknown): DiscoverItem[] {
  const body = payload as any
  if (!body || typeof body !== 'object' || !Array.isArray(body.subjects)) return []
  return body.subjects
    .map((raw: any, i: number) => parseDoubanSubjectItem(raw, i))
    .filter((x: DiscoverItem | null): x is DiscoverItem => x !== null)
}

// ─── 请求 + 内存 TTL 缓存 ───

interface CacheEntry {
  at: number
  items: DiscoverItem[]
}
const cache = new Map<string, CacheEntry>()

function readCache(key: string, ttl: number, now = Date.now()): DiscoverItem[] | undefined {
  const entry = cache.get(key)
  if (!entry || now - entry.at >= ttl) return undefined
  return entry.items
}

async function requestJson(url: string, headers?: Record<string, string>): Promise<unknown> {
  let res
  try {
    res = await useHttpClient().request<unknown>({
      url: proxyUrl(url),
      method: 'GET',
      headers: { accept: 'application/json', ...(headers ?? {}) },
      timeout: DISCOVER_TIMEOUT,
    })
  }
  catch (err) {
    throw new DiscoverError(err instanceof Error ? err.message : '请求失败', 'network')
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new DiscoverError(`服务异常（HTTP ${res.statusCode}）`, 'http')
  }
  return res.data
}

function boardPath(boardId: DiscoverBoardId): string {
  if (boardId === 'baidu-teleplay') return '/v2/baidu/teleplay'
  // weekly-tv-chinese → tv_chinese：上游路径用下划线（实测契约，勿改成连字符）
  return `/v2/douban/weekly/${boardId.replace(/^weekly-/, '').replace(/-/g, '_')}`
}

/**
 * 拉一个 60s 影视榜单（主备实例逐个回退，全部失败才抛）。结果缓存 1h。
 * 脏数据丢弃在解析层；解析后空列表如实返回（上游榜临时空，不视作失败）。
 */
export async function fetchDiscoverBoard(
  boardId: DiscoverBoardId,
  opts: { bases?: readonly string[], force?: boolean } = {},
): Promise<DiscoverItem[]> {
  const ttl = DISCOVER_60S_TTL_MS
  const key = `board:${boardId}`
  if (!opts.force) {
    const cached = readCache(key, ttl)
    if (cached) return cached
  }
  const bases = opts.bases ?? DISCOVER_60S_BASES
  let lastError: DiscoverError | undefined
  for (const base of bases) {
    try {
      const payload = await requestJson(new URL(boardPath(boardId), base).href)
      const items = parseDiscoverBoardPayload(boardId, payload)
      // 审查 #1：HTTP 200 但信封 code≠200 / data 非数组 / HTML 拦截页都解析成空——
      // 实例在线但上游抓取挂了。空结果按失败处理：进回退循环换备实例，且绝不缓存
      // （否则「成功的空榜」把空列表钉死 1h，任何路径都触发不了重试）。
      if (!items.length)
        throw new DiscoverError('榜单数据为空（上游抓取失败或被拦截）', 'parse')
      cache.set(key, { at: Date.now(), items })
      return items
    }
    catch (err) {
      lastError = err instanceof DiscoverError ? err : new DiscoverError(String(err), 'network')
    }
  }
  throw lastError ?? new DiscoverError('全部实例失败', 'network')
}

/** 拉一页豆瓣分类（type × tag，全部组合已实测；tag 调用方从 DISCOVER_DOUBAN_TAGS 取）。 */
export async function fetchDoubanSubjects(
  type: DiscoverDoubanType,
  tag: string,
  opts: { pageStart?: number, pageLimit?: number, force?: boolean } = {},
): Promise<DiscoverItem[]> {
  const key = `douban:${type}:${tag}:${opts.pageStart ?? 0}`
  if (!opts.force) {
    const cached = readCache(key, DISCOVER_DOUBAN_TTL_MS)
    if (cached) return cached
  }
  const qs = new URLSearchParams({
    type,
    tag,
    sort: 'recommend',
    page_limit: String(opts.pageLimit ?? 20),
    page_start: String(opts.pageStart ?? 0),
  })
  // URLSearchParams 自动 URL 编码——裸中文 tag 会 400（实测）
  const payload = await requestJson(`${DOUBAN_SEARCH_URL}?${qs.toString()}`, DOUBAN_HEADERS)
  const items = parseDoubanSubjectsPayload(payload)
  // 审查 #1 同款：200 + HTML 频控页解析为空 → 不缓存空结果（豆瓣无备实例，直接抛给 UI 静默隐藏）
  if (!items.length)
    throw new DiscoverError('豆瓣分类数据为空（频控或拦截页）', 'parse')
  cache.set(key, { at: Date.now(), items })
  return items
}

/** 清空缓存（设置换源/换实例后用；测试隔离也用）。 */
export function clearDiscoverCache(): void {
  cache.clear()
}
