/**
 * MusicFreeAdapter — wraps a MusicFree-compatible plugin as a zplayer IMusicAdapter.
 *
 * Bridges MusicFree's IPluginDefine interface to zplayer's IMusicAdapter:
 * - MusicFree search(query, page, type)  →  zplayer search / searchPage
 * - MusicFree getMediaSource(item, q)    →  zplayer getStreamUrl
 * - MusicFree getLyric(item)             →  zplayer getLyrics
 * - MusicFree getMusicInfo(base)         →  zplayer getSongById
 * - MusicFree getAlbumInfo(item, page)   →  zplayer getAlbumSongs
 * - MusicFree getMusicSheetInfo(item, p) →  zplayer getPlaylistSongs
 * - MusicFree getTopLists()              →  zplayer getTopLists
 * - MusicFree getArtistWorks(item, p, t) →  zplayer getArtistHotSongs
 */

import type {
  IMusicAdapter,
  MusicSong,
  MusicPlaylist,
  MusicArtist,
  MusicQuality,
  LyricData,
  SearchResult,
} from '../adapters/types'
import type { MountedPlugin } from './sandbox'

/** MusicFree media type for "music" (single track) */
const MF_TYPE_MUSIC = 'music'

/**
 * Convert a MusicFree music item to zplayer MusicSong.
 * Field mapping based on MusicFree's IMusic.IMusicItemBase:
 *   id, title, artist, album, artwork (cover), duration, platform (source)
 */
function mfMusicToSong(item: any, source: string): MusicSong {
  return {
    id: String(item?.id ?? ''),
    title: item?.title ?? item?.name ?? '',
    artist: item?.artist ?? '',
    album: item?.album ?? '',
    cover: item?.artwork ?? item?.pic ?? item?.cover ?? '',
    duration: item?.duration ?? 0,
    source,
    fee: item?.fee,
    vip: item?.vip ?? (item?.fee ? item.fee > 0 : undefined),
  }
}

/**
 * Convert a MusicFree sheet/album item to zplayer MusicPlaylist.
 */
function mfSheetToPlaylist(item: any, source: string): MusicPlaylist {
  return {
    id: String(item?.id ?? ''),
    name: item?.title ?? item?.name ?? '',
    cover: item?.artwork ?? item?.pic ?? item?.cover ?? '',
    trackCount: item?.count ?? item?.trackCount ?? 0,
    source,
  }
}

/**
 * Map zplayer MusicQuality to MusicFree IQualityKey.
 */
function qualityToMusicFree(q: MusicQuality): string {
  switch (q) {
    case 'low': return 'low'
    case 'standard': return 'standard'
    case 'high': return 'high'
    case 'super': return 'lossless'
    default: return 'standard'
  }
}

/**
 * Parse MusicFree lyric source to zplayer LyricData.
 * MusicFree returns { rawLrc, translation?, lrc?, trans? }.
 */
function mfLyricToLyricData(lrcSource: any): LyricData {
  if (!lrcSource) return { rawLrc: '' }
  return {
    rawLrc: lrcSource.rawLrc ?? lrcSource.lrc ?? '',
    translation: lrcSource.translation ?? lrcSource.trans,
  }
}

export class MusicFreeAdapter implements IMusicAdapter {
  readonly source: string
  private plugin: MountedPlugin
  private userVariables: Record<string, string> = {}

  constructor(plugin: MountedPlugin, userVariables?: Record<string, string>) {
    this.plugin = plugin
    this.source = plugin.platform
    this.userVariables = userVariables ?? {}
  }

  getDisplayName(): string {
    // MusicFree 插件自带 name 时优先展示（如「QQ音乐(聚合)」），否则回退 platform
    return this.plugin.raw?.name || this.plugin.platform
  }

  /** Access the raw plugin instance for advanced usage */
  getRawPlugin(): any {
    return this.plugin.raw
  }

  // ---------------------------------------------------------------------------
  // Core methods
  // ---------------------------------------------------------------------------

  async search(keyword: string): Promise<MusicSong[]> {
    const raw = this.plugin.raw
    if (!raw.search) return []

    const result = await raw.search(keyword, 1, MF_TYPE_MUSIC)
    if (!result?.data || !Array.isArray(result.data)) return []

    return result.data.map((item: any) => mfMusicToSong(item, this.source))
  }

  async searchPage(keyword: string, page: number): Promise<SearchResult> {
    const raw = this.plugin.raw
    if (!raw.search) return { songs: [], isEnd: true }

    const result = await raw.search(keyword, page, MF_TYPE_MUSIC)
    if (!result?.data || !Array.isArray(result.data)) {
      return { songs: [], isEnd: true }
    }

    const songs = result.data.map((item: any) => mfMusicToSong(item, this.source))
    return { songs, isEnd: result.isEnd ?? true }
  }

