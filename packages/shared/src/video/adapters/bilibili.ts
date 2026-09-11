import { http } from '@zplayer/shared/core'
import { cleanDesc } from '@zplayer/shared/core'
import { BILI_HEADERS, signedGet } from '@zplayer/shared/core'
import { fullCmsCapabilities } from './types'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'

// WBI 签名实现已抽取到 src/utils/wbi-sign.ts，供视频与音乐适配器共享

// --- Helpers ---

function parseVideoItem(item: any) {
  const title = (item.title || '')
    .replace(/<em class="keyword">/g, '')
    .replace(/<\/em>/g, '')

  let pubdate = item.pubdate || item.created || item.ctime || 0
  // ranking/region 的 create 是 "YYYY-MM-DD HH:MM" 字符串（东八区），转秒级时间戳复用下面逻辑
  if (!pubdate && typeof item.create === 'string' && item.create) {
    const ms = Date.parse(`${item.create.replace(' ', 'T')}:00+08:00`)
    if (!Number.isNaN(ms)) pubdate = Math.floor(ms / 1000)
  }

  return {
    id: item.bvid || '',
    name: title,
    pic: item.pic || item.cover || '',
    desc: cleanDesc(item.description || ''),
    last: pubdate > 0 ? new Date(pubdate * 1000).toISOString().slice(0, 10) : '',
    updateTime: pubdate > 0 ? pubdate : undefined,
    actor: item.author || item.owner?.name || '',
    year: pubdate > 0 ? String(new Date(pubdate * 1000).getFullYear()) : '',
  }
}

const PARTITION_CATEGORIES: Record<number, CmsCategory[]> = {
  3: [
    { id: '3', name: '音乐' },
    { id: '123', name: '原创音乐' },
    { id: '59', name: '演奏' },
    { id: '31', name: '翻唱' },
    { id: '30', name: 'VOCALOID·UTAU' },
    { id: '194', name: 'MV' },
    { id: '28', name: '音乐现场' },
    { id: '29', name: '音乐选集' },
  ],
  1: [
    { id: '1', name: '番剧' },
    { id: '33', name: '连载动画' },
    { id: '32', name: '完结动画' },
    { id: '51', name: '资讯' },
  ],
  95: [
    { id: '95', name: '数码' },
    { id: '96', name: '手机' },
    { id: '97', name: '电脑' },
  ],
  177: [
    { id: '177', name: '纪录片' },
    { id: '37', name: '人文·历史' },
    { id: '178', name: '科学·探索' },
    { id: '179', name: '军事' },
  ],
  23: [
    { id: '23', name: '电影' },
    { id: '147', name: '华语电影' },
    { id: '145', name: '欧美电影' },
    { id: '146', name: '日本电影' },
  ],
  11: [
    { id: '11', name: '电视剧' },
    { id: '185', name: '国产剧' },
    { id: '187', name: '海外剧' },
  ],
  181: [
    { id: '181', name: '影视' },
    { id: '182', name: '影视杂谈' },
    { id: '183', name: '影视剪辑' },
  ],
}

const PARTITION_NAMES: Record<number, string> = {
  1: '番剧', 3: '音乐', 5: '娱乐', 11: '电视剧', 23: '电影',
  36: '知识', 95: '数码', 119: '鬼畜', 155: '时尚', 160: '生活',
  177: '纪录片', 181: '影视', 188: '科技', 217: '动物圈',
}

// --- Adapter ---

export class BilibiliAdapter implements ICmsAdapter {
  readonly capabilities = fullCmsCapabilities()
  private rid: number

  constructor(options?: { rid?: number }) {
    this.rid = options?.rid || 3
  }

  async getCategories(): Promise<CmsCategory[]> {
    return PARTITION_CATEGORIES[this.rid] || [
      { id: String(this.rid), name: PARTITION_NAMES[this.rid] || 'B站分区' },
    ]
  }

