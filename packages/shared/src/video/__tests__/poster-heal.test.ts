import { afterEach, describe, expect, it } from 'vitest'
import type { ICmsAdapter } from '../adapters/types'
import { __resetPosterHealForTests, healVideoPic } from '../poster-heal'

function makeAdapter(pic: string | null, opts?: { delayMs?: number, onCall?: () => void }) {
  let calls = 0
  const adapter = {
    capabilities: { detail: true },
    getVideoDetail: async (id: string) => {
      calls++
      opts?.onCall?.()
      if (opts?.delayMs) await new Promise(r => setTimeout(r, opts.delayMs))
      if (pic === null) throw new Error('detail failed')
      return { id, name: '测试片', pic: pic || '' } as any
    },
  }
  return { adapter: adapter as unknown as ICmsAdapter, getCalls: () => calls }
}

afterEach(() => __resetPosterHealForTests())

describe('poster-heal 海报自愈', () => {
  it('成功路径：adapter 返回非空 pic 时原样返回', async () => {
    const { adapter, getCalls } = makeAdapter('https://img/new.jpg')
    const pic = await healVideoPic('s1', 'v1', { resolveAdapter: () => adapter })
    expect(pic).toBe('https://img/new.jpg')
    expect(getCalls()).toBe(1)
  })

  it('single-flight：同 key 并发两次只打一次详情', async () => {
    const { adapter, getCalls } = makeAdapter('https://img/new.jpg', { delayMs: 40 })
    const [a, b] = await Promise.all([
      healVideoPic('s1', 'v1', { resolveAdapter: () => adapter }),
      healVideoPic('s1', 'v1', { resolveAdapter: () => adapter }),
    ])
    expect(a).toBe('https://img/new.jpg')
    expect(b).toBe('https://img/new.jpg')
    expect(getCalls()).toBe(1)
  })

  it('负缓存：失败后 TTL 内不重试，推进时钟后恢复', async () => {
    let t = 1000
    const now = () => t
    const { adapter, getCalls } = makeAdapter(null)
    expect(await healVideoPic('s1', 'v1', { resolveAdapter: () => adapter, now })).toBeNull()
    expect(getCalls()).toBe(1)
    t += 60_000
    expect(await healVideoPic('s1', 'v1', { resolveAdapter: () => adapter, now })).toBeNull()
    expect(getCalls()).toBe(1)
    t += 11 * 60_000
    expect(await healVideoPic('s1', 'v1', { resolveAdapter: () => adapter, now })).toBeNull()
    expect(getCalls()).toBe(2)
  })

  it('站点级负缓存：缺源后同站其他条目 5min 内不再解析 adapter', async () => {
    let t = 1000
    const now = () => t
    let resolveCalls = 0
    const resolveAdapter = () => {
      resolveCalls++
      return null
    }
    expect(await healVideoPic('s1', 'v1', { resolveAdapter, now })).toBeNull()
    expect(resolveCalls).toBe(1)
    expect(await healVideoPic('s1', 'v2', { resolveAdapter, now })).toBeNull()
    expect(resolveCalls).toBe(1)
    t += 6 * 60_000
    expect(await healVideoPic('s1', 'v2', { resolveAdapter, now })).toBeNull()
    expect(resolveCalls).toBe(2)
  })

  it('死线：detail 挂死时按死线返回 null', async () => {
    let calls = 0
    const adapter = {
      capabilities: { detail: true },
      getVideoDetail: () => {
        calls++
        return new Promise(() => { /* 永不 resolve */ })
      },
    } as unknown as ICmsAdapter
    const pic = await healVideoPic('s1', 'v1', { resolveAdapter: () => adapter, timeoutMs: 30 })
    expect(pic).toBeNull()
    expect(calls).toBe(1)
  })

  it('并发闸：6 并发最多 4 个同时在 adapter 内', async () => {
    let concurrent = 0
    let maxConcurrent = 0
    const adapter = {
      capabilities: { detail: true },
      getVideoDetail: async () => {
        concurrent++
        maxConcurrent = Math.max(maxConcurrent, concurrent)
        await new Promise(r => setTimeout(r, 120))
        concurrent--
        return { pic: 'https://img/x.jpg' } as any
      },
    } as unknown as ICmsAdapter
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => healVideoPic(`s${i}`, 'v1', { resolveAdapter: () => adapter })),
    )
    expect(results.every(p => p === 'https://img/x.jpg')).toBe(true)
    expect(maxConcurrent).toBeLessThanOrEqual(4)
    expect(maxConcurrent).toBeGreaterThan(0)
  })

  it('空 pic 视为失败：返回 null 且进负缓存', async () => {
    let t = 1000
    const now = () => t
    const { adapter, getCalls } = makeAdapter('')
    expect(await healVideoPic('s1', 'v1', { resolveAdapter: () => adapter, now })).toBeNull()
    expect(getCalls()).toBe(1)
    t += 60_000
    expect(await healVideoPic('s1', 'v1', { resolveAdapter: () => adapter, now })).toBeNull()
    expect(getCalls()).toBe(1)
  })
})
