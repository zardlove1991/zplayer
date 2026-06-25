export type ContentKind = 'comic' | 'picture' | 'article'

export const CONTENT_KINDS: readonly ContentKind[] = ['comic', 'picture', 'article'] as const

export const CONTENT_KIND_LABEL: Record<ContentKind, string> = {
  comic: '漫画',
  picture: '图片',
  article: '文章',
}

export interface ContentCategory {
  id: string
  name: string
  kind: ContentKind
}

export interface ContentSummary {
  id: string
  kind: ContentKind
  name: string
  cover?: string
  author?: string
  tags?: string[]
  desc?: string
  lastChapter?: string
  updatedAt?: number
}

export interface ContentChapter {
  id: string
  title: string
  index: number
  pageCount?: number
  wordCount?: number
  imageCount?: number
}

export interface ContentDetail extends ContentSummary {
  chapters: ContentChapter[]
}

export interface ContentPage {
  type: 'image' | 'text' | 'html'
  payload: string
  index: number
}

export interface ContentList {
  page: number
  pageCount: number
  total: number
  list: ContentSummary[]
}

export interface IContentAdapter {
  readonly kind: ContentKind
  getCategories(): Promise<ContentCategory[]>
  getList(categoryId: string, page: number, filters?: Record<string, any>): Promise<ContentList>
  getDetail(id: string): Promise<ContentDetail>
  getChapter(resourceId: string, chapterId: string, page?: number): Promise<{ pages: ContentPage[], total: number }>
  search(keyword: string, page: number): Promise<ContentList>
}

export interface ContentSource {
  id: string
  kind: ContentKind
  name: string
  url: string
  enabled: boolean
  ext?: Record<string, any>
}

export interface ContentHistoryItem {
  kind: ContentKind
  sourceId: string
  resourceId: string
  chapterId: string
  page: number
  progress: number
  updatedAt: number
}

export interface ContentBookmarkItem {
  kind: ContentKind
  sourceId: string
  resourceId: string
  chapterId: string
  page: number
  title: string
  createdAt: number
}