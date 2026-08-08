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

  return {
    lastSyncedAt,
    lastSyncedKeys,
    tombstones,
    lastSyncedScalars,
    syncing,
    error,
    startSync,
    finishSync,
    failSync,
  }
}, {
  persist: {
    paths: ['lastSyncedAt', 'lastSyncedKeys', 'tombstones', 'lastSyncedScalars'],
  },
})
