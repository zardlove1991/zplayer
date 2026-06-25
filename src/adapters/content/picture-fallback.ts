import type { ContentCategory, ContentDetail, ContentKind, ContentList, ContentSource, IContentAdapter, ContentPage } from '@/content/types'

/** STUB — 完整实现见 Task 5 */
export class PictureFallbackAdapter implements IContentAdapter {
  readonly kind: ContentKind = 'picture'
  // eslint-disable-next-line unused-vars
  constructor(_source: ContentSource) {}
  async getCategories(): Promise<ContentCategory[]> { return [] }
  async getList(_categoryId: string, _page = 1): Promise<ContentList> {
    return { page: 1, pageCount: 1, total: 0, list: [] }
  }
  async getDetail(_id: string): Promise<ContentDetail> {
    throw new Error('PictureFallbackAdapter not yet implemented (Task 5)')
  }
  async getChapter(_resourceId: string, _chapterId: string, _page?: number): Promise<{ pages: ContentPage[], total: number }> {
    throw new Error('PictureFallbackAdapter not yet implemented (Task 5)')
  }
  async search(_keyword: string, _page = 1): Promise<ContentList> {
    return { page: 1, pageCount: 1, total: 0, list: [] }
  }
}
