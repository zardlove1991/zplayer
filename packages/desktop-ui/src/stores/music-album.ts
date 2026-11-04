import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { MusicSong } from '@zplayer/shared/music'

export interface MusicAlbumPayload {
  songs: MusicSong[]
  name: string
  artistName?: string
  avatar?: string
  source?: string
}

/**
 * 专辑详情临时数据。从歌手详情页卡片进入时先把该专辑歌曲放进来，
 * AlbumDetail 页面直接消费，避免重新拉全量歌手歌曲再过滤。
 */
export const useMusicAlbumStore = defineStore('music-album', () => {
  const songs = ref<MusicSong[]>([])
  const name = ref('')
  const artistName = ref('')
  const avatar = ref('')
  const source = ref('')

  function openAlbum(payload: MusicAlbumPayload) {
    songs.value = payload.songs
    name.value = payload.name
    artistName.value = payload.artistName || ''
    avatar.value = payload.avatar || ''
    source.value = payload.source || ''
  }

  return { songs, name, artistName, avatar, source, openAlbum }
})
