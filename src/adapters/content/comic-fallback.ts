import type { ContentCategory, ContentChapter, ContentDetail, ContentKind, ContentList, ContentPage, ContentSource, IContentAdapter } from '@/content/types'
import fixture from './__fixtures__/comic-fallback.json'

export class ComicFallbackAdapter implements IContentAdapter {
  readonly kind: ContentKind = 'comic'
  // 示例 adapter 不真用 source.url，留着以备未来切换到真实源
  constructor(_source: ContentSource) {}

  async getCategories(): Promise<ContentCategory[]> {
    return fixture.categories.map(c => ({ ...c, kind: this.kind }))
  }

  async getList(categoryId: string, page = 1): Promise<ContentList> {
    const list = fixture.list
      .filter(c => categoryId === 'all' || c.tags?.includes(this.tagFromCategory(categoryId)))
      .map(c => this.toSummary(c))
    return {
      page,
      pageCount: 1,
      total: list.length,
      list,
    }
  }

  async getDetail(id: string): Promise<ContentDetail> {
    const c = fixture.list.find(x => x.id === id)
    if (!c) throw new Error(`Comic not found: ${id}`)
    return {
      ...this.toSummary(c),
      chapters: c.chapters as ContentChapter[],
    }
  }

  async getChapter(_resourceId: string, chapterId: string): Promise<{ pages: ContentPage[], total: number }> {
    const urls = (fixture.chapterPages as Record<string, string[]>)[chapterId] || []
    const pages: ContentPage[] = urls.map((u, i) => ({ type: 'image', payload: u, index: i }))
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
      action: '冒险',
      romance: '恋爱',
      fantasy: '奇幻',
      scifi: '科幻',
    }
    return map[id] || id
  }

  private toSummary(c: any): any {
    const { chapters, ...rest } = c
    return { ...rest, kind: this.kind }
  }
}
