// 跨源搜索会话单测（N1 收编）：代际守卫（B1）/ 渐进 merge / 重试成果保护（R1）/ 重试换词
// 丢弃（R2）/ reset·abort 生命周期。引擎经注入缝换桩（不 mock createAdapter，与
// use-film-cross-search.test.ts 的分工：那边测引擎网络语义，这边测「谁的结果才有资格落屏」）。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { useCrossSearchSession } from '../composables/use-cross-search-session'
import type { CrossSearchHit, CrossSourceSearchOpts, SourceSearchOutcome } from '../composables/useFilm'
import { useSiteStore } from '../stores/site'

// ─── 桩引擎：capture 调用，测试手动结算（resolve/onSource/onSummary 全由用例驱动） ───

interface CapturedRound {
  keyword: string
  opts: CrossSourceSearchOpts
  resolve: (hits: CrossSearchHit[]) => void
  reject: (e: unknown) => void
}
interface CapturedRetry {
  siteId: string
  keyword: string
  resolve: (o: SourceSearchOutcome | null) => void
  reject: (e: unknown) => void
}

function makeFakeEngine() {
  const rounds: CapturedRound[] = []
  const retries: CapturedRetry[] = []
  const engine = {
    crossSourceSearch: vi.fn((keyword: string, opts?: CrossSourceSearchOpts) =>
      new Promise<CrossSearchHit[]>((resolve, reject) => {
        rounds.push({ keyword, opts: opts ?? {}, resolve, reject })
      })),
    retrySourceSearch: vi.fn((siteId: string, keyword: string) =>
      new Promise<SourceSearchOutcome | null>((resolve, reject) => {
        retries.push({ siteId, keyword, resolve, reject })
      })),
  }
  return { engine, rounds, retries }
}

// ─── 数据构造 ───

function addSites(defs: Array<{ id: string, enabled?: boolean }>) {
  const store = useSiteStore()
  store.importSites(defs.map(d => ({
    id: d.id,
    name: `源${d.id}`,
    url: `https://${d.id}.invalid`,
    type: 't1' as const,
    enabled: d.enabled ?? true,
  })))
}

const hit = (siteId: string, videoId: string, name = videoId): CrossSearchHit => ({
  source: `源${siteId}`,
  sourceId: siteId,
  video: { id: videoId, name, pic: '' },
})

const outcome = (
  siteId: string,
  ok: boolean,
  list: CrossSearchHit[] = [],
  extra: Partial<SourceSearchOutcome> = {},
): SourceSearchOutcome => ({ siteId, siteName: `源${siteId}`, ok, list, ms: 1, ...extra })

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('run：渐进上屏与终值', () => {
  it('chips 按启用源快照初始化（禁用源不进状态条）；逐源结算即上屏即 merge', async () => {
    addSites([{ id: 'a' }, { id: 'b' }, { id: 'off', enabled: false }])
    const { engine, rounds } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })

    const p = s.run('庆余年')
    expect(engine.crossSourceSearch).toHaveBeenCalledWith('庆余年', expect.anything())
    expect(s.loading.value).toBe(true)
    expect(s.chips.value.map(c => c.siteId)).toEqual(['a', 'b'])
    expect(s.chips.value.every(c => c.status === 'pending')).toBe(true)

    // a 先结算 → 立刻上屏
    rounds[0]!.opts.onSource!(outcome('a', true, [hit('a', 'a1', '庆余年')]))
    expect(s.results.value.map(h => h.video.id)).toEqual(['a1'])
    expect(s.chips.value.find(c => c.siteId === 'a')!.status).toBe('ok')

    // b 再结算 → 同排序口径 merge，失败源进 failedChips
    rounds[0]!.opts.onSource!(outcome('b', false, [], { error: 'boom' }))
    expect(s.results.value.map(h => h.video.id)).toEqual(['a1'])
    expect(s.failedChips.value.map(c => c.siteId)).toEqual(['b'])

    // 终态汇总（truncated 提示）+ 终值
    rounds[0]!.opts.onSummary!({ total: 1, truncated: true, outcomes: [outcome('a', true), outcome('b', false)] })
    rounds[0]!.resolve([hit('a', 'a1', '庆余年')])
    expect(await p).toHaveLength(1)
    expect(s.truncated.value).toBe(true)
    expect(s.loading.value).toBe(false)
    expect(s.readyCount.value).toBe(2)
  })

  it('空关键词 no-op：不动引擎不动状态', async () => {
    addSites([{ id: 'a' }])
    const { engine } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })
    await expect(s.run('   ')).resolves.toEqual([])
    expect(engine.crossSourceSearch).not.toHaveBeenCalled()
    expect(s.loading.value).toBe(false)
    expect(s.chips.value).toEqual([])
  })

  it('引擎抛错收敛：结果清空、loading 复位、不向上抛', async () => {
    addSites([{ id: 'a' }])
    const { engine, rounds } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })
    const p = s.run('kw')
    rounds[0]!.reject(new Error('boom'))
    await expect(p).resolves.toEqual([])
    expect(s.results.value).toEqual([])
    expect(s.loading.value).toBe(false)
  })
})

