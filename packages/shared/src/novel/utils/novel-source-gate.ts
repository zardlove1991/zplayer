/**
 * 小说源可用性 gate —— 超时 / 会话熔断 / 健康门控的唯一实现。
 *
 * 引擎 A（resolveBookSources：逐源双查 + 并发限流 + 解析缓存）与
 * 引擎 B（aggregatedSearch：全源并行 + 合并）共用同一套策略：
 * 任何一端探测到源请求层失败，另一端 10 分钟内也不再白打请求。
 *
 * 三层策略（1/2 任一生效即跳过该源，不发请求）：
 *   1. 健康门控：源管理健康检测判「连通失败 / 搜索失败」且结果未过期（1h）→ 跳过。
 *      实测案例：22biqu 域名停泊 404、wxsy 搜索 403 反爬、shuhaige 502 限流。
 *      健康数据缺失 / 过期 / Pinia 未就绪（Node 测试）不门控，保持原行为。
 *   2. 会话熔断：请求层失败（超时 / 网络错误 / HTTP≥400 —— fetchText 已把 4xx/5xx
 *      转为抛错）一次即跳过该源 10 分钟，成功即复位。空结果不算失败（正常现象）。
 *      健康门控（1h、手动检测）之上的一层短冷却；小说首页/作者页 hover 逐本预热
 *      都会触发全源搜索，不让死路径源每本书都刷一轮报错。
 *   3. 单源超时：每次请求 8s 超时，慢源不再阻塞整条链路（withSourceTimeout）。
 */
import { useNovelSourceHealthStore } from '../stores/novel-source-health'
import { isNovelHealthStale } from './novel-health'

/** 单次源请求超时（引擎 A / B 共用） */
export const NOVEL_SOURCE_TIMEOUT_MS = 8000

/** 会话级熔断冷却：请求层失败一次跳过该源的时长 */
export const SOURCE_BREAKER_COOLDOWN_MS = 10 * 60 * 1000

const _sourceBreaker = new Map<string, { skipUntil: number }>()

/**
 * 该源当前是否应被跳过（健康门控或会话熔断任一生效）。
 * 健康数据取自源管理 store；Pinia 未就绪（Node 测试 / SSR）时健康层不门控。
 */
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
  catch { /* Pinia 未就绪（Node 测试）不门控 */ }

  // 会话熔断：冷却中跳过，过期自动摘除
  const until = _sourceBreaker.get(siteKey)?.skipUntil || 0
  if (until <= Date.now()) {
    if (until) _sourceBreaker.delete(siteKey)
    return false
  }
  return true
}

/** 上报一次源请求结果：成功复位熔断，失败进入 10 分钟冷却（空结果不算失败，调用方以 ok=true 上报） */
export function reportSourceOutcome(siteKey: string, ok: boolean): void {
  if (ok) _sourceBreaker.delete(siteKey)
  else _sourceBreaker.set(siteKey, { skipUntil: Date.now() + SOURCE_BREAKER_COOLDOWN_MS })
}

// ─── 熔断可见性（批次 D：源诊断面板消费——gate 静默跳过时用户不知道源为什么没数据） ──

export interface GatedSourceInfo {
  key: string
  /** breaker=会话熔断（可解除）；health=源管理健康检测判 fail（1h，去源管理重新检测） */
  reason: 'breaker' | 'health'
  /** breaker：冷却截止时间戳；health：0 */
  until: number
}

/**
 * 列出当前被门控的源（健康门控或会话熔断）。入参传已知源 key 列表
 * （面板从 novel-source store 的 customRules 取），返回按 reason 分类明细。
 */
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
      const skipUntil = _sourceBreaker.get(key)?.skipUntil || 0
      if (skipUntil > Date.now()) {
        reason = 'breaker'
        until = skipUntil
      }
    }
    if (reason) out.push({ key, reason, until })
  }
  return out
}

/** 解除单源会话熔断（健康门控不在此清——那是源管理检测的结果，去那边重新检测）。 */
export function clearSourceBreaker(siteKey: string): void {
  _sourceBreaker.delete(siteKey)
}

/** 解除全部会话熔断（面板「重载规则源」组合动作的一部分）。 */
export function clearAllSourceBreakers(): void {
  _sourceBreaker.clear()
}

/**
 * 单源请求超时包装：超时以 Error(label) 拒绝；输家 promise 挂 no-op catch
 * 防止迟到 reject 变成 unhandled rejection；计时器在 settle 后清理。
 */
export function withSourceTimeout<T>(
  p: Promise<T>,
  timeoutMs = NOVEL_SOURCE_TIMEOUT_MS,
  label = '请求超时',
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), timeoutMs)
  })
  void p.catch(() => {})
  return Promise.race([p, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/** 测试隔离：清空会话熔断状态（健康数据在 Pinia store 里，不在此清） */
export function resetSourceGateForTests(): void {
  _sourceBreaker.clear()
}
