/** 小说搜索结果占位类型（Task 1 临时文件，后续 task 会用 git mv 覆盖为完整真实文件）。 */
export interface NovelSearchResult {
  site: string
  bookId: string
  title: string
  author: string
  description?: string
  coverUrl?: string
  latestChapter?: string
  url?: string
}