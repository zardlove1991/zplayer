import md5 from 'md5'
import { http } from '@/api/http'
import { cleanDesc } from '@/utils'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'

// --- WBI Signing Infrastructure ---

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
]

const BILI_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
  'Referer': 'https://search.bilibili.com/',
  'Origin': 'https://search.bilibili.com',
}

let cachedImgKey = ''
let cachedSubKey = ''
let keyTimestamp = 0

function getMixinKey(imgKey: string, subKey: string): string {
  const raw = imgKey + subKey
  return MIXIN_KEY_ENC_TAB.slice(0, 32).map(i => raw[i]).join('')
}

function safeEncode(val: string | number): string {
  const str = String(val).replace(/[!'()*]/g, '')
  return encodeURIComponent(str)
}

function wbiSign(params: Record<string, string | number>, imgKey: string, subKey: string): Record<string, string | number> {
  const mixinKey = getMixinKey(imgKey, subKey)
  const wts = Math.floor(Date.now() / 1000)
  const newParams: Record<string, string | number> = { ...params, wts }
  const sortedKeys = Object.keys(newParams).sort()
  const query = sortedKeys.map(k => `${safeEncode(k)}=${safeEncode(newParams[k])}`).join('&')
  const w_rid = md5(query + mixinKey)
  return { ...newParams, w_rid }
}

async function getWbiKeys() {
  if (cachedImgKey && cachedSubKey && (Date.now() - keyTimestamp < 3600000)) {
    return { imgKey: cachedImgKey, subKey: cachedSubKey }
  }

  const { data } = await http<any>({
    url: 'https://api.bilibili.com/x/web-interface/nav',
    headers: BILI_HEADERS,
  })

  const wbiImg = data?.data?.wbi_img
  if (!wbiImg) throw new Error('WBI Key Fetch Failed')

  const imgUrl: string = wbiImg.img_url
  const subUrl: string = wbiImg.sub_url

  cachedImgKey = imgUrl.substring(imgUrl.lastIndexOf('/') + 1, imgUrl.lastIndexOf('.'))
  cachedSubKey = subUrl.substring(subUrl.lastIndexOf('/') + 1, subUrl.lastIndexOf('.'))
  keyTimestamp = Date.now()

  return { imgKey: cachedImgKey, subKey: cachedSubKey }
}

async function signedGet(baseUrl: string, params: Record<string, string | number>) {
  const { imgKey, subKey } = await getWbiKeys()
  const signed = wbiSign(params, imgKey, subKey)
  const qs = Object.entries(signed).map(([k, v]) => `${k}=${v}`).join('&')
  return http<any>({ url: `${baseUrl}?${qs}`, headers: BILI_HEADERS })
}

// --- Helpers ---

function parseVideoItem(item: any) {
  const title = (item.title || '')
    .replace(/<em class="keyword">/g, '')
    .replace(/<\/em>/g, '')

  const pubdate = item.pubdate || item.created || item.ctime || 0

  return {
    id: item.bvid || '',
    name: title,
    pic: item.pic || item.cover || '',
    desc: cleanDesc(item.description || ''),
    last: pubdate > 0 ? new Date(pubdate * 1000).toISOString().slice(0, 10) : '',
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
    const { data } = await signedGet(
      'https://api.bilibili.com/x/web-interface/dynamic/region',
      { rid: Number(tid) || this.rid, pn: page, ps: 20 },
    )

    const items = data?.data?.archives || data?.data?.list || []
    const list = items.map(parseVideoItem).filter((v: any) => v.id)

    return {
      page,
      pageCount: Math.ceil((data?.data?.page?.total || list.length) / 20) || 1,
      total: data?.data?.page?.total || list.length,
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
    const playUrls = [
      pages.length > 0
        ? pages.map((p: any, i: number) => `${p.part || `P${i + 1}`}$${id}:${p.cid}`)
        : [`${v.title}$${id}:${v.cid}`],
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
