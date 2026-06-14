export interface MusicSong {
  id: string
  title: string
  artist: string
  album: string
  cover: string
  duration: number
  source: string
  fee?: number
  /** 是否 VIP / 付费歌曲（列表项左上角显示小标，换源时优先跳过） */
  vip?: boolean
  /** 最近播放时间戳（毫秒），仅历史记录来源时有值 */
  playedAt?: number
}

export interface MusicPlatform {
  source: string
  name: string
}

export interface IMusicAdapter {
  readonly source: string
  getDisplayName(): string
  search(keyword: string): Promise<MusicSong[]>
  getStreamUrl(songId: string): Promise<string>
  getLyrics(songId: string): Promise<string>
  getSongById(id: string): Promise<MusicSong>
  getRecommendedPlaylists?(): Promise<MusicPlaylist[]>
  getPlaylistSongs?(id: string): Promise<MusicSong[]>
}

export interface MusicPlaylist {
  id: string
  name: string
  cover: string
  trackCount: number
  source: string
}

export const HOT_TAG = '__hot__'

export const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
export const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 9_1 like Mac OS X) AppleWebKit/601.1.46 (KHTML, like Gecko) Version/9.0 Mobile/13B143 Safari/601.1'
