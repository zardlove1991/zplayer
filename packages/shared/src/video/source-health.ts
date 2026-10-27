/**
 * 视频源健康检测（C13 收编后唯一实现）。
 *
 * 收编前 mobile（apps/mobile/src/composables/useSiteHealth.ts）与 TV
 * （apps/tv/src/composables/useSiteHealth.ts）各持一份逐字同构副本，探测逻辑
 * 以 mobile 版为基准（能力顺序执行；TV 版的 Promise.all 并行是漂移，随收编归一）。
 * 各端以 createSiteHealthChecker(useHealthStore) 接线自己的健康 store
 * （store id 保持原值：mobile/desktop 'site-health'、TV 'tv-site-health'，
 * 持久化数据零迁移）。
 */
import { describeHttpError } from '../core'
import { createAdapter } from './adapters/factory'
import { useSiteStore } from './stores/site'
import type { Site } from './stores/site'
import {
  createSourceHealthChecker,
  createSourceHealthFormat,
} from '../core/source-health'
import type {
  SourceCapabilityProbe,
  SourceHealthRecordBase,
  SourceHealthStoreApi,
  SourceProbeOutcome,
  SourceSearchHealthState,
} from '../core/source-health'

export type HealthStatus = SourceHealthRecordBase['status']
export type CapabilityStatus = 'ok' | 'fail'

export interface SiteHealth extends SourceHealthRecordBase, SourceSearchHealthState {
  siteId: string
  categoryCount?: number
  /** 能力分项。缺键 = 未探测（向后兼容老记录，见 docs/SITE-HEALTH-CAPABILITIES-SPEC.md） */
  capabilities?: {
    list?: CapabilityStatus
    search?: CapabilityStatus
  }
}

/**
 * 对单个源跑 list + search 两能力探测：
 * - list：getCategories + 取首分类 getVideoList（真联网，解决 bilibili 假健康）
 * - search：固定关键词「测试」1 页；空结果也算 ok
 * - adapter 都建不出来 → 两能力都 fail + 一条 adapter 错误
 */
async function probeSiteHealth(site: Site): Promise<SourceProbeOutcome> {
  const capabilities: Record<string, SourceCapabilityProbe> = {}
  const errors: string[] = []
  let categoryCount: number | undefined

  let adapter: ReturnType<typeof createAdapter> | undefined
  try {
    adapter = createAdapter(site)
  }
  catch (err) {
    // adapter 都建不出来 → 两个能力都测不了
    capabilities.list = { ok: false }
    capabilities.search = { ok: false }
    errors.push(`adapter: ${describeHttpError(err)}`)
  }

  if (adapter) {
    // 能力 1: list（capabilities 守卫：声明不支持或方法缺失直接记 fail，不发请求）
    try {
      if (!adapter.capabilities.list || !adapter.getCategories || !adapter.getVideoList) {
        throw new Error('该源不支持分类列表')
      }
      const cats = await adapter.getCategories()
      categoryCount = cats.length
      if (cats.length > 0)
        await adapter.getVideoList(cats[0].id, 1)
      capabilities.list = { ok: true, count: categoryCount }
    }
    catch (err) {
      capabilities.list = { ok: false, error: describeHttpError(err) }
    }

    // 能力 2: search（固定关键词「测试」，1 页；空结果也算 ok）
    try {
      if (!adapter.capabilities.search || !adapter.search) throw new Error('该源不支持搜索')
      await adapter.search('测试', 1)
      capabilities.search = { ok: true }
    }
    catch (err) {
      capabilities.search = { ok: false, error: describeHttpError(err) }
    }
  }

  return { capabilities, errors }
}

/** 视频源健康检测器工厂：各端传入自己的健康 store（id 保持原值） */
export function createSiteHealthChecker(
  useHealthStore: () => SourceHealthStoreApi<SiteHealth>,
  opts: {
    /** 写入前合并旧记录（批次 E：桌面保留搜索阶梯字段；mobile/TV 不传=整体覆盖） */
    mergeRecord?: (fresh: SiteHealth, prev: SiteHealth | undefined) => SiteHealth
  } = {},
) {
  return createSourceHealthChecker<Site, SiteHealth>({
    useStore: useHealthStore,
    probe: probeSiteHealth,
    buildRecord: ({ site, status, latencyMs, capabilities, probes, error, checkedAt }) => ({
      siteId: site.id,
      status,
      latencyMs,
      categoryCount: probes.list?.count,
      error,
      capabilities: capabilities as SiteHealth['capabilities'],
      checkedAt,
    }),
    findById: id => useSiteStore().sites.find(s => s.id === id),
    getId: site => site.id,
    listCandidates: () => useSiteStore().enabledSites,
    isEnabled: site => site.enabled,
    ...(opts.mergeRecord ? { mergeRecord: opts.mergeRecord } : {}),
  })
}

/** format 五件套（video 域绑定：healthy 计数段「N 分类」/「无分类数据」） */
export const siteHealthFormat = createSourceHealthFormat<SiteHealth>({
  healthySuffix: r => ` · ${r.categoryCount === 0 ? '无分类数据' : `${r.categoryCount} 分类`}`,
})

/** 便捷命名导出（desktop 启动清理/弹窗摘要用；mobile/TV 走各自域文件别名） */
export const summarizeSiteHealth = siteHealthFormat.summarize
export const pruneSiteHealthOrphans = siteHealthFormat.pruneOrphans
export const isSiteHealthStale = siteHealthFormat.isStale
export const siteHealthDotClassFor = siteHealthFormat.dotClassFor
export const formatSiteHealthRelativeTime = siteHealthFormat.formatRelativeTime
export { SOURCE_HEALTH_STALE_MS as SITE_HEALTH_STALE_MS, SOURCE_HEALTH_EXPIRED_MS as SITE_HEALTH_EXPIRED_MS } from '../core/source-health'
/** 搜索自动停用阶梯（批次 E）：UI 与桌面搜索链直接从 @zplayer/shared/video 取 */
export {
  applySearchOutcome,
  describeSourceDisable,
  isSourceSearchDisabled,
  SOURCE_SEARCH_DISABLE_LADDER_MS,
  SOURCE_SEARCH_DISABLED_PERMANENT,
  SOURCE_SEARCH_FAIL_THRESHOLD,
  SOURCE_SEARCH_INVALIDATE_MS,
} from '../core/source-health'
export type { SourceSearchHealthState } from '../core/source-health'
