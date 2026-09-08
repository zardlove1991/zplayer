import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface EpisodeProgress {
  progress: number
  duration: number
}

export interface HistoryItem {
  id: string
  name: string
  pic?: string
  siteId: string
  playFlag: string
  episodeIndex: number
  episodeName: string
  playUrls: string[]
  progress: number
  duration: number
  updatedAt: number
  /** Per-episode progress map: episodeIndex → { progress, duration } */
  episodeProgressMap?: Record<number, EpisodeProgress>
}

// 导出供 sync 合并后统一截断用(单端 add() 只管本端上限,多端并集会超)
export const MAX_HISTORY = 500

export const useHistoryStore = defineStore('history', () => {
  const history = ref<HistoryItem[]>([])

  function upsert(item: HistoryItem) {
    const idx = history.value.findIndex(
      h => h.id === item.id && h.siteId === item.siteId && h.playFlag === item.playFlag,
    )
    if (idx !== -1) {
      // Preserve episode progress from existing record
      const existing = history.value[idx]
      const mergedMap = { ...existing.episodeProgressMap, ...item.episodeProgressMap }
      history.value.splice(idx, 1)
      item.episodeProgressMap = mergedMap
    } else if (!item.episodeProgressMap) {
      item.episodeProgressMap = {}
    }
    // Ensure current episode is in the map
    item.episodeProgressMap[item.episodeIndex] = {
      progress: item.progress,
      duration: item.duration,
    }
    history.value.unshift(item)
    if (history.value.length > MAX_HISTORY) {
      history.value.splice(MAX_HISTORY)
    }
  }

  function getProgress(id: string, siteId: string, playFlag: string, episodeIndex: number): number {
    const item = history.value.find(
      h => h.id === id && h.siteId === siteId && h.playFlag === playFlag,
    )
    if (!item) return 0
    const ep = item.episodeProgressMap?.[episodeIndex]
    return ep?.progress ?? 0
  }

  function removeHistory(id: string, siteId: string) {
    history.value = history.value.filter(h => !(h.id === id && h.siteId === siteId))
  }

  function clearHistory() {
    history.value = []
  }

  return {
    history,
    upsert,
    getProgress,
    removeHistory,
    clearHistory,
  }
}, {
  persist: true,
})
