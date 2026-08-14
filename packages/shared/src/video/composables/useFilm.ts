import { useSource } from './useSource'
import type { CmsVideo } from '../adapters/types'

export function useFilm() {
  const { currentAdapter, sites, getAdapter } = useSource()

  async function getCategories() {
    if (!currentAdapter.value) return []
    return currentAdapter.value.getCategories()
  }

  async function getVideoList(tid: string, page: number, filters?: Record<string, any>) {
    if (!currentAdapter.value) return null
    return currentAdapter.value.getVideoList(tid, page, filters)
  }

  async function getVideoDetail(id: string) {
    if (!currentAdapter.value) return null
    return currentAdapter.value.getVideoDetail(id)
  }

  async function search(keyword: string, page: number) {
    if (!currentAdapter.value) return null
    return currentAdapter.value.search(keyword, page)
  }

  async function getPlayUrl(playFlag: string, playUrl: string) {
    if (!currentAdapter.value) return []
    return currentAdapter.value.getPlayUrl(playFlag, playUrl)
  }

  /**
   * 跨源聚合搜索: 并发查所有启用站点, 每源限 20 条, 结果带站点标记扁平合并。
   * 供 Desktop 搜索页 / Mobile 搜索页使用 (模式同 useMusic().crossSourceSearch)。
   */
  async function crossSourceSearch(keyword: string): Promise<{ source: string, sourceId: string, video: CmsVideo }[]> {
    const kw = keyword.trim()
    if (!kw) return []
    const PER_SOURCE_LIMIT = 20
    const results = await Promise.all(
      sites.value.map(async (site) => {
        const adapter = getAdapter(site.id)
        if (!adapter) return []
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
      }),
    )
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
