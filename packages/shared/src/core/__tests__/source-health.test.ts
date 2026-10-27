import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  applySearchOutcome,
  computeSourceHealthStatus,
  createSourceHealthChecker,
  createSourceHealthFormat,
  createSourceHealthStore,
  describeSourceDisable,
  isSourceHealthRecordStale,
  isSourceSearchDisabled,
  SOURCE_SEARCH_DISABLED_PERMANENT,
  SOURCE_SEARCH_INVALIDATE_MS,
} from '../source-health'
import type { SourceHealthRecordBase, SourceProbeOutcome } from '../source-health'

interface FakeRecord extends SourceHealthRecordBase {
  siteId: string
  resultCount?: number
  siteName: string
}

interface FakeSite {
  id: string
  name: string
}

/** 工厂生成的假域 store（真实 store id 由各域传原值，此处仅内核测试用） */
const useFakeHealthStore = createSourceHealthStore<FakeRecord>('fake-source-health', {
  recordKey: r => r.siteId,
})

function mkSite(id: string): FakeSite {
  return { id, name: id }
}

function mkRecord(id: string, overrides: Partial<FakeRecord> = {}): FakeRecord {
  return {
    siteId: id,
    siteName: id,
    status: 'healthy',
    latencyMs: 100,
    checkedAt: Date.now(),
    ...overrides,
  }
}

/** 组装一个标准两能力 checker（list + search），probe 行为可逐测试注入 */
function mkChecker(
  probe: (site: FakeSite) => Promise<SourceProbeOutcome>,
  options: { isEnabled?: boolean, fillStaleOnly?: boolean, sites?: FakeSite[] } = {},
) {
  return createSourceHealthChecker<FakeSite, FakeRecord>({
    useStore: () => useFakeHealthStore(),
    probe,
    buildRecord: ({ site, status, latencyMs, capabilities, probes, error, checkedAt }) => ({
      siteId: site.id,
      siteName: site.name,
      status,
      latencyMs,
      resultCount: probes.search?.count,
      error,
      capabilities,
      checkedAt,
    }),
    findById: id => (options.sites ?? [mkSite('a'), mkSite('b')]).find(s => s.id === id),
    getId: site => site.id,
    listCandidates: () => options.sites ?? [mkSite('a'), mkSite('b')],
    ...(options.isEnabled === undefined ? {} : { isEnabled: () => options.isEnabled! }),
    ...(options.fillStaleOnly === undefined ? {} : { fillStaleOnly: options.fillStaleOnly }),
  })
}

const allOk = async (): Promise<SourceProbeOutcome> => ({
  capabilities: {
    list: { ok: true, count: 3 },
    search: { ok: true, count: 0 },
  },
})

describe('computeSourceHealthStatus（三态公式）', () => {
  it('全 ok → healthy；全 fail → unhealthy；部分 → degraded', () => {
    expect(computeSourceHealthStatus({ a: 'ok', b: 'ok' })).toBe('healthy')
    expect(computeSourceHealthStatus({ a: 'fail', b: 'fail' })).toBe('unhealthy')
    expect(computeSourceHealthStatus({ a: 'ok', b: 'fail' })).toBe('degraded')
  })

  it('空能力集 → healthy（与收编前逐字同构，comic 未声明能力的源走此路径）', () => {
    expect(computeSourceHealthStatus({})).toBe('healthy')
  })
})

describe('isSourceHealthRecordStale（1h TTL）', () => {
  it('缺失记录 → 过期；1h 内 → 新鲜；超 1h → 过期', () => {
    expect(isSourceHealthRecordStale(undefined)).toBe(true)
    expect(isSourceHealthRecordStale(mkRecord('a', { checkedAt: Date.now() - 30 * 60 * 1000 }))).toBe(false)
    expect(isSourceHealthRecordStale(mkRecord('a', { checkedAt: Date.now() - 2 * 60 * 60 * 1000 }))).toBe(true)
  })
})

