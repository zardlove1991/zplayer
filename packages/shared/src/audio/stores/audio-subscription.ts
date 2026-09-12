/**
 * 音频订阅 store —— 管理用户已订阅的节目列表。
 *
 * 设计：
 * - show 按 id 去重（id = `kind:sourceId`，如 `rss:https://...` / `lrts:73463570`）。
 *   升级迁移：老 `Record<feedUrl, AudioShow>` → 新 `Record<id, AudioShow>`。
 * - lastFetchedAt 由 adapter 写入，refresh 时更新；连续 3 天未刷新在 UI 标 stale（实现交给 UI）。
 * - persist: true，按需白名单 `subscriptions` 字段。
 * - 搜索结果不持久化，只存订阅后的节目。
 */

import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { AudioShow, AudioSubscriptionItem } from '../types'
import { makeAudioId, parseAudioId } from '../types'

export const useAudioSubscriptionStore = defineStore('audio-subscription', () => {
  const subscriptions = ref<Record<string, AudioSubscriptionItem>>({})

  const subscribedShows = computed<AudioSubscriptionItem[]>(() =>
    Object.values(subscriptions.value).filter(s => s.subscribed).sort((a, b) => b.addedAt - a.addedAt),
  )

  const subscribedCount = computed(() => subscribedShows.value.length)

  /**
    升级期迁移（一次性，hydrate 完成后跑）：老 key = feedUrl 改成新 key = id。
    迁移策略：
    - 检测老格式：subscriptions 的 key 是 `https?://` 开头（即 raw URL），且对应的 AudioShow.sourceKind === 'rss'
    - 把 key 改成 `rss:<feedUrl>`，保持 value 内容不变
    - 旧 key（feedUrl）也保留为 alias 指针，三个月后清理（不在本次范围）
    - 迁移失败保留旧数据不破坏
  */
  function migrateStore(): { migrated: number, skipped: number } {
    let migrated = 0
    let skipped = 0
    const oldSubs = subscriptions.value
    const newSubs: Record<string, AudioSubscriptionItem> = {}
    for (const [key, item] of Object.entries(oldSubs)) {
      // 已新格式：跳过
      if (key.includes(':') && (key.startsWith('rss:') || key.startsWith('itunes:') || key.startsWith('lrts:') || key.startsWith('netease:') || key.startsWith('ximalaya:'))) {
        newSubs[key] = item
        continue
      }
      // 老格式：key 是 feedUrl（raw URL）
      try {
        // 老 show.id 通常是 feedUrl（不包含 `:`），所以用 feedUrl 重新构造新 id
        const sourceId = item.feedUrl || item.id || key
        const newId = makeAudioId(item.sourceKind === 'itunes' ? 'itunes' : 'rss', sourceId)
        // 若新 id 已存在（理论上不该），保留 addedAt 更早的
        const existing = newSubs[newId]
        if (existing && existing.addedAt <= item.addedAt) {
          skipped++
          continue
        }
        newSubs[newId] = { ...item, id: newId, feedUrl: item.feedUrl || sourceId }
        migrated++
      }
      catch (e) {
        // 失败保留原 key 不破坏
        newSubs[key] = item
        skipped++
        console.warn('[audio-subscription] migrateStore 单条失败', key, e)
      }
    }
    subscriptions.value = newSubs
    return { migrated, skipped }
  }

  function isSubscribed(id: string): boolean {
    return !!subscriptions.value[id]?.subscribed
  }

  function getShow(id: string): AudioSubscriptionItem | undefined {
    return subscriptions.value[id]
  }

  function upsertShow(show: AudioShow, subscribed: boolean): void {
    const prev = subscriptions.value[show.id]
    subscriptions.value[show.id] = {
      ...show,
      subscribed,
      addedAt: prev?.addedAt ?? Date.now(),
    }
  }

  function subscribe(show: AudioShow): void {
    upsertShow(show, true)
  }

  function unsubscribe(id: string): void {
    const prev = subscriptions.value[id]
    if (!prev) return
    // 取消订阅但保留节目缓存（id + 元数据）方便用户恢复订阅
    subscriptions.value[id] = { ...prev, subscribed: false }
  }

  function removeShow(id: string): void {
    delete subscriptions.value[id]
  }

  function touchLastFetched(id: string): void {
    const prev = subscriptions.value[id]
    if (prev) {
      subscriptions.value[id] = { ...prev, lastFetchedAt: Date.now() }
    }
  }

  /**
    聚合插件音频源注入入口（zplayer-plugin sources.audio）。
    *
    * 接受 legacy 格式（feedUrl）或新格式（id + sourceKind）。优先用 id，没有则按 sourceKind + feedUrl 构造。
    * 按 id upsert；坏条目（缺 feedUrl / id / 缺 title）计入 skipped。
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
    items: Array<{ feedUrl?: string, id?: string, sourceKind?: 'rss' | 'itunes' | 'lrts' | 'netease' | 'ximalaya', title?: string, author?: string, cover?: string }>,
  ): { added: number, updated: number, skipped: number } {
    let added = 0
    let updated = 0
    let skipped = 0
    for (const item of items) {
      if (!item || typeof item.title !== 'string' || !item.title.trim()) {
        skipped++
        continue
      }
      // 解析 id：优先 item.id；否则按 sourceKind + feedUrl 构造（仅 rss/itunes 有 feedUrl 形态；
      // lrts/netease 必须带 `kind:` 前缀 id，缺前缀直接 skipped——避免落库 id 前缀与 sourceKind
      // 不一致的腐坏记录（如 rss:xxx + sourceKind:netease，loadEpisodes 路由必失败））
      let id: string | undefined
      if (item.id && item.id.includes(':')) {
        const parsed = parseAudioId(item.id)
        if (!parsed || (item.sourceKind && parsed.kind !== item.sourceKind)) {
          skipped++
          continue
        }
        id = item.id
      }
      else if (item.feedUrl && item.feedUrl.trim()) {
        const kind = item.sourceKind === 'lrts' || item.sourceKind === 'netease' || item.sourceKind === 'ximalaya'
          ? null
          : item.sourceKind === 'itunes'
            ? 'itunes'
            : 'rss'
        if (!kind) {
          skipped++
          continue
        }
        // LRTS 的 sourceId 来自 bookId 而不是 feedUrl；这里 plugin 应该传 id 字段
        id = makeAudioId(kind, item.feedUrl.trim())
      }
      else {
        skipped++
        continue
      }
      const prev = subscriptions.value[id]
      // 推断 feedUrl：rss 源必须有 feedUrl；lrts / netease / ximalaya 源不需要（走 adapter 内部路由拿单集）
      const feedUrl = item.sourceKind === 'lrts' || item.sourceKind === 'netease' || item.sourceKind === 'ximalaya'
        ? ''
        : (item.feedUrl || (prev?.feedUrl) || '')
      if (!feedUrl && item.sourceKind !== 'lrts' && item.sourceKind !== 'netease' && item.sourceKind !== 'ximalaya') {
        // rss/itunes 源必须有 feedUrl
        skipped++
        continue
      }
      const show: AudioShow = {
        id,
        sourceKind: (item.sourceKind || 'rss') as AudioShow['sourceKind'],
        feedUrl,
        title: item.title,
        author: item.author ?? '',
        cover: item.cover ?? '',
        // prev 存在时保留 prev.lastFetchedAt（用户真实拉取过的时间），不抹成 0；
        // prev 不存在时为 0：plugin 注入的离线元数据，UI 可据此给 stale 提示。
        lastFetchedAt: prev?.lastFetchedAt ?? 0,
      }
      subscriptions.value[id] = {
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
    migrateStore,
  }
}, {
  persist: {
    paths: ['subscriptions'],
  },
})