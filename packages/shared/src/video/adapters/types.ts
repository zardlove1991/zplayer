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
