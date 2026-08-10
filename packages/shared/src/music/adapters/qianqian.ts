import CryptoJS from 'crypto-js'
import type { MusicSong, MusicQuality, LyricData, SearchResult } from './types'
import { UA_PC } from './types'
import { MusicAdapterBase } from './base'

const QIANQIAN_APPID = 16073360
const QIANQIAN_APPKEY = '04257a6c7168f0b6104acaf59b3f2cfc6bfe8a33b079872ed07e5fefc0c4b29b08b28688a26d40'
const QIANQIAN_SECRET = '0b50b02fd0d73a9c4c8c3a781c30845f'
const QIANQIAN_REFERER = 'https://music.taihe.com/'
const QIANQIAN_SEARCH_API = 'https://music.91q.com/v1/search'
const QIANQIAN_TRACKLINK_API = 'https://music.91q.com/v1/song/tracklink'
const QIANQIAN_LYRIC_API = 'https://music.91q.com/v1/song/lyric'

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

export class QianqianAdapter extends MusicAdapterBase {
  readonly source = 'qianqian'

  getDisplayName(): string {
    return '千千音乐'
  }

  private signedParams(params: Record<string, string | number>): Record<string, string | number> {
    const { sign, timestamp } = createSign({ ...params, appkey: QIANQIAN_APPKEY })
    return { ...params, appid: QIANQIAN_APPID, appkey: QIANQIAN_APPKEY, timestamp, sign }
  }

  async search(keyword: string): Promise<MusicSong[]> {
    const data = await this.get<any>(QIANQIAN_SEARCH_API, {
      params: this.signedParams({ word: keyword, type: 1, pageNo: 1, pageSize: 30 }),
      headers: { 'User-Agent': UA_PC, 'Referer': QIANQIAN_REFERER },
    })

    const songs = data?.data?.typeTrack
    if (!Array.isArray(songs)) return []

    return songs.map((s: any) => this.parseSearchSong(s))
  }

  async searchPage(keyword: string, page: number): Promise<SearchResult> {
    const pageSize = 30
    const data = await this.get<any>(QIANQIAN_SEARCH_API, {
      params: this.signedParams({ word: keyword, type: 1, pageNo: page, pageSize }),
      headers: { 'User-Agent': UA_PC, 'Referer': QIANQIAN_REFERER },
    })

    const songs = data?.data?.typeTrack
    if (!Array.isArray(songs)) return { songs: [], isEnd: true }
    const total = Number(data?.data?.total || 0)
    return {
      songs: songs.map((s: any) => this.parseSearchSong(s)),
      isEnd: total > 0 ? page * pageSize >= total : songs.length < pageSize,
    }
  }

  private parseSearchSong(s: any): MusicSong {
    return {
      id: String(s.TSID || s.id || ''),
      title: s.title || '',
      artist: Array.isArray(s.artist)
        ? s.artist.map((a: any) => a.name).join(',')
        : (s.artistName || ''),
      album: s.albumTitle || '',
      cover: s.pic || s.albumPic || '',
      duration: parseDuration(s.duration),
      source: 'qianqian',
    }
  }

  async getStreamUrl(songId: string, _quality?: MusicQuality): Promise<string> {
    const data = await this.get<any>(QIANQIAN_TRACKLINK_API, {
      params: this.signedParams({ TSID: songId }),
      headers: { 'User-Agent': UA_PC, 'Referer': QIANQIAN_REFERER },
    })

    const d = data?.data
    if (d?.path) return d.path
    if (d?.url) return d.url

    throw new Error('无法获取千千音乐播放地址')
  }

  async getLyrics(songId: string): Promise<LyricData> {
    try {
      const data = await this.get<any>(QIANQIAN_LYRIC_API, {
        params: this.signedParams({ TSID: songId }),
        headers: { 'User-Agent': UA_PC, 'Referer': QIANQIAN_REFERER },
      })

      const d = data?.data
      if (d?.lrcContent) return { rawLrc: d.lrcContent }

      if (Array.isArray(d?.lrclist)) {
        const rawLrc = d.lrclist.map((item: any) => {
          const secs = parseFloat(item.time || 0)
          const m = Math.floor(secs / 60)
          const s = Math.floor(secs) % 60
          const ms = Math.floor((secs - Math.floor(secs)) * 100)
          return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}]${item.lineLyric || ''}`
        }).join('\n')
        return { rawLrc }
      }
      return { rawLrc: '' }
    }
    catch {
      return { rawLrc: '' }
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    try {
      const data = await this.get<any>(QIANQIAN_TRACKLINK_API, {
        params: this.signedParams({ TSID: id }),
        headers: { 'User-Agent': UA_PC, 'Referer': QIANQIAN_REFERER },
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
