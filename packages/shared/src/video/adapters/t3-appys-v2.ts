import { http } from '@zplayer/shared/core'
import { cleanDesc } from '@zplayer/shared/core'
import { fullCmsCapabilities, normalizeScore, normalizeDoubanId } from './types'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'

const lienName: Record<string, string> = {
  bfzym3u8: '暴风', '1080zyk': '优质', kuaikan: '快看', lzm3u8: '量子',
  ffm3u8: '非凡', haiwaikan: '海外看', gsm3u8: '光速', zuidam3u8: '最大',
  bjm3u8: '八戒', snm3u8: '索尼', wolong: '卧龙', xlm3u8: '新浪',
  yhm3u8: '樱花', tkm3u8: '天空', jsm3u8: '极速', wjm3u8: '无尽',
  sdm3u8: '闪电', kcm3u8: '快车', jinyingm3u8: '金鹰', fsm3u8: '飞速',
  tpm3u8: '淘片', lem3u8: '鱼乐', dbm3u8: '百度', tomm3u8: '番茄',
  ukm3u8: 'U酷', ikm3u8: '爱坤', hnzym3u8: '红牛资源', hnm3u8: '红牛',
  '68zy_m3u8': '68', kdm3u8: '酷点', bdxm3u8: '北斗星', qhm3u8: '奇虎',
  hhm3u8: '豪华', kbm3u8: '快播',
}

function buildUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path}`
}

function getHome(url: string): string {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}`
  } catch {
    return url
  }
}

// parseApis 按 api base 键控的模块级缓存(2026-09 审计 2.3.1):
// 所有生产调用路径都是「用时新建实例」(播放页/详情页/usePlaybackSource 每次都 createAdapter),
// 实例字段会让详情页填的 parse 配置到 getPlayUrl 时恒为空 → 需二次解析的源播放失败。
const parseApisByApiBase = new Map<string, Record<string, string>>()

export class T3AppYsV2Adapter implements ICmsAdapter {
  readonly capabilities = fullCmsCapabilities()
  private api: string
  private type: number

  constructor(url: string, options?: { ext?: string }) {
    const ext = options?.ext || ''
    this.type = ext.includes('.vod') ? 1 : 2
    this.api = ext.endsWith('/') ? ext.replace(/\/$/, '') : ext
  }

  async getCategories(): Promise<CmsCategory[]> {
    const { data: resp } = await http({ url: buildUrl(this.api, this.type === 1 ? '/types' : '/nav') })

    const srcList = this.type === 1 ? resp?.data?.typelist || resp?.data?.list : resp?.list || resp?.data
    const rawList: any[] = Array.isArray(srcList) ? srcList : []

    return rawList
      .map((item: any) => ({
        id: String(item.type_id ?? '').trim(),
        name: item.type_name?.toString().trim() ?? '',
      }))
      .filter((item: any, index: number, self: any[]) =>
        item.id && item.name && self.findIndex(o => o.id === item.id) === index,
      )
  }

  async getVideoList(tid: string, page: number, filters?: Record<string, any>): Promise<CmsVideoList> {
    const f = `class=${filters?.class || ''}&area=${filters?.area || ''}&lang=${filters?.lang || ''}&year=${filters?.year || ''}&by=${filters?.by || ''}`
    const path = this.type === 1 ? `?tid=${tid}&page=${page}&${f}` : `/video?tid=${tid}&pg=${page}&${f}`

    const { data: resp } = await http({ url: buildUrl(this.api, path) })

    const srcList = this.type === 1 ? resp?.data?.list : resp?.list || resp?.data
    const rawTotal = this.type === 1 ? resp?.data?.total : resp?.total
    const rawPage = this.type === 1 ? resp?.data?.page : resp?.page
    const rawLimit = this.type === 1 ? resp?.data?.limit : resp?.limit
    const rawList: any[] = Array.isArray(srcList) ? srcList : []

    const list = rawList
      .filter((v: any) => v.vod_id)
      .map((v: any) => ({
        id: String(v.vod_id ?? ''),
        name: v.vod_name ?? '',
        pic: this.fixPic(v.vod_pic),
        type: '',
        year: '',
        area: '',
        actor: '',
        director: '',
        desc: cleanDesc(v.vod_blurb || v.vod_content || ''),
        last: v.vod_remarks ?? '',
        updateTime: Number(v.vod_time) || undefined,
        score: normalizeScore(v.vod_score),
        doubanScore: normalizeScore(v.vod_douban_score),
        doubanId: normalizeDoubanId(v.vod_douban_id ?? v.doubanId),
        originName: v.vod_en ?? '',
      }))

    const total = Number(rawTotal) || 0
    const pagecount = total > 0 && rawLimit ? Math.ceil(total / Number(rawLimit)) : 0

    return { page: Number(rawPage) || page, pageCount: pagecount, total, list }
  }

