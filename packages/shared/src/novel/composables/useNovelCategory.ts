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
import type { CategoryEntry, CategoryResult, NovelCategory, NovelSearchResult } from '../adapters/types'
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
export function getNovelCategories(sourceKey?: string): NovelCategory[] {
  if (sourceKey) {
    const adapter = getCategoryNovelAdapters().find(a => a.key === sourceKey)
    if (adapter) {
      try {
        const cats = adapter.getCategories?.() ?? []
        if (cats.length) return cats
      }
      catch { /* 跳过异常源 */ }
    }
  }
  // 依次尝试：单个源异常/无分类时回退下一个，避免坏源挡住分类入口
  for (const adapter of getCategoryNovelAdapters()) {
    try {
      const cats = adapter.getCategories?.() ?? []
      if (cats.length) return cats
    }
    catch { /* 跳过异常源 */ }
  }
  return []
}

// ─── 公共 API ────────────────────────────────────────────────

export interface LoadCategoryOptions {
  /** 每页条数（adapter 可忽略，使用站点默认） */
  topN?: number
  /** 解析并发数（默认 4） */
  resolveConcurrency?: number
  /** 跳过跨源解析（纯展示模式，同源快路径仍会构造 resolved） */
  skipResolve?: boolean
  /** 显式指定分类 adapter（源管理里用户手动选择的当前书源；失败/无数据时回退自动竞速） */
  categoryAdapterKey?: string
  /** 注入缓存实现 */
  cache?: ResolveCache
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
  const { categoryAdapterKey } = options

  const adapters = getCategoryNovelAdapters().filter(a => a.getCategoryBooks)
  if (!adapters.length) throw new Error('没有可用的分类浏览 adapter')

  // 指定源优先：用户在「源管理」手动选择的当前书源，命中则只跑它；
  // 失败（404/无数据）时回退自动竞速，避免手动选中的坏源阻塞分类浏览
  if (categoryAdapterKey) {
    const picked = adapters.find(a => a.key === categoryAdapterKey)
    if (picked) {
      try {
        const r = await picked.getCategoryBooks!(categoryId, page, options.topN)
        if (r.books.length) return finalizeCategory(picked, r, options)
        console.warn(`[novel] 指定分类源 ${categoryAdapterKey} 无数据，回退自动选择`)
      }
      catch (e) {
        console.warn(`[novel] 指定分类源 ${categoryAdapterKey} 失败，回退自动选择:`, (e as Error)?.message || e)
      }
    }
  }

  // 依次尝试：单个源失败（404/无数据）时回退下一个，避免坏源阻塞分类浏览
  let result: CategoryResult | null = null
  let adapter: INovelAdapter | undefined
  let lastError: unknown
  for (const candidate of adapters) {
    if (!candidate.getCategoryBooks) continue
    try {
      // 注意：必须直接在 candidate 上调用（保留 this 绑定），不能抽成局部变量再调
      const r = await candidate.getCategoryBooks!(categoryId, page, options.topN)
      if (r.books.length) {
        result = r
        adapter = candidate
        break
      }
      result = r // 空结果（404 页 / 无数据）：记下后继续尝试下一个
    }
    catch (e) {
      lastError = e
      console.warn(`[novel] 分类 ${candidate.key} 失败，尝试下一个:`, (e as Error)?.message || e)
    }
  }
  if (!adapter || !result) {
    if (result) return { books: [], totalPages: result.totalPages }
    throw lastError instanceof Error ? lastError : new Error('没有可用的分类浏览 adapter')
  }

  return finalizeCategory(adapter, result, options)
}

/** 映射 + 解析：把 raw CategoryResult 转成带 resolved 源的 CategoryBook[] */
async function finalizeCategory(
  adapter: INovelAdapter,
  result: CategoryResult,
  options: LoadCategoryOptions,
): Promise<{ books: CategoryBook[], totalPages: number }> {
  const { skipResolve = false, resolveConcurrency = 4 } = options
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
