/**
 * novel-source-gate 集成测试（C13 收编时补齐——gate 此前无直接单测，仅被引擎
 * 测试间接经过）。锁定 gate × 健康 store 的契约：C13 收编健康栈时承诺
 * 「store id / capabilities 字段名 / checkedAt 1h TTL」三项不变，这里就是
 * 那三项承诺的验收面——改任何一项，本文件必须红。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  isSourceGated,
  reportSourceOutcome,
  resetSourceGateForTests,
  NOVEL_SOURCE_TIMEOUT_MS,
  SOURCE_BREAKER_COOLDOWN_MS,
} from '../novel-source-gate'
import { useNovelSourceHealthStore } from '../../stores/novel-source-health'
import { NOVEL_STALE_MS } from '../novel-health'
import type { NovelSourceHealth } from '../../types/novel-health'

const HOUR = 60 * 60 * 1000
const MIN = 60 * 1000

function seedRecord(key: string, overrides: Partial<NovelSourceHealth> = {}): NovelSourceHealth {
  return {
    siteId: key,
    siteName: key,
    status: 'healthy',
    latencyMs: 100,
    checkedAt: Date.now(),
    capabilities: { connect: 'ok', search: 'ok' },
    ...overrides,
  }
}

describe('novel-source-gate（健康门控 × 健康 store，C13 契约验收面）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetSourceGateForTests()
  })

  it('常量锁定：单源超时 8s / 会话熔断冷却 10 分钟', () => {
    expect(NOVEL_SOURCE_TIMEOUT_MS).toBe(8000)
    expect(SOURCE_BREAKER_COOLDOWN_MS).toBe(10 * MIN)
    expect(NOVEL_STALE_MS).toBe(HOUR)
  })

  it('健康记录 connect=fail 且未过期 → 门控生效', () => {
    const store = useNovelSourceHealthStore()
    store.setResult(seedRecord('dead', { status: 'unhealthy', capabilities: { connect: 'fail', search: 'fail' } }))
    expect(isSourceGated('dead')).toBe(true)
  })

  it('search=fail（connect ok）→ 门控同样生效', () => {
    const store = useNovelSourceHealthStore()
    store.setResult(seedRecord('half', { status: 'degraded', capabilities: { connect: 'ok', search: 'fail' } }))
    expect(isSourceGated('half')).toBe(true)
  })

  it('两能力都 ok → 不门控', () => {
    const store = useNovelSourceHealthStore()
    store.setResult(seedRecord('alive'))
    expect(isSourceGated('alive')).toBe(false)
  })

  it('健康记录缺失 → 不门控（保持原行为）', () => {
    expect(isSourceGated('no-record')).toBe(false)
  })

  it('记录超 1h TTL → 门控失效放行（收编红线：TTL 语义不变）', () => {
    const store = useNovelSourceHealthStore()
    store.setResult(seedRecord('old', {
      status: 'unhealthy',
      capabilities: { connect: 'fail', search: 'fail' },
      checkedAt: Date.now() - NOVEL_STALE_MS - 1 * MIN,
    }))
    expect(isSourceGated('old')).toBe(false)
  })

  it('capabilities 缺键（后加字段前的老记录）→ 可选链不炸且不门控', () => {
    const store = useNovelSourceHealthStore()
    // 老记录无 capabilities 字段
    store.setResult({ siteId: 'legacy', siteName: 'legacy', status: 'healthy', checkedAt: Date.now() })
    expect(isSourceGated('legacy')).toBe(false)
  })

  it('会话熔断：失败一次进 10 分钟冷却，成功复位，与健康门控独立', () => {
    reportSourceOutcome('flaky', false)
    expect(isSourceGated('flaky')).toBe(true)
    reportSourceOutcome('flaky', true)
    expect(isSourceGated('flaky')).toBe(false)
  })

  it('会话熔断冷却过期自动摘除（> 10 分钟后放行）', () => {
    vi.useFakeTimers()
    try {
      reportSourceOutcome('flaky', false)
      expect(isSourceGated('flaky')).toBe(true)
      // 时间推进越过冷却期 → 摘除放行
      vi.setSystemTime(Date.now() + SOURCE_BREAKER_COOLDOWN_MS + 1 * MIN)
      expect(isSourceGated('flaky')).toBe(false)
    }
    finally {
      vi.useRealTimers()
    }
  })
})
