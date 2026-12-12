// apps/cli/src/core/deadline.ts
// 调用级截止：ProbeScheduler 的 deadlineAt 只在「下一个源开始前」检查（建议值，不打断进行中的
// 请求），单个源最坏可跑约 180s。MCP 工具单次必须压在 25s 内，所以另起一条硬截止：
// AsyncLocalStorage 把本次调用的 AbortSignal 传到请求层，NodeFetchHttpClient.request 与
// httpProbe 把它并入各自的超时信号。不建调用级截止的路径（CLI）行为与从前完全一致。
import { AsyncLocalStorage } from 'node:async_hooks'

export class DeadlineError extends Error {
  readonly code = 'ZP_DEADLINE'
  constructor(message = '调用超出时间预算') {
    super(message)
    this.name = 'DeadlineError'
  }
}

/** MCP 客户端取消了这次请求（notifications/cancelled）。 */
export class CancelledError extends Error {
  readonly code = 'ZP_CANCELLED'
  constructor() {
    super('调用已被客户端取消')
    this.name = 'CancelledError'
  }
}

const storage = new AsyncLocalStorage<{ signal: AbortSignal }>()

/** 当前调用级中止信号；没有调用级截止时为 undefined。 */
export function currentAbortSignal(): AbortSignal | undefined {
  return storage.getStore()?.signal
}

/**
 * 单请求超时信号：无调用级截止时就是 AbortSignal.timeout；有则取两者先到者。
 * AbortSignal.any 内部用弱引用跟踪依赖信号，不会像手挂 listener 那样在并发请求多时
 * 触发 MaxListenersExceededWarning。
 */
export function abortSignalFor(timeoutMs: number): AbortSignal {
  const outer = currentAbortSignal()
  if (!outer) return AbortSignal.timeout(timeoutMs)
  const timeout = AbortSignal.timeout(timeoutMs)
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeout, outer])
  if (outer.aborted) return outer
  return timeout
}

/**
 * 在 ms 内运行 fn。到点 → DeadlineError；外部信号（客户端取消）→ CancelledError。
 * 两种情况都会中止 fn 收到的 signal（进行中的请求随之中止），并以对应错误拒绝；
 * fn 本身不响应信号也不会挂死（race）。
 */
export function runWithDeadline<T>(
  ms: number,
  fn: (signal: AbortSignal) => Promise<T>,
  external?: { signal?: AbortSignal },
): Promise<T> {
  const controller = new AbortController()
  let onExternal: (() => void) | undefined
  let timer: NodeJS.Timeout | undefined
  const cleanup = () => {
    if (timer) clearTimeout(timer)
    if (onExternal) external?.signal?.removeEventListener('abort', onExternal)
  }
  if (external?.signal) {
    if (external.signal.aborted) controller.abort(new CancelledError())
    else {
      onExternal = () => controller.abort(new CancelledError())
      external.signal.addEventListener('abort', onExternal, { once: true })
    }
  }
  // 进门就已取消：不启动 fn（否则带着已中止的信号白发一轮请求）
  if (controller.signal.aborted) return Promise.reject(controller.signal.reason)
  timer = setTimeout(() => controller.abort(new DeadlineError()), ms)
  timer.unref?.()
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
  })
  return storage.run({ signal: controller.signal }, () =>
    Promise.race([fn(controller.signal), aborted]).finally(cleanup))
}
