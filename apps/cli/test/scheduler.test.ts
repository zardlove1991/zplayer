import { describe, expect, it } from 'vitest'
import { HttpError } from '@zplayer/shared/cli-kit'
import { createHostGate, ProbeScheduler } from '../src/probe/scheduler'

const httpFail = () => { throw new HttpError({ kind: 'http', url: 'https://x', status: 403, raw: '403' }) }
const netFail = () => { throw new HttpError({ kind: 'network', url: 'https://x', raw: 'ECONNREFUSED' }) }

describe('withRetry（重试纪律：只认网络错误，4xx/5xx 永不重试）', () => {
  it('默认 0 重试：网络错误一次就抛', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 0 })
    let calls = 0
    await expect(s.withRetry('h', () => { calls++; return netFail() })).rejects.toBeTruthy()
    expect(calls).toBe(1)
  })

  it('4xx/5xx 永不重试（即使 retries>0）', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 3 })
    let calls = 0
    await expect(s.withRetry('h', () => { calls++; return httpFail() })).rejects.toBeTruthy()
    expect(calls).toBe(1)
  })

  it('非 HttpError 的业务异常（adapter 解析错等）不重试（spec：只对网络错误重试）', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 2 })
    let calls = 0
    await expect(s.withRetry('h', () => { calls++; return Promise.reject(new Error('Video not found')) })).rejects.toThrow('Video not found')
    expect(calls).toBe(1)
  })

  it('网络错误按 retries 重试，成功即返回', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 2 })
    let calls = 0
    const r = await s.withRetry('h', () => {
      calls++
      return calls < 2 ? netFail() : Promise.resolve('ok')
    })
    expect(r).toBe('ok')
    expect(calls).toBe(2)
  })
})

describe('deadline', () => {
  it('过期后 mapSources 的 worker 走 skipped 分支', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 0, deadlineAt: Date.now() - 1 })
    const out = await s.mapSources([1, 2, 3], async (n) => {
      if (s.isPastDeadline()) return { skipped: true, n }
      return { skipped: false, n }
    })
    expect(out.every(o => o.skipped)).toBe(true)
  })

  it('未过期正常派发', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 0, deadlineAt: Date.now() + 60_000 })
    const out = await s.mapSources([1, 2], async n => ({ skipped: false, n }))
    expect(out.every(o => !o.skipped)).toBe(true)
  })
})

describe('全局并发（嵌套 mapSources 不放大）', () => {
  it('源级 worker 内再开频道级池时，同时在途的网络请求 ≤ concurrency（不出现 concurrency²）', async () => {
    // 复现 live 探测的真实结构：mapSources(sources) 的 worker 内部 mapSources(channels)，
    // 每个频道任务经 withRetry 发一个「网络请求」。全局在途请求数必须被 concurrency 钳住
    // （code-review 2026-10-30：原实现每层各开 parallelWithLimit(concurrency)，峰值 = 并发×并发）。
    const s = new ProbeScheduler({ concurrency: 4, retries: 0 })
    let cur = 0
    let peak = 0
    let n = 0
    const job = () => s.withRetry(`h${n++ % 7}`, async () => { // 错开 host，绕开每主机限 4，纯测全局闸
      cur++
      peak = Math.max(peak, cur)
      await new Promise(r => setTimeout(r, 15))
      cur--
      return 'ok'
    })
    await s.mapSources([1, 2, 3, 4], async () => { // 4 个源
      await s.mapSources([1, 2, 3, 4], job) // 每源 4 个频道任务
    })
    expect(peak).toBeLessThanOrEqual(4) // 修前 peak = 16
  })
})

describe('createHostGate', () => {
  it('同 host 并发 ≤ limit；不同 host 互不影响', async () => {
    const gate = createHostGate(2)
    let peak = 0
    let cur = 0
    const job = (host: string) => gate.run(host, async () => {
      cur++
      peak = Math.max(peak, cur)
      await new Promise(r => setTimeout(r, 20))
      cur--
    })
    await Promise.all([
      job('a'), job('a'), job('a'), job('a'),
      job('b'), job('b'), job('b'), job('b'),
    ])
    expect(peak).toBe(4) // a/b 各至多 2
  })

  it('并发上限钳到 64', () => {
    const s = new ProbeScheduler({ concurrency: 999, retries: 0 })
    expect(s.concurrency).toBe(64)
  })
})