describe('createSourceHealthStore + checker', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('runCheck：纯结果不写 store，count 落到 buildRecord 指定字段，错误按 extra → 能力序拼接', async () => {
    const checker = mkChecker(async (site) => {
      if (site.id === 'a') {
        return {
          capabilities: {
            list: { ok: false, error: 'boom-list' },
            search: { ok: true, count: 7 },
          },
          errors: ['extra: adapter 构造失败'],
        }
      }
      return allOk()
    })

    const result = await checker.runCheck({ id: 'a', name: 'a' })

    expect(result.status).toBe('degraded')
    expect(result.capabilities).toEqual({ list: 'fail', search: 'ok' })
    expect(result.resultCount).toBe(7)
    // extraErrors 在前、能力错误按 key 序在后，前缀由骨架拼
    expect(result.error).toBe('extra: adapter 构造失败 | list: boom-list')
  })

  it('checkOne：结果写入 store 并返回；空能力集不炸', async () => {
    const checker = mkChecker(async () => ({ capabilities: {} }))
    const store = useFakeHealthStore()

    const result = await checker.checkOne('a')

    expect(result?.status).toBe('healthy')
    expect(store.results.a?.status).toBe('healthy')
    expect(store.isCheckingId('a')).toBe(false)
  })

  it('checkOne：in-flight 短路返回 null（第二次并发调用不重复探测）', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let calls = 0
    const checker = mkChecker(async () => {
      calls++
      await gate
      return allOk()
    })
    const store = useFakeHealthStore()

    const first = checker.checkOne('a')
    const second = await checker.checkOne('a')
    expect(second).toBeNull()

    release()
    await first
    expect(calls).toBe(1)
    expect(store.results.a).toBeDefined()
  })

  it('checkOne：isEnabled 守卫——禁用源不检查（video/live 行为）', async () => {
    let probed = 0
    const checker = mkChecker(async () => { probed++; return allOk() }, { isEnabled: false })
    const store = useFakeHealthStore()

    const result = await checker.checkOne('a')

    expect(result).toBeNull()
    expect(probed).toBe(0)
    expect(store.results.a).toBeUndefined()
    expect(store.isCheckingId('a')).toBe(false)
  })

  it('checkOne：isEnabled 未配置时不做禁用守卫（novel/comic 行为）', async () => {
    let probed = 0
    const checker = mkChecker(async () => { probed++; return allOk() })

    const result = await checker.checkOne('a')

    expect(result?.status).toBe('healthy')
    expect(probed).toBe(1)
  })

  it('checkOne：findById 未命中返回 null', async () => {
    const checker = mkChecker(allOk)
    expect(await checker.checkOne('missing')).toBeNull()
  })

  it('checkAllInBackground：默认全量重测（video/live/comic 行为）——新鲜记录也重测', async () => {
    const store = useFakeHealthStore()
    store.setResult(mkRecord('a', { checkedAt: Date.now() })) // 新鲜
    let probed = 0
    const checker = mkChecker(async () => { probed++; return allOk() }, { fillStaleOnly: false })

    await checker.checkAllInBackground()

    expect(probed).toBe(2) // a + b 全量
  })

  it('checkAllInBackground：fillStaleOnly 只补缺失/过期（novel 行为）——新鲜记录跳过', async () => {
    const store = useFakeHealthStore()
    store.setResult(mkRecord('a', { checkedAt: Date.now() }))
    const beforeA = store.results.a?.checkedAt
    let probed = 0
    const checker = mkChecker(async () => { probed++; return allOk() }, { fillStaleOnly: true })

    await checker.checkAllInBackground()

    expect(probed).toBe(1) // 只补 b
    expect(store.results.b).toBeDefined()
    expect(store.results.a?.checkedAt).toBe(beforeA) // 新鲜记录未被重测覆盖
  })

  it('checkAllInBackground：候选为空直接返回', async () => {
    let probed = 0
    const checker = mkChecker(async () => { probed++; return allOk() }, { sites: [] })
    await checker.checkAllInBackground()
    expect(probed).toBe(0)
  })

  it('checkAllInBackground：probe 违约抛错时单源失败不阻塞其余源（worker 防御）', async () => {
    const store = useFakeHealthStore()
    const checker = mkChecker(async (site) => {
      if (site.id === 'a') throw new Error('probe bug')
      return allOk()
    })

    await checker.checkAllInBackground()

    // 坏源无记录（checkOne 吞掉违约错误），好源照常写入
    expect(store.results.a).toBeUndefined()
    expect(store.results.b?.status).toBe('healthy')
    expect(store.isCheckingId('a')).toBe(false)
    expect(store.isCheckingId('b')).toBe(false)
  })
})

