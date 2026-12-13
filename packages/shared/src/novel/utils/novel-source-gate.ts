/**
 * 小说源可用性 gate —— 超时 / 会话熔断 / 健康门控的唯一实现。
 *
 * 引擎 A（resolveBookSources）与引擎 B（aggregatedSearch）共用同一套策略。
 * 三层策略（1/2 任一生效即跳过该源，不发请求）：
 *   1. 健康门控：源管理健康检测判「连通失败 / 搜索失败」且未过期（1h）→ 跳过。
 *   2. 会话熔断：请求层失败一次即跳过该源 10 分钟，成功即复位。
 *   3. 单源超时：每次请求 8s 超时，慢源不再阻塞整条链路。
 *
 * 纯内核（超时 + 熔断）已拆到 ./novel-source-kernel.ts（零 store，CLI 可直用）；
 * 本文件只在纯内核之上叠加读 Pinia store 的健康门控，App 侧导出面不变。
 */
import { useNovelSourceHealthStore } from '../stores/novel-source-health'
import { isNovelHealthStale } from './novel-health'
import { isSourceBreakerActive, resetSourceBreakerForTests, sourceBreakerUntil } from './novel-source-kernel'

export {
  NOVEL_SOURCE_TIMEOUT_MS,
  SOURCE_BREAKER_COOLDOWN_MS,
  clearAllSourceBreakers,
  clearSourceBreaker,
  reportSourceOutcome,
  withSourceTimeout,
} from './novel-source-kernel'

/** 测试隔离：清空会话熔断状态（保留旧导出名）。 */
export function resetSourceGateForTests(): void {
  resetSourceBreakerForTests()
}

/** 该源当前是否应被跳过（健康门控或会话熔断任一生效）。 */
export function isSourceGated(siteKey: string): boolean {
  // 健康门控：connect=fail 或 search=fail 且未过期（1h）
  try {
    const healthResults = useNovelSourceHealthStore().results
    const h = healthResults[siteKey]
    if (
      h && !isNovelHealthStale(siteKey, healthResults)
      && (h.capabilities?.connect === 'fail' || h.capabilities?.search === 'fail')
    ) return true
  }
  catch { /* Pinia 未就绪（Node 测试 / SSR）不门控 */ }

  return isSourceBreakerActive(siteKey)
}

// ─── 熔断可见性（批次 D：源诊断面板消费） ──

export interface GatedSourceInfo {
  key: string
  /** breaker=会话熔断（可解除）；health=源管理健康检测判 fail（1h，去源管理重新检测） */
  reason: 'breaker' | 'health'
  /** breaker：冷却截止时间戳；health：0 */
  until: number
}

/** 列出当前被门控的源（健康门控或会话熔断）。 */
export function listGatedSources(siteKeys: string[]): GatedSourceInfo[] {
  const out: GatedSourceInfo[] = []
  for (const key of siteKeys) {
    let reason: GatedSourceInfo['reason'] | null = null
    let until = 0
    try {
      const healthResults = useNovelSourceHealthStore().results
      const h = healthResults[key]
      if (
        h && !isNovelHealthStale(key, healthResults)
        && (h.capabilities?.connect === 'fail' || h.capabilities?.search === 'fail')
      ) reason = 'health'
    }
    catch { /* Pinia 未就绪：健康层不门控 */ }
    if (!reason) {
      until = sourceBreakerUntil(key)
      if (until) reason = 'breaker'
    }
    if (reason) out.push({ key, reason, until })
  }
  return out
}
