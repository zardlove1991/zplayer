// packages/shared/src/tvbox/stores/tvbox.ts
// TVBox 配置订阅 store。订阅列表（URL/开关/上次同步结果）只存本机 persist，
// 不注册进 useSync（同 torrent-search 隐私先例，__tests__ 有防回归断言）。
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { TvboxSubscription, TvboxSyncResult } from '../types'

export function generateTvboxId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `tvbox_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

function deriveNameFromUrl(url: string): string {
  try {
    return new URL(url).hostname || 'TVBox 订阅'
  } catch {
    return 'TVBox 订阅'
  }
}

export const useTvboxStore = defineStore('tvbox', () => {
  const subscriptions = ref<TvboxSubscription[]>([])

  function addSubscription(
    input: Pick<TvboxSubscription, 'name' | 'url'> & Partial<Pick<TvboxSubscription, 'importSites' | 'importLives'>>,
  ): TvboxSubscription {
    const sub: TvboxSubscription = {
      id: generateTvboxId(),
      name: input.name.trim() || deriveNameFromUrl(input.url),
      url: input.url.trim(),
      enabled: true,
      importSites: input.importSites ?? true,
      importLives: input.importLives ?? true,
    }
    subscriptions.value.push(sub)
    return sub
  }

  function removeSubscription(id: string) {
    const idx = subscriptions.value.findIndex(s => s.id === id)
    if (idx !== -1) subscriptions.value.splice(idx, 1)
  }

  function updateSubscription(id: string, data: Partial<Omit<TvboxSubscription, 'id' | 'lastResult' | 'lastSyncAt'>>) {
    const sub = subscriptions.value.find(s => s.id === id)
    if (sub) Object.assign(sub, data)
  }

  /** 同步成功后回写结果（失败不落 lastResult，保留上次成功记录便于排查） */
  function markSynced(id: string, result: TvboxSyncResult) {
    const sub = subscriptions.value.find(s => s.id === id)
    if (sub) {
      sub.lastSyncAt = result.syncedAt
      sub.lastResult = result
    }
  }

  return { subscriptions, addSubscription, removeSubscription, updateSubscription, markSynced }
}, {
  persist: true,
})