describe('createSourceHealthFormat（format 五件套）', () => {
  const fmt = createSourceHealthFormat<FakeRecord>({
    healthySuffix: r => r.resultCount !== undefined ? ` · ${r.resultCount} 条结果` : ' · 可达',
  })

  it('isStale：缺失/超 1h 过期，1h 内新鲜', () => {
    expect(fmt.isStale('a', {})).toBe(true)
    expect(fmt.isStale('a', { a: mkRecord('a', { checkedAt: Date.now() - 30 * 60 * 1000 }) })).toBe(false)
    expect(fmt.isStale('a', { a: mkRecord('a', { checkedAt: Date.now() - 2 * 60 * 60 * 1000 }) })).toBe(true)
  })

  it('dotClassFor：四态映射，stale 一律 unknown', () => {
    const results = {
      h: mkRecord('h', { status: 'healthy' }),
      d: mkRecord('d', { status: 'degraded' }),
      u: mkRecord('u', { status: 'unhealthy' }),
      old: mkRecord('old', { status: 'healthy', checkedAt: Date.now() - 2 * 60 * 60 * 1000 }),
    }
    expect(fmt.dotClassFor('h', results)).toBe('dot-healthy')
    expect(fmt.dotClassFor('d', results)).toBe('dot-degraded')
    expect(fmt.dotClassFor('u', results)).toBe('dot-unhealthy')
    expect(fmt.dotClassFor('old', results)).toBe('dot-unknown')
    expect(fmt.dotClassFor('missing', results)).toBe('dot-unknown')
  })

  it('formatRelativeTime：刚刚/N 分钟前/N 小时前/过期', () => {
    expect(fmt.formatRelativeTime(Date.now() - 30 * 1000)).toBe('刚刚')
    expect(fmt.formatRelativeTime(Date.now() - 5 * 60 * 1000)).toBe('5 分钟前')
    expect(fmt.formatRelativeTime(Date.now() - 2 * 60 * 60 * 1000)).toBe('2 小时前')
    expect(fmt.formatRelativeTime(Date.now() - 25 * 60 * 60 * 1000)).toBe('过期')
  })

  it('summarize：healthy 带计数后缀，degraded 列失败能力，unhealthy 带错误', () => {
    expect(fmt.summarize(mkRecord('a', { latencyMs: 320, resultCount: 24 }))).toBe('健康 (320ms · 24 条结果)')
    expect(fmt.summarize(mkRecord('a', { latencyMs: 100, resultCount: undefined }))).toBe('健康 (100ms · 可达)')
    expect(fmt.summarize(mkRecord('a', {
      status: 'degraded',
      capabilities: { list: 'ok', search: 'fail' },
    }))).toBe('部分异常 (search)')
    expect(fmt.summarize(mkRecord('a', { status: 'unhealthy', error: 'timeout' }))).toBe('失败: timeout')
  })

  it('pruneOrphans：按 validIds 过滤且不 mutate 入参', () => {
    const results = { a: mkRecord('a'), b: mkRecord('b') }
    const before = JSON.stringify(results)
    const out = fmt.pruneOrphans(results, ['b'])
    expect(Object.keys(out)).toEqual(['b'])
    expect(JSON.stringify(results)).toBe(before)
  })
})

