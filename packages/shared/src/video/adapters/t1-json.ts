import { http } from '@zplayer/shared/core'
import { cleanDesc } from '@zplayer/shared/core'
import { fullCmsCapabilities, normalizeScore, normalizeDoubanId } from './types'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'

export class T1JsonAdapter implements ICmsAdapter {
  readonly capabilities = fullCmsCapabilities()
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

    const rawClassList = Array.isArray(resp?.class) ? resp.class : []
    return rawClassList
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
      updateTime: Number(v.vod_time) || undefined,
      score: normalizeScore(v.vod_score),
      doubanScore: normalizeScore(v.vod_douban_score),
      doubanId: normalizeDoubanId(v.vod_douban_id ?? v.doubanId),
      originName: v.vod_en ?? '',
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
      // resp 无 url 字段(源改版/非 JSON 响应)时兜底用原 playUrl,而不是静默返回空地址
      // (2026-09 审计 2.3.3:原 try/catch 包的是纯可选链访问,不可能 throw,是死代码)
      return [{ url: resp?.url || playUrl }]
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
      const { data: html } = await http({ url: shareUrl })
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
        updateTime: Number(v.vod_time) || undefined,
        score: normalizeScore(v.vod_score),
        doubanScore: normalizeScore(v.vod_douban_score),
        doubanId: normalizeDoubanId(v.vod_douban_id ?? v.doubanId),
        originName: v.vod_en ?? '',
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
