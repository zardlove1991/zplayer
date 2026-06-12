import CryptoJS from 'crypto-js'
import type { IMusicAdapter, MusicSong } from './types'
import { UA_PC } from './types'

const KUGOU_REFERER = 'https://www.kugou.com/'
const KUGOU_SEARCH_API = 'http://mobilecdn.kugou.com/api/v3/search/song'
const KUGOU_PLAY_API = 'https://wwwapi.kugou.com/yy/index.php'
const KUGOU_LYRIC_SEARCH_API = 'http://krcs.kugou.com/search'
const KUGOU_LYRIC_DOWNLOAD_API = 'http://lyrics.kugou.com/download'

function proxyUrl(url: string): string {
  // #ifdef H5
  return `/__proxy/${url}`
  // #endif
  // #ifndef H5
  return url
  // #endif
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
    const data = await this.request<any>('http://m.kugou.com/app/i/getSongInfo.php', {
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
        url: 'http://trackercdnbj.kugou.com/i/v2/',
        params: { cmd: 23, pid: 1, behavior: 'download', hash },
        signSalt: 'kgcloudv2',
      },
      {
        url: 'http://trackercdn.kugou.com/i/',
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
      const data = await this.request<any>('http://m.kugou.com/app/i/getSongInfo.php', {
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
}
