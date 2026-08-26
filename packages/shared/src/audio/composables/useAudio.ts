/**
 * useAudio —— 页面层统一入口。
 *
 * 职责：
 * - subscribeShow(id) / unsubscribeShow(id) —— 按 id (`kind:sourceId`) 路由到对应 adapter + 写订阅 store
 * - refreshShow(id) —— 重新拉元数据，更新 lastFetchedAt；episodes 由调用方缓存
 * - loadEpisodes(id) —— 拉单集列表（不缓存；调用方按节目页面缓存）
 * - searchPodcasts(keyword) —— Apple Search 发现层（限流由 adapter 内部处理）
 * - lookupPodcast(collectionId) —— 拿到 feedUrl 后一般跟 subscribeShow 串联使用
 * - loadHomeFeed() / loadCategories() / loadRankList(rankId) —— LRTS 原站体验入口
 *   （仅在 plugin audioBuiltins 启用 lrts 时可用）
 * - loadPlayUrl(episode) —— LRTS 单集播放 URL（调研中，错误时会抛出明确信息）
 *
 * 注意：当前 episodes 不缓存在 store，避免 RSS 多、单集列表大的节目把 store 撑爆；
 *       UI 层用 Map<id, AudioEpisode[]> 自己做组件级缓存。
 *
 * id 模型（2026-08-26 LRTS 改造）：
 * - subscribeShow 接受 `kind:sourceId` 形式 id（如 `rss:https://...` / `lrts:73463570`）
 * - 手动添加 RSS URL 时，UI 层包成 `rss:<url>` 再传
 * - store 按 id 去重（不是 feedUrl）
 */

import { ref } from 'vue'
import { getAudioAdapter, getItunesDiscovery, getLrtsAdapter } from '../adapters/factory'
import { useAudioSubscriptionStore } from '../stores/audio-subscription'
import { useAudioHistoryStore } from '../stores/audio-history'
import type { AudioEpisode, AudioShow, AudioSourceKind } from '../types'
import { makeAudioId, parseAudioId } from '../types'

