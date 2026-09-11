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
  /** 站方最后更新时间（unix 秒）。映射自 vod_time / XML <last> / bilibili pubdate；拿不到为 undefined */
  updateTime?: number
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

/**
 * 能力声明（照 novel 模块 INovelAdapter 的已验证模式）：
 * 现阶段五方法全实现，必填布尔如实反映；后续新能力只加「可选」字段，
 * 不再改 ICmsAdapter 接口与已有 adapter（Step 2 才把方法改可选）。
 */
export interface CmsCapabilities {
  categories: boolean
  list: boolean
  detail: boolean
  playUrl: boolean
  search: boolean
  // 预留的可选能力位（加字段零成本，未声明视为不支持）：
  danmaku?: boolean
  qualities?: boolean
}

/** 全能力 capability 工厂。返回新对象，防止 adapter 间共享可变引用。 */
export function fullCmsCapabilities(): CmsCapabilities {
  return { categories: true, list: true, detail: true, playUrl: true, search: true }
}

export interface ICmsAdapter {
  /** 能力声明：调用侧先读这里再决定调不调方法（Step 2 起方法是可选的，这里是唯一判据） */
  readonly capabilities: CmsCapabilities
  getCategories?(): Promise<CmsCategory[]>
  getVideoList?(tid: string, page: number, filters?: Record<string, any>): Promise<CmsVideoList>
  getVideoDetail?(id: string): Promise<CmsVideoDetail>
  getPlayUrl?(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]>
  search?(keyword: string, page: number): Promise<CmsVideoList>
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
