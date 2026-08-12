import {
  getHotPlaylists,
  getHotSongs,
  getHotArtists,
  getArtistHotSongs,
  getMusicAdapter,
  getAllMusicPlatforms,
} from '@zplayer/shared/music'
import type { MusicSong, MusicPlaylist, MusicArtist } from '@zplayer/shared/music'

/** 4 个官方榜：走 netease /weapi/v6/playlist/detail，bangId 字段实际为 netease playlist id */
const OFFICIAL_CHARTS = [
  { bangId: 3778678, name: '热歌榜' },
  { bangId: 2884035, name: '新歌榜' },
  { bangId: 19723756, name: '飙升榜' },
  { bangId: 2250011882, name: '说唱榜' },
]

/** 首页/详情需要的能力点（IMusicAdapter 可选方法） */
type HomeCapability = 'getHotPlaylists' | 'getHotSongs' | 'getHotArtists' | 'getPlaylistSongs' | 'getArtistHotSongs'

/**
 * 解析首页 tab 的数据源：优先 netease（数据最全、榜单/歌手能力完整）。
 * netease 未注册（空壳模式，仅剩聚合插件安装的 MusicFree 插件）时，回退到
 * 第一个具备该能力的已注册源，避免首页硬编码 netease 导致整页空。
 */
function resolveMusicSource(cap: HomeCapability): string {
  const sources = getAllMusicPlatforms().map(p => p.source)
  if (sources.includes('netease')) return 'netease'
  const fallback = sources.find(s => typeof (getMusicAdapter(s) as any)?.[cap] === 'function')
  return fallback ?? 'netease'
}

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
        getHotPlaylists(resolveMusicSource('getHotPlaylists'), 12),
        getHotSongs(resolveMusicSource('getHotSongs'), 20),
      ])
      return { playlists, songs }
    }
    if (tab === 'charts') {
      const src = resolveMusicSource('getHotSongs')
      const results = await Promise.all(
        OFFICIAL_CHARTS.map(async (c) => {
          // bangId 字段名保留但实际是 netease playlist id（见 OFFICIAL_CHARTS 注释）
          const songs = await getHotSongs(src, 3, c.bangId)
          return { bangId: c.bangId, name: c.name, songs }
        }),
      )
      // 过滤掉空数据榜（如端点鉴权失败 / playlist id 失效），
      // 避免 ChartCard 显示"暂无数据"占用 tab 空间误导用户
      const charts = results.filter(c => c.songs.length > 0)
      return { charts }
    }
    if (tab === 'artists') {
      // 全部 tab：跨 4 分类并发 + dedupe
      const artists = await getHotArtists(resolveMusicSource('getHotArtists'), 30)
      return { artists }
    }
    return {}
  }

  /** 加载榜单详情（top 50）。bangId 实际为 netease playlist id */
  async function loadChartDetail(bangId: number): Promise<MusicSong[]> {
    return getHotSongs(resolveMusicSource('getHotSongs'), 50, bangId)
  }

  /**
   * 加载歌手列表（歌手 tab 二级 tab + 滚动加载用）。
   * categoryCode 不传 = 全部（混拉、不翻页）；传 = 单分类（可翻页，从 offset 开始）。
   */
  async function loadArtists(categoryCode: number | undefined, offset = 0): Promise<MusicArtist[]> {
    return getHotArtists(resolveMusicSource('getHotArtists'), 30, categoryCode, offset)
  }

  /** 加载歌单详情。netease 走 getPlaylistSongs，kuwo 也走同名方法（同一 IMusicAdapter 接口） */
  async function loadPlaylistDetail(id: string): Promise<MusicSong[]> {
    const adapter = getMusicAdapter(resolveMusicSource('getPlaylistSongs'))
    if (adapter?.getPlaylistSongs) {
      try {
        return await adapter.getPlaylistSongs(id, 100)
      }
      catch {
        return []
      }
    }
    return []
  }

  /** 加载歌手详情。name 可选：传给 adapter 后端可走搜索端点绕过 weapi 鉴权 */
  async function loadArtistDetail(id: string, name?: string): Promise<MusicSong[]> {
    return getArtistHotSongs(id, resolveMusicSource('getArtistHotSongs'), 30, name)
  }

  return {
    loadTabContent,
    loadChartDetail,
    loadPlaylistDetail,
    loadArtistDetail,
    loadArtists,
  }
}
