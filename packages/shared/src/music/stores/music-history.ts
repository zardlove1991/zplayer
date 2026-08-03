import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { MusicSong } from '@zplayer/shared/music'

export interface MusicHistoryItem {
  id: string
  title: string
  artist: string
  album: string
  cover: string
  duration: number
  source: string
  vip?: boolean
  playedAt: number
}

const MAX_HISTORY = 200

export const useMusicHistoryStore = defineStore('music-history', () => {
  const history = ref<MusicHistoryItem[]>([])

  function add(song: MusicSong) {
    // Remove existing entry for same song+source
    history.value = history.value.filter(
      (h: MusicHistoryItem) => !(h.id === song.id && h.source === song.source),
    )
    history.value.unshift({
      id: song.id,
      title: song.title,
      artist: song.artist,
      album: song.album,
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
