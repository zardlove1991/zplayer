// packages/shared/src/novel/utils/novel-source-kernel.ts
// 小说源 gate 的纯内核（从 novel-source-gate.ts 拆出）：超时 + 会话熔断，零 store / 零 barrel。
// App 侧 novel-source-gate.ts 在此之上加健康门控（读 Pinia store）；CLI 纯 Node 直接用本模块。

/** 单次源请求超时（App gate 与 CLI 内核共用） */
export const NOVEL_SOURCE_TIMEOUT_MS = 8000

/** 会话级熔断冷却：请求层失败一次跳过该源的时长 */
export const SOURCE_BREAKER_COOLDOWN_MS = 10 * 60 * 1000

const _sourceBreaker = new Map<string, { skipUntil: number }>()

/** 会话熔断是否生效（健康门控由 App 侧的 gate 壳另判）。 */
export function isSourceBreakerActive(siteKey: string): boolean {
  const until = _sourceBreaker.get(siteKey)?.skipUntil || 0
  if (until <= Date.now()) {
    if (until) _sourceBreaker.delete(siteKey)
    return false
  }
  return true
}

/** 上报一次源请求结果：成功复位熔断，失败进入 10 分钟冷却（空结果不算失败）。 */
export function reportSourceOutcome(siteKey: string, ok: boolean): void {
  if (ok) _sourceBreaker.delete(siteKey)
  else _sourceBreaker.set(siteKey, { skipUntil: Date.now() + SOURCE_BREAKER_COOLDOWN_MS })
}

/** 会话熔断冷却截止时间戳（0 = 未熔断），供诊断面板使用。 */
export function sourceBreakerUntil(siteKey: string): number {
  const until = _sourceBreaker.get(siteKey)?.skipUntil || 0
  if (until && until <= Date.now()) {
    _sourceBreaker.delete(siteKey)
    return 0
  }
  return until
}

/** 解除单源会话熔断（健康门控不在此清）。 */
export function clearSourceBreaker(siteKey: string): void {
  _sourceBreaker.delete(siteKey)
}

/** 解除全部会话熔断。 */
export function clearAllSourceBreakers(): void {
  _sourceBreaker.clear()
}

/** 测试隔离：清空会话熔断状态。 */
export function resetSourceBreakerForTests(): void {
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
