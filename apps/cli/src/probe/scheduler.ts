// apps/cli/src/probe/scheduler.ts
// 并发/超时/每主机限流/deadline（spec §7.5）。重试只认网络错误（HttpError.kind !== 'http'），
// 4xx/5xx 永不重试——重试会掩盖真实不稳定。
import { HttpError, parallelWithLimit } from '@zplayer/shared/cli-kit'
import { currentAbortSignal } from '../core/deadline'

export interface SchedulerOptions {
  concurrency: number
  retries: number
  /** 全局截止（epoch ms）；过期后未开始的源由 worker 走 skipped 分支。 */
  deadlineAt?: number
}

const MAX_CONCURRENCY = 64

export class ProbeScheduler {
  readonly concurrency: number
  readonly retries: number
  readonly deadlineAt?: number
  private gate = createHostGate(4)
  /** 全局网络闸：所有 withRetry 请求（不分 host）共享，钳住总在途 socket 数。
   *  固定 key 让 hostGate 退化为纯信号量。获取顺序先全局后每主机（粗→细），
   *  避免「持细闸等粗闸」的队头阻塞。没有它，live 域源级 mapSources 内嵌
   *  频道级 mapSources 会让在途请求峰值 = concurrency × concurrency。 */
  private netGate: ReturnType<typeof createHostGate>

  constructor(opts: SchedulerOptions) {
    this.concurrency = Math.max(1, Math.min(opts.concurrency, MAX_CONCURRENCY))
    this.retries = Math.max(0, opts.retries)
    this.deadlineAt = opts.deadlineAt
    this.netGate = createHostGate(this.concurrency)
  }

  isPastDeadline(): boolean {
    return this.deadlineAt !== undefined && Date.now() > this.deadlineAt
  }

  /** 全局并发池（parallelWithLimit，结果按输入位序返回）。 */
  async mapSources<T, R>(items: T[], worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
    return parallelWithLimit(items, this.concurrency, worker)
  }

  /** 只认传输层失败（HttpError 且非 'http' kind）：业务异常（adapter 解析错等）不重试。
   *  调用级截止已触发（MCP）时不再重试——调用已判超时返回，重试只会让废弃的探测在后台空转。 */
  isRetryable(err: unknown): boolean {
    if (!(err instanceof HttpError)) return false
    if (currentAbortSignal()?.aborted) return false
    const kind = err.kind
    return kind === 'network' || kind === 'timeout' || kind === 'cors' || kind === 'cleartext-blocked'
  }

  /** 全局闸 → 每主机闸 + 网络错误重试（指数退避 300ms×2^i）。 */
  async withRetry<R>(host: string, fn: () => Promise<R>): Promise<R> {
    const attempts = this.retries + 1
    let lastErr: unknown
    for (let i = 0; i < attempts; i++) {
      try {
        return await this.netGate.run('__all__', () => this.gate.run(host, fn))
      }
      catch (err) {
        lastErr = err
        if (!this.isRetryable(err)) throw err
        if (i < attempts - 1) await new Promise(r => setTimeout(r, 300 * 2 ** i))
      }
    }
    throw lastErr
  }
}

/** 每 host 并发闸（默认 4）：避免对同一 CDN 形成小规模压测。 */
export function createHostGate(limit = 4): { run<T>(host: string, fn: () => Promise<T>): Promise<T> } {
  const queues = new Map<string, { active: number, waiters: Array<() => void> }>()
  function stateFor(host: string) {
    let s = queues.get(host)
    if (!s) {
      s = { active: 0, waiters: [] }
      queues.set(host, s)
    }
    return s
  }
  async function acquire(host: string): Promise<() => void> {
    const s = stateFor(host)
    if (s.active < limit) {
      s.active++
      return release0(s)
    }
    await new Promise<void>((resolve) => {
      s!.waiters.push(() => {
        s!.active++
        resolve()
      })
    })
    return release0(s!)
  }
  function release0(s: { active: number, waiters: Array<() => void> }): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      s.active--
      const next = s.waiters.shift()
      if (next) next()
    }
  }
  return {
    async run<T>(host: string, fn: () => Promise<T>): Promise<T> {
      const release = await acquire(host)
      try {
        return await fn()
      }
      finally {
        release()
      }
    },
  }
}
