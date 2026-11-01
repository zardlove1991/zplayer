// 防护回归：adapter 声明了能力但方法缺失（caps.search=true 而 search 方法不在）时，
// 必须判 skipped（capability-not-declared），不能落进「无事实 = ok」的绿色误报
// （code-review 2026-10-30：原实现只在 caps 为 false 时才把 facts.capabilities 置 false）。
import { describe, expect, it, vi } from 'vitest'

const fakeAdapter = vi.fn()
vi.mock('@zplayer/shared/cli-kit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/cli-kit')>()
  return { ...actual, createAdapter: (...args: unknown[]) => fakeAdapter(...args) }
})

// L0 探测不过网络：httpProbe 直接成功，让执行流走到 L2 能力防护分支
vi.mock('../src/platform/node-fetch-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/platform/node-fetch-client')>()
  return {
    ...actual,
    httpProbe: vi.fn().mockResolvedValue({ status: 200, contentType: 'application/json', finalUrl: 'http://x', latencyMs: 1 }),
  }
})

import { probeVideoSource } from '../src/probe/video'
import { ProbeScheduler } from '../src/probe/scheduler'

const scheduler = new ProbeScheduler({ concurrency: 4, retries: 0 })
const opts = { depth: 3 as const, samples: 1, strictMobile: false, includeDisabled: false, timeoutMs: 10_000 }
const site = { id: 't1x', name: 'T1', url: 'http://x/api.php/provide/vod', type: 't1' as const, enabled: true }

describe('能力/方法不匹配防护', () => {
  it('caps.search=true 但 adapter.search 缺失 → skipped capability-not-declared（不是 ok）', async () => {
    fakeAdapter.mockReturnValue({
      capabilities: { categories: true, search: true, detail: true, playUrl: true },
      getCategories: async () => [{ id: '1', name: '剧情' }],
      // search / getVideoDetail / getVideoList 全部缺失
    })
    const obs = await probeVideoSource(site, opts, scheduler)
    expect(obs.status).toBe('skipped')
    expect(obs.reason).toBe('capability-not-declared')
  })

  it('caps.detail=true 但 getVideoDetail 缺失 → skipped capability-not-declared', async () => {
    fakeAdapter.mockReturnValue({
      capabilities: { categories: true, search: true, detail: true, playUrl: true },
      getCategories: async () => [{ id: '1', name: '剧情' }],
      search: async () => ({ list: [{ id: 9, name: '测试剧' }] }),
      getVideoList: async () => ({ list: [{ id: 9, name: '测试剧' }] }),
      // getVideoDetail 缺失
    })
    const obs = await probeVideoSource(site, opts, scheduler)
    expect(obs.status).toBe('skipped')
    expect(obs.reason).toBe('capability-not-declared')
  })
})
