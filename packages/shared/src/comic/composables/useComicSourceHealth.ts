/**
 * 漫画源健康检测 composable。
 *
 * 与视频源 useSiteHealth / 小说 useNovelSourceHealth 结构对齐，检测逻辑适配漫画适配器能力：
 *   - home: 首页 getHome（真联网，覆盖漫画库主功能）
 *   - search: 搜索功能（固定关键词「测试」，空结果也算 ok，只要不抛错）
 *
 * 不测 detail/read：需要有效 bookId，不适合启动时的批量探测。
 */
import { getAllComicAdapters } from '../adapters/factory'
import { useComicSourceHealthStore } from '../stores/comic-source-health'
import type { ComicSourceHealth, ComicHealthStatus, ComicCapabilityStatus } from '../types/comic-health'
import type { IComicAdapter } from '../adapters/types'

const CONCURRENCY = 2
const SEARCH_KEYWORD = '测试'

export function useComicSourceHealth() {
  const healthStore = useComicSourceHealthStore()

  /**
   * 对单个适配器跑一次检测，返回纯结果（不写 store）。
   * 能力级粒度：测 home + search 两能力，独立 try/catch。
   */
  async function runCheck(adapter: IComicAdapter): Promise<ComicSourceHealth> {
    const t0 = Date.now()
    const capabilities: Record<string, ComicCapabilityStatus> = {}
    const errors: string[] = []
    let searchResultCount: number | undefined

    // 能力 1: home — 首页接口真联网（声明了 home 的适配器才测）
    if (adapter.capabilities.home && adapter.getHome) {
      try {
        await adapter.getHome()
        capabilities.home = 'ok'
      }
      catch (err) {
        capabilities.home = 'fail'
        errors.push(`home: ${(err as Error).message}`)
      }
    }

    // 能力 2: search — 固定关键词「测试」，1 页；空结果也算 ok
    if (adapter.capabilities.search && adapter.search) {
      try {
        const results = await adapter.search(SEARCH_KEYWORD)
        searchResultCount = results.length
        capabilities.search = 'ok'
      }
      catch (err) {
        capabilities.search = 'fail'
        errors.push(`search: ${(err as Error).message}`)
      }
    }

    // 算 status：全 ok=healthy，全 fail=unhealthy，部分=degraded
    const values = Object.values(capabilities)
    const failCount = values.filter(s => s === 'fail').length
    const status: ComicHealthStatus
      = failCount === 0 ? 'healthy'
        : failCount === values.length ? 'unhealthy'
          : 'degraded'

    return {
      siteId: adapter.key,
      siteName: adapter.name,
      status,
      latencyMs: Date.now() - t0,
      searchResultCount,
      error: errors.length > 0 ? errors.join(' | ') : undefined,
      capabilities,
      checkedAt: Date.now(),
    }
  }

  /**
   * 写入 store 的检查。同一源 in-flight 时短路返回 null。
   */
  async function checkOne(siteId: string): Promise<ComicSourceHealth | null> {
    if (healthStore.isSiteChecking(siteId)) return null
    const adapter = getAllComicAdapters().find(a => a.key === siteId)
    if (!adapter) return null

    healthStore.setChecking(siteId, true)
    try {
      const result = await runCheck(adapter)
      healthStore.setResult(result)
      return result
    }
    finally {
      healthStore.setChecking(siteId, false)
    }
  }

  /**
   * 启动后台检测：所有注册适配器，concurrency=2 worker pool。
   * fire-and-forget —— App.vue onMounted 调用即可，不阻塞首屏。
   */
  async function checkAllInBackground(): Promise<void> {
    const adapters = getAllComicAdapters()
    if (!adapters.length) return
    const queue = [...adapters]
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const adapter = queue.shift()!
        await checkOne(adapter.key)
      }
    })
    await Promise.all(workers)
  }

  return { checkOne, checkAllInBackground, runCheck }
}