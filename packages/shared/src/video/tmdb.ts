// packages/shared/src/video/tmdb.ts
// TMDB 详情增强：演员照片 / 简介 / 评分。
// Key 来自用户配置（setting store 的 tmdbApiKey，随坚果云 WebDAV 同步），不写死在代码里。
// 请求统一走 HttpClient + proxyUrl（H5 经 /__proxy/ 绕 CORS，APP 直连）。

import { http, proxyUrl } from '../core'

const API_BASE = 'https://api.themoviedb.org/3'
const IMG_BASE = 'https://image.tmdb.org/t/p'
const LANG = 'zh-CN'

/** TMDB v3 API Key 为 32 位十六进制（不区分大小写）。用于拦截误粘贴的非法内容。 */
export function isTmdbApiKey(key: string): boolean {
  return /^[0-9a-f]{32}$/i.test((key || '').trim())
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
}

export interface TmdbSearchResult {
  id: number
  mediaType: 'movie' | 'tv'
  title: string
  year: string
  voteAverage: number
}

interface TmdbRawResult {
  id: number
  media_type?: string
  title?: string
  name?: string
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
    .map(n => tmdbNormName(n))
    .filter(n => n.length > 0)
  if (!locals.length)
    return cast.slice(0, 12)
  const hit = cast.filter((c) => {
    const variants = tmdbNameVariants(c.name)
    if (!variants.length)
      return false
    return variants.some(nc => locals.includes(nc) || locals.some(l => l.length >= 2 && (nc.includes(l) || l.includes(nc))))
  })
  if (hit.length)
    return hit
  return cast.slice(0, 12)
}

/** search/multi：拿最可能的影视条目（标题/年份/类型加权打分）。 */
export async function tmdbSearch(
  apiKey: string,
  keyword: string,
  year?: string | null,
  type?: string | null,
): Promise<TmdbSearchResult | null> {
  const res = await http<TmdbRawSearch>({
    url: proxyUrl(`${API_BASE}/search/multi`),
    method: 'GET',
    params: {
      api_key: apiKey,
      language: LANG,
      query: keyword.trim(),
      include_adult: 'false',
      page: 1,
    },
    timeout: 30000,
  })
  const list = (res.data?.results || []).filter(
    (r): r is TmdbRawResult & { media_type: 'movie' | 'tv' } =>
      r.media_type === 'movie' || r.media_type === 'tv',
  )
  if (!list.length)
    return null

  const kw = tmdbNormName(keyword)
  const y = (year || '').trim()
  const want = tmdbMediaTypeOf(type)

  let best: (typeof list)[number] | null = null
  let bestScore = -1
  for (const r of list) {
    const title = r.title || r.name || ''
    const nt = tmdbNormName(title)
    let score = 0
    if (kw && nt === kw)
      score += 100
    else if (kw && nt.includes(kw))
      score += 50
    else if (kw && kw.includes(nt) && nt.length >= 2)
      score += 30
    const ry = (r.release_date || r.first_air_date || '').slice(0, 4)
    if (y && ry === y)
      score += 20
    if (want && r.media_type === want)
      score += 10
    if (r.vote_average)
      score += Math.min(5, r.vote_average / 2)
    if (score > bestScore) {
      bestScore = score
      best = r
    }
  }
  if (!best)
    return null
  return {
    id: best.id,
    mediaType: best.media_type,
    title: best.title || best.name || '',
    year: (best.release_date || best.first_air_date || '').slice(0, 4),
    voteAverage: best.vote_average || 0,
  }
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
    timeout: 30000,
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
    timeout: 30000,
  })
  return {
    bio: res.data?.biography || '',
    birthday: res.data?.birthday || '',
    placeOfBirth: res.data?.place_of_birth || '',
  }
}