  async getVideoList(tid: string, page: number): Promise<CmsVideoList> {
    // 老接口 /x/web-interface/dynamic/region 已被 b 站下线（所有 rid 返回 code:-404「啥都木有」，
    // 无论是否带 wbi 签名）。改用 /x/web-interface/ranking/region：分区近 7 天热门视频，
    // code:0，无需 wbi 签名。代价是固定榜单（每分区约 11 条，pn 不生效）。
    // 注：top/feed/web/region 这类 feed 流接口需 Cookie/buvid3 风控，裸 wbi 签名被挡返回 HTML，
    // 后续要恢复「最新视频流 + 分页」语义需引入 Cookie 池。
    if (page > 1)
      return { page, pageCount: 1, total: 0, list: [] }

    const { data } = await http<any>({
      url: `https://api.bilibili.com/x/web-interface/ranking/region?rid=${Number(tid) || this.rid}&day=7`,
      headers: BILI_HEADERS,
    })

    const items = (data?.data as any[]) || []
    const list = items.map(parseVideoItem).filter((v: any) => v.id)

    return {
      page: 1,
      pageCount: 1,
      total: list.length,
      list,
    }
  }

  async search(keyword: string, page: number): Promise<CmsVideoList> {
    const { data } = await signedGet(
      'https://api.bilibili.com/x/web-interface/wbi/search/type',
      { search_type: 'video', keyword, tids: this.rid, page, order: 'totalrank' },
    )

    if (data?.code !== 0) return { page, pageCount: 0, total: 0, list: [] }

    const items = data?.data?.result || []
    const list = items.map(parseVideoItem).filter((v: any) => v.id)

    return {
      page: Number(data?.data?.page) || page,
      pageCount: Math.ceil((data?.data?.numResults || 0) / 20) || 1,
      total: data?.data?.numResults || 0,
      list,
    }
  }

  async getVideoDetail(id: string): Promise<CmsVideoDetail> {
    const { data: viewResp } = await http<any>({
      url: `https://api.bilibili.com/x/web-interface/view?bvid=${id}`,
      headers: BILI_HEADERS,
    })

    if (viewResp?.code !== 0) throw new Error('Video not found')
    const v = viewResp.data

    const { data: pageResp } = await http<any>({
      url: `https://api.bilibili.com/x/player/pagelist?bvid=${id}&jsonp=jsonp`,
      headers: BILI_HEADERS,
    })

    const pages: any[] = pageResp?.data || []

    const playFlags = ['Bilibili']
    // part(用户可编辑)含 $ 或 : 会破坏 集$URL 的分割/寻址格式,清洗掉(2026-09 审计 2.3.5)
    const sanitizePart = (s: any) => String(s || '').replace(/[$:]/g, ' ').trim()
    const playUrls = [
      pages.length > 0
        ? pages.map((p: any, i: number) => `${sanitizePart(p.part) || `P${i + 1}`}$${id}:${p.cid}`)
        : [`${sanitizePart(v.title) || v.bvid}$${id}:${v.cid}`],
    ]

    return {
      id: v.bvid,
      name: v.title,
      pic: v.pic,
      desc: cleanDesc(v.desc || ''),
      actor: v.owner?.name || '',
      director: '',
      type: v.tname || '',
      last: v.pubdate ? new Date(v.pubdate * 1000).toISOString().slice(0, 10) : '',
      updateTime: v.pubdate > 0 ? v.pubdate : undefined,
      playFlags,
      playUrls,
    }
  }

  async getPlayUrl(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]> {
    const [bvid, cidStr] = playUrl.split(':')
    const cid = Number(cidStr)
    if (!bvid || !cid) return []

    const headers = {
      ...BILI_HEADERS,
      'Referer': 'https://www.bilibili.com',
    }

    // Try non-DASH format first (combined video+audio, directly playable)
    const { data } = await signedGet(
      'https://api.bilibili.com/x/player/wbi/playurl',
      { bvid, cid, qn: 32 },
    )

    if (data?.data?.durl?.[0]?.url) {
      return data.data.durl.map((seg: any) => ({
        url: seg.url,
        header: {
          'Referer': 'https://www.bilibili.com',
          'User-Agent': BILI_HEADERS['User-Agent'],
        },
      }))
    }

    // Fallback: DASH format - extract audio stream
    if (data?.data?.dash?.audio?.[0]?.baseUrl) {
      return [{
        url: data.data.dash.audio[0].baseUrl,
        header: {
          'Referer': 'https://www.bilibili.com',
          'User-Agent': BILI_HEADERS['User-Agent'],
        },
      }]
    }

    return []
  }
}