describe('B1 换词代际：旧轮的一切不得覆写新搜索', () => {
  it('旧轮晚到的返回值 / onSource / onSummary 全部丢弃，新轮正常落屏', async () => {
    addSites([{ id: 'a' }])
    const { engine, rounds } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })

    const p1 = s.run('旧词')
    const p2 = s.run('新词')

    // 旧轮换词后才 resolve → 作废（resolve [] 而非旧快照）
    rounds[0]!.resolve([hit('a', 'stale', '旧词')])
    await expect(p1).resolves.toEqual([])
    // 旧轮晚到批次不落屏（session 代际自守卫，不依赖引擎 signal 门控）
    rounds[0]!.opts.onSource!(outcome('a', true, [hit('a', 'stale2', '旧词')]))
    expect(s.results.value).toHaveLength(0)
    // 旧轮 onSummary 不写 truncated
    rounds[0]!.opts.onSummary!({ total: 99, truncated: true, outcomes: [] })
    expect(s.truncated.value).toBe(false)

    // 新轮正常
    rounds[1]!.resolve([hit('a', 'fresh', '新词')])
    await p2
    expect(s.results.value.map(h => h.video.id)).toEqual(['fresh'])
    expect(s.loading.value).toBe(false)
  })

  it('旧轮结束不清新轮的 loading（finally 代际校验）', async () => {
    addSites([{ id: 'a' }])
    const { engine, rounds } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })
    const p1 = s.run('旧词')
    const p2 = s.run('新词')
    rounds[0]!.resolve([])
    await p1
    expect(s.loading.value).toBe(true) // 新轮在跑，loading 不被旧轮 finally 清掉
    rounds[1]!.resolve([hit('a', 'x', '新词')])
    await p2
    expect(s.loading.value).toBe(false)
  })
})

describe('R1/R2：失败源重试', () => {
  it('R1：重试已成功、主轮终态仍失败的源，终值覆盖时保留重试批次', async () => {
    addSites([{ id: 'a' }, { id: 'b' }])
    const { engine, rounds, retries } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })
    const p = s.run('kw')

    // 主轮 a 失败 → 状态条可重试
    rounds[0]!.opts.onSource!(outcome('a', false, [], { error: 'boom' }))
    // 用户点重试 → 重试成功交付（deliveredOk）
    const rp = s.retrySource('a')
    retries[0]!.resolve(outcome('a', true, [hit('a', 'retry-hit', 'kw')]))
    await rp
    expect(s.results.value.map(h => h.video.id)).toEqual(['retry-hit'])
    expect(s.chips.value.find(c => c.siteId === 'a')!.status).toBe('ok')

    // 主轮终值到达：a 终态失败（终值里 a 为空批）→ 重试成果不被覆盖
    rounds[0]!.opts.onSummary!({
      total: 1, truncated: false,
      outcomes: [outcome('a', false), outcome('b', true, [hit('b', 'b1', 'kw')])],
    })
    rounds[0]!.resolve([hit('b', 'b1', 'kw')])
    await p
    expect(s.results.value.map(h => h.video.id).sort()).toEqual(['b1', 'retry-hit'])
  })

  it('R2：重试在途时换词，重试结果丢弃、新轮 chips 不被污染', async () => {
    addSites([{ id: 'a' }])
    const { engine, rounds, retries } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })
    const p1 = s.run('旧词')
    rounds[0]!.opts.onSource!(outcome('a', false, [], { error: 'boom' }))

    const rp = s.retrySource('a')
    const p2 = s.run('新词') // 重试未归时换词
    retries[0]!.resolve(outcome('a', true, [hit('a', 'late-retry', '旧词')]))
    await rp
    rounds[0]!.resolve([]) // 桩引擎不响应 signal，旧轮需手动结算（真实引擎 abort 即返回快照）
    await expect(p1).resolves.toEqual([])

    expect(s.results.value).toHaveLength(0) // 重试成果不落新轮
    expect(s.chips.value.find(c => c.siteId === 'a')!.status).toBe('pending') // 新轮 chips
    expect(s.retryingSiteId.value).toBeNull()

    rounds[1]!.resolve([hit('a', 'fresh', '新词')])
    await p2
    expect(s.results.value.map(h => h.video.id)).toEqual(['fresh'])
  })

  it('从未 run 过（activeQuery 为空）：重试直接 no-op', async () => {
    addSites([{ id: 'a' }])
    const { engine } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })
    await s.retrySource('a')
    expect(engine.retrySourceSearch).not.toHaveBeenCalled()
  })
})

