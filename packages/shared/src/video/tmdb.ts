// packages/shared/src/video/tmdb.ts
// TMDB 详情增强：演员照片 / 简介 / 评分。
// Key 来自用户配置（setting store 的 tmdbApiKey，随坚果云 WebDAV 同步），不写死在代码里。
// 请求统一走 HttpClient + proxyUrl（H5 经 /__proxy/ 绕 CORS，APP 直连）。
//
// 搜索策略（「详情页无评分/演员」的主因是中文标题搜不到）：
//   1. 关键词去噪：剔除「全集 / 高清 / 国语 / 更新至X集」等 CMS 常见后缀
//   2. 候选词按优先级：清理后的中文名 → CMS 英文名（vod_en）→ 冒号/破折号前的主标题片段
//   3. 每个候选先按 zh-CN 搜，空结果/弱匹配再按 en-US 回退（新番/新片常只有英文索引）
//   4. 多轮结果按 (id, mediaType) 去重，标题/年份/类型/评分加权取最优

import { http, proxyUrl } from '../core'

const API_BASE = 'https://api.themoviedb.org/3'
const IMG_BASE = 'https://image.tmdb.org/t/p'
/** 搜索语言轮询：优先中文，空结果回退英文。 */
const SEARCH_LANGS = ['zh-CN', 'en-US'] as const
/** cast / 人物资料仍用中文（演员名、简介展示用）。 */
const LANG = 'zh-CN'
/** 单次搜索请求数上限，避免详情页等待过久。 */
const MAX_SEARCH_REQUESTS = 4
/** Single TMDB request timeout: enrichment only (non-critical); fail fast so the detail page loading state never hangs. */
const TMDB_REQUEST_TIMEOUT = 10000
/** 候选优先级加分：clean 中文名 40 / 英文原名 25 / 主标题片段 15，保证精确匹配优先于低优先级候选。 */
const CANDIDATE_PRIO_BONUS = [40, 25, 15]

/** TMDB v3 API Key 为 32 位十六进制（不区分大小写）。用于拦截误粘贴的非法内容。 */
export function isTmdbApiKey(key: string): boolean {
  return /^[0-9a-f]{32}$/i.test((key || '').trim())
}

export interface TmdbCreditItem {
  id: number
  mediaType: 'movie' | 'tv'
  title: string
  year: string
  character: string
  /** w342 海报 URL（无海报为空串） */
  posterUrl: string
}

export interface TmdbCastMember {
  id: number
  name: string
  character: string
  profilePath: string | null
  /** w185 头像 URL（无照片为空串） */
  photoUrl: string
  order: number
  bio?: string
  birthday?: string
  placeOfBirth?: string
  /** 命中的本地演员名（CMS 中文名），站内搜索优先使用 */
  localName?: string
  /** 该演员的影视作品（combined_credits，点开弹层时懒加载） */
  works?: TmdbCreditItem[]
}

export interface TmdbSearchResult {
  id: number
  mediaType: 'movie' | 'tv'
  title: string
  /** 原始语言标题（movie: original_title / tv: original_name），通常为日文原名，供 AniList 搜索 */
  originalTitle: string
  year: string
  voteAverage: number
}

interface TmdbRawResult {
  id: number
  media_type?: string
  title?: string
  name?: string
  original_title?: string
  original_name?: string
  release_date?: string
  first_air_date?: string
  vote_average?: number
  poster_path?: string | null
}

interface TmdbRawSearch {
  results?: TmdbRawResult[]
}

interface TmdbRawCast {
  id?: number
  name?: string
  character?: string
  profile_path?: string | null
  order?: number
}

interface TmdbRawCredits {
  cast?: TmdbRawCast[]
}

interface TmdbRawPerson {
  biography?: string
  birthday?: string
  place_of_birth?: string
}

interface TmdbRawCredit {
  id?: number
  media_type?: string
  title?: string
  name?: string
  release_date?: string
  first_air_date?: string
  character?: string
  popularity?: number
  poster_path?: string
}

interface TmdbRawPersonCredits {
  cast?: TmdbRawCredit[]
  crew?: TmdbRawCredit[]
}

