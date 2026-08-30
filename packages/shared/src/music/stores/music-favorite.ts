import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { MusicSong } from '@zplayer/shared/music'

export interface MusicFavoriteItem {
  id: string
  title: string
  artist: string
  album: string
  cover: string
  duration: number
  source: string
  vip?: boolean
  addedAt: number
}

export const useMusicFavoriteStore = defineStore('music-favorite', () => {
  const favorites = ref<MusicFavoriteItem[]>([])

  function isFavorite(id: string, source: string): boolean {
    return favorites.value.some((f: MusicFavoriteItem) => f.id === id && f.source === source)
  }

  function add(song: MusicSong) {
    if (isFavorite(song.id, song.source)) return
    favorites.value.unshift({
      id: song.id,
      title: song.title,
      artist: song.artist,
      album: song.album,
      cover: song.cover,
      duration: song.duration,
      source: song.source,
      vip: song.vip,
      addedAt: Date.now(),
    })
  }

  function remove(id: string, source: string) {
    favorites.value = favorites.value.filter((f: MusicFavoriteItem) => !(f.id === id && f.source === source))
  }

  function clear() {
    favorites.value = []
  }

  function toggle(song: MusicSong) {
    if (isFavorite(song.id, song.source))
      remove(song.id, song.source)
    else
      add(song)
  }

  return { favorites, isFavorite, add, remove, clear, toggle }
}, {
  persist: true,
})
