/**
 * 本地导入书的伪书源 adapter（key: 'local'）。
 *
 * 整条小说链路（书架/详情/阅读器/历史/缓存/导出）只认 INovelAdapter 接口，
 * 本 adapter 把本地 TXT 伪装成一个站点，导入的书即获得全部既有能力：
 * 阅读器翻章/进度、本章缓存、整本缓存、TXT/EPUB/HTML 导出，零链路改动。
 *
 * 数据来源：
 *   - 索引（章节标题/偏移）：novel-local-books store（pinia persist）
 *   - 全文文本：setNovelLocalTextLoader 注入的平台实现（desktop IPC / mobile fs）
 */
import { loadLocalNovelText, useNovelLocalBooksStore } from '../../stores/novel-local-books'
import { LOCAL_NOVEL_SITE } from '../../utils/novel-local-import'
import type { INovelAdapter, NovelBook } from '../../adapters/types'

export const localNovelAdapter: INovelAdapter = {
  key: LOCAL_NOVEL_SITE,
  name: '本地书',
  capabilities: { search: false, detail: true, read: true, rank: false, category: false },

  async getBookDetail(bookId: string): Promise<NovelBook> {
    const meta = useNovelLocalBooksStore().getBook(bookId)
    if (!meta) throw new Error('本地书不存在或已被删除')
    return {
      site: LOCAL_NOVEL_SITE,
      bookId: meta.bookId,
      title: meta.title,
      author: meta.author,
      description: `本地导入 · ${meta.fileName}`,
      chapters: meta.chapters.map(c => ({ id: c.id, title: c.title })),
      totalChapters: meta.chapters.length,
    }
  },

  async getChapterContent(bookId: string, chapterId: string): Promise<string> {
    const meta = useNovelLocalBooksStore().getBook(bookId)
    if (!meta) throw new Error('本地书不存在或已被删除')
    const slice = meta.chapters.find(c => c.id === chapterId)
    if (!slice) throw new Error('章节不存在')
    const text = await loadLocalNovelText(bookId)
    return text.slice(slice.start, slice.end).trim()
  },
}
