/**
 * 小说书源健康检测 composable（C13 收编后为 core/source-health 骨架的域侧接线）。
 *
 * 检测逻辑适配小说适配器能力（probe 留在本文件——端测试经 vi.mock('../../adapters/*') 注入）：
 *   - connect: 站点可达性（fetch origin，验证 DNS + HTTP 能通）
 *   - search: 搜索功能（固定关键词「测试」，空结果也算 ok，只要不抛错）
 * 连通已失败时不再发搜索请求，避免对不可达源重复打 /search.php。
 *
 * 不测 detail/read：需要 valid bookId，不适合启动时的批量探测。
 */
import { getAllNovelAdapters } from '../adapters/factory'
import { fetchText } from '../adapters/utils'
import { useNovelSourceHealthStore } from '../stores/novel-source-health'
import type { NovelSourceHealth } from '../types/novel-health'
import type { INovelAdapter } from '../adapters/types'
import { createSourceHealthChecker } from '../../core/source-health'
import type { SourceCapabilityProbe, SourceProbeOutcome } from '../../core/source-health'

const SEARCH_KEYWORD = '测试'

async function probeNovelAdapter(adapter: INovelAdapter): Promise<SourceProbeOutcome> {
  const capabilities: Record<string, SourceCapabilityProbe> = {}
  let connectOk = false

  // 能力 1: connect — fetch origin（所有适配器都测）
  try {
    // 从 adapter 提取 origin URL；保真 http/https 协议，明文 HTTP 源不能被强制升级成 https
    const origin = adapter.origin
    if (origin) {
      await fetchText(origin, { timeout: 8000, retries: 0 })
    }
    capabilities.connect = { ok: true }
    connectOk = true
  }
  catch (err) {
    capabilities.connect = { ok: false, error: (err as Error).message }
  }

  // 能力 2: search — 仅声明了 search 能力的适配器才测。
  // 连通已失败时不再发搜索请求，避免对不可达源重复打 /search.php
  if (adapter.capabilities.search && adapter.search) {
    if (!connectOk) {
      capabilities.search = { ok: false, error: '跳过（连通失败）' }
    }
    else {
      try {
        const results = await adapter.search(SEARCH_KEYWORD)
        capabilities.search = { ok: true, count: results.length }
      }
      catch (err) {
        capabilities.search = { ok: false, error: (err as Error).message }
      }
    }
  }

  return { capabilities }
}

const checker = createSourceHealthChecker<INovelAdapter, NovelSourceHealth>({
  useStore: () => useNovelSourceHealthStore(),
  probe: probeNovelAdapter,
  buildRecord: ({ site, status, latencyMs, capabilities, probes, error, checkedAt }) => ({
    siteId: site.key,
    siteName: site.name,
    status,
    latencyMs,
    searchResultCount: probes.search?.count,
    error,
    capabilities: capabilities as NovelSourceHealth['capabilities'],
    checkedAt,
  }),
  findById: id => getAllNovelAdapters().find(a => a.key === id),
  getId: adapter => adapter.key,
  listCandidates: () => getAllNovelAdapters(),
  // 启动/聚合插件导入时只补缺失或超过 1 小时的结果，避免每次启动重复打所有书源
  //（novel 特有行为，video/live/comic 均为全量重测——经 fillStaleOnly 显式保留）
  fillStaleOnly: true,
})

export function useNovelSourceHealth() {
  return {
    checkOne: checker.checkOne,
    checkAllInBackground: checker.checkAllInBackground,
    runCheck: checker.runCheck,
  }
}