describe('abort / reset 生命周期', () => {
  it('abort()：晚到批次/返回值不落屏（卸载路径）', async () => {
    addSites([{ id: 'a' }])
    const { engine, rounds } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })
    const p = s.run('kw')
    s.abort()
    rounds[0]!.opts.onSource!(outcome('a', true, [hit('a', 'x', 'kw')]))
    expect(s.results.value).toEqual([])
    rounds[0]!.resolve([hit('a', 'y', 'kw')])
    await expect(p).resolves.toEqual([])
    expect(s.results.value).toEqual([])
    expect(s.loading.value).toBe(false) // 旧轮 finally 不点亮 loading
  })

  it('reset()：状态清空 + 晚到结果不回填（输入框清空路径）', async () => {
    addSites([{ id: 'a' }])
    const { engine, rounds } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })
    const p = s.run('kw')
    rounds[0]!.opts.onSource!(outcome('a', true, [hit('a', 'x', 'kw')]))
    expect(s.results.value).toHaveLength(1)

    s.reset()
    expect(s.results.value).toEqual([])
    expect(s.chips.value).toEqual([])
    expect(s.truncated.value).toBe(false)
    expect(s.loading.value).toBe(false)

    rounds[0]!.resolve([hit('a', 'late', 'kw')])
    await expect(p).resolves.toEqual([])
    expect(s.results.value).toEqual([]) // 清空后晚到不回填
  })
})

describe('批次 E 注入缝：siteFilter / recordHealth / listSites', () => {
  it('siteFilter/recordHealth 透传给引擎；chips 用 listSites 快照（不含被滤掉的源）', async () => {
    addSites([{ id: 'keep' }, { id: 'drop' }, { id: 'off', enabled: false }])
    const { engine, rounds } = makeFakeEngine()
    const siteFilter = vi.fn((site: { id: string }) => site.id !== 'drop')
    const recordHealth = vi.fn()
    const s = useCrossSearchSession({
      engine,
      siteFilter,
      recordHealth,
      listSites: () => [{ id: 'keep', name: '源keep' }],
    })

    const p = s.run('kw')
    const opts = rounds[0]!.opts
    expect(opts.siteFilter).toBe(siteFilter)
    expect(opts.recordHealth).toBe(recordHealth)
    // chips 快照来自 listSites：drop/off 都不出现
    expect(s.chips.value.map(c => c.siteId)).toEqual(['keep'])

    rounds[0]!.resolve([hit('keep', 'k1', 'kw')])
    await p
  })

  it('不传 deps：siteFilter/recordHealth 均不下发（mobile/TV 零变化红线）', async () => {
    addSites([{ id: 'a' }])
    const { engine, rounds } = makeFakeEngine()
    const s = useCrossSearchSession({ engine })
    const p = s.run('kw')
    expect(rounds[0]!.opts.siteFilter).toBeUndefined()
    expect(rounds[0]!.opts.recordHealth).toBeUndefined()
    rounds[0]!.resolve([hit('a', 'a1', 'kw')])
    await p
  })

  it('retrySource 成功交付时 recordHealth 吃到单源 outcome（审查 #3）', async () => {
    addSites([{ id: 'a' }])
    const { engine, rounds, retries } = makeFakeEngine()
    const recordHealth = vi.fn()
    const s = useCrossSearchSession({ engine, recordHealth })

    const p = s.run('kw')
    rounds[0]!.opts.onSource!(outcome('a', false, []))
    rounds[0]!.resolve([])
    await p

    const r = s.retrySource('a')
    retries[0]!.resolve(outcome('a', true, [hit('a', 'x', 'kw')]))
    await r
    expect(recordHealth).toHaveBeenCalledTimes(1)
    expect(recordHealth.mock.calls[0]![0]).toHaveLength(1)
    expect(recordHealth.mock.calls[0]![0][0]!.siteId).toBe('a')
    expect(recordHealth.mock.calls[0]![0][0]!.ok).toBe(true)
  })
})
