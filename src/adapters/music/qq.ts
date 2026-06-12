import CryptoJS from 'crypto-js'
import type { IMusicAdapter, MusicSong } from './types'
import { UA_PC } from './types'

const QQ_SEARCH_REFERER = 'http://m.y.qq.com'
const QQ_DOWNLOAD_REFERER = 'http://y.qq.com'
const QQ_REFERER = 'https://y.qq.com/'
const QQ_SEARCH_API = 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp'
const QQ_MUSICU_API = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const QQ_LYRIC_API = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg'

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

export class QqAdapter implements IMusicAdapter {
  readonly source = 'qq'

  getDisplayName(): string {
    return 'QQ音乐'
  }

  private request<T>(url: string, opts?: { data?: any, header?: Record<string, string>, method?: string }): Promise<T> {
    return new Promise((resolve, reject) => {
      uni.request({
        url: proxyUrl(url),
        method: (opts?.method || 'GET') as any,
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
    const data = await this.request<any>(QQ_SEARCH_API, {
      data: {
        w: keyword,
        format: 'json',
        p: 1,
        n: 30,
        cr: 1,
        g_tk: 5381,
        t: 0,
      },
      header: {
        'User-Agent': UA_PC,
        'Referer': QQ_SEARCH_REFERER,
      },
    })

    const songs = data?.data?.song?.list
    if (!Array.isArray(songs)) return []

    return songs.map((s: any) => ({
      id: s.songmid || String(s.songid),
      title: s.songname || '',
      artist: s.singer?.map((a: any) => a.name).join(',') || '',
      album: s.albumname || '',
      cover: s.albummid
        ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${s.albummid}.jpg`
        : '',
      duration: Math.floor(s.interval || 0),
      source: 'qq',
    }))
  }

  async getStreamUrl(songId: string): Promise<string> {
    const songmid = songId
    const guid = String(Math.floor(Math.random() * 9000000000) + 1000000000)

    const qualityChain = [
      { prefix: 'M800', ext: 'mp3' },
      { prefix: 'M500', ext: 'mp3' },
    ]

    const filenames: string[] = []
    const songmids: string[] = []
    const songtypes: number[] = []

    for (const { prefix, ext } of qualityChain) {
      filenames.push(`${prefix}${songmid}${songmid}.${ext}`)
      songmids.push(songmid)
      songtypes.push(0)
    }

    const requestData = {
      comm: {
        cv: 4747474,
        ct: 24,
        format: 'json',
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        notice: 0,
        platform: 'yqq.json',
        needNewCode: 1,
        uin: 0,
      },
      req_1: {
        module: 'music.vkey.GetVkey',
        method: 'UrlGetVkey',
        param: {
          guid,
          songmid: songmids,
          songtype: songtypes,
          uin: '0',
          loginflag: 0,
          platform: '20',
          filename: filenames,
        },
      },
    }

    const data = await this.request<any>(QQ_MUSICU_API, {
      method: 'POST',
      data: requestData,
      header: {
        'User-Agent': UA_PC,
        'Referer': QQ_DOWNLOAD_REFERER,
        'Content-Type': 'application/json',
      },
    })

    const midUrlInfo = data?.req_1?.data?.midurlinfo
    if (!midUrlInfo)
      throw new Error('无法获取QQ音乐播放地址')

    for (const expectedFilename of filenames) {
      for (const info of midUrlInfo) {
        if (info.filename === expectedFilename && info.purl)
          return `https://ws.stream.qqmusic.qq.com/${info.purl}`
      }
    }

    throw new Error('无法获取QQ音乐播放地址，该歌曲可能需要 VIP 或受版权保护')
  }

  async getLyrics(songId: string): Promise<string> {
    try {
      const data = await this.request<any>(QQ_LYRIC_API, {
        data: {
          songmid: songId,
          pcachetime: Date.now(),
          g_tk: 5381,
          loginUin: 0,
          hostUin: 0,
          inCharset: 'utf8',
          outCharset: 'utf-8',
          notice: 0,
          platform: 'yqq',
          needNewCode: 0,
          format: 'json',
        },
        header: { 'User-Agent': UA_PC, 'Referer': QQ_REFERER },
      })

      const lyricBase64 = data?.lyric
      if (!lyricBase64) return ''
      return base64Decode(lyricBase64)
    }
    catch {
      return ''
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    try {
      const reqData = {
        comm: { ct: 19, cv: 1859, uin: '0' },
        req: {
          module: 'music.pf_song_detail_svr',
          method: 'get_song_detail_yqq',
          param: { song_mid: id },
        },
      }

      const data = await this.request<any>(QQ_MUSICU_API, {
        data: { format: 'json', data: JSON.stringify(reqData) },
        header: { 'User-Agent': UA_PC, 'Referer': QQ_REFERER },
      })

      const track = data?.req?.data?.track_info
      if (!track)
        return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'qq' }

      return {
        id: track.mid || id,
        title: track.name || '',
        artist: track.singer?.map((a: any) => a.name).join(',') || '',
        album: track.album?.name || '',
        cover: track.album?.mid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${track.album.mid}.jpg`
          : '',
        duration: Math.floor(track.interval || 0),
        source: 'qq',
      }
    }
    catch {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'qq' }
    }
  }
}
