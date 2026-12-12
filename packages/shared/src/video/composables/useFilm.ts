import { useSource } from './useSource'
import {
  crossSourceSearch as crossSourceSearchEngine,
  retrySourceSearch as retrySourceSearchEngine,
  type CrossSearchDeps,
  type CrossSourceSearchOpts,
  type SourceSearchOutcome,
} from '../cross-search'

// 跨源聚合搜索引擎已拆到 ../cross-search.ts（显式片单与适配器工厂入参，不读 store）。
// 本文件保留 useFilm() 门面与导出面，App 三端调用方零改动。
export { CROSS_SEARCH_MAX_TOTAL } from '../cross-search'
export type {
  CrossSearchHit,
  CrossSourceSearchOpts,
  CrossSourceSearchSummary,
  SourceSearchOutcome,
} from '../cross-search'

export function useFilm() {
  const { currentAdapter, sites, getAdapter } = useSource()

  // Step 2 守卫统一收口：capabilities 声明 + 方法存在双检查，不支持则降级（空/null）而非抛错。
  // 走 useFilm 的调用方（desktop Player/Search 主路径、缓存按钮、petBridge）自动获得降级。

  async function getCategories() {
    const a = currentAdapter.value
    if (!a?.capabilities.categories || !a.getCategories) return []
    return a.getCategories()
  }

  async function getVideoList(tid: string, page: number, filters?: Record<string, any>) {
    const a = currentAdapter.value
    if (!a?.capabilities.list || !a.getVideoList) return null
    return a.getVideoList(tid, page, filters)
  }

  async function getVideoDetail(id: string) {
    const a = currentAdapter.value
    if (!a?.capabilities.detail || !a.getVideoDetail) return null
    return a.getVideoDetail(id)
  }

  async function search(keyword: string, page: number) {
    const a = currentAdapter.value
    if (!a?.capabilities.search || !a.search) return null
    return a.search(keyword, page)
  }

  async function getPlayUrl(playFlag: string, playUrl: string) {
    const a = currentAdapter.value
    if (!a?.capabilities.playUrl || !a.getPlayUrl) return []
    return a.getPlayUrl(playFlag, playUrl)
  }

  // 每次调用都现取 sites.value，避免 useFilm() 创建时的 ref 快照冻结片单（启用/停用源后失效）。
  const deps = (): CrossSearchDeps => ({ sites: sites.value, getAdapter })

  function crossSourceSearch(keyword: string, opts?: CrossSourceSearchOpts) {
    return crossSourceSearchEngine(keyword, opts, deps())
  }

  function retrySourceSearch(siteId: string, keyword: string, perSourceTimeoutMs?: number) {
    return retrySourceSearchEngine(siteId, keyword, perSourceTimeoutMs ?? 10_000, deps())
  }

  return {
    getCategories,
    getVideoList,
    getVideoDetail,
    search,
    getPlayUrl,
    crossSourceSearch,
    retrySourceSearch,
  }
}
