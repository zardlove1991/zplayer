import type { IMusicAdapter, MusicSong } from './types'
import { UA_PC } from './types'

const BILIBILI_SEARCH_API = 'https://api.bilibili.com/x/web-interface/search/type'
const BILIBILI_VIEW_API = 'https://api.bilibili.com/x/web-interface/view'
const BILIBILI_PLAYURL_API = 'https://api.bilibili.com/x/player/playurl'
const BILIBILI_SEARCH_REFERER = 'https://search.bilibili.com/'
const BILIBILI_PLAY_REFERER = 'https://www.bilibili.com'

function proxyUrl(url: string): string {
  // #ifdef H5
  return `/__proxy/${url}`
  // #endif
  // #ifndef H5
  return url
  // #endif
}

function stripHtmlTags(str: string): string {
  return str.replace(/<[^>]*>/g, '')
}

function parseDuration(duration: string): number {
  if (!duration) return 0
  const parts = duration.split(':').map(Number)
  if (parts.length === 2)
    return (parts[0] || 0) * 60 + (parts[1] || 0)
  if (parts.length === 3)
    return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0)
  return 0
}

export class BilibiliAdapter implements IMusicAdapter {
  readonly source = 'bilibili'

  getDisplayName(): string {
    return 'B站音乐'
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
    const data = await this.request<any>(BILIBILI_SEARCH_API, {
      data: {
        keyword,
        search_type: 1,
        page: 1,
        page_size: 30,
      },
      header: {
        'User-Agent': UA_PC,
        'Referer': BILIBILI_SEARCH_REFERER,
      },
    })

    const results = data?.data?.result
    if (!Array.isArray(results)) return []

    return results.map((item: any) => {
      let cover = item.pic || ''
      if (cover && !cover.startsWith('http'))
        cover = `https:${cover}`

      return {
        id: item.bvid || '',
        title: stripHtmlTags(item.title || ''),
        artist: item.author || '',
        album: item.bvid || '',
        cover,
        duration: parseDuration(item.duration || ''),
        source: 'bilibili',
      }
    })
  }

  async getStreamUrl(songId: string): Promise<string> {
    const cid = await this.getCid(songId)

    const data = await this.request<any>(BILIBILI_PLAYURL_API, {
      data: {
        bvid: songId,
        cid,
        fnval: 16,
        fourk: 1,
      },
      header: {
        'User-Agent': UA_PC,
        'Referer': BILIBILI_PLAY_REFERER,
      },
    })

    const dash = data?.data?.dash
    if (!dash?.audio?.length)
      throw new Error('无法获取B站播放地址')

    return dash.audio[0].baseUrl
  }

  async getLyrics(_songId: string): Promise<string> {
    return ''
  }

  async getSongById(id: string): Promise<MusicSong> {
    try {
      const data = await this.request<any>(BILIBILI_VIEW_API, {
        data: { bvid: id },
        header: { 'User-Agent': UA_PC, 'Referer': BILIBILI_PLAY_REFERER },
      })

      const d = data?.data
      if (!d)
        return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'bilibili' }

      let cover = d.pic || ''
      if (cover && !cover.startsWith('http'))
        cover = `https:${cover}`

      return {
        id: d.bvid || id,
        title: d.title || '',
        artist: d.owner?.name || '',
        album: d.bvid || '',
        cover,
        duration: Math.floor(d.duration || 0),
        source: 'bilibili',
      }
    }
    catch {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'bilibili' }
    }
  }

  private async getCid(bvid: string): Promise<number> {
    const data = await this.request<any>(BILIBILI_VIEW_API, {
      data: { bvid },
      header: { 'User-Agent': UA_PC, 'Referer': BILIBILI_PLAY_REFERER },
    })
    const cid = data?.data?.cid
    if (!cid)
      throw new Error(`无法获取视频 ${bvid} 的 cid`)
    return cid
  }
}
