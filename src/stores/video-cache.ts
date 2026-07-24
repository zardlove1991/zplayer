import { defineStore } from 'pinia'
import { readDiskInfo } from '@/utils/cache-video'

// #ifdef APP-PLUS
declare const plus: any
// #endif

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
  /** 磁盘剩余字节（_doc 所在卷）。APP 启动后由 readDiskInfo() 填充，H5 永为 0。 */
  diskFreeBytes: number
  /** 磁盘总容量。 */
  diskTotalBytes: number
  /** 上次磁盘检查时间戳。5 分钟内复用，避免频繁 IO。 */
  lastDiskCheckAt: number
  /** 磁盘严重不足阈值（剩余 < 该值禁止下载）。 */
  diskCriticalBytes: number
  removedKeys: Array<{ key: string; removedAt: number }>
}

const REMOVED_KEY_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
/** 磁盘检查最小间隔：5 分钟内复用上次结果。 */
const DISK_CHECK_INTERVAL_MS = 5 * 60 * 1000
/** 磁盘严重不足：剩余 < 200MB 时拒绝下载。 */
const DISK_CRITICAL = 200 * 1024 * 1024

function makeKey(siteId: string, videoId: string, epKey: string): string {
  return `${siteId}::${videoId}::${epKey}`
}

export const useVideoCacheStore = defineStore('video-cache', () => {
  const entries = ref<Record<string, CachedEpisode>>({})
  const diskFreeBytes = ref(0)
  const diskTotalBytes = ref(0)
  const lastDiskCheckAt = ref(0)
  const diskCriticalBytes = ref(DISK_CRITICAL)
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

  /** 磁盘严重不足 → true 时禁止新下载。 */
  const diskLowWarning = computed(() =>
    diskFreeBytes.value > 0 && diskFreeBytes.value < diskCriticalBytes.value,
  )

  /**
   * 刷新磁盘容量 —— IO 委托 utils.readDiskInfo（平台差异集中在此），
   * store 只回填状态。force=true 跳过 5 分钟去重（下载前强制刷新用）。
   */
  async function refreshDiskInfo(force = false): Promise<void> {
    if (!force && Date.now() - lastDiskCheckAt.value < DISK_CHECK_INTERVAL_MS) return
    const { total, free } = await readDiskInfo()
    if (total > 0) diskTotalBytes.value = total
    if (free > 0) diskFreeBytes.value = free
    lastDiskCheckAt.value = Date.now()
  }

  /**
   * 触发磁盘刷新（配额/警告都依赖磁盘值）。
   * 历史里还负责「算 showLimitWarning」，softLimit 概念移除后只剩刷新职责，保留方法名避免调用方改动。
   */
  function updateQuotaWarning(): void {
    void refreshDiskInfo()
  }

  /**
   * 磁盘严重不足时拒绝下载的预检查。返回 null 表示通过，返回字符串说明拒绝原因。
   * 调用方在 download() 顶部 await。
   */
  async function checkDiskBeforeDownload(): Promise<string | null> {
    await refreshDiskInfo(true)
    if (diskFreeBytes.value > 0 && diskFreeBytes.value < diskCriticalBytes.value) {
      return `磁盘剩余不足 ${Math.round(diskFreeBytes.value / 1024 / 1024)} MB，低于 ${Math.round(diskCriticalBytes.value / 1024 / 1024)} MB 安全阈值，请先清理`
    }
    return null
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
    diskFreeBytes,
    diskTotalBytes,
    lastDiskCheckAt,
    diskCriticalBytes,
    removedKeys,
    totalBytes,
    diskLowWarning,
    lookup,
    upsert,
    remove,
    clearAll,
    updateQuotaWarning,
    refreshDiskInfo,
    checkDiskBeforeDownload,
    touchAccess,
    pruneRemovedKeys,
    isRemoved,
  }
}, {
  persist: true,
})
