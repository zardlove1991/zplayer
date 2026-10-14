import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRateLimiter, createSingleFlight, parallelWithLimit } from '../concurrency'

beforeEach(() => {
  vi.useRealTimers()
})

describe('core/concurrency::parallelWithLimit', () => {
  it('shouldContinue 拉取门：false 后不再派发新任务，in-flight 任务自然完成', async () => {
    let started = 0
    let stop = false
    const results = await parallelWithLimit(
      Array.from({ length: 10 }, (_, i) => i),
      2,
      async (i) => {
        started++
        if (i === 2) stop = true // 第 3 项完成后关门
        return i
      },
      { shouldContinue: () => !stop },
    )
    expect(started).toBeLessThan(10)
    expect(started).toBeGreaterThanOrEqual(3) // 关门项 + 已拉取的
    // 已派发项结果按位序保留
    expect(results[0]).toBe(0)
    expect(results[2]).toBe(2)
  })

  it('shouldContinue 契约：未派发项是数组洞（undefined）——消费方必须自行过滤（审核补，防 for..of 崩溃）', async () => {
    let stop = false
    const results = await parallelWithLimit(
      [0, 1, 2, 3, 4, 5],
      1,
      async (i) => {
        if (i === 1) stop = true
        return i
      },
      { shouldContinue: () => !stop },
    )
    expect(results.length).toBe(6)          // 稀疏：length 仍是全长
    expect(results[0]).toBe(0)
    expect(results[1]).toBe(1)
    expect(results[2]).toBeUndefined()       // 关门后未派发 = 洞
    expect(results.filter(r => r !== undefined)).toHaveLength(2)
  })

  it('limit=1 串行保序（novel 现有语义回归）', async () => {
    const order: number[] = []
    await parallelWithLimit([1, 2, 3], 1, async (i) => {
      order.push(i)
      await new Promise(r => setTimeout(r, 1))
    })
    expect(order).toEqual([1, 2, 3])
  })
})

describe('core/concurrency::createSingleFlight', () => {
  it('同 key 并发共享同一轮执行（连点只发一次）', async () => {
    let calls = 0
    const flight = createSingleFlight()
    const run = () => flight('kw', async () => {
      calls++
      await new Promise(r => setTimeout(r, 20))
      return `result-${calls}`
    })
    const [a, b, c] = await Promise.all([run(), run(), run()])
    expect(calls).toBe(1)
    expect(a).toBe('result-1')
    expect(b).toBe('result-1')
    expect(c).toBe('result-1')
  })

  it('不同 key 并行互不共享；settle 后同 key 重新起飞', async () => {
    let calls = 0
    const flight = createSingleFlight()
    const run = (key: string) => flight(key, async () => {
      calls++
      await new Promise(r => setTimeout(r, 5))
      return key
    })
    await Promise.all([run('a'), run('b')])
    expect(calls).toBe(2)
    await run('a') // 上一班已 settle → 新航班
    expect(calls).toBe(3)
  })

  it('失败共享给所有等待方，且不清空后续重试（settle 后可再飞）', async () => {
    let calls = 0
    const flight = createSingleFlight()
    const run = () => flight('k', async () => {
      calls++
      throw new Error(`boom-${calls}`)
    })
    const [e1, e2] = await Promise.all([run().catch(e => e), run().catch(e => e)])
    expect(calls).toBe(1)
    expect((e1 as Error).message).toBe('boom-1')
    expect((e2 as Error).message).toBe('boom-1')
    await expect(run()).rejects.toThrow('boom-2') // 新航班独立执行
  })
})

describe('core/concurrency::createRateLimiter', () => {
  it('相邻启动间隔 ≥ period（首拍免等）', async () => {
    const limiter = createRateLimiter(40)
    const starts: number[] = []
    const t0 = Date.now()
    await Promise.all([
      limiter(async () => { starts.push(Date.now() - t0); return 1 }),
      limiter(async () => { starts.push(Date.now() - t0); return 2 }),
      limiter(async () => { starts.push(Date.now() - t0); return 3 }),
    ])
    starts.sort((a, b) => a - b)
    expect(starts[0]).toBeLessThan(20) // 首拍立即
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(35)
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(35)
  })

  it('前一个失败不阻塞后续排队；错误只归调用方', async () => {
    const limiter = createRateLimiter(1)
    await limiter(async () => { throw new Error('x') }).catch(() => {})
    await expect(limiter(async () => 'ok')).resolves.toBe('ok')
  })
})
