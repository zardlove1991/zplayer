import { http } from '@zplayer/shared/core'
import { BILI_HEADERS, signedGet } from '@zplayer/shared/core'
import type { IMusicAdapter, MusicSong, MusicQuality, LyricData, SearchResult } from './types'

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
  pages?: BiliVideoPage[]
}

interface BiliVideoPage {
  cid: number
  page: number
  part: string
  duration: number
}

interface BiliSearchResult {
  bvid?: string
  title?: string
  author?: string
  pic?: string
  duration?: string
}

/**
 * 拆 bvid/cid 复合 id（"BVxxx:12345" → {bvid, cid}）。
 * 不含 ":" 的视为纯 bvid（合集项），cid 为 undefined。
 */
function parseSongId(songId: string): { bvid: string, cid?: number } {
  const idx = songId.indexOf(':')
  if (idx < 0) return { bvid: songId }
  return {
    bvid: songId.slice(0, idx),
    cid: Number(songId.slice(idx + 1)) || undefined,
  }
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
      return this.parseSearchItem(item, cover)
    })
  }

  async searchPage(keyword: string, page: number): Promise<SearchResult> {
    const page_size = 30
    const { data } = await signedGet<any>(
      'https://api.bilibili.com/x/web-interface/wbi/search/type',
      {
        keyword,
        search_type: 'video',
        page,
        page_size,
      },
    )

    const results = data?.data?.result
    if (!Array.isArray(results)) return { songs: [], isEnd: true }
    const total = Number(data?.data?.page?.count || 0)
    const songs = results.map((item: BiliSearchResult) => {
      let cover = item.pic || ''
      if (cover && !cover.startsWith('http'))
        cover = `https:${cover}`
      return this.parseSearchItem(item, cover)
    })
    return {
      songs,
      isEnd: total > 0 ? page * page_size >= total : songs.length < page_size,
    }
  }

  private parseSearchItem(item: BiliSearchResult, cover: string): MusicSong {
    return {
      id: item.bvid || '',
      title: stripHtmlTags(item.title || ''),
      artist: item.author || '',
      album: item.bvid || '',
      cover,
      duration: parseDuration(item.duration || ''),
      source: 'bilibili',
      isCollection: true,
    }
  }

  async getStreamUrl(songId: string, _quality?: MusicQuality): Promise<string> {
    const { bvid, cid: parsedCid } = parseSongId(songId)
    // 合集项（id 无 cid 后缀）必须先经详情页拆出分P 后再传 "bvid:cid" 进来；
    // 这里兜底用 view API 的首个 cid，但正常路径不应走到这一步。
    const cid = parsedCid ?? await this.getFirstCid(bvid)

    const { data } = await signedGet<any>(
      'https://api.bilibili.com/x/player/wbi/playurl',
      {
        bvid,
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

  async getLyrics(_songId: string): Promise<LyricData> {
    return { rawLrc: '' }
  }

  async getSongById(id: string): Promise<MusicSong> {
    try {
      const view = await this.fetchView(id)
      if (!view)
        return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'bilibili', isCollection: true }

      const pageCount = view.pages?.length || 0
      return {
        id: view.bvid || id,
        title: view.title || '',
        artist: view.owner?.name || '',
        album: view.bvid || '',
        cover: this.normalizeCover(view.pic),
        // 合集项：duration 取 P1 时长（比总时长更贴近"首首歌"的预期）
        duration: pageCount > 0 ? (view.pages![0].duration || 0) : Math.floor(view.duration || 0),
        source: 'bilibili',
        isCollection: true,
        pageCount,
      }
    }
    catch {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'bilibili', isCollection: true }
    }
  }

  /**
   * 拆合集为分P：拉 view API 取 pages，每项生成 MusicSong，
   * id 形如 "bvid:cid"，可直接传给 getStreamUrl。
   */
  async getSongParts(id: string): Promise<MusicSong[]> {
    const view = await this.fetchView(id)
    if (!view?.pages?.length) return []
    const bvid = view.bvid || id
    const cover = this.normalizeCover(view.pic)
    const artist = view.owner?.name || ''

    return view.pages.map((p) => {
      // part 通常是「歌名 (1)」这种带尾标的形式，做一次剥离便于列表展示
      const rawPart = (p.part || `P${p.page}`).trim()
      const title = rawPart.replace(/\s*\(\d+\)\s*$/, '')
      return {
        id: `${bvid}:${p.cid}`,
        title,
        artist,
        album: view.title || bvid,
        cover,
        duration: p.duration || 0,
        source: 'bilibili',
      }
    })
  }

  private normalizeCover(pic?: string): string {
    if (!pic) return ''
    return pic.startsWith('http') ? pic : `https:${pic}`
  }

  private async fetchView(bvid: string): Promise<BiliVideoView | null> {
    try {
      const { data } = await http<any>({
        url: `${BILIBILI_VIEW_API}?bvid=${bvid}`,
        headers: BILI_HEADERS,
      })
      return (data?.data as BiliVideoView) || null
    }
    catch {
      return null
    }
  }

  private async getFirstCid(bvid: string): Promise<number> {
    const view = await this.fetchView(bvid)
    if (!view?.cid)
      throw new Error(`无法获取视频 ${bvid} 的 cid`)
    return view.cid
  }
}
