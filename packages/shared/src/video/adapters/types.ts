export interface CmsCategory {
  id: string
  name: string
}

export interface CmsVideo {
  id: string
  name: string
  pic?: string
  type?: string
  year?: string
  area?: string
  actor?: string
  director?: string
  desc?: string
  last?: string
  note?: string
  /** 站点评分（CMS vod_score） */
  score?: string
  /** 豆瓣评分（CMS vod_douban_score） */
  doubanScore?: string
  /** 豆瓣条目 ID（CMS vod_douban_id），用于拉取豆瓣短评 */
  doubanId?: string
  /** 英文名/原名（CMS vod_en），TMDB 中文搜索无结果时兜底 */
  originName?: string
}

export interface CmsVideoList {
  page: number
  pageCount: number
  total: number
  list: CmsVideo[]
}

export interface CmsVideoDetail extends CmsVideo {
  playFlags: string[]
  playUrls: string[][]
}

export interface CmsPlayUrl {
  url: string
  header?: Record<string, string>
}

export interface ICmsAdapter {
  getCategories(): Promise<CmsCategory[]>
  getVideoList(tid: string, page: number, filters?: Record<string, any>): Promise<CmsVideoList>
  getVideoDetail(id: string): Promise<CmsVideoDetail>
  getPlayUrl(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]>
  search(keyword: string, page: number): Promise<CmsVideoList>
}

export interface CmsFilterItem {
  key: string
  name: string
  values: { n: string, v: string }[]
}

export function normalizeDoubanId(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  const s = String(raw).trim()
  if (!s || /^0+$/.test(s)) return undefined
  return s
}
export function normalizeScore(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  const s = String(raw).trim()
  if (!s || /^0(\.0+)?$/.test(s)) return ''
  return s
}

/** 把 actor / director 等逗号分隔的人名拆成去重数组（兼容中文逗号、顿号、斜杠、分号）。 */
export function splitCreditNames(raw: unknown): string[] {
  if (raw === undefined || raw === null) return []
  const seen = new Set<string>()
  const names: string[] = []
  for (const part of String(raw).split(/[,，、/；;]/)) {
    const name = part.trim()
    if (name && !seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
  }
  return names
}
