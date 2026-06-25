/**
 * Content history store — tracks per-resource reading progress for comic / picture / article.
 *
 * Keyed by (kind, sourceId, resourceId) — one entry per resource regardless of chapter.
 * Mirrors stores/history.ts (capped at MAX = 500, latest-first via unshift).
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { ContentHistoryItem } from '@/content/types'

const MAX = 500

export const useContentHistoryStore = defineStore('content-history', () => {
  const history = ref<ContentHistoryItem[]>([])

  function keyOf(it: Pick<ContentHistoryItem, 'kind' | 'sourceId' | 'resourceId'>) {
    return `${it.kind}::${it.sourceId}::${it.resourceId}`
  }

  function upsert(item: ContentHistoryItem) {
    const k = keyOf(item)
    const idx = history.value.findIndex(h => keyOf(h) === k)
    if (idx >= 0) {
      history.value[idx] = item
    } else {
      history.value.unshift(item)
      if (history.value.length > MAX) history.value.length = MAX
    }
  }

  function find(kind: string, sourceId: string, resourceId: string) {
    return history.value.find(h => keyOf(h) === `${kind}::${sourceId}::${resourceId}`)
  }

  function remove(kind: string, sourceId: string, resourceId: string) {
    const k = `${kind}::${sourceId}::${resourceId}`
    const idx = history.value.findIndex(h => keyOf(h) === k)
    if (idx >= 0) history.value.splice(idx, 1)
  }

  return { history, upsert, find, remove }
}, {
  persist: true,
})