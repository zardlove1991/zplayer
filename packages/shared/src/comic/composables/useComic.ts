/**
 * Comic composable — 包装 comic adapter 供页面消费。
 *
 * 提供：
 *   - searchComic / getComicBookDetail / getComicChapters / getComicChapterContent / getComicHome
 *   - 列表类方法失败返回空（不阻塞整页）；详情/正文抛错带中文文案（页面 toast）
 */
import { getComicAdapter } from '../adapters/factory'
import type {
  ComicBook, ComicChapter, ComicChapterContent, ComicHomeResult, ComicListItem,
} from '../adapters/types'

export const DEFAULT_COMIC_SITE = 'copymanga'

export async function searchComic(
  keyword: string,
  page = 1,
  site = DEFAULT_COMIC_SITE,
): Promise<ComicListItem[]> {
  const adapter = getComicAdapter(site)
  if (!adapter?.search) return []
  try {
    return await adapter.search(keyword, page)
  }
  catch (e: any) {
    console.warn(`[comic] search failed (${site}):`, e)
    return []
  }
}

export async function getComicBookDetail(site: string, bookId: string): Promise<ComicBook> {
  const adapter = getComicAdapter(site)
  if (!adapter?.getBookDetail) throw new Error(`站点 ${site} 不支持漫画详情`)
  try {
    return await adapter.getBookDetail(bookId)
  }
  catch (e: any) {
    throw new Error(`加载漫画详情失败：${e?.message || e}`)
  }
}

export async function getComicChapters(
  site: string,
  bookId: string,
  groupId: string,
  page = 1,
): Promise<ComicChapter[]> {
  const adapter = getComicAdapter(site)
  if (!adapter?.getChapters) return []
  try {
    return await adapter.getChapters(bookId, groupId, page)
  }
  catch (e: any) {
    console.warn(`[comic] chapters failed (${site}/${bookId}/${groupId}):`, e)
    return []
  }
}

export async function getComicChapterContent(
  site: string,
  bookId: string,
  chapterId: string,
): Promise<ComicChapterContent> {
  const adapter = getComicAdapter(site)
  if (!adapter?.getChapterContent) throw new Error(`站点 ${site} 不支持漫画阅读`)
  try {
    return await adapter.getChapterContent(bookId, chapterId)
  }
  catch (e: any) {
    throw new Error(`加载章节内容失败：${e?.message || e}`)
  }
}

export async function getComicHome(site = DEFAULT_COMIC_SITE): Promise<ComicHomeResult> {
  const empty: ComicHomeResult = { weeklyFree: [], weeklyUpdates: [] }
  const adapter = getComicAdapter(site)
  if (!adapter?.getHome) return empty
  try {
    return await adapter.getHome()
  }
  catch (e: any) {
    console.warn(`[comic] home failed (${site}):`, e)
    return empty
  }
}