describe('搜索健康阶梯（批次 E）', () => {
  const T0 = 1_700_000_000_000
  const MIN = 60 * 1000
  const HOUR = 60 * MIN
  const DAY = 24 * HOUR

  it('连续失败 2 次触发停用：第 1 次 30 分钟、第 2 次 24 小时、第 3 次长期', () => {
    let r = applySearchOutcome(undefined, false, T0)
    expect(r.failStreak).toBe(1)
    expect(isSourceSearchDisabled(r, T0)).toBe(false)

    r = applySearchOutcome(r, false, T0 + MIN)
    expect(r.disableLevel).toBe(1)
    expect(r.disabledUntil).toBe(T0 + MIN + 30 * MIN)
    expect(isSourceSearchDisabled(r, T0 + 2 * MIN)).toBe(true)
    expect(describeSourceDisable(r, T0 + 2 * MIN)).toContain('分钟后自动恢复')

    // 30 分钟到期后重新参与，再连续失败两次 → 第 2 档 24 小时
    const expireAt = T0 + MIN + 30 * MIN
    let r2 = applySearchOutcome(r, false, expireAt)
    expect(r2.failStreak).toBe(1) // 到期重计：不是续上停用前的 streak
    r2 = applySearchOutcome(r2, false, expireAt + MIN)
    expect(r2.disableLevel).toBe(2)
    expect(r2.disabledUntil).toBe(expireAt + MIN + 24 * HOUR)
    expect(describeSourceDisable(r2, expireAt + 2 * MIN)).toContain('小时后自动恢复')

    // 24 小时到期后再两次失败 → 第 3 档长期
    const expire2 = expireAt + MIN + 24 * HOUR
    let r3 = applySearchOutcome(r2, false, expire2)
    r3 = applySearchOutcome(r3, false, expire2 + MIN)
    expect(r3.disableLevel).toBe(3)
    expect(r3.disabledUntil).toBe(SOURCE_SEARCH_DISABLED_PERMANENT)
    expect(describeSourceDisable(r3, expire2 + 2 * MIN)).toContain('长期')
    expect(isSourceSearchDisabled(r3, expire2 + 6 * DAY)).toBe(true)
    // 长期停用也会被「7 天未参与搜索」作废（给死源重新证明自己的机会）
    expect(isSourceSearchDisabled(r3, expire2 + SOURCE_SEARCH_INVALIDATE_MS + DAY)).toBe(false)
  })

  it('成功一次降一级（不清零）：死源升降返回 30 分钟档', () => {
    let r = applySearchOutcome(undefined, false, T0)
    r = applySearchOutcome(r, false, T0 + 1) // level 1
    // 手动恢复后成功：level 1 → 0
    r = applySearchOutcome(r, true, T0 + 2)
    expect(r.failStreak).toBe(0)
    expect(r.disableLevel).toBe(0)
    r = applySearchOutcome(r, false, T0 + 3)
    r = applySearchOutcome(r, false, T0 + 4)
    expect(r.disableLevel).toBe(1)
  })

  it('停用中成功一次：清停用态并降一级', () => {
    let r = applySearchOutcome(undefined, false, T0)
    r = applySearchOutcome(r, false, T0 + 1)
    expect(isSourceSearchDisabled(r, T0 + 2)).toBe(true)
    r = applySearchOutcome(r, true, T0 + 3)
    expect(isSourceSearchDisabled(r, T0 + 4)).toBe(false)
    expect(r.disableLevel).toBe(0)
  })

  it('超过 7 天未参与搜索：惩罚整体作废（含长期停用）', () => {
    let r = applySearchOutcome(undefined, false, T0)
    r = applySearchOutcome(r, false, T0 + 1)
    r = applySearchOutcome(r, false, T0 + 1 + 30 * MIN)
    r = applySearchOutcome(r, false, T0 + 2 + 30 * MIN)
    r = applySearchOutcome(r, false, T0 + 3 + 30 * MIN + 24 * HOUR)
    r = applySearchOutcome(r, false, T0 + 4 + 30 * MIN + 24 * HOUR)
    expect(r.disabledUntil).toBe(SOURCE_SEARCH_DISABLED_PERMANENT)

    // lastOutcomeAt ≈ T0 + 1.02 天 → 取 T0 + 9 天确保跨过 7 天窗口
    const stale = T0 + 9 * DAY
    expect(isSourceSearchDisabled(r, stale)).toBe(false) // 懒作废：过滤层先放行
    const revived = applySearchOutcome(r, false, stale)
    expect(revived.disableLevel).toBeUndefined()
    expect(revived.failStreak).toBe(1) // 作废后本次失败从 1 起算
  })

  it('7 天内持续参与：长期停用保持', () => {
    let r = { failStreak: 0, disableLevel: 3, disabledUntil: SOURCE_SEARCH_DISABLED_PERMANENT, lastOutcomeAt: T0 }
    expect(isSourceSearchDisabled(r as any, T0 + 6 * DAY)).toBe(true)
    // 手动恢复（清记录）后成功
    r = applySearchOutcome(undefined, true, T0 + 6 * DAY) as any
    expect(isSourceSearchDisabled(r, T0 + 6 * DAY)).toBe(false)
  })

  it('不带可选字段的老记录：成功/失败都不抛，字段按需补齐', () => {
    const legacy: import('../source-health').SourceSearchHealthState & { status: 'healthy', checkedAt: number }
      = { status: 'healthy', checkedAt: T0 }
    const ok = applySearchOutcome(legacy, true, T0 + 1)
    expect(ok.status).toBe('healthy')
    expect(ok.failStreak).toBe(0)
    expect(isSourceSearchDisabled(legacy, T0)).toBe(false)
  })
})