export function useAudio() {
  const subscriptionStore = useAudioSubscriptionStore()
  const historyStore = useAudioHistoryStore()
  const loading = ref(false)
  const lastError = ref<string | null>(null)

  function clearError() {
    lastError.value = null
  }

  /** id 是 `kind:sourceId` 形式；adapter 按 kind 路由。 */
  async function subscribeShow(id: string): Promise<AudioShow | null> {
    const trimmed = id.trim()
    if (!trimmed) {
      lastError.value = '请输入节目 id'
      return null
    }
    const parsed = parseAudioId(trimmed)
    if (!parsed) {
      lastError.value = '节目 id 必须是 `kind:sourceId` 形式（如 `rss:https://...` 或 `lrts:73463570`）'
      return null
    }
    loading.value = true
    lastError.value = null
    try {
      const adapter = getAudioAdapter(parsed.kind)
      if (!adapter) throw new Error(`${parsed.kind} adapter 未注册（或未启用）`)
      const show = await adapter.fetchShow(trimmed)
      subscriptionStore.subscribe(show)
      return show
    }
    catch (e: any) {
      lastError.value = `订阅失败：${e?.message || '未知错误'}`
      return null
    }
    finally {
      loading.value = false
    }
  }

  /** 取消订阅。id 是 `kind:sourceId` 形式。 */
  async function unsubscribeShow(id: string): Promise<void> {
    subscriptionStore.unsubscribe(id)
  }

  async function refreshShow(id: string): Promise<AudioShow | null> {
    const parsed = parseAudioId(id)
    if (!parsed) {
      lastError.value = '节目 id 格式不合法'
      return null
    }
    loading.value = true
    lastError.value = null
    try {
      const adapter = getAudioAdapter(parsed.kind)
      if (!adapter) throw new Error(`${parsed.kind} adapter 未注册（或未启用）`)
      const show = await adapter.fetchShow(id)
      // 保留 subscribed 状态：upsertShow 强制覆盖为 true 不对；
      // 沿用 store 里的 subscribed 字段
      const prev = subscriptionStore.getShow(id)
      subscriptionStore.upsertShow(show, prev?.subscribed ?? false)
      subscriptionStore.touchLastFetched(id)
      return show
    }
    catch (e: any) {
      lastError.value = `刷新失败：${e?.message || '未知错误'}`
      return null
    }
    finally {
      loading.value = false
    }
  }

  async function loadEpisodes(id: string): Promise<AudioEpisode[]> {
    const parsed = parseAudioId(id)
    if (!parsed) return []
    loading.value = true
    lastError.value = null
    try {
      const adapter = getAudioAdapter(parsed.kind)
      if (!adapter) throw new Error(`${parsed.kind} adapter 未注册（或未启用）`)
      return await adapter.fetchEpisodes(id)
    }
    catch (e: any) {
      lastError.value = `拉取单集失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  async function searchPodcasts(keyword: string, country?: string): Promise<AudioShow[]> {
    const kw = keyword.trim()
    if (!kw) return []
    loading.value = true
    lastError.value = null
    try {
      const discovery = getItunesDiscovery()
      if (!discovery) throw new Error('iTunes discovery 未注册')
      return await discovery.searchPodcasts(kw, country)
    }
    catch (e: any) {
      lastError.value = `搜索失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  async function lookupPodcast(collectionId: string, country?: string): Promise<AudioShow | null> {
    loading.value = true
    lastError.value = null
    try {
      const discovery = getItunesDiscovery()
      if (!discovery) throw new Error('iTunes discovery 未注册')
      const show = await discovery.lookupByCollectionId(collectionId, country)
      // 不自动订阅，只返回 show 让 UI 引导用户点订阅
      return show
    }
    catch (e: any) {
      lastError.value = `查询失败：${e?.message || '未知错误'}`
      return null
    }
    finally {
      loading.value = false
    }
  }

  /** LRTS 原站体验入口：首页推荐（轮播 + 推荐书 + 分组）。仅在 lrts adapter 启用时可用。 */
  async function loadHomeFeed() {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getLrtsAdapter()
      if (!adapter) throw new Error('LRTS adapter 未启用（请检查 audioBuiltins 设置）')
      return await adapter.fetchHomeFeed()
    }
    catch (e: any) {
      lastError.value = `加载 LRTS 首页失败：${e?.message || '未知错误'}`
      return null
    }
    finally {
      loading.value = false
    }
  }

  /** LRTS 分类列表。 */
  async function loadCategories() {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getLrtsAdapter()
      if (!adapter) throw new Error('LRTS adapter 未启用')
      return await adapter.fetchCategories()
    }
    catch (e: any) {
      lastError.value = `加载 LRTS 分类失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  /** LRTS 排行榜详情。 */
  async function loadRankList(rankId: number, rangeType?: number) {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getLrtsAdapter()
      if (!adapter) throw new Error('LRTS adapter 未启用')
      return await adapter.fetchRankList(rankId, rangeType)
    }
    catch (e: any) {
      lastError.value = `加载 LRTS 排行榜失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  /**
    LRTS 单集播放 URL（仅 LRTS adapter 可用；其他节目 audioUrl 已经是直链）。
    失败抛错由 UI 决定 toast 内容。**当前抛 `LRTS 播放 URL 调研中`**（见 lrts.ts::fetchPlayUrl）。
  */
  async function loadPlayUrl(episode: AudioEpisode): Promise<string> {
    const adapter = getLrtsAdapter()
    if (!adapter) throw new Error('LRTS adapter 未启用')
    return await adapter.fetchPlayUrl(episode)
  }

  /** 便利函数：UI 输入框接受 raw URL，自动包成 `rss:` id 形式。 */
  function rssId(feedUrl: string): string {
    return makeAudioId('rss', feedUrl)
  }

  /** 便利函数：LRTS bookId → show id。 */
  function lrtsId(bookId: string | number): string {
    return makeAudioId('lrts', bookId)
  }

  function getHistory(showId: string, episodeId: string) {
    return historyStore.get(showId, episodeId)
  }

  function clearError_() {
    clearError()
  }

  return {
    loading,
    lastError,
    clearError: clearError_,
    subscribeShow,
    unsubscribeShow,
    refreshShow,
    loadEpisodes,
    searchPodcasts,
    lookupPodcast,
    loadHomeFeed,
    loadCategories,
    loadRankList,
    loadPlayUrl,
    rssId,
    lrtsId,
    getHistory,
  }
}