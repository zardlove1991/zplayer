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
  type TmdbCastMember,
} from '../tmdb'
import { splitCreditNames } from '../adapters/types'
import { useSettingStore } from '../stores/setting'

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
    }
  }

  return { state, cast, vote, errorMsg, refresh, loadWorks, worksLoading }
}
