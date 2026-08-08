// packages/shared/src/video/douban.ts
// 豆瓣短评（interests API）：https://m.douban.com/rexxar/api/v2/subject/{id}/interests
// 调研结论（2026-08-09，参考 MoonTV/MoonTVPlus）：
//   - MoonTVPlus 的“评论抓取”是服务端抓 movie.douban.com 短评 HTML + sha512 工作量证明反爬（复杂且脆弱）。
//   - 实测 m.douban.com rexxar interests JSON API 直连返回 200，无需登录/无反爬验证，字段完整（内容/星级/有用数/头像/时间/IP属地）。
//   - 约束：必须带 Referer: https://m.douban.com/（否则 400）；200 响应无 Access-Control-Allow-Origin，浏览器直连跨域读不到，
//     因此 H5 走 /__proxy/（vite 代理补 Referer），APP 原生 uni.request 带 Referer 直连，Desktop 走主进程 Node fetch（IPC）。
// 无 doubanId 或请求失败时由调用方静默降级，不影响详情页主流程。

import { http, proxyUrl } from '../core'

const API_BASE = 'https://m.douban.com/rexxar/api/v2'
/** 豆瓣移动端 API 校验 Referer，缺失直接 400；UA 用于规避默认 fetch UA 被拦 */
const DOUBAN_HEADERS: Record<string, string> = {
  Referer: 'https://m.douban.com/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
}

export interface DoubanComment {
  id: string
  content: string
  createTime: string
  /** 1-5 星；未评分时为 null */
  rating: number | null
  /** 有用数 */
  votes: number
  ipLocation: string
  user: {
    name: string
    avatar: string
    url: string
  }
}

export interface DoubanCommentsResult {
  total: number
  start: number
  count: number
  hasMore: boolean
  comments: DoubanComment[]
}

interface DoubanRawInterest {
  id?: string
  comment?: string
  create_time?: string
  vote_count?: number
  ip_location?: string
  rating?: { value?: number }
  user?: {
    name?: string
    avatar?: string
    url?: string
  }
}

export interface DoubanRawInterests {
  start?: number
  count?: number
  total?: number
  interests?: DoubanRawInterest[]
}

/** 纯解析函数（可单测）：把 rexxar interests 响应转成 DoubanCommentsResult */
export function parseDoubanComments(raw: DoubanRawInterests): DoubanCommentsResult {
  const start = Number(raw?.start) || 0
  const count = Number(raw?.count) || 0
  const total = Number(raw?.total) || 0
  const list = Array.isArray(raw?.interests) ? raw.interests : []
  const comments: DoubanComment[] = list
    .map((it): DoubanComment | null => {
      const content = (it.comment || '').trim()
      if (!content) return null
      return {
        id: String(it.id ?? ''),
        content,
        createTime: it.create_time || '',
        rating: typeof it.rating?.value === 'number' ? it.rating.value : null,
        votes: Number(it.vote_count) || 0,
        ipLocation: it.ip_location || '',
        user: {
          name: it.user?.name || '',
          avatar: it.user?.avatar || '',
          url: it.user?.url || '',
        },
      }
    })
    .filter((c): c is DoubanComment => c !== null)
  return {
    total,
    start,
    count,
    hasMore: total > 0 ? start + comments.length < total : comments.length >= count,
    comments,
  }
}

/** 拉取豆瓣短评；doubanId 无效时返回 null（调用方静默降级） */
export async function doubanGetComments(
  doubanId: string | number | undefined | null,
  start = 0,
  count = 20,
): Promise<DoubanCommentsResult | null> {
  const id = String(doubanId ?? '').trim()
  if (!id || /^0+$/.test(id)) return null
  const res = await http<DoubanRawInterests>({
    url: proxyUrl(`${API_BASE}/subject/${encodeURIComponent(id)}/interests`),
    method: 'GET',
    params: { start, count },
    headers: DOUBAN_HEADERS,
    timeout: 15000,
  })
  if (res.statusCode !== 200) return null
  return parseDoubanComments(res.data)
}
