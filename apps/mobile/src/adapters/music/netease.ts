import type { IMusicAdapter, MusicSong, MusicPlaylist, MusicArtist } from './types'
import { UA_PC } from './types'
import { encryptLinux, encryptWeApi, encryptEApi } from './netease-crypto'
import { proxyUrl } from '@/api/http'

const LINUX_API = 'https://music.163.com/api/linux/forward'
const DOWNLOAD_WEAPI = 'https://music.163.com/weapi/song/enhance/player/url'
const DOWNLOAD_EAPI = 'https://interface3.music.163.com/eapi/song/enhance/player/url/v1'
const LYRIC_API = 'https://music.163.com/weapi/song/lyric'
const SONG_DETAIL_API = 'https://music.163.com/weapi/v1/song/detail'
const PLAYLIST_DETAIL_API = 'https://music.163.com/weapi/v6/playlist/detail'
const TOP_PLAYLISTS_API = 'https://music.163.com/weapi/personalized/playlist'
const TOP_PLAYLISTS_LIMIT = 12
const ARTIST_LIST_API = 'https://music.163.com/weapi/artist/list'
const ARTIST_SONGS_API = 'https://music.163.com/weapi/artist/songs'
const ARTIST_TOP_SONG_API = 'https://music.163.com/weapi/artist/top/song'

/** NetEase 歌手分类：华语 / 欧美 / 日本 / 韩国 */
const ARTIST_CATEGORIES = [1001, 1002, 1003, 1004]
const REFERER = 'http://music.163.com/'

/**
 * 中国大陆三大运营商公网 IP 段（节选）。参考 go-music-dl utils/ip.go 的做法：
 * 网易云 IP 信誉库会把全 0 / 127 / 255 这类假 IP 直接拒，必须用真实 ISP 段
 * 才能让 X-Forwarded-For / X-Real-IP 伪装"看起来像普通国内用户"。
 *
 * 段内末段用 1-254 随机，避免末段 0（网络地址）/ 255（广播地址）。
 */
const CN_IP_RANGES: Array<[number, number, number]> = [
  // 中国电信
  [116, 255, 0], // 116.255.0.0/16
  [218, 192, 0], // 218.192.0.0/16
  [124, 232, 0], // 124.232.0.0/16
  [183, 14, 0], // 183.14.0.0/16
  [220, 170, 0], // 220.170.0.0/16
  // 中国联通
  [112, 96, 0], // 112.96.0.0/16
  [113, 200, 0], // 113.200.0.0/16
  [123, 138, 0], // 123.138.0.0/16
  // 中国移动
  [117, 136, 0], // 117.136.0.0/16
  [120, 196, 0], // 120.196.0.0/16
  [183, 207, 0], // 183.207.0.0/16
  [111, 0, 0], // 111.0.0.0/16
]

function randomIP(): string {
  const [a, b, c] = CN_IP_RANGES[Math.floor(Math.random() * CN_IP_RANGES.length)]
  const d = Math.floor(Math.random() * 254) + 1
  return `${a}.${b}.${c}.${d}`
}

export class NeteaseAdapter implements IMusicAdapter {
  readonly source = 'netease'

  getDisplayName(): string {
    return '网易云音乐'
  }

  private buildHeaders(): Record<string, string> {
    return {
      'User-Agent': UA_PC,
      'Referer': REFERER,
      'X-Real-IP': randomIP(),
      'X-Forwarded-For': randomIP(),
    }
  }

  private postRequest<T>(url: string, body: string, headers: Record<string, string>): Promise<T> {
    return new Promise((resolve, reject) => {
      uni.request({
        url: proxyUrl(url),
        method: 'POST',
        data: body,
        header: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        success: (res) => {
          if (res.statusCode >= 200 && res.statusCode < 300)
            resolve(res.data as T)
          else
            reject(new Error(`HTTP ${res.statusCode}`))
        },
        fail: err => reject(err),
      })
    })
  }

  private parseSong(s: any): MusicSong {
    return {
      id: String(s.id),
      title: s.name || '',
      artist: s.ar?.map((a: any) => a.name).join(',') || '',
      album: s.al?.name || '',
      cover: s.al?.picUrl || '',
      duration: Math.floor((s.dt || 0) / 1000),
      source: 'netease',
      fee: s.fee,
      // fee: 0=免费 1=VIP 4=购买专辑 8=低音质免费
      vip: s.fee === 1 || s.fee === 4,
    }
  }

  async search(keyword: string): Promise<MusicSong[]> {
    try {
      const innerParams = {
        method: 'POST',
        url: 'https://music.163.com/api/cloudsearch/pc',
        params: { s: keyword, type: 1, offset: 0, limit: 30 },
      }
      const eparams = encryptLinux(JSON.stringify(innerParams))
      const body = `eparams=${encodeURIComponent(eparams)}`
      const data = await this.postRequest<any>(LINUX_API, body, this.buildHeaders())
      const songs = data?.result?.songs
      if (!Array.isArray(songs)) return []
      return songs.map((s: any) => this.parseSong(s))
    }
    catch {
      return []
    }
  }

