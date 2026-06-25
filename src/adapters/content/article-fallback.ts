import type { ContentCategory, ContentChapter, ContentDetail, ContentKind, ContentList, ContentPage, ContentSource, IContentAdapter } from '@/content/types'
import fixture from './__fixtures__/article-fallback.json'

export class ArticleFallbackAdapter implements IContentAdapter {
  readonly kind: ContentKind = 'article'
  constructor(_source: ContentSource) {}

  async getCategories(): Promise<ContentCategory[]> {
    return fixture.categories.map(c => ({ ...c, kind: this.kind }))
  }

  async getList(categoryId: string, page = 1): Promise<ContentList> {
    const list = fixture.list
      .filter(c => categoryId === 'all' || c.tags?.includes(this.tagFromCategory(categoryId)))
      .map(c => this.toSummary(c))
    return { page, pageCount: 1, total: list.length, list }
  }

  async getDetail(id: string): Promise<ContentDetail> {
    const c = fixture.list.find(x => x.id === id)
    if (!c) throw new Error(`Article not found: ${id}`)
    return { ...this.toSummary(c), chapters: c.chapters as ContentChapter[] }
  }

  async getChapter(_resourceId: string, chapterId: string): Promise<{ pages: ContentPage[], total: number }> {
    const paras = (fixture.chapterContent as Record<string, string[]>)[chapterId] || []
    const pages: ContentPage[] = paras.map((p, i) => ({ type: 'text', payload: p, index: i }))
    return { pages, total: pages.length }
  }

  async search(keyword: string, page = 1): Promise<ContentList> {
    const list = fixture.list
      .filter(c => c.name.includes(keyword) || c.author?.includes(keyword))
      .map(c => this.toSummary(c))
    return { page, pageCount: 1, total: list.length, list }
  }

  private tagFromCategory(id: string): string {
    const map: Record<string, string> = {
      tech: '技术',
      life: '生活',
      story: '故事',
    }
    return map[id] || id
  }

  private toSummary(c: any): any {
    const { chapters, ...rest } = c
    return { ...rest, kind: this.kind }
  }
}
