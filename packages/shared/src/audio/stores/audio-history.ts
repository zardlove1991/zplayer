/**
 * 音频历史 store —— 记录每集播放进度。
 *
 * 约定：
 * - key = `${showId}::${episodeId}`，跨 show 同 episodeId 不会撞（showId 是 feedUrl）
 * - 上限 MAX_HISTORY=500，FIFO 淘汰最早的（completedAt 存在的不在淘汰队列里，但满了仍会被新条目覆盖）
 * - progress 冗余，0~1
 */

import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { AudioHistoryEntry } from '../types'

const MAX_HISTORY = 500

function makeKey(showId: string, episodeId: string): string {
  return `${showId}::${episodeId}`
}

export const useAudioHistoryStore = defineStore('audio-history', () => {
  const entries = ref<Record<string, AudioHistoryEntry>>({})

  const history = computed<AudioHistoryEntry[]>(() =>
    Object.values(entries.value).sort((a, b) => b.lastPlayedAt - a.lastPlayedAt),
  )

  const count = computed(() => Object.keys(entries.value).length)

  function get(showId: string, episodeId: string): AudioHistoryEntry | undefined {
    return entries.value[makeKey(showId, episodeId)]
  }

  function upsertProgress(showId: string, episodeId: string, position: number, duration: number): void {
    const key = makeKey(showId, episodeId)
    const prev = entries.value[key]
    const safeDur = duration > 0 && Number.isFinite(duration) ? duration : 0
    const progress = safeDur > 0 ? Math.min(1, Math.max(0, position / safeDur)) : 0
    entries.value[key] = {
      showId,
      episodeId,
      position: Math.max(0, Math.floor(position)),
      duration: Math.floor(safeDur),
      lastPlayedAt: Date.now(),
      completedAt: prev?.completedAt,
      progress,
    }
    enforceLimit()
  }

  function markCompleted(showId: string, episodeId: string): void {
    const key = makeKey(showId, episodeId)
    const prev = entries.value[key]
    if (!prev) return
    entries.value[key] = {
      ...prev,
      completedAt: Date.now(),
      progress: 1,
      position: prev.duration,
    }
    enforceLimit()
  }

  function remove(showId: string, episodeId: string): void {
    delete entries.value[makeKey(showId, episodeId)]
  }

  function clear(): void {
    entries.value = {}
  }

  /** FIFO 上限保护：超限时把最旧未完成记录删掉（按 lastPlayedAt 升序）。 */
  function enforceLimit(): void {
    const keys = Object.keys(entries.value)
    if (keys.length <= MAX_HISTORY) return
    const sorted = keys
      .map(k => ({ k, ts: entries.value[k].lastPlayedAt, done: !!entries.value[k].completedAt }))
      .sort((a, b) => Number(a.done) - Number(b.done) || a.ts - b.ts)
    const overflow = sorted.length - MAX_HISTORY
    for (let i = 0; i < overflow; i++) {
      delete entries.value[sorted[i].k]
    }
  }

  // upsertProgress / markCompleted 之后调用 enforceLimit
  function add(entry: AudioHistoryEntry): void {
    entries.value[makeKey(entry.showId, entry.episodeId)] = entry
    enforceLimit()
  }

  return {
    entries,
    history,
    count,
    get,
    upsertProgress,
    markCompleted,
    remove,
    clear,
    add,
    enforceLimit,
  }
}, {
  persist: {
    paths: ['entries'],
  },
})