  async getVideoDetail(id: string): Promise<CmsVideoDetail> {
    const { data: resp } = await http({
      url: buildUrl(this.api, this.type === 1 ? `/detail?vod_id=${id}` : `/video_detail?id=${id}`),
    })

    const v = resp?.data?.vod_info || resp?.data
    if (!v) throw new Error('Video not found')

    const episodes = this.type === 1 ? v.vod_play_list : v.vod_url_with_player
    const episodeList: any[] = Array.isArray(episodes) ? episodes : []

    const playMap: Record<string, string[]> = {}
    const parseApis = new Map<string, string>()

    episodeList.forEach((ep: any) => {
      const from = this.type === 1
        ? ep.player_info?.from || ep.player_info?.show || ep.from || ep.show
        : ep.code || ep.name
      if (!from) return

      if (!playMap[from]) playMap[from] = []
      playMap[from].push(ep.url)

      if (ep.parse_api) {
        parseApis.set(lienName[from] || from, ep.parse_api)
      }
    })

    if (parseApis.size) parseApisByApiBase.set(this.api, Object.fromEntries(parseApis))

    const arr = Object.entries(playMap)
      .map(([key, urls]) => ({ flag: lienName[key] || key, url: urls }))
      .filter(({ flag }) => flag && !flag.includes('undefined'))

    const playFlags = arr.map(v => v.flag)
    const playUrls = arr.map(v => v.url)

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
    const parseApis = parseApisByApiBase.get(this.api) ?? {}
    const url = parseApis[playFlag] && !/\.(?:m3u8|mp4|mpd|flv|mkv)/i.test(playUrl)
      ? parseApis[playFlag] + playUrl
      : playUrl
    return [{ url }]
  }

  async search(keyword: string, page: number): Promise<CmsVideoList> {
    const path = this.type === 1 ? `?wd=${keyword}&page=${page}` : `/search?text=${keyword}&pg=${page}`
    const { data: resp } = await http({ url: buildUrl(this.api, path) })

    const srcList = this.type === 1 ? resp?.data?.list : resp?.list || resp?.data
    const rawList: any[] = Array.isArray(srcList) ? srcList : []

    const list = rawList
      .map((v: any) => ({
        id: String(v.vod_id ?? ''),
        name: v.vod_name ?? '',
        pic: this.fixPic(v.vod_pic),
        type: '',
        year: '',
        area: '',
        actor: '',
        director: '',
        desc: cleanDesc(v.vod_blurb || v.vod_content || ''),
        last: v.vod_remarks ?? '',
        updateTime: Number(v.vod_time) || undefined,
        score: normalizeScore(v.vod_score),
        doubanScore: normalizeScore(v.vod_douban_score),
        doubanId: normalizeDoubanId(v.vod_douban_id ?? v.doubanId),
        originName: v.vod_en ?? '',
      }))
      .filter((v: any) => v.id)

    return { page, pageCount: 0, total: rawList.length, list }
  }

  private fixPic(pic: string): string {
    if (!pic) return ''
    if (pic.startsWith('http')) return pic
    if (pic.startsWith('//')) return `https:${pic}`
    if (pic.startsWith('/')) return getHome(this.api) + pic
    return `${getHome(this.api)}/${pic}`
  }
}
