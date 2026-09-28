import { http } from '@zplayer/shared/core'
import { cleanDesc } from '@zplayer/shared/core'
import { fullCmsCapabilities, normalizeScore, normalizeDoubanId } from './types'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'

/** drpy 源的 api 是本地引擎网关（drpy-gateway，127.0.0.1）：冷启动首请求要下载
 *  引擎+起沙箱，远超默认 12s 渲染层超时（2026-09-29 审查 Important 3） */
const DRPY_GATEWAY_TIMEOUT = 45_000

export class T4DrpysAdapter implements ICmsAdapter {
  readonly capabilities = fullCmsCapabilities()
  private api: string
  private ext: string

  constructor(url: string, options?: { ext?: string }) {
    this.api = url
    this.ext = options?.ext || ''
  }

  /** 网关请求包装：45s 超时 + 403（token/端口漂移）转语义化错误——否则
   *  fetchRequest 不抛非 2xx、adapter 只读 class/list → 用户看到的是
   *  「静默空源」（2026-09-29 审查 Important 2） */
  private async gateway<T = any>(params: Record<string, any>): Promise<T> {
    const res = await http<T>({ url: this.api, params, timeout: DRPY_GATEWAY_TIMEOUT })
    if (res.statusCode === 403) {
      const msg = (res.data as any)?.error
      throw new Error(
        `drpy 本地引擎网关拒绝访问（令牌失效或端口已变更）${msg ? `：${msg}` : ''}，请到 设置→TVBox 导入 重新同步该订阅`,
      )
    }
    return res.data
  }

  async getCategories(): Promise<CmsCategory[]> {
    const resp = await this.gateway({ extend: this.ext, filter: true })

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
    const resp = await this.gateway({
      ac: 'videolist',
      t: tid,
      pg: page,
      extend: this.ext,
      ...(filters || {}),
    })

    return this.parseList(resp, page)
  }

  async getVideoDetail(id: string): Promise<CmsVideoDetail> {
    const resp = await this.gateway({ ac: 'detail', ids: id, extend: this.ext })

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
    const resp = await this.gateway({ extend: this.ext, flag: playFlag, play: playUrl })

    const url = (Array.isArray(resp?.url) && resp.url.length > 0 ? resp.url[1] : resp?.url) || ''
    const headers = resp?.header || resp?.headers || {}

    return [{ url, header: headers }]
  }

  async search(keyword: string, page: number): Promise<CmsVideoList> {
    const resp = await this.gateway({ extend: this.ext, wd: keyword, pg: page })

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
