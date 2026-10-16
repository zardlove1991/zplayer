/**
 * 跨域并发原语（批次 E 收编，唯一定义处）。
 *
 * - parallelWithLimit：限制并发数的并行执行器（游标顺序拉取，结果按输入位序返回）。
 *   `shouldContinue` 是拉取门——每拉下一项前检查，false 则不再派发新任务
 *   （已 in-flight 的任务自然完成）。use-video-cache 批量下载的 cancel 语义靠它保持。
 * - createSingleFlight：同 key 的并发调用共享同一个 in-flight Promise（Kazumi
 *   AsyncSingleFlight 同款）——settle 后清理，下一次同 key 是新航班。错误共享给
 *   所有等待方。useFilm 跨源搜索「同关键词连点只发一轮」靠它。
 * - createRateLimiter：保证相邻两次操作的**启动**间隔 ≥ period（Kazumi
 *   AsyncRateLimiter 同款，防封）；操作串行排队，前一个 settle 后才排下一个的等待。
 *   当前无消费方（预置原语 + 测试锁语义，接入点后续按需）。
 */

export async function parallelWithLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  opts?: { shouldContinue?: () => boolean },
): Promise<R[]> {
  if (limit < 1) throw new RangeError('limit must be ≥ 1')
  const results: R[] = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      if (opts?.shouldContinue && !opts.shouldContinue()) break
      const i = cursor++
      results[i] = await worker(items[i], i)
    }
  })
  await Promise.all(workers)
  return results
}

/** 创建 single-flight 调度器：`flight(key, fn)` 同 key 并发共享同一 Promise。 */
export function createSingleFlight(): <R>(key: string, fn: () => Promise<R>) => Promise<R> {
  const inflight = new Map<string, Promise<unknown>>()
  return function flight<R>(key: string, fn: () => Promise<R>): Promise<R> {
    const existing = inflight.get(key)
    if (existing) return existing as Promise<R>
    const p = fn().finally(() => {
      inflight.delete(key)
    })
    inflight.set(key, p)
    return p
  }
}

/** 创建限速器：相邻两次 fn 的启动间隔 ≥ periodMs（串行排队，防突发打爆上游）。 */
export function createRateLimiter(periodMs: number) {
  let chain: Promise<void> = Promise.resolve()
  let lastStart = 0
  return function limited<R>(fn: () => Promise<R>): Promise<R> {
    const gate = chain.then(async () => {
      const wait = lastStart === 0 ? 0 : periodMs - (Date.now() - lastStart)
      if (wait > 0) await new Promise<void>(r => setTimeout(r, wait))
      lastStart = Date.now()
    })
    // 链上前一个 gate 的等待不吃后续错误（gate 本身不抛）；fn 的错误只归调用方
    chain = gate.then(() => {}, () => {})
    return gate.then(fn)
  }
}
