import { http } from '@zplayer/shared/core'
import { cleanDesc } from '@zplayer/shared/core'
import { fullCmsCapabilities, normalizeScore, normalizeDoubanId } from './types'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'
import { XMLParser } from 'fast-xml-parser'

const xmlOptions = {
  trimValues: true,
  textNodeName: '$text',
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseAttributeValue: true,
}
const parser = new XMLParser(xmlOptions)

export class T0XmlAdapter implements ICmsAdapter {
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
    let xmlResp: string
    try {
      const { data } = await http({ url: this.api, params: { ac: 'class' } })
      xmlResp = data as string
    } catch {
      const { data } = await http({ url: this.api })
      xmlResp = data as string
    }

    const xml2json = parser.parse(xmlResp)
    const resp = xml2json?.rss

    const rawClassList = Array.isArray(resp?.class?.ty) ? resp.class.ty : []
    return rawClassList
      .map((item: any) => ({
        id: String(item.id ?? '').trim(),
        name: item.$text?.toString().trim() ?? '',
      }))
      .filter((item: any, index: number, self: any[]) =>
        item.id
        && item.name
        && !this.excludedCategories.includes(item.name)
        && self.findIndex(other => other.id === item.id) === index,
      )
  }

  async getVideoList(tid: string, page: number, filters?: Record<string, any>): Promise<CmsVideoList> {
    const { data: xmlResp } = await http({
      url: this.api,
      params: { ac: 'videolist', t: tid, pg: page, ...filters },
    })

    return this.parseVideoList(xmlResp as string, page)
  }

  async getVideoDetail(id: string): Promise<CmsVideoDetail> {
    const { data: xmlResp } = await http({
      url: this.api,
      params: { ac: 'detail', ids: id },
    })

    const xml2json = parser.parse(xmlResp as string)
    const resp = xml2json?.rss

    const rawList = this.toList(resp?.list?.video)
    const v = rawList[0]
    if (!v) throw new Error('Video not found')

    const { playFlags, playUrls } = this.parseXmlPlayInfo(v.dl?.dd)

    return {
      id: String(v.id ?? ''),
      name: (v.name ?? '').trim(),
      pic: v.pic ?? '',
      type: v.type ?? '',
      year: String(v.year ?? ''),
      area: v.area ?? '',
      actor: v.actor ?? '',
      director: v.director ?? '',
      desc: cleanDesc(v.vod_blurb ?? v.des ?? ''),
      last: v.note ?? '',
      updateTime: Number(v.last) || undefined,
      score: normalizeScore(v.score ?? v.vod_score),
      doubanScore: normalizeScore(v.doubanScore ?? v.vod_douban_score),
      doubanId: normalizeDoubanId(v.vod_douban_id ?? v.doubanId),
      originName: v.en ?? v.vod_en ?? '',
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

    return [{ url: this.playUrl + playUrl }]
  }

  async search(keyword: string, page: number): Promise<CmsVideoList> {
    const { data: xmlResp } = await http({
      url: this.api,
      params: { ac: 'list', wd: keyword, pg: page },
    })

    return this.parseVideoList(xmlResp as string, page)
  }

  private toList(video: any): any[] {
    if (!video) return []
    return Array.isArray(video) ? video : [video]
  }

  private parseVideoList(xmlResp: string, fallbackPage: number): CmsVideoList {
    const xml2json = parser.parse(xmlResp)
    const resp = xml2json?.rss

    const rawList = this.toList(resp?.list?.video)
    const list = rawList
      .map((v: any) => ({
        id: String(v.id ?? v.vod_id ?? ''),
        name: (v.name ?? v.vod_name ?? '').trim(),
        pic: v.pic ?? v.vod_pic ?? '',
        type: '',
        year: '',
        area: '',
        actor: '',
        director: '',
        desc: cleanDesc(v.desc ?? v.vod_blurb ?? ''),
        last: (v.note ?? v.vod_remarks ?? ''),
        updateTime: Number(v.last) || undefined,
        score: normalizeScore(v.score ?? v.vod_score),
        doubanScore: normalizeScore(v.doubanScore ?? v.vod_douban_score),
        doubanId: normalizeDoubanId(v.vod_douban_id ?? v.doubanId),
        originName: v.en ?? v.vod_en ?? '',
      }))
      .filter((v: any) => v.id)

    return {
      page: Number(resp?.list?.page) || fallbackPage,
      pageCount: Number(resp?.list?.pagecount) || 0,
      total: Number(resp?.list?.recordcount) || 0,
      list,
    }
  }

  private parseXmlPlayInfo(dd: any): { playFlags: string[], playUrls: string[][] } {
    if (!dd) return { playFlags: [], playUrls: [] }
    const arr = Array.isArray(dd) ? dd : [dd]

    const playFlags = arr.map((i: any) => (i?.flag ?? '').trim()).filter(Boolean)
    const playUrls = arr.map((i: any) => {
      const text = (i?.$text ?? '') as string
      return text.split('#').filter(Boolean)
    })

    return { playFlags, playUrls }
  }
}
