/**
 * useAudio —— 页面层统一入口。
 *
 * 职责：
 * - subscribeShow(feedUrl) / unsubscribeShow(feedUrl) —— 走 RssAdapter 拉元数据 + 写订阅 store
 * - refreshShow(feedUrl) —— 重新拉 feed，更新 lastFetchedAt；episodes 由调用方缓存
 * - loadEpisodes(feedUrl) —— 拉单集列表（不缓存；调用方按节目页面缓存）
 * - searchPodcasts(keyword) —— Apple Search 发现层（限流由 adapter 内部处理）
 * - lookupPodcast(collectionId) —— 拿到 feedUrl 后一般跟 subscribeShow 串联使用
 *
 * 注意：当前 episodes 不缓存在 store，避免 RSS 多、单集列表大的节目把 store 撑爆；
 *       UI 层用 Map<feedUrl, AudioEpisode[]> 自己做组件级缓存。
 */

import { ref } from 'vue'
import { getAudioAdapter, getItunesDiscovery } from '../adapters/factory'
import { useAudioSubscriptionStore } from '../stores/audio-subscription'
import { useAudioHistoryStore } from '../stores/audio-history'
import type { AudioEpisode, AudioShow } from '../types'

export function useAudio() {
  const subscriptionStore = useAudioSubscriptionStore()
  const historyStore = useAudioHistoryStore()
  const loading = ref(false)
  const lastError = ref<string | null>(null)

  function clearError() {
    lastError.value = null
  }

  async function subscribeShow(feedUrl: string): Promise<AudioShow | null> {
    const trimmed = feedUrl.trim()
    if (!trimmed) {
      lastError.value = '请输入 feedUrl'
      return null
    }
    if (!/^https?:\/\//i.test(trimmed)) {
      lastError.value = 'feedUrl 必须以 http(s) 开头'
      return null
    }
    loading.value = true
    lastError.value = null
    try {
      const adapter = getAudioAdapter('rss')
      if (!adapter) throw new Error('RSS adapter 未注册')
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

  async function unsubscribeShow(feedUrl: string): Promise<void> {
    subscriptionStore.unsubscribe(feedUrl)
  }

  async function refreshShow(feedUrl: string): Promise<AudioShow | null> {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getAudioAdapter('rss')
      if (!adapter) throw new Error('RSS adapter 未注册')
      const show = await adapter.fetchShow(feedUrl)
      // 保留 subscribed 状态：upsertShow 强制覆盖为 true 不对；
      // 沿用 store 里的 subscribed 字段
      const prev = subscriptionStore.getShow(feedUrl)
      subscriptionStore.upsertShow(show, prev?.subscribed ?? false)
      subscriptionStore.touchLastFetched(feedUrl)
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

  async function loadEpisodes(feedUrl: string): Promise<AudioEpisode[]> {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getAudioAdapter('rss')
      if (!adapter) throw new Error('RSS adapter 未注册')
      return await adapter.fetchEpisodes(feedUrl)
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
    getHistory,
  }
}
