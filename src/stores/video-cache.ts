import { defineStore } from 'pinia'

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
  softLimitBytes: number
  showLimitWarning: boolean
  /** 磁盘剩余字节（_doc 所在卷）。APP 启动后由 getDiskFree() 填充，H5 永为 0。 */
  diskFreeBytes: number
  /** 磁盘总容量。 */
  diskTotalBytes: number
  /** 上次磁盘检查时间戳。5 分钟内复用，避免频繁 IO。 */
  lastDiskCheckAt: number
  /** 磁盘严重不足阈值（剩余 < 该值禁止下载）。 */
  diskCriticalBytes: number
  removedKeys: Array<{ key: string; removedAt: number }>
}

const DEFAULT_SOFT_LIMIT = 1024 * 1024 * 1024 // 1 GiB
const REMOVED_KEY_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
/** 磁盘检查最小间隔：5 分钟内复用上次结果。 */
const DISK_CHECK_INTERVAL_MS = 5 * 60 * 1000
/** 自适应软上限：下限 500MB，上限 5GB，按磁盘剩余 20% 取中间值。 */
const AUTO_LIMIT_MIN = 500 * 1024 * 1024
const AUTO_LIMIT_MAX = 5 * 1024 * 1024 * 1024
/** 磁盘严重不足：剩余 < 200MB 时拒绝下载。 */
const DISK_CRITICAL = 200 * 1024 * 1024

function makeKey(siteId: string, videoId: string, epKey: string): string {
  return `${siteId}::${videoId}::${epKey}`
}

export const useVideoCacheStore = defineStore('video-cache', () => {
  const entries = ref<Record<string, CachedEpisode>>({})
  const softLimitBytes = ref(DEFAULT_SOFT_LIMIT)
  const showLimitWarning = ref(false)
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

  function setSoftLimit(bytes: number): void {
    softLimitBytes.value = bytes
  }

  /**
   * 自适应软上限：磁盘剩余的 20%，夹在 [500MB, 5GB] 之间。
   * 拿不到磁盘信息时退回 DEFAULT_SOFT_LIMIT (1 GiB)。
   */
  const autoSoftLimit = computed(() => {
    if (!diskFreeBytes.value) return DEFAULT_SOFT_LIMIT
    const target = Math.floor(diskFreeBytes.value * 0.2)
    return Math.max(AUTO_LIMIT_MIN, Math.min(AUTO_LIMIT_MAX, target))
  })

  /** 实际生效的软上限：用户手动设值优先；磁盘不足时按上限收紧。 */
  const effectiveSoftLimit = computed(() => {
    if (softLimitBytes.value !== DEFAULT_SOFT_LIMIT) return softLimitBytes.value
    return autoSoftLimit.value
  })

  /** 磁盘严重不足 → true 时禁止新下载。 */
  const diskLowWarning = computed(() =>
    diskFreeBytes.value > 0 && diskFreeBytes.value < diskCriticalBytes.value,
  )

  function updateQuotaWarning(): void {
    const total = Object.values(entries.value).reduce((s, e) => s + e.cachedBytes, 0)
    showLimitWarning.value = total > effectiveSoftLimit.value
    // 顺手触发磁盘刷新（5 分钟内不重复 IO）
    if (Date.now() - lastDiskCheckAt.value > DISK_CHECK_INTERVAL_MS) {
      void refreshDiskInfo()
    }
  }

  /**
   * 异步查 _doc 所在卷的 free / total bytes。
   * Android WebView File API 的 getMetadata().free 不可靠（多数返回 0），
   * 所以拿不到时**保持旧值不写 0**，UI 显示"-- / --"代替。
   */
  async function refreshDiskInfo(): Promise<void> {
    // #ifdef APP-PLUS
    if (typeof plus === 'undefined' || !plus.io) return
    return new Promise<void>((resolve) => {
      plus.io.resolveLocalFileSystemURL(
        '_doc/',
        (entry: any) => {
          entry.getMetadata(
            (meta: any) => {
              if (typeof meta?.free === 'number' && meta.free > 0) {
                diskFreeBytes.value = meta.free
              }
              if (typeof meta?.size === 'number' && meta.size > 0) {
                diskTotalBytes.value = meta.size
              }
              lastDiskCheckAt.value = Date.now()
              resolve()
            },
            () => {
              lastDiskCheckAt.value = Date.now()
              resolve()
            },
          )
        },
        () => {
          lastDiskCheckAt.value = Date.now()
          resolve()
        },
      )
    })
    // #endif
    // #ifndef APP-PLUS
    lastDiskCheckAt.value = Date.now()
    return Promise.resolve()
    // #endif
  }

  /**
   * 磁盘严重不足时拒绝下载的预检查。返回 null 表示通过，返回字符串说明拒绝原因。
   * 调用方在 download() 顶部 await。
   */
  async function checkDiskBeforeDownload(): Promise<string | null> {
    await refreshDiskInfo()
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
    softLimitBytes,
    showLimitWarning,
    diskFreeBytes,
    diskTotalBytes,
    lastDiskCheckAt,
    diskCriticalBytes,
    removedKeys,
    totalBytes,
    autoSoftLimit,
    effectiveSoftLimit,
    diskLowWarning,
    lookup,
    upsert,
    remove,
    clearAll,
    setSoftLimit,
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