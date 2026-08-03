import CryptoJS from 'crypto-js'
import type { IMusicAdapter, MusicSong, MusicPlaylist, MusicArtist } from './types'
import { UA_PC } from './types'
import { proxyUrl } from '@/api/http'

const KUGOU_REFERER = 'https://www.kugou.com/'
const KUGOU_SEARCH_API = 'https://mobilecdn.kugou.com/api/v3/search/song'
const KUGOU_PLAY_API = 'https://wwwapi.kugou.com/yy/index.php'
const KUGOU_LYRIC_SEARCH_API = 'https://krcs.kugou.com/search'
const KUGOU_LYRIC_DOWNLOAD_API = 'https://lyrics.kugou.com/download'
const KUGOU_RANK_SONG_API = 'https://mobilecdn.kugou.com/api/v3/rank/song'
const KUGOU_RANK_LIST_API = 'https://mobilecdn.kugou.com/api/v3/rank/list'
const KUGOU_SINGER_LIST_API = 'https://mobilecdn.kugou.com/api/v3/singer/list'
const KUGOU_SPECIAL_RECOMMEND_API = 'https://mobilecdn.kugou.com/api/v3/special/recommend'
const KUGOU_SPECIAL_SONGLIST_API = 'https://mobilecdn.kugou.com/api/v3/special/song'

/** Kugou 常用榜单 ID（mobilecdn rankid） */
const KUGOU_RANK_IDS: Record<string, number> = {
  hot: 666888, // 酷狗热歌榜（占位 ID，未严格验证；探测阶段会调整）
  new: 888, // 酷狗飙升榜（占位）
}

/** 歌手筛选 area_code：1=华语 2=欧美 3=日本 4=韩国 5=其他 */
const KUGOU_AREA_CODES: Record<number, number> = {
  1001: 1,
  1002: 2,
  1003: 3,
  1004: 4,
}

function base64Decode(str: string): string {
  return CryptoJS.enc.Utf8.stringify(CryptoJS.enc.Base64.parse(str))
}

export class KugouAdapter implements IMusicAdapter {
  readonly source = 'kugou'

  getDisplayName(): string {
    return '酷狗音乐'
  }

