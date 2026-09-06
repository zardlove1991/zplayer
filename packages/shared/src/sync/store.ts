// SyncStore —— 跟踪同步状态（上次同步时间、是否正在同步、错误信息）。
// persist: true 让 lastSyncedAt 跨会话保留，但 error/syncing 不持久化（瞬态）。
import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useSyncStore = defineStore('zplayer-sync', () => {
  /** 上次成功同步的时间戳（ms）。0 = 从未同步。 */
  const lastSyncedAt = ref(0)
  /** 上次成功同步时各集合的 key → 时间戳，用于推导新删除的墓碑。 */
  const lastSyncedKeys = ref<Record<string, Record<string, number>>>({})
  /** 删除墓碑：storeKey → itemKey → deletedAt。跨会话保留直到远程拉取。 */
  const tombstones = ref<Record<string, Record<string, number>>>({})
  /** 标量字段最后同步值 + 更新时间，用于字段级 LWW。 */
  const lastSyncedScalars = ref<Record<string, Record<string, { value: any; ts: number }>>>({})
  /** 当前正在同步（瞬态，不持久化）。 */
  const syncing = ref(false)
  /** 最近一次错误信息（瞬态）。null = 无错误。 */
  const error = ref<string | null>(null)
  /**
   * 远端 WebDAV 配额已满（坚果云 403 + quota/space body 等）。
   * 持久化：避免每次启动都被 403 顶回来，UI 一直显示警告。
   * 自动同步（autoSyncOnLaunch / scheduleSync）看到此标志会静默跳过；
   * 用户手动同步成功后会清除（clearQuotaExceeded）。
   */
  const quotaExceeded = ref(false)
  /** quotaExceeded 触发的 ms 时间戳。0 = 从未触发。 */
  const quotaExceededAt = ref(0)
  /**
   * GitHub API 限流（认证 REST 5000 请求/小时）。持久化语义与 quotaExceeded 相同：
   * 自动同步静默跳过，手动同步成功后清除。避免限流期间每次防抖同步白打注定 403 的请求。
   */
  const rateLimited = ref(false)
  /** rateLimited 触发的 ms 时间戳。0 = 从未触发。 */
  const rateLimitedAt = ref(0)

  function startSync() {
    syncing.value = true
    error.value = null
  }

  function finishSync() {
    lastSyncedAt.value = Date.now()
    syncing.value = false
  }

  function failSync(msg: string) {
    syncing.value = false
    error.value = msg
  }

  function markQuotaExceeded() {
    quotaExceeded.value = true
    quotaExceededAt.value = Date.now()
  }

  function clearQuotaExceeded() {
    quotaExceeded.value = false
    quotaExceededAt.value = 0
  }

  function markRateLimited() {
    rateLimited.value = true
    rateLimitedAt.value = Date.now()
  }

  function clearRateLimited() {
    rateLimited.value = false
    rateLimitedAt.value = 0
  }

  /**
   * 本月 zplayer 自身产生的同步流量（字节，估算）。
   * 坚果云免费版限每月上传 1GB / 下载 3GB，账号级总用量只能在官网看；
   * 这里只统计 zplayer 的 PUT/GET，用来回答"同步本身吃了多少流量"。
   * 按月自动清零（trafficMonth 不等于当前月时重置）。
   */
  const trafficMonth = ref('')
  const trafficUploadedBytes = ref(0)
  const trafficDownloadedBytes = ref(0)

  /**
   * 上次成功 push 的快照内容哈希（明文 payload，不含 exportedAt/deviceId）+ 目标配置指纹。
   * 内容没变时跳过上传，省掉每次切回窗口/启动的无差别全量 PUT（坚果云免费版每月上传仅 1GB）。
   * lastPushedTarget 是 url|username|remotePath 指纹：换账号/换目录后哈希自动失效，避免"新服务器被旧哈希跳过"。
   */
  const lastPushedHash = ref('')
  const lastPushedTarget = ref('')

  function recordTraffic(uploaded: number, downloaded: number): void {
    const d = new Date()
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    if (trafficMonth.value !== key) {
      trafficMonth.value = key
      trafficUploadedBytes.value = 0
      trafficDownloadedBytes.value = 0
    }
    trafficUploadedBytes.value += uploaded
    trafficDownloadedBytes.value += downloaded
  }

  return {
    lastSyncedAt,
    lastSyncedKeys,
    tombstones,
    lastSyncedScalars,
    syncing,
    error,
    quotaExceeded,
    quotaExceededAt,
    rateLimited,
    rateLimitedAt,
    trafficMonth,
    trafficUploadedBytes,
    trafficDownloadedBytes,
    lastPushedHash,
    lastPushedTarget,
    startSync,
    finishSync,
    failSync,
    markQuotaExceeded,
    clearQuotaExceeded,
    markRateLimited,
    clearRateLimited,
    recordTraffic,
  }
}, {
  persist: {
    paths: [
      'lastSyncedAt', 'lastSyncedKeys', 'tombstones', 'lastSyncedScalars',
      'quotaExceeded', 'quotaExceededAt',
      'rateLimited', 'rateLimitedAt',
      'trafficMonth', 'trafficUploadedBytes', 'trafficDownloadedBytes',
      'lastPushedHash', 'lastPushedTarget',
    ],
  },
})
