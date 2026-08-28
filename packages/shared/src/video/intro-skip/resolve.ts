// packages/shared/src/video/intro-skip/resolve.ts
// 片名 → MAL ID 解析链：TMDB（拿日文原名）→ AniList（季对齐走链）。
// 全链尽力而为：任一跳失败返回 null，调用方静默降级（spec §4.1）。
import { http, proxyUrl } from '../../core'
import { isTmdbApiKey, tmdbSearch } from '../tmdb'
import { useSettingStore } from '../stores/setting'

const ANILIST_ENDPOINT = 'https://graphql.anilist.co'
/** 单次 AniList 请求超时；走链最多 ~40 跳（CHAIN_LIMIT×2），整链另有调用方 15s 安全网。 */
const ANILIST_TIMEOUT = 8_000
/** PREQUEL/SEQUEL 走链步数上限（防环/防脏数据死循环）。 */
const CHAIN_LIMIT = 20

const MEDIA_FIELDS = `
  id
  idMal
  format
  relations { edges { relationType node { id idMal format } } }
`

const SEARCH_QUERY = `query ($search: String) {
  Media(search: $search, type: ANIME, format_in: [TV, TV_SHORT, ONA]) { ${MEDIA_FIELDS} }
}`

const BY_ID_QUERY = `query ($id: Int) {
  Media(id: $id, type: ANIME) { ${MEDIA_FIELDS} }
}`

/** AniList Media 节点（只声明用到的字段）。 */
export interface AnilistMediaNode {
  id?: number
  idMal?: number | null
  format?: string | null
  relations?: { edges?: Array<{ relationType?: string | null; node?: AnilistMediaNode }> }
}

/** 纯函数：取指定关系类型的第一条 TV/TV_SHORT 边目标 id（分叉取第一条，确定性）。 */
export function edgeTargetId(media: AnilistMediaNode, relationType: 'PREQUEL' | 'SEQUEL'): number | null {
  const edge = media.relations?.edges?.find(
    e => e.relationType === relationType
      && (e.node?.format === 'TV' || e.node?.format === 'TV_SHORT')
      && typeof e.node?.id === 'number',
  )
  return edge?.node?.id ?? null
}

async function queryAnilist(query: string, variables: Record<string, unknown>): Promise<AnilistMediaNode | null> {
  const res = await http<{ data?: { Media?: AnilistMediaNode | null } }>({
    url: proxyUrl(ANILIST_ENDPOINT),
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    data: JSON.stringify({ query, variables }),
    timeout: ANILIST_TIMEOUT,
  })
  const m = res.data?.data?.Media
  return m?.id ? m : null
}

/**
 * 季对齐走链（spec §4.1 ②）：
 * 1. PREQUEL 回溯到链头（无 TV PREQUEL 的条目 = 第 1 季）→ 独立标题续作直接命中非 S1 也正确
 * 2. SEQUEL 前进 targetSeason-1 步
 * AniList 每层 relations 只含直接邻居，走一步查一次（迭代）。
 */
export async function resolveSeasonMalId(searchTitle: string, targetSeason: number): Promise<number | null> {
  let current = await queryAnilist(SEARCH_QUERY, { search: searchTitle })
  if (!current) return null

  let steps = 0
  // PREQUEL 回溯到链头
  while (steps++ < CHAIN_LIMIT) {
    const prevId = edgeTargetId(current, 'PREQUEL')
    if (prevId == null) break
    const prev = await queryAnilist(BY_ID_QUERY, { id: prevId })
    if (!prev) return null
    current = prev
  }
  // SEQUEL 前进 targetSeason-1 步
  let season = 1
  while (season < targetSeason && steps++ < CHAIN_LIMIT) {
    const nextId = edgeTargetId(current, 'SEQUEL')
    if (nextId == null) return null // 走不到目标季
    const next = await queryAnilist(BY_ID_QUERY, { id: nextId })
    if (!next) return null
    current = next
    season++
  }
  return current.idMal ?? null
}

export interface ResolveTitleInput {
  /** 去噪去季的主标题（normalizeTitle().title） */
  name: string
  year?: string
  type?: string
  originName?: string
}

/**
 * 协调层：TMDB 拿日文原名 → AniList 走链。
 * TMDB 无 key / 无结果 → 直接用 name（v1 播放页没有 vod_en，originName 留口）。
 */
export async function resolveMalIdForTitle(input: ResolveTitleInput, targetSeason: number): Promise<number | null> {
  const setting = useSettingStore()
  const apiKey = (setting.tmdbApiKey || '').trim()

  let effective = input.name
  if (isTmdbApiKey(apiKey)) {
    try {
      const hit = await tmdbSearch(apiKey, input.name, input.year, input.type, input.originName)
      if (hit?.originalTitle) effective = hit.originalTitle // 日文原名，AniList 命中率高
    } catch {
      // TMDB 失败静默，继续用中文名
    }
  }
  return resolveSeasonMalId(effective, targetSeason)
}