  private request<T>(url: string, opts?: { data?: any, header?: Record<string, string> }): Promise<T> {
    return new Promise((resolve, reject) => {
      uni.request({
        url: proxyUrl(url),
        method: 'GET',
        data: opts?.data,
        header: opts?.header,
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

  async search(keyword: string): Promise<MusicSong[]> {
    const data = await this.request<any>(KUGOU_SEARCH_API, {
      data: {
        keyword,
        page: 1,
        pagesize: 30,
        showtype: 1,
        api_ver: 1,
        area_code: 1,
        correct: 1,
        plat: 2,
        tag: 1,
        sver: 5,
        version: 8990,
      },
      header: {
        'User-Agent': 'IPhone-8990-searchSong',
        'UNI-UserAgent': 'iOS11.4-Phone8990-1009-0-WiFi',
      },
    })

    const songs = data?.data?.info
    if (!Array.isArray(songs)) return []

    return songs.map((s: any) => ({
      id: s.hash || '',
      title: s.songname || s.filename || '',
      artist: s.singername || '',
      album: s.album_name || '',
      cover: s.album_id ? `https://imgess.kugou.com/album/${s.album_id}.jpg` : '',
      duration: Math.floor(s.duration || 0),
      source: 'kugou',
    }))
  }

  async getStreamUrl(songId: string): Promise<string> {
    const hash = songId

    try {
      const url = await this.getStreamUrlViaMobile(hash)
      if (url) return url
    }
    catch {}

    try {
      const url = await this.getStreamUrlViaTracker(hash)
      if (url) return url
    }
    catch {}

    try {
      const url = await this.getStreamUrlViaWebapi(hash)
      if (url) return url
    }
    catch {}

    throw new Error('无法获取酷狗播放地址')
  }

  private async getStreamUrlViaMobile(hash: string): Promise<string | null> {
    const data = await this.request<any>('https://m.kugou.com/app/i/getSongInfo.php', {
      data: { cmd: 'playInfo', hash, from: 'mkugou' },
      header: { 'User-Agent': 'IPhone-8990-searchSong' },
    })
    const url = data?.urlHQ || data?.url || data?.urlSQ
    if (typeof url === 'string' && url.startsWith('http'))
      return url.replace(/^http:/, 'https:')
    return null
  }

  private async getStreamUrlViaTracker(hash: string): Promise<string | null> {
    const trackers = [
      {
        url: 'https://trackercdn.kugou.com/i/v2/',
        params: { cdnBackup: 1, behavior: 'download', pid: 1, cmd: 21, appid: 1001, hash },
        signSalt: 'kgcloudv2',
      },
      {
        url: 'https://trackercdnbj.kugou.com/i/v2/',
        params: { cmd: 23, pid: 1, behavior: 'download', hash },
        signSalt: 'kgcloudv2',
      },
      {
        url: 'https://trackercdn.kugou.com/i/',
        params: { cmd: 4, pid: 1, forceDown: 0, vip: 1, hash },
        signSalt: 'kgcloud',
      },
    ]

    for (const tracker of trackers) {
      try {
        const key = CryptoJS.MD5(hash + tracker.signSalt).toString()
        const data = await this.request<any>(tracker.url, {
          data: { ...tracker.params, key },
          header: { 'User-Agent': UA_PC, 'Referer': KUGOU_REFERER },
        })

        let downloadUrl = ''
        const urlData = data?.url
        if (typeof urlData === 'string' && urlData)
          downloadUrl = urlData
        else if (Array.isArray(urlData) && urlData.length > 0)
          downloadUrl = urlData[0]

        if (!downloadUrl) {
          const backupData = data?.backup_url
          if (typeof backupData === 'string' && backupData)
            downloadUrl = backupData
          else if (Array.isArray(backupData) && backupData.length > 0)
            downloadUrl = backupData[0]
        }

        if (downloadUrl && data?.errcode === 0)
          return downloadUrl
      }
      catch {}
    }
    return null
  }

  private async getStreamUrlViaWebapi(hash: string): Promise<string | null> {
    const data = await this.request<any>(KUGOU_PLAY_API, {
      data: {
        r: 'play/getdata',
        hash,
        mid: CryptoJS.MD5(hash).toString().toUpperCase(),
        album_id: '',
        dfid: this.generateDfid(),
        platid: 4,
      },
      header: { 'User-Agent': UA_PC, 'Referer': 'https://www.kugou.com/song/' },
    })
    return data?.data?.play_url || null
  }

  async getLyrics(songId: string): Promise<string> {
    try {
      const searchRes = await this.request<any>(KUGOU_LYRIC_SEARCH_API, {
        data: { ver: 1, man: 'yes', client: 'mobi', keyword: '%20-%20', hash: songId },
      })

      const candidates = searchRes?.candidates
      if (!candidates?.length) return ''

      const { id, accesskey } = candidates[0]
      const downloadRes = await this.request<any>(KUGOU_LYRIC_DOWNLOAD_API, {
        data: { ver: 1, client: 'mobi', id, accesskey, fmt: 'lrc', charset: 'utf8' },
      })

      const content = downloadRes?.content
      if (!content) return ''

      return base64Decode(content)
    }
    catch {
      return ''
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    try {
      const data = await this.request<any>('https://m.kugou.com/app/i/getSongInfo.php', {
        data: { cmd: 'playInfo', hash: id, from: 'mkugou' },
        header: { 'User-Agent': 'IPhone-8990-searchSong' },
      })
      if (!data?.songName)
        return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'kugou' }

      return {
        id,
        title: data.songName || '',
        artist: data.singerName || '',
        album: data.albumName || '',
        cover: data.albumImg ? data.albumImg.replace('{size}', '400') : '',
        duration: Math.floor(data.timeLength || 0),
        source: 'kugou',
      }
    }
    catch {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'kugou' }
    }
  }

  private generateDfid(): string {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    let result = ''
    for (let i = 0; i < 24; i++)
      result += chars[Math.floor(Math.random() * chars.length)]
    return result
  }

  /**
   * Kugou 推荐歌单：mobilecdn special recommend 端点。
   * 端点可能因版本调整而变化，失败时返回 []，由 fallback 链兜底。
   */
  async getHotPlaylists(limit = 12): Promise<MusicPlaylist[]> {
    try {
      const data = await this.request<any>(KUGOU_SPECIAL_RECOMMEND_API, {
        data: { plat: 2, pagesize: limit, page: 1 },
        header: { 'User-Agent': 'IPhone-8990-searchSong' },
      })
      const list = Array.isArray(data?.data?.info) ? data.data.info : []
      return list.slice(0, limit).map((p: any) => ({
        id: String(p.specialid || p.special_id || ''),
        name: p.specialname || p.filename || '',
        cover: p.img || p.simg || p.imgurl || '',
        trackCount: p.songcount || p.playcount || 0,
        source: 'kugou',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * Kugou 榜单歌曲：bangId 走字符串（'hot'/'new'）或数字（直接 rankid）。
   * 不传时默认 hot=666888。
   */
  async getHotSongs(limit = 30, bangId?: number | string): Promise<MusicSong[]> {
    let rankId = KUGOU_RANK_IDS.hot
    if (typeof bangId === 'string' && KUGOU_RANK_IDS[bangId]) rankId = KUGOU_RANK_IDS[bangId]
    else if (typeof bangId === 'number') rankId = bangId
    try {
      const data = await this.request<any>(KUGOU_RANK_SONG_API, {
        data: { rankid: rankId, pagesize: limit, page: 1, platid: 4, version: 8990 },
        header: { 'User-Agent': 'IPhone-8990-searchSong', 'Referer': KUGOU_REFERER },
      })

      const songs = Array.isArray(data?.data?.info) ? data.data.info : []
      return songs.slice(0, limit).map((s: any) => ({
        id: s.hash || '',
        title: s.filename?.split(' - ').slice(1).join(' - ') || s.songname || '',
        artist: s.singername || '',
        album: s.album_name || '',
        cover: s.album_id ? `https://imgess.kugou.com/album/${s.album_id}.jpg` : '',
        duration: Math.floor(s.duration || 0),
        source: 'kugou',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * Kugou 热门歌手：categoryCode 1001-1004 映射到 area_code 1-4（华/欧/日/韩）。
   * 端点 mobilecdn singer list。
   */
  async getHotArtists(limit = 30, categoryCode?: number, offset = 0): Promise<MusicArtist[]> {
    try {
      const areaCode = categoryCode !== undefined ? (KUGOU_AREA_CODES[categoryCode] ?? 1) : 1
      const data = await this.request<any>(KUGOU_SINGER_LIST_API, {
        data: {
          json: true,
          plat: 0,
          pagesize: limit,
          page: Math.floor(offset / Math.max(limit, 1)) + 1,
          area_code: areaCode,
          genre: 0,
          sex: 0,
          sort: 1,
        },
        header: { 'User-Agent': 'IPhone-8990-searchSong' },
      })

      const list = Array.isArray(data?.data?.info) ? data.data.info : []
      return list.slice(0, limit).map((a: any) => ({
        id: String(a.singerid || ''),
        name: a.singername || '',
        avatar: a.imgurl
          ? a.imgurl.replace('{size}', '400').replace('http://', 'https://')
          : '',
        songCount: a.songcount || 0,
        albumCount: a.albumcount || 0,
        source: 'kugou',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * Kugou 歌手热门歌曲：按歌手名搜索后过滤（同 kuwo 兜底思路，
   * 因为酷狗无 native "singer-by-id" 端点）。
   * name 必传。
   */
  async getArtistHotSongs(_id: string, limit = 30, name?: string): Promise<MusicSong[]> {
    if (!name) return []
    try {
      const matched = await this.searchArtistSongsByName(name, limit)
      if (matched.length) return matched
      // 兜底：返回热歌榜 top limit
      return await this.getHotSongs(limit, KUGOU_RANK_IDS.hot)
    }
    catch {
      return []
    }
  }

  private async searchArtistSongsByName(name: string, limit: number): Promise<MusicSong[]> {
    try {
      const results = await this.search(name)
      if (!results.length) return []
      const needle = name.trim()
      return results.filter(s => s.artist === needle || s.artist.split(/[,/]/).some(p => p.trim() === needle)).slice(0, limit)
    }
    catch {
      return []
    }
  }

  /**
   * Kugou 歌单详情：id 是 specialid。
   * mobilecdn special song 端点。
   */
  async getPlaylistSongs(id: string, limit = 100): Promise<MusicSong[]> {
    try {
      const data = await this.request<any>(KUGOU_SPECIAL_SONGLIST_API, {
        data: { specialid: id, plat: 2, page: 1, pagesize: limit, version: 8990 },
        header: { 'User-Agent': 'IPhone-8990-searchSong' },
      })

      const songs = Array.isArray(data?.data?.info) ? data.data.info : []
      return songs.slice(0, limit).map((s: any) => ({
        id: s.hash || '',
        title: s.filename?.split(' - ').slice(1).join(' - ') || s.songname || '',
        artist: s.singername || '',
        album: s.album_name || '',
        cover: s.album_id ? `https://imgess.kugou.com/album/${s.album_id}.jpg` : '',
        duration: Math.floor(s.duration || 0),
        source: 'kugou',
      }))
    }
    catch {
      return []
    }
  }
}
