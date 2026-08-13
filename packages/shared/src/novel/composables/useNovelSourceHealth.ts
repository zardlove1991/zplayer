/**
 * 小说书源健康检测 composable。
 *
 * 与视频源 useSiteHealth 结构对齐，但检测逻辑适配小说适配器能力：
 *   - connect: 站点可达性（fetch origin，验证 DNS + HTTP 能通）
 *   - search: 搜索功能（固定关键词「测试」，空结果也算 ok，只要不抛错）
 *
 * 不测 detail/read：需要 valid bookId，不适合启动时的批量探测。
 */
import { getAllNovelAdapters } from '../adapters/factory'
import { fetchText } from '../adapters/utils'
import { useNovelSourceHealthStore } from '../stores/novel-source-health'
import { isNovelHealthStale } from '../utils/novel-health'
import type { NovelSourceHealth, NovelHealthStatus, NovelCapabilityStatus } from '../types/novel-health'
import type { INovelAdapter } from '../adapters/types'

const CONCURRENCY = 2
const SEARCH_KEYWORD = '测试'

export function useNovelSourceHealth() {
  const healthStore = useNovelSourceHealthStore()

  /**
   * 对单个适配器跑一次检测，返回纯结果（不写 store）。
   * P1 能力级粒度：测 connect + search 两能力，独立 try/catch。
   */
  async function runCheck(adapter: INovelAdapter): Promise<NovelSourceHealth> {
    const t0 = Date.now()
    const capabilities: Record<string, NovelCapabilityStatus> = {}
    const errors: string[] = []
    let searchResultCount: number | undefined
    let connectOk = false

    // 能力 1: connect — fetch origin（所有适配器都测）
    try {
      // 从 adapter 提取 origin URL
      const origin = getAdapterOrigin(adapter)
      if (origin) {
        await fetchText(origin, { timeout: 8000, retries: 0 })
      }
      capabilities.connect = 'ok'
      connectOk = true
    }
    catch (err) {
      capabilities.connect = 'fail'
      errors.push(`connect: ${(err as Error).message}`)
    }

    // 能力 2: search — 仅声明了 search 能力的适配器才测。
    // 连通已失败时不再发搜索请求，避免对不可达源重复打 /search.php
    if (adapter.capabilities.search && adapter.search) {
      if (!connectOk) {
        capabilities.search = 'fail'
        errors.push('search: 跳过（连通失败）')
      }
      else {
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
    }

    // 算 status：全 ok=healthy，全 fail=unhealthy，部分=degraded
    const values = Object.values(capabilities)
    const failCount = values.filter(s => s === 'fail').length
    const status: NovelHealthStatus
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
  async function checkOne(siteId: string): Promise<NovelSourceHealth | null> {
    if (healthStore.isSiteChecking(siteId)) return null
    const adapter = getAllNovelAdapters().find(a => a.key === siteId)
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
   * 启动后台检测：补齐缺失/超过 1 小时的记录，concurrency=2 worker pool。
   * fire-and-forget —— App.vue onLaunch 调用即可，不阻塞首屏。
   */
  async function checkAllInBackground(): Promise<void> {
    const adapters = getAllNovelAdapters()
    if (!adapters.length) return
    // 启动/聚合插件导入时只补缺失或超过 1 小时的结果，避免每次启动重复打所有书源
    const queue = adapters.filter(a => isNovelHealthStale(a.key, healthStore.results))
    if (!queue.length) return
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

/**
 * 从适配器实例提取 origin URL。
 * 硬编码适配器有 BASE_URL 常量；规则适配器的 origin 在 rule 上。
 */
function getAdapterOrigin(adapter: INovelAdapter): string {
  // 优先：适配器真实 origin（规则源保真 http/https 协议，明文 HTTP 源不能被强制升级成 https）
  if (adapter.origin) return adapter.origin

  // 兜底：无 origin 字段的老适配器从 key 反推（默认 https，老适配器均为 https 源）
  const key = adapter.key
  if (key.includes('_')) {
    // www_biquwu_cc → https://www.biquwu.cc
    const host = key.replace(/_/g, '.')
    return `https://${host}`
  }
  // 硬编码适配器：已知映射
  const originMap: Record<string, string> = {
    biquge1: 'https://www.biquge1.com',
    zdzn: 'https://www.zdzn.net',
    fsshu: 'https://www.fsshu.com',
  }
  return originMap[key] || ''
}