  async getStreamUrl(songId: string): Promise<string> {
    const bitrates = [320000, 192000, 128000]
    for (const br of bitrates) {
      try {
        const url = await this.getWeApiDownloadUrl(songId, br)
        if (url) return url
      }
      catch {}
    }

    try {
      const url = await this.getEAPIDownloadUrl(songId, 'standard')
      if (url) return url
    }
    catch {}

    throw new Error('无法获取播放地址')
  }

  private async getWeApiDownloadUrl(songId: string, br: number): Promise<string | null> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({ ids: [songId], br }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    const data = await this.postRequest<any>(DOWNLOAD_WEAPI, body, this.buildHeaders())
    return data?.data?.[0]?.url || null
  }

  private async getEAPIDownloadUrl(songId: string, quality: string): Promise<string | null> {
    const headerJson = '{"os":"pc","appver":"","osver":"","deviceId":"pyncm!","requestId":"12345678"}'
    const payload = JSON.stringify({
      ids: [Number.parseInt(songId, 10)],
      level: quality,
      encodeType: 'flac',
      header: headerJson,
    })
    const eparams = encryptEApi(DOWNLOAD_EAPI, payload)
    const body = `params=${encodeURIComponent(eparams)}`
    try {
      const data = await this.postRequest<any>(DOWNLOAD_EAPI, body, this.buildHeaders())
      return data?.data?.[0]?.url || null
    }
    catch {
      return null
    }
  }

  async getLyrics(songId: string): Promise<string> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      csrf_token: '',
      id: songId,
      lv: -1,
      tv: -1,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    try {
      const data = await this.postRequest<any>(LYRIC_API, body, this.buildHeaders())
      return data?.lrc?.lyric || ''
    }
    catch {
      return ''
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({ ids: [id] }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    try {
      const data = await this.postRequest<any>(SONG_DETAIL_API, body, this.buildHeaders())
      const songs = data?.songs
      if (songs?.[0]) return this.parseSong(songs[0])
    }
    catch {}
    return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'netease' }
  }

  async getHotSongs(limit = 30, playlistId = '3778678'): Promise<MusicSong[]> {
    // playlistId = NetEase 官方榜单/歌单的 playlist id。默认 3778678 = 云音乐热歌榜。
    // 其他常用榜单：2884035(新歌榜) / 19723756(飙升榜) / 5215086867(原创榜)
    try {
      const { params, encSecKey } = encryptWeApi(JSON.stringify({
        id: playlistId,
        n: limit,
        s: 0,
      }))
      const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
      const data = await this.postRequest<any>(PLAYLIST_DETAIL_API, body, this.buildHeaders())
      // netease 业务错误码（如 -460/-301 反爬）抛错让上层知道，不要静默吞
      if (data && typeof data === 'object' && data.code !== undefined && data.code !== 200) {
        throw new Error(`netease.getHotSongs code=${data.code} msg=${data.message || '?'} playlistId=${playlistId}`)
      }
      const tracks = data?.playlist?.tracks || data?.songs || []
      return tracks.slice(0, limit).map((s: any) => this.parseSong(s))
    }
    catch {
      return []
    }
  }

