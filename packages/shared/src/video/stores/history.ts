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

/** 「已看」判定：进度 ≥30s，或时长已知时完成度 ≥80%。误点几秒的集不算看过（无手动清除入口，宁缺勿滥） */
const WATCHED_MIN_SECONDS = 30
const WATCHED_MIN_RATIO = 0.8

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

  /** 某片某线路下「已看过」的集号集合（选集列表角标用），阈值见 WATCHED_MIN_* 常量 */
  function watchedEpisodeIndexes(id: string, siteId: string, playFlag: string): Set<number> {
    const item = history.value.find(
      h => h.id === id && h.siteId === siteId && h.playFlag === playFlag,
    )
    if (!item?.episodeProgressMap) return new Set()
    const watched = new Set<number>()
    for (const [idx, ep] of Object.entries(item.episodeProgressMap)) {
      const done = ep.progress >= WATCHED_MIN_SECONDS
        || (ep.duration > 0 && ep.progress / ep.duration >= WATCHED_MIN_RATIO)
      if (done) watched.add(Number(idx))
    }
    return watched
  }

  function removeHistory(id: string, siteId: string) {
    history.value = history.value.filter(h => !(h.id === id && h.siteId === siteId))
  }

  /** 海报自愈链回写：patch 该 (id, siteId) 全部 playFlag 行的 pic（同片多线路行共享一张海报）。
   *  仅在 pic 变化时写，播放时 upsert 整条替换仍会带最新 pic（双保险）。 */
  function updateHistoryPic(id: string, siteId: string, pic: string) {
    if (!pic) return
    for (const item of history.value) {
      if (item.id === id && item.siteId === siteId && item.pic !== pic) {
        item.pic = pic
      }
    }
  }

  function clearHistory() {
    history.value = []
  }

  return {
    history,
    upsert,
    getProgress,
    watchedEpisodeIndexes,
    removeHistory,
    updateHistoryPic,
    clearHistory,
  }
}, {
  persist: true,
})
