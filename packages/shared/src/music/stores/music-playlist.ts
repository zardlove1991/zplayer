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
  /** 已删除歌曲快照，保留用于 WebDAV 合并时携带曲目级墓碑。 */
  deletedSongs?: MusicSong[]
  /** 曲目级元数据：加入时间、排序时间与删除墓碑。 */
  songMeta?: Record<string, MusicPlaylistSongMeta>
  createdAt: number
  updatedAt: number
}

export interface MusicPlaylistSongMeta {
  addedAt: number
  order: number
  orderUpdatedAt: number
  removedAt?: number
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
    artistId: song.artistId,
    album: song.album,
    albumId: song.albumId,
    cover: song.cover,
    duration: song.duration,
    source: song.source,
    vip: song.vip,
    isCollection: song.isCollection,
    pageCount: song.pageCount,
  }
}

export function playlistSongKey(song: Pick<MusicSong, 'id' | 'source'>): string {
  return `${song.id}:${song.source}`
}

export function normalizeMusicPlaylist(pl: MusicPlaylistItem): MusicPlaylistItem {
  if (!pl.deletedSongs) pl.deletedSongs = []
  if (!pl.songMeta) pl.songMeta = {}
  const allSongs = [...pl.songs, ...(pl.deletedSongs || [])]
  let maxOrder = Object.values(pl.songMeta).reduce((max, meta) => Math.max(max, meta.order), 0)
  allSongs.forEach((song, index) => {
    const key = playlistSongKey(song)
    if (!pl.songMeta![key]) {
      maxOrder += 1000
      pl.songMeta![key] = {
        // 旧快照没有曲目级时间：用 0 迁移，确保任何真实删除墓碑都能胜出。
        addedAt: 0,
        order: maxOrder,
        orderUpdatedAt: 0,
      }
    }
    // 兼容异常旧数据：可见歌曲不应带墓碑。
    if (index < pl.songs.length) delete pl.songMeta![key].removedAt
  })
  const songs = pl.songs
    .filter(song => !pl.songMeta![playlistSongKey(song)].removedAt)
    .sort((a, b) => pl.songMeta![playlistSongKey(a)].order - pl.songMeta![playlistSongKey(b)].order)
  const songsChanged = songs.length !== pl.songs.length
    || songs.some((song, index) => song !== pl.songs[index])
  // 归一化会被同步快照和 computed getter 反复调用；已一致时不能重写依赖数组。
  if (songsChanged) pl.songs = songs
  return pl
}

function nextOrder(pl: MusicPlaylistItem): number {
  return Object.values(pl.songMeta || {}).reduce((max, meta) => Math.max(max, meta.order), 0) + 1000
}

export const useMusicPlaylistStore = defineStore('music-playlist', () => {
  const playlists = ref<MusicPlaylistItem[]>([])

  function getPlaylist(id: string): MusicPlaylistItem | undefined {
    const pl = playlists.value.find(p => p.id === id)
    if (pl) normalizeMusicPlaylist(pl)
    return pl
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
    const pl: MusicPlaylistItem = {
      id,
      name: trimmed,
      songs: songs.map(snapshotOf).slice(0, MAX_SONGS_PER_PLAYLIST),
      deletedSongs: [],
      songMeta: {},
      createdAt: now,
      updatedAt: now,
    }
    normalizeMusicPlaylist(pl)
    playlists.value.push(pl)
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
    const now = Date.now()
    next.forEach((song, index) => {
      const meta = pl.songMeta![playlistSongKey(song)]
      meta.order = (index + 1) * 1000
      meta.orderUpdatedAt = now
    })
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
    const now = Date.now()
    for (const song of pl.songs) {
      pl.songMeta![playlistSongKey(song)].removedAt = now
      pl.deletedSongs!.push(song)
    }
    pl.songs = []
    pl.updatedAt = Date.now()
  }

  function normalizeAll() {
    playlists.value.forEach(normalizeMusicPlaylist)
  }

  /** 单曲加入；返回 'ok' | 'exists' | 'full'（full = 歌单不存在或达到上限）。 */
  function addSong(id: string, song: MusicSong): 'ok' | 'exists' | 'full' {
    const pl = getPlaylist(id)
    if (!pl) return 'full'
    if (hasSong(id, song.id, song.source)) return 'exists'
    if (pl.songs.length >= MAX_SONGS_PER_PLAYLIST) return 'full'
    const snapshot = snapshotOf(song)
    const key = playlistSongKey(snapshot)
    const now = Date.now()
    const existingDeletedIndex = pl.deletedSongs!.findIndex(s => playlistSongKey(s) === key)
    if (existingDeletedIndex >= 0) pl.deletedSongs!.splice(existingDeletedIndex, 1)
    pl.songMeta![key] = {
      addedAt: pl.songMeta![key]?.removedAt && pl.songMeta![key].removedAt > (pl.songMeta![key].addedAt || 0)
        ? now
        : pl.songMeta![key]?.addedAt || now,
      order: nextOrder(pl),
      orderUpdatedAt: now,
    }
    pl.songs.push(snapshot)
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
      addSong(id, song)
      added++
    }
    if (added) pl.updatedAt = Date.now()
    return added
  }

  function removeSong(id: string, songId: string, source: string): void {
    const pl = getPlaylist(id)
    if (!pl) return
    const key = `${songId}:${source}`
    const index = pl.songs.findIndex(s => playlistSongKey(s) === key)
    if (index < 0) return
    const [song] = pl.songs.splice(index, 1)
    const now = Date.now()
    pl.songMeta![key] = { ...pl.songMeta![key], removedAt: now }
    pl.deletedSongs!.push(song)
    pl.updatedAt = now
  }

  return {
    playlists,
    normalizeAll,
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