  async getHotPlaylists(limit = TOP_PLAYLISTS_LIMIT): Promise<MusicPlaylist[]> {
    try {
      const { params, encSecKey } = encryptWeApi(JSON.stringify({
        n: limit,
        limit,
      }))
      const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
      const data = await this.postRequest<any>(TOP_PLAYLISTS_API, body, this.buildHeaders())
      if (data && typeof data === 'object' && data.code !== undefined && data.code !== 200) {
        throw new Error(`netease.getHotPlaylists code=${data.code} msg=${data.message || '?'}`)
      }
      const list = data?.result || []
      return list.slice(0, limit).map((p: any) => ({
        id: String(p.id || ''),
        name: p.name || '',
        cover: p.picUrl || '',
        trackCount: p.trackCount || 0,
        source: 'netease',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * 单个歌单的歌曲列表（歌单详情页用）。
   * 端点与 getHotSongs 相同（都是 /weapi/v6/playlist/detail），仅 playlistId 不同；
   * 因此直接委托给 getHotSongs，避免重复 weapi 加密样板。
   */
  async getPlaylistSongs(id: string, limit = 100): Promise<MusicSong[]> {
    return this.getHotSongs(limit, id)
  }

  /**
   * 热门歌手列表（歌手 tab 数据源）。
   *
   * 双模式：
   * - categoryCode 不传：跨 4 分类并发 + dedupe 混拉（不翻页，用于「全部」tab），
   *   解决「单分类头部永远那批人」问题。
   * - categoryCode 传入：单分类拉取，支持 offset 翻页（用于「华语/欧美/日本/韩国」二级 tab 滚动加载）。
   *
   * 端点：weapi/artist/list，categoryCode 取 ARTIST_CATEGORIES 之一，
   * initial=-1 不限首字母，total=true 返 total 字段。
   */
  async getHotArtists(limit = 30, categoryCode?: number, offset = 0): Promise<MusicArtist[]> {
    if (categoryCode === undefined) {
      // 全部 tab：并发混拉，不翻页
      const perCategory = Math.ceil(limit / ARTIST_CATEGORIES.length) + 2
      const lists = await Promise.all(
        ARTIST_CATEGORIES.map(cat => this.fetchArtistsByCategory(cat, perCategory, 0)),
      )
      const seen = new Set<string>()
      const merged: MusicArtist[] = []
      for (const list of lists) {
        for (const a of list) {
          if (seen.has(a.id)) continue
          seen.add(a.id)
          merged.push(a)
          if (merged.length >= limit) break
        }
        if (merged.length >= limit) break
      }
      return merged
    }
    // 单分类 tab：单端点拉取（带 offset，可翻页）
    return this.fetchArtistsByCategory(categoryCode, limit, offset)
  }

  /** 单分类拉取（私有，被 getHotArtists 复用） */
  private async fetchArtistsByCategory(categoryCode: number, limit: number, offset: number): Promise<MusicArtist[]> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      categoryCode,
      initial: -1,
      offset,
      total: true,
      limit,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    try {
      const data = await this.postRequest<any>(ARTIST_LIST_API, body, this.buildHeaders())
      const list = data?.artists || []
      return list.slice(0, limit).map((a: any) => ({
        id: String(a.id || ''),
        name: a.name || '',
        // picUrl 是较高分辨率头像；img1v1Url 是 1:1 方形缩略图，缺失时兜底
        avatar: a.picUrl || a.img1v1Url || '',
        songCount: a.musicSize || 0,
        albumCount: a.albumSize || 0,
        source: 'netease',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * 歌手热门歌曲（歌手详情页数据源）。
   *
   * 三段降级链：
   * 1. 主：name 走 search (cloudsearch/pc) — 已知对未登录 session 友好；
   *    在搜索结果里按歌手名过滤出本歌手的歌曲。该路径不依赖 weapi 鉴权，最稳定。
   * 2. 兜 1：weapi/artist/top/song — 老端点，对部分公开歌手仍能命中。
   * 3. 兜 2：weapi/artist/songs — 新端点（带 work_type/order）。
   *
   * why 优先搜索：v1/artist/songs 与 artist/top/song 对未登录会话返回 code: -460/301
   * (NetEase 强校验 MUSIC_U cookie)；而 dev proxy 在 vite.config.ts 显式过滤 cookie
   * 头不转发，所以即使用户浏览器带 cookie 也传不到 NetEase。search 端点最宽松。
   *
   * artistId 来自 getHotArtists 返回的 MusicArtist.id（NetEase 数字 ID 字符串）。
   * name 为可选：没传则跳过搜索阶段直接进 weapi 端点链。
   */
  async getArtistHotSongs(artistId: string, limit = 30, name?: string): Promise<MusicSong[]> {
    // 阶段 1：按歌手名搜索 + 过滤（最稳）
    if (name) {
      const matched = await this.searchArtistSongsByName(name, limit)
      if (matched.length) return matched
    }

    // 阶段 2/3：weapi 端点降级链
    const attempts: { url: string, payload: Record<string, any> }[] = [
      {
        url: ARTIST_TOP_SONG_API,
        payload: { csrf_token: '', id: artistId },
      },
      {
        url: ARTIST_SONGS_API,
        payload: {
          csrf_token: '',
          id: artistId,
          work_type: 1,
          order: 'hot',
          offset: 0,
          limit,
        },
      },
    ]

    for (const { url, payload } of attempts) {
      try {
        const { params, encSecKey } = encryptWeApi(JSON.stringify(payload))
        const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
        const data = await this.postRequest<any>(url, body, this.buildHeaders())
        if (data?.code === 200 && Array.isArray(data.songs) && data.songs.length) {
          return data.songs.slice(0, limit).map((s: any) => this.parseSong(s))
        }
      }
      catch {
        // 继续尝试下一个端点
      }
    }
    return []
  }

  /**
   * 按歌手名搜歌曲，过滤出该歌手的作品。
   * 搜索结果里 s.artist 形如 "周杰伦" 或 "周杰伦, 方文山"（多歌手），
   * 按 split(',') 后逐项匹配，hit 任一即视为该歌手作品。
   */
  private async searchArtistSongsByName(name: string, limit: number): Promise<MusicSong[]> {
    try {
      const results = await this.search(name)
      if (!results.length) return []
      const needle = name.trim()
      const matched = results.filter((s) => {
        if (!s.artist) return false
        if (s.artist === needle) return true
        // 多歌手场景：split 后逐项匹配
        return s.artist.split(/[,,]/).some(part => part.trim() === needle)
      })
      return matched.slice(0, limit)
    }
    catch {
      return []
    }
  }
}
