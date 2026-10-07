import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { MusicSong } from '@zplayer/shared/music'
import { isSameSong } from '../match'

export interface MusicHistoryItem {
  id: string
  title: string
  artist: string
  album: string
  cover: string
  duration: number
  source: string
  vip?: boolean
  /** 歌手/专辑 id（快照保留，供歌行跳转详情页；旧数据无此字段） */
  artistId?: string
  albumId?: string
  playedAt: number
}

// 导出供 sync 合并后统一截断用(单端 add() 只管本端上限,多端并集会超)
export const MAX_HISTORY = 200

export const useMusicHistoryStore = defineStore('music-history', () => {
  const history = ref<MusicHistoryItem[]>([])

  function add(song: MusicSong) {
    // Remove existing entry for same song+source
    history.value = history.value.filter(
      (h: MusicHistoryItem) => !isSameSong(h, song),
    )
    history.value.unshift({
      id: song.id,
      title: song.title,
      artist: song.artist,
      artistId: song.artistId,
      album: song.album,
      albumId: song.albumId,
      cover: song.cover,
      duration: song.duration,
      source: song.source,
      vip: song.vip,
      playedAt: Date.now(),
    })
    if (history.value.length > MAX_HISTORY)
      history.value.splice(MAX_HISTORY)
  }

  function remove(id: string, source: string) {
    history.value = history.value.filter((h: MusicHistoryItem) => !(h.id === id && h.source === source))
  }

  function clear() {
    history.value = []
  }

  return { history, add, remove, clear }
}, {
  persist: true,
})
