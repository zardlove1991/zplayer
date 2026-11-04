// apps/desktop/src/composables/useTorrentPlayer.ts
// 播放页 torrent 分支：attach(infoHash, filePath) → 流 URL → initPlayer；
// 事件订阅（zplayer:torrent:event）供 TorrentAddModal 的状态机使用。
// detach 只回写 LRU 访问时间，不暂停下载（任务在主进程继续；要停/删去设置的磁力下载区）。

import { onUnmounted } from 'vue'
import { getDesktopPlatform } from '@/platform/current'

export interface TorrentEventPayload {
  type: 'metadata' | 'progress' | 'ready' | 'warning' | 'error' | 'paused' | 'clipboard-magnet' | 'removed'
  infoHash: string
  name?: string
  /** clipboard-magnet 事件携带的完整 magnet 链接 */
  magnetURI?: string
  /** clipboard-magnet：该种子已在任务列表（渲染层给提示而不是弹窗） */
  alreadyAdded?: boolean
  progress?: number
  downloadSpeed?: number
  uploadSpeed?: number
  peers?: number
  downloaded?: number
  total?: number
  message?: string
  files?: Array<{ path: string, name: string, length: number, isVideo: boolean, isSelected?: boolean, progress?: number, streamURL: string }>
  error?: string
}

export interface TorrentSnapshot {
  infoHash: string
  name: string
  magnetURI?: string
  status: 'fetching-metadata' | 'downloading' | 'paused' | 'ready' | 'error'
  progress: number
  downloadedBytes: number
  totalBytes: number
  downloadSpeed: number
  peers: number
  error?: string
  files: Array<{ path: string, name: string, length: number, isVideo: boolean, isSelected?: boolean, progress?: number, streamURL: string }>
  addedAt: number
  lastAccessedAt: number
}

export function useTorrentEvents(handler: (payload: TorrentEventPayload) => void) {
  if (!getDesktopPlatform().capabilities.legacyServices) return
  const unsubscribe = getDesktopPlatform().legacy.on('zplayer:torrent:event', (payload: TorrentEventPayload) => handler(payload))
  onUnmounted(() => unsubscribe())
}

export function useTorrentPlayer() {
  let currentInfoHash: string | null = null

  async function attach(infoHash: string, filePath: string): Promise<string> {
    currentInfoHash = infoHash
    const res = await getDesktopPlatform().legacy.invoke<{ url: string }>('zplayer:torrent:stream-url', { infoHash, filePath })
    return res.url
  }

  function detach(): void {
    if (currentInfoHash && getDesktopPlatform().capabilities.legacyServices) {
      // detach 仅回写访问时间（LRU 依据），不暂停任务
      getDesktopPlatform().legacy.invoke('zplayer:torrent:touch', { infoHash: currentInfoHash }).catch(() => {})
    }
    currentInfoHash = null
  }

  return { attach, detach }
}

export async function addTorrent(
  input: { magnetURI?: string, torrentDataBase64?: string, path?: string },
  /** rarest=吞吐优先（不立即播放的批量下载）；默认 sequential=边下边播（播放器入口） */
  extra?: { strategy?: 'rarest' | 'sequential' },
): Promise<TorrentSnapshot> {
  const torrentStore = (await import('@/stores/torrent')).useTorrentStore()
  const snap: TorrentSnapshot = await getDesktopPlatform().legacy.invoke<TorrentSnapshot>('zplayer:torrent:add', {
    ...input,
    opts: {
      dht: torrentStore.dht,
      diskCapBytes: torrentStore.diskCapBytes,
      strategy: extra?.strategy,
    },
  })
  torrentStore.upsertFromSnapshot(snap)
  return snap
}

export async function listTorrents(): Promise<TorrentSnapshot[]> {
  return getDesktopPlatform().legacy.invoke<TorrentSnapshot[]>('zplayer:torrent:list')
}
