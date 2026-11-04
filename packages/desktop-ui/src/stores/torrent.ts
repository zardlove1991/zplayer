// apps/desktop/src/stores/torrent.ts
// 磁力/种子任务与偏好（渲染层）。持久化任务元数据（infoHash/name/magnetURI/时间戳），
// 不持久化瞬时速度。**隐私红线：本 store 不注册进 useSync**（WebDAV/Gist 同步白名单只收
// site/favorite/history），种子历史永不出本机——sync 隔离有 guard test 锁死。

import { computed, ref } from 'vue'
import { defineStore } from 'pinia'

export interface TorrentTaskMeta {
  infoHash: string
  name: string
  /** 续传依据：magnet 或 .torrent 生成的 magnetURI，删除后不可续传 */
  magnetURI: string
  addedAt: number
  lastAccessedAt: number
  totalBytes: number
  isVideoCount: number
}

export const useTorrentStore = defineStore('torrent', () => {
  /** 活跃任务快照（来自 IPC list/事件，不持久化瞬时字段） */
  const tasks = ref<TorrentTaskMeta[]>([])
  const dht = ref(true)
  /** 磁盘上限（字节），默认 10GB */
  const diskCapBytes = ref(10 * 1024 ** 3)
  /** 剪贴板监听（迅雷式：复制 magnet 链接自动弹出添加弹窗）。默认开，可关 */
  const clipboardWatch = ref(true)

  const newTotal = computed(() => 0) // torrent 无「未读」语义，占位对齐其他 store 形状

  function upsertFromSnapshot(snap: {
    infoHash: string
    name: string
    magnetURI?: string
    addedAt?: number
    lastAccessedAt?: number
    totalBytes?: number
    files?: Array<{ isVideo: boolean }>
  }): void {
    if (!snap.infoHash) return
    const existing = tasks.value.find(t => t.infoHash === snap.infoHash)
    const videoCount = snap.files
      ? snap.files.filter(f => f.isVideo).length
      : (existing?.isVideoCount ?? 0)
    const meta: TorrentTaskMeta = {
      infoHash: snap.infoHash,
      name: snap.name || existing?.name || snap.infoHash,
      magnetURI: snap.magnetURI || existing?.magnetURI || '',
      addedAt: snap.addedAt ?? existing?.addedAt ?? Date.now(),
      lastAccessedAt: snap.lastAccessedAt ?? existing?.lastAccessedAt ?? Date.now(),
      totalBytes: snap.totalBytes ?? existing?.totalBytes ?? 0,
      isVideoCount: videoCount,
    }
    if (existing) {
      Object.assign(existing, meta)
    } else {
      tasks.value.unshift(meta)
    }
  }

  function removeMeta(infoHash: string): void {
    tasks.value = tasks.value.filter(t => t.infoHash !== infoHash)
  }

  return {
    tasks,
    dht,
    diskCapBytes,
    clipboardWatch,
    newTotal,
    upsertFromSnapshot,
    removeMeta,
  }
}, {
  persist: true,
})
