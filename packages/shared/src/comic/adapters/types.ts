/**
 * Comic adapter types — shared across all comic site adapters.
 */

/** Capabilities that a comic adapter may support. */
export interface ComicCapabilities {
  /** 支持搜索 */
  search: boolean
  /** 支持详情 + 章节列表 */
  detail: boolean
  /** 支持正文阅读 */
  read: boolean
  /** 支持主页推荐/每周免费/每周更新 */
  home: boolean
  /** 支持排行榜 */
  rank: boolean
  /** 支持分类浏览（Phase 2） */
  category: boolean
}

/** A single comic list item (search / home / rank result). */
export interface ComicListItem {
  site: string
  /** path_word */
  bookId: string
  title: string
  coverUrl?: string
  authors?: string[]
  /** 最新章节名（部分接口提供） */
  lastChapter?: string
  popular?: number
}

/** Full comic detail including groups (章节列表需按分组二次拉取). */
export interface ComicBook extends ComicListItem {
  description?: string
  /** 主题/标签（API 字段 theme） */
  tags?: string[]
  /** 连载状态（API 字段 status.display） */
  status?: string
  /** 地区（API 字段 region.display） */
  region?: string
  /** 卷/分组（详情接口返回，key=group_path_word） */
  groups: ComicGroup[]
  /** 是否限制级（API 字段 restrict.value，0=一般向） */
  restrict?: number
  sourceUrl?: string
}

/** A volume / group in a comic's table of contents. */
export interface ComicGroup {
  /** group_path_word */
  id: string
  name: string
  chapterCount: number
}

/** A chapter entry. */
export interface ComicChapter {
  /** uuid */
  id: string
  title: string
  groupId?: string
  /** 页数（部分接口提供） */
  pageCount?: number
  prevId?: string
  nextId?: string
}

/** A single page image in a chapter. */
export interface ComicPage {
  url: string
  index: number
}

/** Chapter content: ordered page images + prev/next for paging. */
export interface ComicChapterContent {
  chapter: ComicChapter
  pages: ComicPage[]
}

/** Home page sections (CopyManga homeIndex). */
export interface ComicHomeResult {
  /** 每周免费榜 */
  weeklyFree: ComicListItem[]
  /** 每周更新 */
  weeklyUpdates: ComicListItem[]
}

/** A browseable category exposed by an adapter. */
export interface ComicCategory {
  /** Adapter-specific category id, or `all` for the unfiltered list. */
  id: string
  name: string
}

export type ComicCategoryOrder = 'popular' | 'updated'

export interface ComicCategoryQuery {
  category: string
  ordering?: ComicCategoryOrder
}

/** Adapter unified interface. All methods optional — adapter implements what its capabilities declare. */
export interface IComicAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: ComicCapabilities

  search?(keyword: string, page?: number): Promise<ComicListItem[]>
  getBookDetail?(bookId: string): Promise<ComicBook>
  getChapters?(bookId: string, groupId: string, page?: number): Promise<ComicChapter[]>
  getChapterContent?(bookId: string, chapterId: string, groupId?: string): Promise<ComicChapterContent>
  getHome?(): Promise<ComicHomeResult>
  getRanking?(page?: number): Promise<ComicListItem[]>
  getCategories?(): Promise<ComicCategory[]>
  getCategoryComics?(query: ComicCategoryQuery, page?: number): Promise<ComicListItem[]>
}

/** Descriptor for UI display (site list). */
export interface ComicSiteDescriptor {
  key: string
  name: string
  capabilities: ComicCapabilities
}
