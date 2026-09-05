// packages/shared/src/video/composables/useTmdbEnrich.ts
// 详情页 TMDB 增强协调层：搜索影视 → 拉 cast → 匹配本地演员 → 前几名补简介。
// 无 Key / 未命中 / 请求失败都静默降级（不影响详情页主流程）。

import { ref } from 'vue'
import {
  isTmdbApiKey,
  matchTmdbCast,
  tmdbGetCredits,
  tmdbGetPerson,
  tmdbGetPersonCredits,
  tmdbSearch,
  cleanTmdbKeyword,
  tmdbNormName,
  type TmdbCastMember,
} from '../tmdb'
import { splitCreditNames } from '../adapters/types'
import { useSettingStore } from '../stores/setting'

/**
 * Overall enrichment safety net (ms): TMDB is non-critical, fail fast so the detail page never spins forever.
 * 45s 而非 30s：链路最坏要串 4 次搜索 + credits + 简介补全，且 tmdbHttp 对快速失败有一次重试
 * （2026-09-05：代理出网延迟方差大，30s 预算在慢链路下频繁误杀本可成功的整链）。
 */
const TMDB_ENRICH_TIMEOUT = 45_000
/** Per-works request safety net (ms): actor works popup should never hang either. */
const TMDB_WORKS_TIMEOUT = 15_000

export type TmdbEnrichState = 'idle' | 'loading' | 'done' | 'error'

export interface TmdbEnrichSource {
  name?: string
  year?: string
  type?: string
  actor?: string
  /** CMS 英文名/原名（vod_en），TMDB 中文搜索无结果时的兜底关键词 */
  originName?: string
}

export function useTmdbEnrich(source: () => TmdbEnrichSource | null | undefined) {
  const settingStore = useSettingStore()
  const state = ref<TmdbEnrichState>('idle')
  const cast = ref<TmdbCastMember[]>([])
  const vote = ref<number | null>(null)
  const errorMsg = ref('')
  let runId = 0
  const worksLoading = ref(false)
  let worksRunId = 0

  async function refresh() {
    const apiKey = (settingStore.tmdbApiKey || '').trim()
    const d = source()
    const id = ++runId
    if (!d?.name) {
      state.value = 'idle'
      cast.value = []
      vote.value = null
      return
    }
    if (!apiKey || !isTmdbApiKey(apiKey)) {
      state.value = 'idle'
      cast.value = []
      vote.value = null
      if (apiKey)
        console.warn('[tmdb] 忽略无效 API Key（应为 32 位十六进制）：', apiKey)
      return
    }
    state.value = 'loading'
    // Overall safety net: fail fast instead of an endless spinner
    const overallTimer = setTimeout(() => {
      if (id !== runId)
        return
      runId++
      state.value = 'error'
      cast.value = []
      vote.value = null
      errorMsg.value = 'TMDB 请求超时（网络较慢或被拦截），请检查网络/代理后重试'
    }, TMDB_ENRICH_TIMEOUT)
    try {
      const hit = await tmdbSearch(apiKey, d.name, d.year, d.type, d.originName)
      if (id !== runId)
        return
      if (!hit) {
        state.value = 'error'
        cast.value = []
        vote.value = null
        errorMsg.value = 'TMDB 未收录该片（搜索无结果，可尝试用原名/英文名）'
        return
      }
      vote.value = hit.voteAverage || null
      const credits = await tmdbGetCredits(apiKey, hit.mediaType, hit.id)
      if (id !== runId)
        return
      const matched = matchTmdbCast(splitCreditNames(d.actor), credits)
      cast.value = matched
      state.value = 'done'

      // 前 3 名并发补简介（失败不影响列表）
      const top = matched.slice(0, 3)
      if (top.length) {
        const bios = await Promise.all(
          top.map(c => tmdbGetPerson(apiKey, c.id).catch(() => null)),
        )
        if (id !== runId)
          return
        bios.forEach((bio, i) => {
          if (bio && cast.value[i])
            Object.assign(cast.value[i], bio)
        })
      }
    }
    catch (e: any) {
      if (id !== runId)
        return
      state.value = 'error'
      errorMsg.value = e?.name === 'AbortError'
        ? 'TMDB 请求超时（网络较慢或被拦截），请检查网络/代理后重试'
        : (e?.message || 'TMDB 加载失败')
      console.warn('[tmdb] enrich failed:', e)
    }
    finally {
      clearTimeout(overallTimer)
    }
  }

  /** 懒加载某演员的影视作品（combined_credits），已加载过则跳过；失败置空数组避免重复请求。 */
  async function loadWorks(actor: TmdbCastMember) {
    const apiKey = (settingStore.tmdbApiKey || '').trim()
    if (!actor?.id || !apiKey || !isTmdbApiKey(apiKey))
      return
    if (actor.works)
      return
    const id = ++worksRunId
    worksLoading.value = true
    // Safety net: never hang the works popup
    const worksTimer = setTimeout(() => {
      if (id !== worksRunId)
        return
      worksRunId++
      actor.works = []
      worksLoading.value = false
    }, TMDB_WORKS_TIMEOUT)
    try {
      const works = await tmdbGetPersonCredits(apiKey, actor.id)
      if (id !== worksRunId)
        return
      actor.works = works
    }
    catch (e: any) {
      if (id !== worksRunId)
        return
      actor.works = []
      console.warn('[tmdb] load works failed:', e)
    }
    finally {
      if (id === worksRunId)
        worksLoading.value = false
      clearTimeout(worksTimer)
    }
  }

  return { state, cast, vote, errorMsg, refresh, loadWorks, worksLoading }
}

export interface LocalVideoMatch {
  id: string
  name: string
}

/**
 * 用 TMDB 作品标题在站内搜索结果里找最匹配的本地影片，命中则详情页可直接跳转。
 * - 片名归一化精确相等：100 分；双向包含（长度 >= 2）：70 分
 * - originName（vod_en）精确命中：65 分；包含命中：40 分
 * - originName 精确命中额外 +15；年份一致额外 +15
 * - 总分 >= 80 视为命中，否则返回 null（调用方降级为普通站内搜索）
 */
export function matchLocalVideoByTitle(
  title: string,
  year: string,
  list: Array<{ id: string; name: string; year?: string; originName?: string }>,
): LocalVideoMatch | null {
  const target = tmdbNormName(cleanTmdbKeyword(title))
  if (!target || !list?.length)
    return null
  let best: { id: string; name: string; score: number } | null = null
  for (const v of list) {
    if (!v?.id || !v.name)
      continue
    const nameNorm = tmdbNormName(cleanTmdbKeyword(v.name))
    const originNorm = v.originName ? tmdbNormName(v.originName) : ''
    if (!nameNorm && !originNorm)
      continue
    let score = 0
    if (nameNorm === target) {
      score = 100
    }
    else if (nameNorm.length >= 2 && (nameNorm.includes(target) || target.includes(nameNorm))) {
      score = 70
    }
    else if (originNorm === target) {
      score = 65
    }
    else if (originNorm.length >= 2 && (originNorm.includes(target) || target.includes(originNorm))) {
      score = 40
    }
    if (score <= 0)
      continue
    if (originNorm && originNorm === target)
      score += 15
    else if (originNorm && originNorm.length >= 2 && (originNorm.includes(target) || target.includes(originNorm)))
      score += 10
    if (year && v.year && year.trim() === v.year.trim())
      score += 15
    if (!best || score > best.score)
      best = { id: v.id, name: v.name, score }
  }
  if (!best || best.score < 80)
    return null
  return { id: best.id, name: best.name }
}
