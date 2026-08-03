/**
 * Novel composable — wraps novel adapters for page consumption.
 *
 * Provides:
 *   - aggregatedSearch: search across all registered adapters, merge by title+author
 *   - getNovelBookDetail: fetch book detail with chapter list from a specific site
 *   - getNovelChapterContent: fetch chapter text from a specific site
 *   - useNovelAdapter: get raw adapter for advanced usage (rankings, categories, etc.)
 */
import { getAllNovelAdapters, getNovelAdapter, getSearchableNovelAdapters } from '../adapters/factory'
import { novelMergeKey } from '../adapters/match'
import type { INovelAdapter, NovelBook, NovelChapter, NovelSearchResult } from '../adapters/types'

// ─── merged search result (for aggregated cross-site search) ────────

export interface MergedSearchResult {
  /** Composite key for v-for: `${title}::${author}` */
  key: string
  title: string
  author: string
  description?: string
  coverUrl?: string
  latestChapter?: string
  /** The site key of the preferred (first) result */
  preferredSite: string
  /** The first (preferred) search result */
  primary: NovelSearchResult
  /** All results across sites for this title+author */
  sources: NovelSearchResult[]
  /** Number of sites that have this book */
  sourceCount: number
}

// ─── adapter lookup ─────────────────────────────────────────

function requireAdapter(site: string): INovelAdapter {
  const adapter = getNovelAdapter(site)
  if (!adapter) throw new Error(`未找到站点适配器: ${site}`)
  return adapter
}

// ─── public API ─────────────────────────────────────────────

/**
 * Search across all registered novel adapters and merge results by (title, author).
 */
export async function aggregatedSearch(keyword: string): Promise<{
  results: MergedSearchResult[]
  warnings: Record<string, string>
}> {
  const adapters = getAllNovelAdapters().filter(a => a.capabilities.search)
  const warnings: Record<string, string> = {}

  // Search all adapters in parallel
  const settled = await Promise.allSettled(
    adapters.map(async (adapter) => {
      if (!adapter.search) return { site: adapter.key, books: [] }
      const books = await adapter.search(keyword)
      return { site: adapter.key, books }
    }),
  )

  // Collect all results
  const allResults: Array<{ site: string, books: NovelSearchResult[] }> = []
  for (let i = 0; i < settled.length; i++) {
    const result = settled[i]
    if (result.status === 'fulfilled') {
      allResults.push(result.value)
    }
    else {
      const adapter = adapters[i]
      warnings[adapter.name] = result.reason?.message || '搜索失败'
    }
  }

  // Merge by normalized (title, author)
  const mergedMap = new Map<string, MergedSearchResult>()

  for (const { site, books } of allResults) {
    for (const book of books) {
      const mergeKey = novelMergeKey(book.title, book.author)
      const existing = mergedMap.get(mergeKey)
      if (existing) {
        existing.sources.push(book)
        existing.sourceCount++
        // Prefer a result that has a cover if the first one doesn't
        if (!existing.coverUrl && book.coverUrl) {
          existing.coverUrl = book.coverUrl
        }
      }
      else {
        mergedMap.set(mergeKey, {
          key: mergeKey,
          title: book.title,
          author: book.author,
          description: book.description,
          coverUrl: book.coverUrl,
          latestChapter: book.latestChapter,
          preferredSite: site,
          primary: book,
          sources: [book],
          sourceCount: 1,
        })
      }
    }
  }

  // Sort by source count (more sources = more popular), then alphabetically
  const results = Array.from(mergedMap.values()).sort((a, b) => {
    if (b.sourceCount !== a.sourceCount) return b.sourceCount - a.sourceCount
    return a.title.localeCompare(b.title)
  })

  return { results, warnings }
}

/**
 * Get book detail with chapter list from a specific site.
 */
export async function getNovelBookDetail(site: string, bookId: string): Promise<NovelBook> {
  const adapter = requireAdapter(site)
  if (!adapter.getBookDetail) {
    throw new Error(`站点 ${site} 不支持详情查询`)
  }
  return adapter.getBookDetail(bookId)
}

/**
 * Get chapter text content from a specific site.
 * Requires chapterUrl from the chapter list.
 */
export async function getNovelChapterContent(site: string, bookId: string, chapterId: string, chapterUrl?: string): Promise<string> {
  const adapter = requireAdapter(site)
  if (!adapter.getChapterContent) {
    throw new Error(`站点 ${site} 不支持章节阅读`)
  }
  return adapter.getChapterContent(bookId, chapterId, chapterUrl)
}

/**
 * 后台并发预加载全部分页（detail 页面用）。适配器需实现 preloadAllChapters。
 * 拉取失败 / 适配器不支持时返回空数组（catalog 仍显示首页）。
 */
export async function preloadNovelAllChapters(site: string, bookId: string): Promise<NovelChapter[]> {
  const adapter = getNovelAdapter(site)
  if (!adapter?.preloadAllChapters) return []
  return adapter.preloadAllChapters(bookId)
}

/** 取 raw adapter。默认取第一个已注册的 search-capable adapter（不再指向已下线的 biquge22）。 */
export function useNovelAdapter(site?: string): INovelAdapter {
  const key = site ?? getSearchableNovelAdapters()[0]?.key
  if (!key) throw new Error('没有可用的小说适配器')
  return requireAdapter(key)
}

// ─── helpers ────────────────────────────────────────────────
// 字符串归一化与跨源合并键已迁移到 ../adapters/match
