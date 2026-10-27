// 首页发现层数据契约（批次 G）。全部端点 2026-10-27 curl 实测，fixtures 见 __tests__/fixtures/。
//
// 60s 影视榜（https://60s.viki.moe，备用实例 60s-api.viki.moe）：
//   GET /v2/douban/weekly/{movie|tv_chinese|tv_global|show_chinese|show_global}
//   GET /v2/baidu/teleplay（百度热播剧集）
//   信封 {code:200, message, data: [...]}，douban weekly 10 条/榜、字段 14 个
//   （rank/title/id/rating/rating_count/good_rate/trend/rank_change/card_subtitle/
//    description/cover/cover_proxy/url/tags）——cover 是 img*.doubanio.com（防盗链），
//   cover_proxy 是 60s 自带图代理（doubanio.viki.moe），TV/mobile 无 webRequest 注 Referer
//   时的兜底。baidu/teleplay 字段不同（rank/title/desc/score/score_desc/cover），无豆瓣 id。
//   maoyan/realtime/* 实测 500，弃用。
//
// 豆瓣分类浏览（movie.douban.com，非官方端点，有频控/改版风险——缓存 10min + 失败静默降级，
// 不做重试风暴；desktop 单用户直连的封禁压力远低于 LibreTV 共享服务端）：
//   GET /j/search_subjects?type={movie|tv}&tag={URL 编码}&sort=recommend&page_limit=20&page_start=0
//   头三件套缺一不可：URL 编码 tag（裸中文直接 400）+ 豆瓣域 Referer + Chrome UA。
//   响应 {subjects:[{title,rate(字符串,''=未评分),cover,url,id,episodes_info,playable,is_new,...}]}，
//   type×tag 组合实测 200：movie×{热门,最新,豆瓣高分,经典}、tv×{热门,国产剧,美剧,日本剧,综艺}。

/** 60s 影视榜单 id（六榜：豆瓣周榜 ×5 + 百度热播剧；LibreTV 六榜单白名单同规模） */
export type DiscoverBoardId =
  | 'weekly-movie'
  | 'weekly-tv-chinese'
  | 'weekly-tv-global'
  | 'weekly-show-chinese'
  | 'weekly-show-global'
  | 'baidu-teleplay'

export interface DiscoverBoardMeta {
  id: DiscoverBoardId
  label: string
  kind: 'douban-weekly' | 'baidu'
}

/** 榜单元数据（顺序即 UI tab 顺序） */
export const DISCOVER_BOARDS: readonly DiscoverBoardMeta[] = [
  { id: 'weekly-movie', label: '电影周榜', kind: 'douban-weekly' },
  { id: 'weekly-tv-chinese', label: '国产剧周榜', kind: 'douban-weekly' },
  { id: 'weekly-tv-global', label: '海外剧周榜', kind: 'douban-weekly' },
  { id: 'weekly-show-chinese', label: '国产综艺榜', kind: 'douban-weekly' },
  { id: 'weekly-show-global', label: '海外综艺榜', kind: 'douban-weekly' },
  { id: 'baidu-teleplay', label: '百度热播剧', kind: 'baidu' },
]

/** 60s 榜单缓存 TTL（周榜低频变化，1h；LibreTV 同款）。 */
export const DISCOVER_60S_TTL_MS = 60 * 60 * 1000
/** 豆瓣分类缓存 TTL（频控压力面，10min；LibreTV 同款）。 */
export const DISCOVER_DOUBAN_TTL_MS = 10 * 60 * 1000

/** 推荐源三选一（LibreTV：douban / bangumi / hot-list）。
 *  v1 落地两源：hotlist（60s 影视榜）/ douban（分类浏览）；bangumi 已有周放送数据层
 *  （bangumi-schedule.ts，是排期不是趋势榜），趋势 API 需另立契约实测，枚举位后补。 */
export type DiscoverSource = 'hotlist' | 'douban'

export const DISCOVER_SOURCE_NAMES: Record<DiscoverSource, string> = {
  hotlist: '影视热榜（60s）',
  douban: '豆瓣分类',
}

/** 豆瓣分类浏览的 type（movie/tv）× tag（全部组合已实测 200，勿凭空加词——先 curl） */
export type DiscoverDoubanType = 'movie' | 'tv'

export const DISCOVER_DOUBAN_TAGS: Record<DiscoverDoubanType, readonly string[]> = {
  movie: ['热门', '最新', '豆瓣高分', '经典'],
  tv: ['热门', '国产剧', '美剧', '日本剧', '综艺'],
}

/** 发现条目（统一两个源的形状；点击条目 → 用 title 跨源搜片） */
export interface DiscoverItem {
  rank: number
  title: string
  /** 豆瓣 subject id（60s douban 周榜与豆瓣分类都有；baidu 榜没有） */
  doubanId?: string
  /** 豆瓣评分 0-10（未评分为 undefined；baidu 榜无） */
  rating?: number
  /** 百度热播的热度文案（如「9.55w」） */
  hotDesc?: string
  /** card_subtitle：年份/地区/类型一行（60s douban 周榜专属） */
  subtitle?: string
  /** 豆瓣分类的集数信息（「更新至14集」「22集全」） */
  episodesInfo?: string
  cover?: string
  /** 60s 的豆瓣图代理（防盗链兜底，桌面 webRequest 注 Referer 后用不到，TV/mobile 用） */
  coverProxy?: string
  /** 豆瓣条目页（跳外链备用；主路径是站内搜索） */
  url?: string
  isNew?: boolean
}
