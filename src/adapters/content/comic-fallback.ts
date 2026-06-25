import type { ContentCategory, ContentDetail, ContentKind, ContentList, ContentSource, IContentAdapter, ContentChapter, ContentPage } from '@/content/types'

/** STUB — 完整实现见 Task 4 (plan docs/superpowers/plans/2026-06-25-content-modules-comic-picture-article.md) */
export class ComicFallbackAdapter implements IContentAdapter {
  readonly kind: ContentKind = 'comic'
  // eslint-disable-next-line unused-vars
  constructor(_source: ContentSource) {}
  async getCategories(): Promise<ContentCategory[]> { return [] }
  async getList(_categoryId: string, _page = 1): Promise<ContentList> {
    return { page: 1, pageCount: 1, total: 0, list: [] }
  }
  async getDetail(_id: string): Promise<ContentDetail> {
    throw new Error('ComicFallbackAdapter not yet implemented (Task 4)')
  }
  async getChapter(_resourceId: string, _chapterId: string, _page?: number): Promise<{ pages: ContentPage[], total: number }> {
    throw new Error('ComicFallbackAdapter not yet implemented (Task 4)')
  }
  async search(_keyword: string, _page = 1): Promise<ContentList> {
    return { page: 1, pageCount: 1, total: 0, list: [] }
  }
}
