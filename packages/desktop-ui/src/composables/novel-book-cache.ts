/**
 * 详情/目录/阅读器共享的章节列表内存缓存。
 * 解决 mobile 的"detail 预加载全书目，但 reader 只 refetch 首页"碎片化问题。
 */
import { getNovelBookDetail, preloadNovelAllChapters, type NovelBook } from '@zplayer/shared/novel'

const cache = new Map<string, { book: NovelBook, ts: number }>()
const TTL = 30 * 60 * 1000

export function getCachedBook(site: string, bookId: string): NovelBook | undefined {
  const hit = cache.get(`${site}:${bookId}`)
  if (hit && Date.now() - hit.ts < TTL) return hit.book
  return undefined
}

export function setCachedBook(book: NovelBook): void {
  cache.set(`${book.site}:${book.bookId}`, { book, ts: Date.now() })
}

/** 优先读缓存，miss 时 fetch。totalPages>1 时后台预加载全书目。 */
export async function loadBook(site: string, bookId: string): Promise<NovelBook> {
  const cached = getCachedBook(site, bookId)
  if (cached) return cached

  let book = await getNovelBookDetail(site, bookId)
  if (book.totalPages && book.totalPages > 1) {
    const all = await preloadNovelAllChapters(site, bookId)
    if (all.length) book = { ...book, chapters: all }
  }
  setCachedBook(book)
  return book
}