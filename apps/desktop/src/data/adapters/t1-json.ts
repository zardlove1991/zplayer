import { http } from '@/api/http'
import { cleanDesc } from '@/utils'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'

export class T1JsonAdapter implements ICmsAdapter {
  private api: string
  private playUrl: string
  private excludedCategories: string[]

  constructor(url: string, options?: { playUrl?: string, categories?: string[] }) {
    this.api = url
    this.playUrl = options?.playUrl || ''
    this.excludedCategories = options?.categories || []
  }

  async getCategories(): Promise<CmsCategory[]> {
    let resp: any
    try {
      const { data } = await http({ url: this.api, params: { ac: 'class' } })
      resp = data
    } catch {
      const { data } = await http({ url: this.api })
      resp = data
    }

    // 标准格式：{ class: [{ type_id, type_name }] }
    if (Array.isArray(resp?.class)) {
      return resp.class
        .map((item: any) => ({
          id: String(item.type_id ?? '').trim(),
          name: item.type_name?.toString().trim() ?? '',
        }))
        .filter((item: any, index: number, self: any[]) =>
          item.id
          && item.name
          && !this.excludedCategories.includes(item.name)
          && self.findIndex(other => other.id === item.id) === index,
        )
    }

    // 兼容：某些源不支持 ac=class，返回 { list: [{ type_id, type_name }] } 视频列表格式
    // 从视频列表提取去重分类
    if (Array.isArray(resp?.list)) {
      const catMap = new Map<string, string>()
      for (const v of resp.list) {
        const id = String(v.type_id ?? '').trim()
        const name = (v.type_name ?? '').toString().trim()
        if (id && name && !catMap.has(id)) catMap.set(id, name)
      }
      return Array.from(catMap.entries()).map(([id, name]) => ({ id, name }))
    }

    return []
  }

  async getVideoList(tid: string, page: number, filters?: Record<string, any>): Promise<CmsVideoList> {
    const { data: resp } = await http({
      url: this.api,
      params: { ac: 'videolist', t: tid, pg: page, ...filters },
    })

    return this.parseVideoList(resp, page)
  }

  async getVideoDetail(id: string): Promise<CmsVideoDetail> {
    const { data: resp } = await http({
      url: this.api,
      params: { ac: 'detail', ids: id },
    })

    const rawList = Array.isArray(resp?.list) ? resp.list : []
    const v = rawList[0]
    if (!v) throw new Error('Video not found')

    const { playFlags, playUrls } = this.parsePlayInfo(v.vod_play_from, v.vod_play_url)

    return {
      id: String(v.vod_id ?? ''),
      name: v.vod_name ?? '',
      pic: v.vod_pic ?? '',
      type: v.type_name ?? '',
      year: String(v.vod_year ?? ''),
      area: v.vod_area ?? '',
      actor: v.vod_actor ?? '',
      director: v.vod_director ?? '',
      desc: cleanDesc(v.vod_blurb ?? v.vod_content ?? ''),
      last: v.vod_remarks ?? '',
      playFlags,
      playUrls,
    }
  }

  async getPlayUrl(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]> {
    if (/\.(?:m3u8|mp4|mpd|flv|mkv)/.test(playUrl)) {
      return [{ url: playUrl }]
    }

    if (this.playUrl.startsWith('json:')) {
      const purl = this.playUrl.replace('json:', '') + playUrl
      const { data: resp } = await http({ url: purl })
      try {
        const url = resp?.url || ''
        return [{ url }]
      } catch {
        return [{ url: playUrl }]
      }
    }

    // Try to resolve share/parse URLs by fetching the page and extracting stream URL
    if (/^https?:\/\//.test(playUrl)) {
      try {
        const resolved = await this.resolveShareUrl(playUrl)
        if (resolved) return [{ url: resolved }]
      } catch {}
    }

    return [{ url: this.playUrl + playUrl }]
  }

  private async resolveShareUrl(shareUrl: string): Promise<string | null> {
    try {
      // 分享页按 Accept 头区分返回内容：不带 text/html 时 nginx 返回空 body，
      // 带浏览器 Accept + UA 才返回含 const url = "..." 的完整页面。
      const { data: html } = await http({
        url: shareUrl,
        headers: {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
        },
      })
      const htmlStr = typeof html === 'string' ? html : JSON.stringify(html)

      // Extract `const url = "..."` or `var url = "..."` from page script
      const match = htmlStr.match(/(?:const|var|let)\s+url\s*=\s*["']([^"']+)["']/)
      if (match?.[1] && /\.(m3u8|mp4|flv)/.test(match[1])) {
        let streamUrl = match[1]
        if (streamUrl.startsWith('/')) {
          const base = shareUrl.replace(/^(https?:\/\/[^/]+).*/, '$1')
          streamUrl = base + streamUrl
        }
        return streamUrl
      }
    } catch {}
    return null
  }

  async search(keyword: string, page: number): Promise<CmsVideoList> {
    const { data: resp } = await http({
      url: this.api,
      params: { ac: 'videolist', wd: keyword, pg: page },
    })

    return this.parseVideoList(resp, page)
  }

  private parseVideoList(resp: any, fallbackPage: number): CmsVideoList {
    let rawList = Array.isArray(resp?.list) ? resp.list : []

    // If no pic, fetch detail
    if (rawList.length && !rawList[0]?.vod_pic) {
      // For simplicity on mobile, skip detail enrichment in list queries
    }

    const list = rawList
      .map((v: any) => ({
        id: String(v.vod_id ?? ''),
        name: v.vod_name ?? '',
        pic: v.vod_pic ?? '',
        type: '',
        year: '',
        area: '',
        actor: '',
        director: '',
        desc: cleanDesc(v.vod_blurb ?? ''),
        last: v.vod_remarks ?? '',
      }))
      .filter((v: any) => v.id)

    return {
      page: Number(resp?.page) || fallbackPage,
      pageCount: Number(resp?.pagecount) || 0,
      total: Number(resp?.total) || 0,
      list,
    }
  }

  private parsePlayInfo(playFrom: string, playUrl: string): { playFlags: string[], playUrls: string[][] } {
    const flags = (playFrom || '').split('$$$').filter(Boolean)
    const urls = (playUrl || '').split('$$$').filter(Boolean)

    const playFlags: string[] = []
    const playUrls: string[][] = []

    flags.forEach((flag, i) => {
      playFlags.push(flag.trim())
      const episodes = (urls[i] || '').split('#').filter(Boolean)
      playUrls.push(episodes)
    })

    return { playFlags, playUrls }
  }
}
