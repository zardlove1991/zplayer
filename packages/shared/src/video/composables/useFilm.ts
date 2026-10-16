import { useSource } from './useSource'
import { createSingleFlight } from '../../core/concurrency'
import type { CmsVideo } from '../adapters/types'

/** 模块级 single-flight：同关键词并发搜索共享同一轮请求（连点/多组件同时触发只打一轮）。 */
const crossSourceSearchFlight = createSingleFlight()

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

  /**
   * 跨源聚合搜索: 并发查所有启用站点, 每源限 20 条, 结果带站点标记扁平合并。
   * 供 Desktop 搜索页 / Mobile 搜索页使用 (模式同 useMusic().crossSourceSearch)。
   */
  async function crossSourceSearch(keyword: string): Promise<{ source: string, sourceId: string, video: CmsVideo }[]> {
    const kw = keyword.trim()
    if (!kw) return []
    // shallow copy per caller：共享的是「一轮请求」，不共享可变结果引用（并发调用方各自排序/过滤互不干扰，与收敛前语义一致）
    return crossSourceSearchFlight(kw, () => crossSourceSearchRun(kw)).then(list => [...list])
  }

  async function crossSourceSearchRun(kw: string): Promise<{ source: string, sourceId: string, video: CmsVideo }[]> {
    const PER_SOURCE_LIMIT = 20
    // 整体超时(2026-09 审计 5.7):最慢的源(冷启动 WBI / 慢 alist)不能拖死整页搜索;
    // 超时直接返回空结果(确定性语义,部分结果不聚合),被抛弃的搜索请求自行结束后丢弃
    const SEARCH_TIMEOUT_MS = 8000
    const searchOne = async (site: { id: string, name: string }) => {
      const adapter = getAdapter(site.id)
      if (!adapter?.capabilities.search || !adapter.search) return []
      try {
        const res = await adapter.search(kw, 1)
        return (res?.list || []).slice(0, PER_SOURCE_LIMIT).map(v => ({
          source: site.name,
          sourceId: site.id,
          video: v,
        }))
      }
      catch {
        return []
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    type SearchHit = { source: string, sourceId: string, video: CmsVideo }
    const results = await Promise.race([
      Promise.all(sites.value.map(searchOne)),
      new Promise<SearchHit[][]>((resolve) => {
        timer = setTimeout(() => resolve(sites.value.map(() => [] as SearchHit[])), SEARCH_TIMEOUT_MS)
      }),
    ])
    if (timer) clearTimeout(timer)
    return results.flat()
  }

  return {
    getCategories,
    getVideoList,
    getVideoDetail,
    search,
    getPlayUrl,
    crossSourceSearch,
  }
}
