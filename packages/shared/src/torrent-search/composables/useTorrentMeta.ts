// packages/shared/src/torrent-search/composables/useTorrentMeta.ts
// 种子 → TMDB 元数据增强（海报缩略 / 标题 / 年份 / 评分 / 简介）。
// 路径：有 imdbId（apibay imdb 字段 / torznab imdbid attr）走 tmdbFindByImdb（单请求精确）；
// 无 imdb 的用 release 名解析片名+年份走 tmdbSearch 打分（可能多请求）。
// 缓存分两层：tmdb 模块会话级缓存（imdb 搜索共用）+ 本模块按结果 key 的展示缓存（跨 keepAlive 存活）。
// key 缺失时整个增强静默跳过（卡片回退纯种子信息，不报错不打扰）。

import { ref } from 'vue'
import type { Ref } from 'vue'
import { parseReleaseName } from '../client'
import type { ReleaseNameParts } from '../client'
import type { TorrentSearchResult } from '../types'
import { isTmdbApiKey, tmdbFindByImdb, tmdbNormName, tmdbSearch } from '../../video/tmdb'

export interface TorrentMeta {
  state: 'loading' | 'ok' | 'none'
  mediaType?: 'movie' | 'tv'
  title?: string
  year?: string
  voteAverage?: number
  overview?: string
  posterUrl?: string
}

/** 只增强列表前 N 条（用户实际看到的量；重排后不足再补） */
export const TORRENT_META_CAP = 30
/** 并发上限：imdb 路径单请求，但 name 兜底路径一轮搜索最多 4 请求 */
const META_CONCURRENCY = 3
/** 展示缓存上限（条）：超出整体清空（同 tmdb.ts 的 TMDB_CACHE_MAX 惯例） */
const META_CACHE_MAX = 200

/** 模块级展示缓存：key → meta（含 loading 占位；跨 keepAlive/重挂载存活） */
const metaCache = new Map<string, TorrentMeta>()
/** 在途请求去重：watch 随多源渐进落地会多次触发 ensureMeta，防止同 key 并发重复请求 */
const inflight = new Set<string>()

function metaCachePut(key: string, meta: TorrentMeta): void {
  if (metaCache.size >= META_CACHE_MAX) metaCache.clear()
  metaCache.set(key, meta)
}

/**
 * TMDB 搜索命中与 release 名的文本关联校验：tmdbSearch 是模糊匹配，几乎任何字符串都能
 * 返回「最近似」条目——错配的海报/简介比没有更糟（用户看到的是「结果和内容对不上」）。
 * 要求命中条目的中文标题或原始标题与 release 名归一化后互相包含（中英混名靠双向覆盖）。
 * imdbId 的 /find 路径是精确查找，不需要此校验。
 */
export function tmdbHitMatchesRelease(
  hit: { title?: string, originalTitle?: string },
  release: ReleaseNameParts,
): boolean {
  const nt = tmdbNormName(release.title)
  if (!nt) return false
  for (const t of [hit.title, hit.originalTitle]) {
    const nh = tmdbNormName(t ?? '')
    if (!nh) continue
    if (nh === nt || nh.includes(nt) || nt.includes(nh)) return true
  }
  return false
}

export function clearTorrentMetaCache(): void {
  metaCache.clear()
}

export function useTorrentMeta(apiKey: () => string) {
  const metas: Ref<Record<string, TorrentMeta>> = ref({})

  async function fetchOne(key: string, r: TorrentSearchResult): Promise<void> {
    const k = apiKey().trim()
    if (!k || !isTmdbApiKey(k)) {
      // 不留 loading 占位（缓存和 ref 都要清）：卡死会让后续有 key 的搜索跳过永不再增强，
      // ref 残留会让骨架屏无限转——契约是失败回退纯种子信息
      metaCache.delete(key)
      metas.value = { ...metas.value, [key]: { state: 'none' } }
      return
    }
    try {
      let meta: TorrentMeta | null = null
      if (r.imdbId) {
        const hit = await tmdbFindByImdb(k, r.imdbId)
        if (hit) {
          meta = { state: 'ok', ...hit }
        }
      }
      if (!meta) {
        // release 名解析兜底：apibay 无 imdb 的条目 / torznab 未带 imdbid attr 的条目。
        // 命中必须过文本关联校验——模糊匹配的「最近似」条目宁可不给海报也不给错的
        const parts = parseReleaseName(r.name)
        if (parts.title.length >= 2) {
          const hit = await tmdbSearch(k, parts.title, parts.year ?? null)
          if (hit && tmdbHitMatchesRelease(hit, parts)) {
            meta = {
              state: 'ok',
              mediaType: hit.mediaType,
              title: hit.title,
              year: hit.year,
              voteAverage: hit.voteAverage,
              overview: hit.overview,
              posterUrl: hit.posterUrl,
            }
          }
        }
      }
      metaCachePut(key, meta ?? { state: 'none' })
    }
    catch {
      // TMDB 失败（网络/限流）静默：缓存不留（下轮可重试），ref 落 none 回退纯种子信息
      metaCache.delete(key)
      metas.value = { ...metas.value, [key]: { state: 'none' } }
      return
    }
    // 请求期间列表可能已被新一轮搜索替换：metaCache 照写（下轮复用），ref 只在仍挂载时同步
    metas.value = { ...metas.value, [key]: metaCache.get(key)! }
  }

  /**
   * 为结果列表补元数据：只处理缓存中没有的、前 TORRENT_META_CAP 条；
   * 并发限 META_CONCURRENCY。已在缓存（含 none/loading）的跳过。
   */
  function ensureMeta(list: TorrentSearchResult[]): void {
    const k = apiKey().trim()
    // 同步把缓存中的已知状态灌入 ref（重挂载/重排后视图立即有图）
    const seeded: Record<string, TorrentMeta> = {}
    for (const r of list.slice(0, TORRENT_META_CAP)) {
      const cached = metaCache.get(r.key)
      if (cached) seeded[r.key] = cached
    }
    if (Object.keys(seeded).length) metas.value = { ...metas.value, ...seeded }
    // key 缺失或格式非法（isTmdbApiKey，防同步导入绕过校验）不发请求，只展示缓存内容
    if (!isTmdbApiKey(k)) return

    const pending = list
      .slice(0, TORRENT_META_CAP)
      .filter(r => !metaCache.has(r.key))
    if (!pending.length) return

    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < pending.length) {
        const r = pending[cursor++]
        // has + add 同步连续执行（中间无 await），同一 tick 内原子，无竞态窗口
        if (metaCache.has(r.key) || inflight.has(r.key)) continue
        inflight.add(r.key)
        // loading 占位先行并同步到 ref（卡片海报区出骨架）
        metaCache.set(r.key, { state: 'loading' })
        metas.value = { ...metas.value, [r.key]: metaCache.get(r.key)! }
        try {
          await fetchOne(r.key, r)
        }
        finally {
          inflight.delete(r.key)
        }
      }
    }
    for (let i = 0; i < Math.min(META_CONCURRENCY, pending.length); i++) {
      worker().catch(() => {})
    }
  }

  return { metas, ensureMeta }
}
