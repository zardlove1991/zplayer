import { http } from '@zplayer/shared/core'
import { cleanDesc } from '@zplayer/shared/core'
import { fullCmsCapabilities, normalizeScore, normalizeDoubanId } from './types'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'

function buildUrl(base: string, path: string): string {
  const origin = base.replace(/\/+$/, '')
  return `${origin}${path}`
}

export class T4CatvodAdapter implements ICmsAdapter {
  readonly capabilities = fullCmsCapabilities()
  private api: string

  constructor(url: string) {
    this.api = url
  }

  async getCategories(): Promise<CmsCategory[]> {
    const { data: resp } = await http({ url: buildUrl(this.api, '/home'), method: 'POST', data: {} })

    const rawClassList = Array.isArray(resp?.class) ? resp.class : []
    return rawClassList
      .map((item: any) => ({
        id: String(item.type_id ?? '').trim(),
        name: item.type_name?.toString().trim() ?? '',
      }))
      .filter((item: any, index: number, self: any[]) =>
        item.id && item.name && self.findIndex(o => o.id === item.id) === index,
      )
  }

  async getVideoList(tid: string, page: number, filters?: Record<string, any>): Promise<CmsVideoList> {
    const { data: resp } = await http({
      url: buildUrl(this.api, '/category'),
      method: 'POST',
      data: { id: tid, page, filters: filters || {} },
    })

    return this.parseList(resp, page)
  }

  async getVideoDetail(id: string): Promise<CmsVideoDetail> {
    const { data: resp } = await http({
      url: buildUrl(this.api, '/detail'),
      method: 'POST',
      data: { id },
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
    const { data: resp } = await http({
      url: buildUrl(this.api, '/play'),
      method: 'POST',
      data: { flag: playFlag, id: playUrl },
    })

    const url = resp?.url?.startsWith('js2p')
      ? (resp.url.match(/\/proxy\/[^/]+\/([^/]+)/) || [])?.[1] || ''
      : resp?.url || ''

    const headers = resp?.header || resp?.headers || {}
    return [{ url, header: headers }]
  }

  async search(keyword: string, page: number): Promise<CmsVideoList> {
    const { data: resp } = await http({
      url: buildUrl(this.api, '/search'),
      method: 'POST',
      data: { wd: keyword, pg: page },
    })

    return this.parseList(resp, page)
  }

  private parseList(resp: any, fallbackPage: number): CmsVideoList {
    const rawList = Array.isArray(resp?.list) ? resp.list : []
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
      pageCount: Number(resp?.pagecount) || (list.length ? 1 : 0),
      total: Number(resp?.total) || list.length,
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
