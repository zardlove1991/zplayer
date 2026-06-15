import type { IMusicAdapter, MusicSong, MusicPlaylist, MusicArtist } from './types'
import { UA_PC } from './types'
import { encryptLinux, encryptWeApi, encryptEApi } from './netease-crypto'
import { proxyUrl } from '@/api/http'

const LINUX_API = 'http://music.163.com/api/linux/forward'
const DOWNLOAD_WEAPI = 'http://music.163.com/weapi/song/enhance/player/url'
const DOWNLOAD_EAPI = 'https://interface3.music.163.com/eapi/song/enhance/player/url/v1'
const LYRIC_API = 'https://music.163.com/weapi/song/lyric'
const SONG_DETAIL_API = 'https://music.163.com/weapi/v1/song/detail'
const PLAYLIST_DETAIL_API = 'https://music.163.com/weapi/v6/playlist/detail'
const TOP_PLAYLISTS_API = 'https://music.163.com/weapi/personalized/playlist'
const TOP_PLAYLISTS_LIMIT = 12
const ARTIST_LIST_API = 'https://music.163.com/weapi/artist/list'
const ARTIST_SONGS_API = 'https://music.163.com/weapi/artist/songs'
const ARTIST_TOP_SONG_API = 'https://music.163.com/weapi/artist/top/song'
const REFERER = 'http://music.163.com/'

function randomIP(): string {
  return `${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`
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
    const innerParams = {
      method: 'POST',
      url: 'http://music.163.com/api/cloudsearch/pc',
      params: { s: keyword, type: 1, offset: 0, limit: 30 },
    }
    const eparams = encryptLinux(JSON.stringify(innerParams))
    const body = `eparams=${encodeURIComponent(eparams)}`
    const data = await this.postRequest<any>(LINUX_API, body, this.buildHeaders())
    const songs = data?.result?.songs
    if (!Array.isArray(songs)) return []
    return songs.map((s: any) => this.parseSong(s))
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

  async getHotSongs(limit = 30): Promise<MusicSong[]> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      id: '3778678',
      n: limit,
      s: 0,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    try {
      const data = await this.postRequest<any>(PLAYLIST_DETAIL_API, body, this.buildHeaders())
      const tracks = data?.playlist?.tracks || data?.songs || []
      return tracks.slice(0, limit).map((s: any) => this.parseSong(s))
    }
    catch {
      return []
    }
  }

  async getHotPlaylists(limit = TOP_PLAYLISTS_LIMIT): Promise<MusicPlaylist[]> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      n: limit,
      limit,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    try {
      const data = await this.postRequest<any>(TOP_PLAYLISTS_API, body, this.buildHeaders())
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
   * 热门歌手列表（歌手 tab 数据源）。
   * 走 weapi/artist/list，categoryCode=1001 代表「华语」分类，
   * initial=-1 表示不限首字母。该端点需 weapi 加密，附随机 X-Real-IP
   * 降低被风控概率（navigate 一个真实 IP）。
   */
  async getHotArtists(limit = 16): Promise<MusicArtist[]> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      categoryCode: 1001,
      initial: -1,
      offset: 0,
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
   * 走 weapi/artist/top/song（主）+ weapi/artist/songs（兜底）。
   *
   * why 双端点：weapi/artist/songs 对未登录请求经常返回 code: -460/301（需 cookie session），
   * 而老的 weapi/artist/top/song 端点对公开歌手更宽松，命中率更高。任意一个返回
   * 非 200 / 空数据时自动降级到下一个，全部失败返回 [] 让 UI 显示空态。
   *
   * artistId 来自 getHotArtists 返回的 MusicArtist.id（NetEase 数字 ID 字符串）。
   */
  async getArtistHotSongs(artistId: string, limit = 30): Promise<MusicSong[]> {
    const attempts: { url: string, payload: Record<string, any> }[] = [
      // 主：老端点，body 极简（仅 id + csrf_token），对未登录容忍度最高
      {
        url: ARTIST_TOP_SONG_API,
        payload: { csrf_token: '', id: artistId },
      },
      // 兜底：新端点（带分页/排序），如主端点对部分歌手返回空时用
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
}
