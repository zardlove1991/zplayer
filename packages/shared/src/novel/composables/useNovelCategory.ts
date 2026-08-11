/**
 * 小说分类浏览 composable
 *
 * 职责：
 *   1. 取一个具备 category 能力的 adapter
 *   2. 调 adapter.getCategoryBooks() 拉取分类书籍列表（分页）
 *   3. 同源快路径：adapter 支持 detail+read 时，直接构造 resolved 源（不需跨源解析）
 *
 * 与 useNovelRanking 对称：榜单是"发现热门"，分类是"按类型逛"。
 */
import { getCategoryNovelAdapters } from '../adapters/factory'
import { getSearchableNovelAdapters } from '../adapters/factory'
import type { CategoryEntry, NovelCategory, NovelSearchResult } from '../adapters/types'
import type { INovelAdapter } from '../adapters/types'
import { resolveBookSources } from './useNovelRanking'
import type { ResolveCache } from '../utils/novel-resolve-cache'
import { localStorageResolveCache } from '../utils/novel-resolve-cache'
import { parallelWithLimit } from '../utils/concurrency'

// ─── 公共类型 ────────────────────────────────────────────────

/** 分类浏览条目：复用 RankEntry，加上 resolved 源信息 */
export interface CategoryBook extends CategoryEntry {
  /** 默认（最优）可读源 —— 命中后可点击进入阅读 */
  resolved: NovelSearchResult | null
  /** 所有命中的可读源候选 —— 详情页"换源"用 */
  resolvedSources: NovelSearchResult[]
}

// ─── 分类列表（动态）──────────────────────────────────────────

/**
 * 当前可用的分类列表：取第一个具备 category 能力的 adapter 的分类。
 * 空壳模式（无内置源）下依赖聚合插件/用户规则导入的 rank/category 规则；
 * 没有任何分类源时返回 []，由页面做空态引导。
 */
export function getNovelCategories(): NovelCategory[] {
  const adapter = getCategoryNovelAdapters()[0]
  return adapter?.getCategories?.() ?? []
}

// ─── 公共 API ────────────────────────────────────────────────

export interface LoadCategoryOptions {
  /** 每页条数（adapter 可忽略，使用站点默认） */
  topN?: number
  /** 解析并发数（默认 4） */
  resolveConcurrency?: number
  /** 跳过跨源解析（纯展示模式，同源快路径仍会构造 resolved） */
  skipResolve?: boolean
  /** 注入缓存实现 */
  cache?: ResolveCache
}

/**
 * 取第一个具备 category 能力的 adapter。
 */
function pickCategoryAdapter(): INovelAdapter | undefined {
  return getCategoryNovelAdapters().find(a => a.getCategoryBooks)
}

/**
 * 加载一个分类的书籍列表（指定页码）。
 *
 * 同源快路径：adapter 支持 detail+read 时直接构造 resolved 源（如 biquge1）。
 * 跨源路径：adapter 不支持 detail+read 时走多源解析（如纯列表站）。
 *
 * @returns CategoryBook[] + totalPages
 * @throws 当没有 category 能力的 adapter 时
 */
export async function loadCategoryBooks(
  categoryId: string,
  page = 1,
  options: LoadCategoryOptions = {},
): Promise<{ books: CategoryBook[], totalPages: number }> {
  const { skipResolve = false, resolveConcurrency = 4 } = options

  const adapter = pickCategoryAdapter()
  if (!adapter?.getCategoryBooks) throw new Error('没有可用的分类浏览 adapter')

  const result = await adapter.getCategoryBooks(categoryId, page, options.topN)
  if (!result.books.length) return { books: [], totalPages: result.totalPages }

  const mapped: CategoryBook[] = result.books.map(e => ({
    ...e,
    resolved: null,
    resolvedSources: [],
  }))

  // 同源快路径：adapter 支持 detail+read → 直接构造 resolved
  if (adapter.capabilities.detail && adapter.capabilities.read) {
    for (const item of mapped) {
      item.resolved = {
        site: adapter.key,
        bookId: item.id,
        title: item.title,
        author: item.author,
        url: item.sourceUrl,
      }
      item.resolvedSources = [item.resolved]
    }
    return { books: mapped, totalPages: result.totalPages }
  }

  // 跨源解析路径
  if (skipResolve || !getSearchableNovelAdapters().length) {
    return { books: mapped, totalPages: result.totalPages }
  }

  const cache = options.cache ?? localStorageResolveCache()
  const resolved = await parallelWithLimit(mapped, resolveConcurrency, async (entry) => {
    try {
      return await resolveBookSources(entry.title, entry.author, cache)
    }
    catch {
      return []
    }
  })

  for (let i = 0; i < mapped.length; i++) {
    mapped[i].resolvedSources = resolved[i]
    mapped[i].resolved = resolved[i][0] ?? null
  }

  return { books: mapped, totalPages: result.totalPages }
}
