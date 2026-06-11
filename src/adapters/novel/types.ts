/**
 * Novel adapter types — shared across all novel site adapters.
 */

/** Capabilities that a novel adapter may support. */
export interface NovelCapabilities {
  search: boolean
  detail: boolean
  read: boolean
}

/** A single search result from a novel site. */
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

/** Full book detail including chapter list. */
export interface NovelBook {
  site: string
  bookId: string
  title: string
  author: string
  description?: string
  coverUrl?: string
  tags?: string[]
  sourceUrl?: string
  chapters: NovelChapter[]
}

/** A chapter entry in the book's table of contents. */
export interface NovelChapter {
  id: string
  title: string
  url?: string
  volume?: string
}

/** Descriptor for UI display (site list / channel picker). */
export interface NovelSiteDescriptor {
  key: string
  name: string
  capabilities: NovelCapabilities
}

/**
 * The core interface every novel adapter must implement.
 *
 * Lifecycle:
 *   search(keyword) → NovelSearchResult[]
 *   getBookDetail(bookId) → NovelBook (with chapters[])
 *   getChapterContent(bookId, chapterId, chapterUrl?) → string (plain text)
 */
export interface INovelAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: NovelCapabilities

  search(keyword: string, page?: number): Promise<NovelSearchResult[]>
  getBookDetail(bookId: string): Promise<NovelBook>
  getChapterContent(bookId: string, chapterId: string, chapterUrl?: string): Promise<string>
}
