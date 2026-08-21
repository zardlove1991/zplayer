/**
 * Comic composable — 包装 comic adapter 供页面消费。
 *
 * 提供：
 *   - searchComic / getComicBookDetail / getComicChapters / getComicChapterContent / getComicHome / getComicRanking / 分类浏览
 *   - 列表类方法失败返回空（不阻塞整页）；详情/章节/正文抛错带中文文案（页面 toast）
 *
 * 默认源：不传 site 时取 comic-setting store 的 currentSite（用户可切同族镜像），
 * 兜底 DEFAULT_COMIC_SITE（copymanga）。
 */
import {
  getCategoryComicAdapters, getComicAdapter, getAllComicAdapters, getHomeComicAdapters,
  DEFAULT_COMIC_SITE,
} from '../adapters/factory'
import { useComicSettingStore } from '../stores/comic-setting'
import type {
  ComicBook, ComicChapter, ComicChapterContent, ComicHomeResult, ComicListItem,
  ComicCategory, ComicCategoryQuery,
} from '../adapters/types'

/**
 * 解析实际使用源：显式 site 优先；否则用设置里的 currentSite；
 * 若配置的 key 已不存在（如源被移除），回退默认源。
 */
function resolveComicSite(site?: string): string {
  const preferred = site || useComicSettingStore().currentSite || DEFAULT_COMIC_SITE
  if (getComicAdapter(preferred)) return preferred
  // 空壳/源被移除：回退到当前注册表第一个可用源（如聚合插件导入的规则源）
  return getAllComicAdapters()[0]?.key ?? preferred
}

export async function searchComic(
  keyword: string,
  page = 1,
  site?: string,
): Promise<ComicListItem[]> {
  const adapter = getComicAdapter(resolveComicSite(site))
  if (!adapter?.search) return []
  try {
    return await adapter.search(keyword, page)
  }
  catch (e: any) {
    console.warn(`[comic] search failed (${adapter.key}):`, e)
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
  if (!adapter?.getChapters) throw new Error(`站点 ${site} 不支持漫画目录`)
  try {
    return await adapter.getChapters(bookId, groupId, page)
  }
  catch (e: any) {
    throw new Error(`加载漫画章节失败：${e?.message || e}`)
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

export async function getComicRanking(page = 1, site?: string): Promise<ComicListItem[]> {
  const adapter = getComicAdapter(resolveComicSite(site))
  if (!adapter?.getRanking) return []
  try {
    return await adapter.getRanking(page)
  }
  catch (e: any) {
    console.warn(`[comic] ranking failed (${adapter.key}):`, e)
    return []
  }
}

export async function getComicCategories(site?: string): Promise<ComicCategory[]> {
  const adapter = getComicAdapter(resolveComicSite(site))
  if (!adapter?.getCategories) return [{ id: 'all', name: '全部' }]
  try {
    return await adapter.getCategories()
  }
  catch (e: any) {
    console.warn(`[comic] categories failed (${adapter.key}):`, e)
    return [{ id: 'all', name: '全部' }]
  }
}

export async function getComicCategoryComics(
  query: ComicCategoryQuery,
  page = 1,
  site?: string,
): Promise<ComicListItem[]> {
  const primary = getComicAdapter(resolveComicSite(site))
  const candidates = [
    ...(primary?.getCategoryComics ? [primary] : []),
    ...getCategoryComicAdapters().filter(adapter => adapter.key !== primary?.key),
  ]
  const seen = new Set<string>()
  for (const adapter of candidates) {
    if (seen.has(adapter.key)) continue
    seen.add(adapter.key)
    try {
      return await adapter.getCategoryComics!(query, page)
    }
    catch (e: any) {
      console.warn(`[comic] category comics failed (${adapter.key}):`, e)
    }
  }
  return []
}

export async function getComicHome(site?: string): Promise<ComicHomeResult> {
  const empty: ComicHomeResult = { weeklyFree: [], weeklyUpdates: [] }
  // 候选源：解析出的当前源优先（有首页能力时），其余有首页能力的源依次兜底。
  // 当前源接口报错/返回空时换下一个，避免「默认源挂掉就整页空」——例如默认 copymanga
  // 接口不可用时，自动落到其他内置漫画适配器继续出数据。
  const homeAdapters = getHomeComicAdapters()
  const primary = getComicAdapter(resolveComicSite(site))
  const candidates = [
    ...(primary?.getHome ? [primary] : []),
    ...homeAdapters.filter(a => a.key !== primary?.key),
  ]
  const seen = new Set<string>()
  for (const adapter of candidates) {
    if (seen.has(adapter.key)) continue
    seen.add(adapter.key)
    if (!adapter.getHome) continue
    try {
      const home = await adapter.getHome()
      if (home.weeklyFree.length || home.weeklyUpdates.length) return home
    }
    catch (e: any) {
      console.warn(`[comic] home failed (${adapter.key}):`, e)
    }
  }
  return empty
}
