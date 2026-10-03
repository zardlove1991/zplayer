// video-cache store —— C11 收编：取 mobile 版基座（desktop 225 / mobile 228 行仅 7 行差），
// 去掉死代码 declare plus（store 体从未用 plus），readDiskInfo 改走平台注入。
// persist: true 两端原状（entries + removedKeys 跨会话保留，启动 reconcile 用磁盘校准）。
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getVideoCachePlatform } from '../platform'
import type { CacheStatus, CachedEpisode } from '../types'

export type { CacheStatus, CachedEpisode } from '../types'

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
  const schemaVersion = ref(0)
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

  /** 删整剧所有 entries(按 siteId + videoId 匹配,跨所有 playFlag / 集数)。
   *  返回被删的 entry 列表,调用方据此删磁盘目录。 */
  function removeShow(siteId: string, videoId: string): CachedEpisode[] {
    const removed: CachedEpisode[] = []
    const now = Date.now()
    for (const [k, e] of Object.entries(entries.value)) {
      if (e.siteId === siteId && e.videoId === videoId) {
        removed.push(e)
        delete entries.value[k]
        removedKeys.value.push({ key: k, removedAt: now })
      }
    }
    return removed
  }

  /** 查整剧所有 entries(按 siteId + videoId 匹配)。供二级页 / 聚合展示用。 */
  function lookupShow(siteId: string, videoId: string): CachedEpisode[] {
    return Object.values(entries.value).filter(
      e => e.siteId === siteId && e.videoId === videoId,
    )
  }

  /**
   * 查所有缓存 entries(供启动 reconcile / scope B pauseAllForWifi / 缓存列表页消费)。
   *
   * 必须在 store 内部用 `entries.value` 拿 record(闭包直接 ref),不要在外部用
   * `Object.values(store.entries)` 或 `store.entries.value` —— Pinia 2.3.1 +
   * persistedstate 3.2.1 组合下,外部访问 store.entries 的 ref/unwrapped 行为微妙,
   * `.value` 在某些上下文会拿到 undefined(2026-07-28 用户报"Cannot convert
   * undefined or null to object"真因之一)。把这个集中到 store 函数里就绕开了。
   */
  function lookupAll(): CachedEpisode[] {
    const v = entries.value
    if (!v || typeof v !== 'object') return []
    return Object.values(v)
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
   * 刷新磁盘容量 —— IO 走平台注入 fsIo.readDiskInfo（平台差异集中在 adapter），
   * store 只回填状态。force=true 跳过 5 分钟去重（下载前强制刷新用）。
   */
  async function refreshDiskInfo(force = false): Promise<void> {
    if (!force && Date.now() - lastDiskCheckAt.value < DISK_CHECK_INTERVAL_MS) return
    const { total, free } = await getVideoCachePlatform().fsIo.readDiskInfo()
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
    schemaVersion,
    removedKeys,
    totalBytes,
    diskLowWarning,
    lookup,
    lookupShow,
    lookupAll,
    upsert,
    remove,
    removeShow,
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
