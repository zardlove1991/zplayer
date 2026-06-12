import CryptoJS from 'crypto-js'
import type { IMusicAdapter, MusicSong } from './types'
import { UA_PC } from './types'

const QIANQIAN_APPID = 16073360
const QIANQIAN_APPKEY = '04257a6c7168f0b6104acaf59b3f2cfc6bfe8a33b079872ed07e5fefc0c4b29b08b28688a26d40'
const QIANQIAN_SECRET = '0b50b02fd0d73a9c4c8c3a781c30845f'
const QIANQIAN_REFERER = 'https://music.taihe.com/'
const QIANQIAN_SEARCH_API = 'https://music.91q.com/v1/search'
const QIANQIAN_TRACKLINK_API = 'https://music.91q.com/v1/song/tracklink'
const QIANQIAN_LYRIC_API = 'https://music.91q.com/v1/song/lyric'

function proxyUrl(url: string): string {
  // #ifdef H5
  return `/__proxy/${url}`
  // #endif
  // #ifndef H5
  return url
  // #endif
}

function parseDuration(duration: any): number {
  if (typeof duration === 'number')
    return Math.floor(duration)
  if (typeof duration === 'string') {
    if (duration.includes(':')) {
      const parts = duration.split(':').map(Number)
      if (parts.length === 2) return parts[0] * 60 + parts[1]
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
    }
    const parsed = Number.parseInt(duration, 10)
    if (!Number.isNaN(parsed)) return parsed
  }
  return 0
}

function createSign(params: Record<string, string | number>): { sign: string, timestamp: number } {
  const timestamp = Math.floor(Date.now() / 1000)
  const allParams: Record<string, string | number> = { ...params, appid: QIANQIAN_APPID, timestamp }
  const keys = Object.keys(allParams).sort()
  const query = keys.map(k => `${k}=${allParams[k]}`).join('&')
  const sign = CryptoJS.MD5(query + QIANQIAN_SECRET).toString()
  return { sign, timestamp }
}

export class QianqianAdapter implements IMusicAdapter {
  readonly source = 'qianqian'

  getDisplayName(): string {
    return '千千音乐'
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

  private signedParams(params: Record<string, string | number>): Record<string, string | number> {
    const { sign, timestamp } = createSign({ ...params, appkey: QIANQIAN_APPKEY })
    return { ...params, appid: QIANQIAN_APPID, appkey: QIANQIAN_APPKEY, timestamp, sign }
  }

  async search(keyword: string): Promise<MusicSong[]> {
    const data = await this.request<any>(QIANQIAN_SEARCH_API, {
      data: this.signedParams({ word: keyword, type: 1, pageNo: 1, pageSize: 30 }),
      header: { 'User-Agent': UA_PC, 'Referer': QIANQIAN_REFERER },
    })

    const songs = data?.data?.typeTrack
    if (!Array.isArray(songs)) return []

    return songs.map((s: any) => ({
      id: String(s.TSID || s.id || ''),
      title: s.title || '',
      artist: Array.isArray(s.artist)
        ? s.artist.map((a: any) => a.name).join(',')
        : (s.artistName || ''),
      album: s.albumTitle || '',
      cover: s.pic || s.albumPic || '',
      duration: parseDuration(s.duration),
      source: 'qianqian',
    }))
  }

  async getStreamUrl(songId: string): Promise<string> {
    const data = await this.request<any>(QIANQIAN_TRACKLINK_API, {
      data: this.signedParams({ TSID: songId }),
      header: { 'User-Agent': UA_PC, 'Referer': QIANQIAN_REFERER },
    })

    const d = data?.data
    if (d?.path) return d.path
    if (d?.url) return d.url

    throw new Error('无法获取千千音乐播放地址')
  }

  async getLyrics(songId: string): Promise<string> {
    try {
      const data = await this.request<any>(QIANQIAN_LYRIC_API, {
        data: this.signedParams({ TSID: songId }),
        header: { 'User-Agent': UA_PC, 'Referer': QIANQIAN_REFERER },
      })

      const d = data?.data
      if (d?.lrcContent) return d.lrcContent

      if (Array.isArray(d?.lrclist)) {
        return d.lrclist.map((item: any) => {
          const secs = parseFloat(item.time || 0)
          const m = Math.floor(secs / 60)
          const s = Math.floor(secs) % 60
          const ms = Math.floor((secs - Math.floor(secs)) * 100)
          return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}]${item.lineLyric || ''}`
        }).join('\n')
      }
      return ''
    }
    catch {
      return ''
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    try {
      const data = await this.request<any>(QIANQIAN_TRACKLINK_API, {
        data: this.signedParams({ TSID: id }),
        header: { 'User-Agent': UA_PC, 'Referer': QIANQIAN_REFERER },
      })

      const d = data?.data
      if (!d)
        return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'qianqian' }

      return {
        id: String(id),
        title: d.title || '',
        artist: Array.isArray(d.artist)
          ? d.artist.map((a: any) => a.name).join(',')
          : (d.artistName || ''),
        album: d.albumTitle || '',
        cover: d.pic || d.albumPic || '',
        duration: parseDuration(d.duration),
        source: 'qianqian',
      }
    }
    catch {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'qianqian' }
    }
  }
}
