import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import type { MusicSong, MusicQuality } from '@zplayer/shared/music'
import { scanAllEpisodeMetas } from '@zplayer/shared/video-cache'
import { musicCacheRoot } from '@/utils/cache/paths'
import { CACHE_META_SCHEMA_VERSION, isMusicCacheMeta } from '@/utils/cache/types'

export type DownloadStatus = 'downloading' | 'completed' | 'failed'

export interface DownloadedSong {
  key: string
  song: MusicSong
  localPath: string
  fileSize: number
  downloadedAt: number
  quality: MusicQuality
}

export interface ActiveDownload {
  key: string
  song: MusicSong
  status: DownloadStatus
  progress: number
  receivedBytes: number
  totalBytes: number
  error?: string
}

export const useMusicDownloadStore = defineStore('music-download', () => {
  const downloads = ref<Record<string, DownloadedSong>>({})
  const active = ref<Record<string, ActiveDownload>>({})
  /**
   * 磁盘 meta schema 版本。不持久化（persist 只存 downloads），
   * 每次启动默认 0 → reconcile() 扫盘重建，保证磁盘是 source of truth。
   */
  const schemaVersion = ref(0)

  const downloadedSongs = computed(() => Object.values(downloads.value))
  const activeDownloads = computed(() => Object.values(active.value))
  const totalDownloadedBytes = computed(() =>
    Object.values(downloads.value).reduce((s, d) => s + d.fileSize, 0),
  )

  function makeKey(song: MusicSong): string {
    return `${song.source}:${song.id}`
  }

  function isDownloaded(song: MusicSong): boolean {
    return !!downloads.value[makeKey(song)]
  }

  function getDownloaded(song: MusicSong): DownloadedSong | undefined {
    return downloads.value[makeKey(song)]
  }

  function isPlayableOffline(song: MusicSong): boolean {
    return !!downloads.value[makeKey(song)]
  }

  function startDownload(song: MusicSong): ActiveDownload {
    const key = makeKey(song)
    const entry: ActiveDownload = {
      key,
      song,
      status: 'downloading',
      progress: 0,
      receivedBytes: 0,
      totalBytes: 0,
    }
    active.value[key] = entry
    return entry
  }

  function updateProgress(key: string, received: number, total: number) {
    const entry = active.value[key]
    if (!entry) return
    entry.receivedBytes = received
    entry.totalBytes = total
    entry.progress = total > 0 ? Math.min(1, received / total) : 0
  }

  function completeDownload(
    song: MusicSong,
    localPath: string,
    fileSize: number,
    quality: MusicQuality,
  ) {
    const key = makeKey(song)
    downloads.value[key] = {
      key,
      song,
      localPath,
      fileSize,
      downloadedAt: Date.now(),
      quality,
    }
    delete active.value[key]
  }

  function failDownload(key: string, error: string) {
    const entry = active.value[key]
    if (!entry) return
    entry.status = 'failed'
    entry.error = error
    // 保留 3 秒供 UI 展示「失败」状态后自动删除，否则用户无法重试
    // （getActive 返回 failed entry 会拦住下次下载，提示「正在下载中」）
    setTimeout(() => {
      if (active.value[key]?.status === 'failed') delete active.value[key]
    }, 3000)
  }

  function removeDownload(song: MusicSong) {
    const key = makeKey(song)
    delete downloads.value[key]
    delete active.value[key]
  }

  function getActive(song: MusicSong): ActiveDownload | undefined {
    return active.value[makeKey(song)]
  }

  /**
   * 启动时扫盘重建下载列表（与视频缓存同一套 scan-metas 协议）。
   * 磁盘 _meta.json（mediaType: 'music'）是 source of truth；
   * store 持久化只是缓存索引，可能落后/缺失。
   */
  async function reconcile(): Promise<void> {
    try {
      const metas = await scanAllEpisodeMetas(musicCacheRoot())
      const next: Record<string, DownloadedSong> = {}
      for (const meta of metas) {
        if (!isMusicCacheMeta(meta)) continue
        const song: MusicSong = {
          id: meta.songId,
          source: meta.source,
          title: meta.title,
          artist: meta.artist || '',
          album: meta.album || '',
          cover: meta.coverUrl || '',
          duration: meta.duration ?? 0,
        }
        const key = makeKey(song)
        next[key] = {
          key,
          song,
          localPath: meta.filePath,
          fileSize: meta.bytes ?? 0,
          downloadedAt: meta.completedAt ?? meta.updatedAt,
          quality: meta.quality,
        }
      }
      downloads.value = next
      schemaVersion.value = CACHE_META_SCHEMA_VERSION
      console.log(`[music-cache] reconcile: ${Object.keys(next).length} 首已下载歌曲`)
    } catch (e) {
      console.warn('[music-cache] reconcile failed:', e)
    }
  }

  return {
    downloads,
    active,
    schemaVersion,
    downloadedSongs,
    activeDownloads,
    totalDownloadedBytes,
    makeKey,
    isDownloaded,
    getDownloaded,
    isPlayableOffline,
    startDownload,
    updateProgress,
    completeDownload,
    failDownload,
    removeDownload,
    getActive,
    reconcile,
  }
}, {
  persist: {
    paths: ['downloads'],
  },
})
