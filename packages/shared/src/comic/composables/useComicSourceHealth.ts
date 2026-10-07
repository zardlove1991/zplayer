/**
 * 漫画源健康检测 composable（C13 收编后为 core/source-health 骨架的域侧接线）。
 *
 * 检测逻辑适配漫画适配器能力（probe 留在本文件）：
 *   - home: 首页 getHome（真联网，覆盖漫画库主功能）
 *   - search: 搜索功能（固定关键词「测试」，空结果也算 ok，只要不抛错）
 *
 * 不测 detail/read：需要有效 bookId，不适合启动时的批量探测。
 */
import { getAllComicAdapters } from '../adapters/factory'
import { useComicSourceHealthStore } from '../stores/comic-source-health'
import type { ComicSourceHealth } from '../types/comic-health'
import type { IComicAdapter } from '../adapters/types'
import { createSourceHealthChecker } from '../../core/source-health'
import type { SourceCapabilityProbe, SourceProbeOutcome } from '../../core/source-health'

const SEARCH_KEYWORD = '测试'

async function probeComicAdapter(adapter: IComicAdapter): Promise<SourceProbeOutcome> {
  const capabilities: Record<string, SourceCapabilityProbe> = {}

  // 能力 1: home — 首页接口真联网（声明了 home 的适配器才测）
  if (adapter.capabilities.home && adapter.getHome) {
    try {
      await adapter.getHome()
      capabilities.home = { ok: true }
    }
    catch (err) {
      capabilities.home = { ok: false, error: (err as Error).message }
    }
  }

  // 能力 2: search — 固定关键词「测试」，1 页；空结果也算 ok
  if (adapter.capabilities.search && adapter.search) {
    try {
      const results = await adapter.search(SEARCH_KEYWORD)
      capabilities.search = { ok: true, count: results.length }
    }
    catch (err) {
      capabilities.search = { ok: false, error: (err as Error).message }
    }
  }

  return { capabilities }
}

const checker = createSourceHealthChecker<IComicAdapter, ComicSourceHealth>({
  useStore: () => useComicSourceHealthStore(),
  probe: probeComicAdapter,
  buildRecord: ({ site, status, latencyMs, capabilities, probes, error, checkedAt }) => ({
    siteId: site.key,
    siteName: site.name,
    status,
    latencyMs,
    searchResultCount: probes.search?.count,
    error,
    capabilities: capabilities as ComicSourceHealth['capabilities'],
    checkedAt,
  }),
  findById: id => getAllComicAdapters().find(a => a.key === id),
  getId: adapter => adapter.key,
  listCandidates: () => getAllComicAdapters(),
})

export function useComicSourceHealth() {
  return {
    checkOne: checker.checkOne,
    checkAllInBackground: checker.checkAllInBackground,
    runCheck: checker.runCheck,
  }
}
