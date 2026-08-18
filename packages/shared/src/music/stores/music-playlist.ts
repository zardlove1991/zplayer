import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { MusicSong } from '@zplayer/shared/music'

/**
 * 用户自建歌单（与远程 MusicPlaylist 类型区分）。
 * 歌曲存完整快照（同 music-favorite），按 (id, source) 唯一，允许多源混存。
 */
export interface MusicPlaylistItem {
  id: string
  name: string
  /** 预留：手动封面；MVP 不设置，UI 用首曲 cover 派生展示 */
  cover?: string
  songs: MusicSong[]
  createdAt: number
  updatedAt: number
}

export const MAX_PLAYLISTS = 50
export const MAX_SONGS_PER_PLAYLIST = 200

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
      return crypto.randomUUID()
  }
  catch {}
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 裁剪成持久化快照：只保留列表展示/播放所需字段，不带播放器运行时字段（如 streamUrl）。
 * 有意不保留 fee：VIP 标识用 vip（已保留），跨源匹配只用 title/artist/duration，
 * 与 music-favorite / music-history 的快照策略保持一致。
 */
function snapshotOf(song: MusicSong): MusicSong {
  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    album: song.album,
    cover: song.cover,
    duration: song.duration,
    source: song.source,
    vip: song.vip,
    isCollection: song.isCollection,
    pageCount: song.pageCount,
  }
}

export const useMusicPlaylistStore = defineStore('music-playlist', () => {
  const playlists = ref<MusicPlaylistItem[]>([])

  function getPlaylist(id: string): MusicPlaylistItem | undefined {
    return playlists.value.find(p => p.id === id)
  }

  function hasSong(id: string, songId: string, source: string): boolean {
    const pl = getPlaylist(id)
    return !!pl?.songs.some(s => s.id === songId && s.source === source)
  }

  /** 新建歌单；返回新 id。名字为空或达到 MAX_PLAYLISTS 时返回 null。 */
  function create(name: string, songs: MusicSong[] = []): string | null {
    const trimmed = name.trim()
    if (!trimmed) return null
    if (playlists.value.length >= MAX_PLAYLISTS) return null
    const id = newId()
    const now = Date.now()
    playlists.value.push({
      id,
      name: trimmed,
      songs: songs.map(snapshotOf).slice(0, MAX_SONGS_PER_PLAYLIST),
      createdAt: now,
      updatedAt: now,
    })
    return id
  }

  function remove(id: string): void {
    playlists.value = playlists.value.filter(p => p.id !== id)
  }

  function rename(id: string, name: string): void {
    const trimmed = name.trim()
    const pl = getPlaylist(id)
    if (!pl || !trimmed || trimmed === pl.name) return
    pl.name = trimmed
    pl.updatedAt = Date.now()
  }

  /** 手动拖拽排序：把 from 位置移动到 to 位置。 */
  function reorderSongs(id: string, from: number, to: number): void {
    const pl = getPlaylist(id)
    if (!pl || from === to || from < 0 || to < 0 || from >= pl.songs.length || to >= pl.songs.length) return
    const next = [...pl.songs]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    pl.songs = next
    pl.updatedAt = Date.now()
  }

  function setCover(id: string, cover: string): void {
    const pl = getPlaylist(id)
    if (!pl) return
    pl.cover = cover.trim() || undefined
    pl.updatedAt = Date.now()
  }

  function clear(id: string): void {
    const pl = getPlaylist(id)
    if (!pl) return
    pl.songs = []
    pl.updatedAt = Date.now()
  }

  /** 单曲加入；返回 'ok' | 'exists' | 'full'（full = 歌单不存在或达到上限）。 */
  function addSong(id: string, song: MusicSong): 'ok' | 'exists' | 'full' {
    const pl = getPlaylist(id)
    if (!pl) return 'full'
    if (hasSong(id, song.id, song.source)) return 'exists'
    if (pl.songs.length >= MAX_SONGS_PER_PLAYLIST) return 'full'
    pl.songs.push(snapshotOf(song))
    pl.updatedAt = Date.now()
    return 'ok'
  }

  /** 批量加入（「从收藏导入」用）；返回实际新增数量。 */
  function addSongs(id: string, songs: MusicSong[]): number {
    const pl = getPlaylist(id)
    if (!pl) return 0
    let added = 0
    for (const song of songs) {
      if (pl.songs.length >= MAX_SONGS_PER_PLAYLIST) break
      if (hasSong(id, song.id, song.source)) continue
      pl.songs.push(snapshotOf(song))
      added++
    }
    if (added) pl.updatedAt = Date.now()
    return added
  }

  function removeSong(id: string, songId: string, source: string): void {
    const pl = getPlaylist(id)
    if (!pl) return
    const next = pl.songs.filter(s => !(s.id === songId && s.source === source))
    if (next.length !== pl.songs.length) {
      pl.songs = next
      pl.updatedAt = Date.now()
    }
  }

  return {
    playlists,
    getPlaylist,
    hasSong,
    create,
    remove,
    rename,
    reorderSongs,
    setCover,
    clear,
    addSong,
    addSongs,
    removeSong,
  }
}, {
  persist: true,
})