  async getStreamUrl(songId: string, quality: MusicQuality = 'standard'): Promise<string> {
    const raw = this.plugin.raw
    if (!raw.getMediaSource) {
      return ''
    }

    // Build a minimal music item for the plugin to resolve.
    // MusicFree's getMediaSource needs at least { id, platform, title, artist }
    const musicItem = {
      id: songId,
      platform: this.source,
      title: '',
      artist: '',
      source: this.source,
    }

    const result = await raw.getMediaSource(musicItem, qualityToMusicFree(quality))
    if (!result?.url) return ''

    // TODO: Handle headers (some sources need custom headers for playback)
    // For now, return the URL. The player component may need to be extended
    // to accept headers for plugin-sourced streams.
    return result.url
  }

  async getLyrics(songId: string): Promise<LyricData> {
    const raw = this.plugin.raw
    if (!raw.getLyric) return { rawLrc: '' }

    const musicItem = {
      id: songId,
      platform: this.source,
      title: '',
      artist: '',
      source: this.source,
    }

    const result = await raw.getLyric(musicItem)
    return mfLyricToLyricData(result)
  }

  async getSongById(id: string): Promise<MusicSong> {
    const raw = this.plugin.raw
    if (!raw.getMusicInfo) {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: this.source }
    }

    const mediaBase = { id, platform: this.source }
    const result = await raw.getMusicInfo(mediaBase)
    if (!result) {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: this.source }
    }

    return mfMusicToSong({ id, ...result }, this.source)
  }

  // ---------------------------------------------------------------------------
  // Optional methods (only exposed if the plugin implements them)
  // ---------------------------------------------------------------------------

  async getRecommendedPlaylists(): Promise<MusicPlaylist[]> {
    const raw = this.plugin.raw
    if (!raw.getRecommendSheetsByTag) return []

    try {
      const result = await raw.getRecommendSheetsByTag({ id: '', title: '默认' }, 1)
      if (!result?.data || !Array.isArray(result.data)) return []
      return result.data.map((item: any) => mfSheetToPlaylist(item, this.source))
    } catch {
      return []
    }
  }

  async getPlaylistSongs(id: string, limit = 100): Promise<MusicSong[]> {
    const raw = this.plugin.raw
    if (!raw.getMusicSheetInfo) return []

    try {
      const sheetItem = { id, platform: this.source, title: '' }
      const result = await raw.getMusicSheetInfo(sheetItem, 1)
      if (!result?.musicList || !Array.isArray(result.musicList)) return []
      return result.musicList.slice(0, limit).map((item: any) => mfMusicToSong(item, this.source))
    } catch {
      return []
    }
  }

  async getAlbumSongs(id: string, limit = 100): Promise<MusicSong[]> {
    const raw = this.plugin.raw
    if (!raw.getAlbumInfo) return []

    try {
      const albumItem = { id, platform: this.source, title: '' }
      const result = await raw.getAlbumInfo(albumItem, 1)
      if (!result?.musicList || !Array.isArray(result.musicList)) return []
      return result.musicList.slice(0, limit).map((item: any) => mfMusicToSong(item, this.source))
    } catch {
      return []
    }
  }

  async getHotPlaylists(limit = 12): Promise<MusicPlaylist[]> {
    return this.getRecommendedPlaylists()
  }

  async getTopLists(): Promise<MusicPlaylist[]> {
    const raw = this.plugin.raw
    if (!raw.getTopLists) return []

    try {
      const result = await raw.getTopLists()
      if (!result || !Array.isArray(result)) return []
      // getTopLists returns IMusicSheetGroupItem[] (groups of sheets)
      const playlists: MusicPlaylist[] = []
      for (const group of result) {
        if (group?.data && Array.isArray(group.data)) {
          for (const sheet of group.data) {
            playlists.push(mfSheetToPlaylist(sheet, this.source))
          }
        }
      }
      return playlists
    } catch {
      return []
    }
  }

  async getHotArtists(): Promise<MusicArtist[]> {
    // MusicFree doesn't have a direct equivalent for hot artists
    return []
  }

  async getArtistHotSongs(id: string, limit = 30): Promise<MusicSong[]> {
    const raw = this.plugin.raw
    if (!raw.getArtistWorks) return []

    try {
      const artistItem = { id, platform: this.source, title: '', name: '' }
      const result = await raw.getArtistWorks(artistItem, 1, 'music')
      if (!result?.data || !Array.isArray(result.data)) return []
      return result.data.slice(0, limit).map((item: any) => mfMusicToSong(item, this.source))
    } catch {
      return []
    }
  }
}
