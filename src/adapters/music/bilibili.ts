import { http, type HttpResponse } from '@/api/http'
import { BILI_HEADERS, signedGet } from '@/utils/wbi-sign'
import type { IMusicAdapter, MusicSong } from './types'

const BILIBILI_VIEW_API = 'https://api.bilibili.com/x/web-interface/view'
const BILIBILI_PLAY_REFERER = 'https://www.bilibili.com'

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

interface BiliVideoView {
  bvid?: string
  title?: string
  pic?: string
  duration?: number
  owner?: { name?: string }
  cid?: number
  pages?: { cid: number }[]
}

interface BiliSearchResult {
  bvid?: string
  title?: string
  author?: string
  pic?: string
  duration?: string
}

export class BilibiliAdapter implements IMusicAdapter {
  readonly source = 'bilibili'

  getDisplayName(): string {
    return 'B站音乐'
  }

  async search(keyword: string): Promise<MusicSong[]> {
    const { data } = await signedGet<any>(
      'https://api.bilibili.com/x/web-interface/wbi/search/type',
      {
        keyword,
        search_type: 'video', // B 站 type=video 端点支持音乐搜索（综合排序下音乐类目靠前）
        page: 1,
        page_size: 30,
      },
    )

    const results = data?.data?.result
    if (!Array.isArray(results)) return []

    return results.map((item: BiliSearchResult) => {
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

    const { data } = await signedGet<any>(
      'https://api.bilibili.com/x/player/wbi/playurl',
      {
        bvid: songId,
        cid,
        fnval: 16, // DASH 格式
        fourk: 1,
      },
    )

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
      const { data } = await http<any>({
        url: `${BILIBILI_VIEW_API}?bvid=${id}`,
        headers: BILI_HEADERS,
      })

      const d: BiliVideoView | undefined = data?.data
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
    // view 端点本身不需要 wbi 签名（带 ?bvid= 是简单 GET），但需带通用 headers 走 proxy
    const resp: HttpResponse<any> = await http<any>({
      url: `${BILIBILI_VIEW_API}?bvid=${bvid}`,
      headers: BILI_HEADERS,
    })
    const cid = resp.data?.data?.cid
    if (!cid)
      throw new Error(`无法获取视频 ${bvid} 的 cid`)
    return cid
  }
}