/** 根据 CMS 的 type 字段粗判媒体类型（无法判断返回 null，交给搜索打分）。 */
export function tmdbMediaTypeOf(type?: string | null): 'movie' | 'tv' | null {
  const t = (type || '').toLowerCase()
  if (t.includes('电影') || t.includes('movie') || t.includes('纪录') || t.includes('片'))
    return 'movie'
  if (t.includes('剧') || t.includes('tv') || t.includes('综艺') || t.includes('show') || t.includes('动漫'))
    return 'tv'
  return null
}

/** 归一化人名/片名：去括号、去空格和常见分隔符、小写。 */
export function tmdbNormName(raw: string): string {
  return raw
    .replace(/[（(].*?[)）]/g, '')
    .replace(/[\s·.:：\-—_/\\]/g, '')
    .toLowerCase()
}

/** 生成人名的归一化候选：全名（去括号）+ 每个括号内内容（如 "John Doe (约翰·多伊)" 的 "约翰·多伊"）。 */
function tmdbNameVariants(raw: string): string[] {
  const out: string[] = []
  const full = tmdbNormName(raw)
  if (full)
    out.push(full)
  const re = /[（(]([^（()）]*)[)）]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) {
    const n = tmdbNormName(m[1])
    if (n && !out.includes(n))
      out.push(n)
  }
  return out
}

/**
 * 本地演员名单（CMS）与 TMDB cast 匹配。
 * - 无本地名单：返回 cast 前 12（纯展示）。
 * - 有本地名单：精确匹配优先，其次双向包含（长度 >= 2），按 TMDB order 排序。
 * - 完全没匹配上：退回 cast 前 12，保证有照片可看。
 */
export function matchTmdbCast(localNames: string[], cast: TmdbCastMember[]): TmdbCastMember[] {
  const locals = localNames
    .map(n => ({ raw: n, norm: tmdbNormName(n) }))
    .filter(x => x.norm.length > 0)
  if (!locals.length)
    return cast.slice(0, 12)
  const hit = cast
    .map((c): TmdbCastMember | null => {
      const variants = tmdbNameVariants(c.name)
      if (!variants.length)
        return null
      const local = locals.find(l => variants.some(nc => l.norm === nc || (l.norm.length >= 2 && (nc.includes(l.norm) || l.norm.includes(nc)))))
      if (!local)
        return null
      return { ...c, localName: local.raw }
    })
    .filter((x): x is TmdbCastMember => x !== null)
  if (hit.length)
    return hit
  return cast.slice(0, 12)
}

/** CMS 片名常见噪声（全集/更新至X集/高清/国语等），搜索 TMDB 前剔除。 */
const TMDB_KEYWORD_NOISE = new RegExp(
  [
    '第\\s*(?:\\d+|[一二三四五六七八九十百零两]+)\\s*[季期部]',
    '第\\s*(?:\\d+|[一二三四五六七八九十百零两]+)\\s*集',
    '[全完]\\s*\\d+\\s*集',
    '\\d+\\s*集\\s*全',
    '更新\\s*(?:至|到|中)\\s*\\d+\\s*集',
    '全集',
    '完结',
    '高清',
    '超清',
    '蓝光',
    '抢先版',
    '抢先看',
    'TC版',
    'TS版',
    'HD版',
    '国语',
    '粤语',
    '中字',
    '中英双字',
    '双语',
    '无字',
    '内嵌中字',
    '\\b4K\\b',
    '\\b1080P?\\b',
    '\\b720P?\\b',
    '\\bHD\\b',
    '\\bBD\\b',
  ].join('|'),
  'gi',
)

