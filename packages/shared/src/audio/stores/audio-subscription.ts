/**
 * 音频订阅 store —— 管理用户已订阅的节目列表。
 *
 * 设计：
 * - show 按 feedUrl 去重（id = feedUrl）；itunes 搜索结果点击「订阅」时也会存 feedUrl。
 * - lastFetchedAt 由 adapter 写入，refresh 时更新；连续 3 天未刷新在 UI 标 stale（实现交给 UI）。
 * - persist: true，按需白名单 `subscriptions` 字段。
 * - 搜索结果不持久化，只存订阅后的节目。
 */

import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { AudioShow, AudioSubscriptionItem } from '../types'

export const useAudioSubscriptionStore = defineStore('audio-subscription', () => {
  const subscriptions = ref<Record<string, AudioSubscriptionItem>>({})

  const subscribedShows = computed<AudioSubscriptionItem[]>(() =>
    Object.values(subscriptions.value).filter(s => s.subscribed).sort((a, b) => b.addedAt - a.addedAt),
  )

  const subscribedCount = computed(() => subscribedShows.value.length)

  function isSubscribed(feedUrl: string): boolean {
    return !!subscriptions.value[feedUrl]?.subscribed
  }

  function getShow(feedUrl: string): AudioSubscriptionItem | undefined {
    return subscriptions.value[feedUrl]
  }

  function upsertShow(show: AudioShow, subscribed: boolean): void {
    const prev = subscriptions.value[show.feedUrl]
    subscriptions.value[show.feedUrl] = {
      ...show,
      subscribed,
      addedAt: prev?.addedAt ?? Date.now(),
    }
  }

  function subscribe(show: AudioShow): void {
    upsertShow(show, true)
  }

  function unsubscribe(feedUrl: string): void {
    const prev = subscriptions.value[feedUrl]
    if (!prev) return
    // 取消订阅但保留节目缓存（feedUrl + 元数据）方便用户恢复订阅
    subscriptions.value[feedUrl] = { ...prev, subscribed: false }
  }

  function removeShow(feedUrl: string): void {
    delete subscriptions.value[feedUrl]
  }

  function touchLastFetched(feedUrl: string): void {
    const prev = subscriptions.value[feedUrl]
    if (prev) {
      subscriptions.value[feedUrl] = { ...prev, lastFetchedAt: Date.now() }
    }
  }

  /**
   * 聚合插件音频源注入入口（zplayer-plugin sources.audio）。
   *
   * 策略：
   * - 按 feedUrl upsert；坏条目（缺 feedUrl / 缺 title）计入 skipped
   * - prev 不存在 → 新增，subscribed=true（plugin 注入默认启用，用户在 UI 取消）
   * - prev 存在 → **保留 prev.subscribed**（不打扰用户的订阅决策），只更新 title/author/cover
   *
   * lastFetchedAt 固定为 0：plugin 注入是离线元数据，未拉过 feed；
   * 用户进节目页时会走 adapter.fetchEpisodes，UI 可据此给 stale 提示。
   *
   * 不调 HTTP 拉 episodes：plugin 不持有真实 feedUrl 的 RSS 内容，强制拉取会全 404；
   * 单集拉取交由 user 在节目页主动触发（保持 P0 边界）。
   */
  function applyPluginImports(
    items: Array<{ feedUrl?: string, title?: string, author?: string, cover?: string }>,
  ): { added: number, updated: number, skipped: number } {
    let added = 0
    let updated = 0
    let skipped = 0
    for (const item of items) {
      if (!item || typeof item.feedUrl !== 'string' || !item.feedUrl.trim()
        || typeof item.title !== 'string' || !item.title.trim()) {
        skipped++
        continue
      }
      const prev = subscriptions.value[item.feedUrl]
      const show: AudioShow = {
        id: item.feedUrl,
        sourceKind: 'rss',
        feedUrl: item.feedUrl,
        title: item.title,
        author: item.author ?? '',
        cover: item.cover ?? '',
        // prev 存在时保留 prev.lastFetchedAt（用户真实拉取过的时间），不抹成 0；
        // prev 不存在时为 0：plugin 注入的离线元数据，UI 可据此给 stale 提示，
        // 待 user 进节目页走 adapter.fetchEpisodes 后 touchLastFetched 翻新。
        lastFetchedAt: prev?.lastFetchedAt ?? 0,
      }
      subscriptions.value[item.feedUrl] = {
        ...show,
        // 保留用户已有的订阅决策；plugin 不擅自把用户取消的节目激活回来
        subscribed: prev?.subscribed ?? true,
        addedAt: prev?.addedAt ?? Date.now(),
      }
      if (prev) updated++
      else added++
    }
    return { added, updated, skipped }
  }

  return {
    subscriptions,
    subscribedShows,
    subscribedCount,
    isSubscribed,
    getShow,
    upsertShow,
    subscribe,
    unsubscribe,
    removeShow,
    touchLastFetched,
    applyPluginImports,
  }
}, {
  persist: {
    paths: ['subscriptions'],
  },
})
