import { defineStore } from 'pinia'

export type CacheStatus =
  | 'downloading'
  | 'completed'
  | 'partial'
  | 'corrupted'
  | 'failed'

export interface CachedEpisode {
  key: string
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  /** playFlag 值,用于列表页直接跳播放页时 derive adjacent epKey */
  playFlag: string
  /** 该集真实播放 URL,列表页 tap 直跳播放页兜底用 */
  playUrl: string
  type: 'm3u8' | 'html'
  status: CacheStatus
  totalBytes: number
  cachedBytes: number
  segmentCount?: number
  downloadedSegments?: number
  startedAt: number
  updatedAt: number
  lastAccessedAt: number
  error?: string
}

export interface VideoCacheState {
  entries: Record<string, CachedEpisode>
  softLimitBytes: number
  showLimitWarning: boolean
  removedKeys: Array<{ key: string; removedAt: number }>
}

const DEFAULT_SOFT_LIMIT = 1024 * 1024 * 1024 // 1 GiB
const REMOVED_KEY_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days

function makeKey(siteId: string, videoId: string, epKey: string): string {
  return `${siteId}::${videoId}::${epKey}`
}

export const useVideoCacheStore = defineStore('video-cache', () => {
  const entries = ref<Record<string, CachedEpisode>>({})
  const softLimitBytes = ref(DEFAULT_SOFT_LIMIT)
  const showLimitWarning = ref(false)
  const removedKeys = ref<Array<{ key: string; removedAt: number }>>([])

  function lookup(siteId: string, videoId: string, epKey: string): CachedEpisode | undefined {
    return entries.value[makeKey(siteId, videoId, epKey)]
  }

  function upsert(entry: CachedEpisode): void {
    const k = makeKey(entry.siteId, entry.videoId, entry.key)
    entry.updatedAt = Date.now()
    entries.value[k] = entry
  }

  function remove(siteId: string, videoId: string, epKey: string): void {
    const k = makeKey(siteId, videoId, epKey)
    delete entries.value[k]
    removedKeys.value.push({ key: k, removedAt: Date.now() })
  }

  function clearAll(): void {
    entries.value = {}
    removedKeys.value = []
  }

  function setSoftLimit(bytes: number): void {
    softLimitBytes.value = bytes
  }

  function updateQuotaWarning(): void {
    const total = Object.values(entries.value).reduce((s, e) => s + e.cachedBytes, 0)
    showLimitWarning.value = total > softLimitBytes.value
  }

  function touchAccess(siteId: string, videoId: string, epKey: string): void {
    const e = lookup(siteId, videoId, epKey)
    if (e) e.lastAccessedAt = Date.now()
  }

  function pruneRemovedKeys(): void {
    const now = Date.now()
    removedKeys.value = removedKeys.value.filter(r => now - r.removedAt < REMOVED_KEY_TTL_MS)
  }

  function isRemoved(k: string): boolean {
    return removedKeys.value.some(r => r.key === k)
  }

  const totalBytes = computed(() =>
    Object.values(entries.value).reduce((s, e) => s + e.cachedBytes, 0),
  )

  return {
    entries,
    softLimitBytes,
    showLimitWarning,
    removedKeys,
    totalBytes,
    lookup,
    upsert,
    remove,
    clearAll,
    setSoftLimit,
    updateQuotaWarning,
    touchAccess,
    pruneRemovedKeys,
    isRemoved,
  }
}, {
  persist: true,
})