/** 清理 CMS 片名噪声，返回可用于 TMDB 搜索的关键词。 */
export function cleanTmdbKeyword(raw: string): string {
  return (raw || '')
    .replace(TMDB_KEYWORD_NOISE, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function isCjk(s: string): boolean {
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(s || '')
}

/**
 * 生成 TMDB 搜索候选词（去重、按优先级排序）：
 * 1. 清理后的中文名（最可靠，优先尝试）
 * 2. CMS 英文名/原名（vod_en，中文索引未收录新番/新片时的关键兜底）
 * 3. 中文名里冒号/破折号/顿号前的主标题片段（如「XX：副标题」取「XX」）
 */
export function tmdbKeywordCandidates(keyword: string, originName?: string | null): string[] {
  const out: string[] = []
  const push = (s: string) => {
    const t = (s || '').replace(/\s+/g, ' ').trim()
    if (t.length >= 2 && !out.includes(t))
      out.push(t)
  }
  const cleaned = cleanTmdbKeyword(keyword)
  push(cleaned)
  if (originName && originName.trim().length >= 2)
    push(originName)
  if (isCjk(cleaned)) {
    const seg = cleaned.split(/[：:【】\[\]《》、,，|｜/／\-\u2014]/)[0]?.trim() || ''
    if (seg.length >= 3 && seg !== cleaned)
      push(seg)
  }
  return out.slice(0, 3)
}

function tmdbScoreResult(
  raw: TmdbRawResult & { media_type: 'movie' | 'tv' },
  query: string,
  year: string,
  want: 'movie' | 'tv' | null,
): number {
  const title = raw.title || raw.name || ''
  const nt = tmdbNormName(title)
  const q = tmdbNormName(query)
  let score = 0
  if (q && nt === q)
    score += 100
  else if (q && nt.includes(q))
    score += 50
  else if (q && q.includes(nt) && nt.length >= 2)
    score += 30
  const ry = (raw.release_date || raw.first_air_date || '').slice(0, 4)
  if (year && ry === year)
    score += 20
  if (want && raw.media_type === want)
    score += 10
  if (raw.vote_average)
    score += Math.min(5, raw.vote_average / 2)
  return score
}

async function tmdbSearchOnce(
  apiKey: string,
  query: string,
  language: string,
): Promise<Array<TmdbRawResult & { media_type: 'movie' | 'tv' }>> {
  const res = await http<TmdbRawSearch>({
    url: proxyUrl(`${API_BASE}/search/multi`),
    method: 'GET',
    params: {
      api_key: apiKey,
      language,
      query,
      include_adult: 'false',
      page: 1,
    },
    timeout: TMDB_REQUEST_TIMEOUT,
  })
  return (res.data?.results || []).filter(
    (r): r is TmdbRawResult & { media_type: 'movie' | 'tv' } =>
      r.media_type === 'movie' || r.media_type === 'tv',
  )
}

interface TmdbPoolItem {
  raw: TmdbRawResult & { media_type: 'movie' | 'tv' }
  score: number
  prio: number
}

function pickBest(pool: Map<string, TmdbPoolItem>): TmdbSearchResult | null {
  let best: TmdbPoolItem | null = null
  let bestScore = -1
  for (const item of pool.values()) {
    const final = item.score + (CANDIDATE_PRIO_BONUS[item.prio] ?? 0)
    if (final > bestScore) {
      bestScore = final
      best = item
    }
  }
  if (!best)
    return null
  return {
    id: best.raw.id,
    mediaType: best.raw.media_type,
    title: best.raw.title || best.raw.name || '',
    originalTitle: best.raw.original_title || best.raw.original_name || '',
    year: (best.raw.release_date || best.raw.first_air_date || '').slice(0, 4),
    voteAverage: best.raw.vote_average || 0,
  }
}

/**
 * search/multi 多轮搜索：拿最可能的影视条目。
 * - 多候选（中文名 / 英文原名 / 主标题片段）× 多语言（zh-CN → en-US）
 * - 精确标题命中立即返回；跨轮结果按 (id, mediaType) 去重后加权选最优
 * - 拆分候选只接受「片名包含该片段」的强匹配，避免「夏色」误中「夏色奇迹」
 */
export async function tmdbSearch(
  apiKey: string,
  keyword: string,
  year?: string | null,
  type?: string | null,
  originName?: string | null,
): Promise<TmdbSearchResult | null> {
  const candidates = tmdbKeywordCandidates(keyword, originName)
  if (!candidates.length)
    return null

  const y = (year || '').trim()
  const want = tmdbMediaTypeOf(type)
  const pool = new Map<string, TmdbPoolItem>()
  let firstError: unknown = null
  let requests = 0

  for (let ci = 0; ci < candidates.length; ci++) {
    const candidate = candidates[ci]
    // 英文候选先按 en-US，中文候选先按 zh-CN
    const langs = isCjk(candidate) ? [...SEARCH_LANGS] : [...SEARCH_LANGS].reverse()
    for (const lang of langs) {
      if (requests >= MAX_SEARCH_REQUESTS)
        break
      requests++
      let list: Array<TmdbRawResult & { media_type: 'movie' | 'tv' }>
      try {
        list = await tmdbSearchOnce(apiKey, candidate, lang)
      }
      catch (e) {
        firstError ||= e
        continue
      }
      let exact = false
      const q = tmdbNormName(candidate)
      for (const r of list) {
        const key = `${r.id}:${r.media_type}`
        if (pool.has(key))
          continue
        const score = tmdbScoreResult(r, candidate, y, want)
        // 派生候选（英文原名/主标题片段）只接受“片名包含/命中该词”的强匹配，避免误中
        const isDerived = candidate !== candidates[0]
        if (isDerived && score < 50)
          continue
        pool.set(key, { raw: r, score, prio: ci })
        if (q && tmdbNormName(r.title || r.name || '') === q)
          exact = true
      }
      if (exact)
        return pickBest(pool)
    }
  }

  if (!pool.size) {
    if (firstError)
      throw firstError
    return null
  }
  return pickBest(pool)
}

/** 拉取演职员 cast（按 order 排序，附 w185 头像）。 */
export async function tmdbGetCredits(
  apiKey: string,
  mediaType: 'movie' | 'tv',
  id: number,
): Promise<TmdbCastMember[]> {
  const res = await http<TmdbRawCredits>({
    url: proxyUrl(`${API_BASE}/${mediaType}/${id}/credits`),
    method: 'GET',
    params: { api_key: apiKey, language: LANG },
    timeout: TMDB_REQUEST_TIMEOUT,
  })
  return (res.data?.cast || [])
    .map((c, i) => ({
      id: c.id ?? 0,
      name: c.name || '',
      character: c.character || '',
      profilePath: c.profile_path || null,
      photoUrl: c.profile_path ? proxyUrl(`${IMG_BASE}/w185${c.profile_path}`) : '',
      order: c.order ?? i,
    }))
    .filter(c => c.id && c.name)
}

/** 拉取人物简介/生日/出生地。 */
export async function tmdbGetPerson(
  apiKey: string,
  personId: number,
): Promise<Pick<TmdbCastMember, 'bio' | 'birthday' | 'placeOfBirth'>> {
  const res = await http<TmdbRawPerson>({
    url: proxyUrl(`${API_BASE}/person/${personId}`),
    method: 'GET',
    params: { api_key: apiKey, language: LANG },
    timeout: TMDB_REQUEST_TIMEOUT,
  })
  return {
    bio: res.data?.biography || '',
    birthday: res.data?.birthday || '',
    placeOfBirth: res.data?.place_of_birth || '',
  }
}
/** 拉取演员的影视作品（combined_credits，cast + crew 合并，按热度排序去重）。 */
export async function tmdbGetPersonCredits(
  apiKey: string,
  personId: number,
  limit = 12,
): Promise<TmdbCreditItem[]> {
  const res = await http<TmdbRawPersonCredits>({
    url: proxyUrl(`${API_BASE}/person/${personId}/combined_credits`),
    method: 'GET',
    params: { api_key: apiKey, language: LANG },
    timeout: TMDB_REQUEST_TIMEOUT,
  })
  const seen = new Set<string>()
  const out: TmdbCreditItem[] = []
  const list = [...(res.data?.cast || []), ...(res.data?.crew || [])]
    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
  for (const c of list) {
    if (c.media_type !== 'movie' && c.media_type !== 'tv')
      continue
    const title = c.title || c.name || ''
    if (!title || !c.id)
      continue
    const key = `${c.id}:${c.media_type}`
    if (seen.has(key))
      continue
    seen.add(key)
    out.push({
      id: c.id,
      mediaType: c.media_type,
      title,
      year: (c.release_date || c.first_air_date || '').slice(0, 4),
      character: c.character || '',
      posterUrl: c.poster_path ? proxyUrl(`${IMG_BASE}/w342${c.poster_path}`) : '',
    })
    if (out.length >= limit)
      break
  }
  return out
}
