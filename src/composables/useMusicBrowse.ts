import {
  getHotPlaylists,
  getHotSongs,
  getHotArtists,
  getArtistHotSongs,
  getMusicAdapter,
} from '@/adapters/music/factory'
import type { MusicSong, MusicPlaylist, MusicArtist } from '@/adapters/music/types'

/** 4 个官方榜：走 netease /weapi/v6/playlist/detail，bangId 字段实际为 netease playlist id */
const OFFICIAL_CHARTS = [
  { bangId: 3778678, name: '热歌榜' },
  { bangId: 2884035, name: '新歌榜' },
  { bangId: 19723756, name: '飙升榜' },
  { bangId: 5215086867, name: '原创榜' },
]

export interface TabData {
  playlists?: MusicPlaylist[]
  songs?: MusicSong[]
  charts?: { bangId: number, name: string, songs: MusicSong[] }[]
  artists?: MusicArtist[]
}

export function useMusicBrowse() {
  /**
   * 加载 tab 内容。tab = 'recommend' | 'charts' | 'artists'。
   * 任何子请求失败都 catch 兜底返回空数组 / null，确保 tab 仍能渲染。
   */
  async function loadTabContent(tab: 'recommend' | 'charts' | 'artists'): Promise<TabData> {
    if (tab === 'recommend') {
      const [playlists, songs] = await Promise.all([
        getHotPlaylists('netease', 12),
        getHotSongs('netease', 20),
      ])
      return { playlists, songs }
    }
    if (tab === 'charts') {
      const charts = await Promise.all(
        OFFICIAL_CHARTS.map(async (c) => {
          // bangId 字段名保留但实际是 netease playlist id（见 OFFICIAL_CHARTS 注释）
          const songs = await getHotSongs('netease', 3, c.bangId)
          return { bangId: c.bangId, name: c.name, songs }
        }),
      )
      return { charts }
    }
    if (tab === 'artists') {
      const artists = await getHotArtists('netease', 16)
      return { artists }
    }
    return {}
  }

  /** 加载榜单详情（top 50）。bangId 实际为 netease playlist id */
  async function loadChartDetail(bangId: number): Promise<MusicSong[]> {
    return getHotSongs('netease', 50, bangId)
  }

  /** 加载歌单详情 */
  async function loadPlaylistDetail(id: string): Promise<MusicSong[]> {
    // netease 歌单走 netease.getPlaylistSongs；kuwo 走 kuwo.getPlaylistSongs
    // 当前实现：优先调 netease（推荐 tab 的歌单都是 netease 的）
    const netease = getMusicAdapter('netease')
    if (netease?.getPlaylistSongs) {
      try {
        // netease 接口仅定义 (id)，kuwo 扩展支持 (id, limit)，运行时按适配器签名转发
        return await (netease.getPlaylistSongs as (id: string, limit?: number) => Promise<MusicSong[]>)(id, 100)
      }
      catch {
        return []
      }
    }
    return []
  }

  /** 加载歌手详情。name 可选：传给 adapter 后端可走搜索端点绕过 weapi 鉴权 */
  async function loadArtistDetail(id: string, name?: string): Promise<MusicSong[]> {
    return getArtistHotSongs(id, 'netease', 30, name)
  }

  return {
    loadTabContent,
    loadChartDetail,
    loadPlaylistDetail,
    loadArtistDetail,
  }
}
