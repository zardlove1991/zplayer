import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import type { MusicSong, MusicQuality } from '@zplayer/shared/music'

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
    if (entry) {
      entry.status = 'failed'
      entry.error = error
    }
  }

  function removeDownload(song: MusicSong) {
    const key = makeKey(song)
    delete downloads.value[key]
    delete active.value[key]
  }

  function getActive(song: MusicSong): ActiveDownload | undefined {
    return active.value[makeKey(song)]
  }

  return {
    downloads,
    active,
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
  }
}, {
  persist: {
    pick: ['downloads'],
  },
})
