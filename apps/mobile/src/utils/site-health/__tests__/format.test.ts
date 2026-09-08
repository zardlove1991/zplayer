import type { SiteHealth } from '@/stores/site-health'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  dotClassFor,
  formatRelativeTime,
  isStale,
  pruneOrphans,
  summarizeTestResult,
} from '../format'

const HOUR = 60 * 60 * 1000
const MIN = 60 * 1000

afterEach(() => {
  vi.useRealTimers()
})

function makeHealth(overrides: Partial<SiteHealth> = {}): SiteHealth {
  return {
    siteId: 's1',
    status: 'healthy',
    latencyMs: 320,
    categoryCount: 24,
    checkedAt: Date.now(),
    ...overrides,
  }
}

describe('site-health/format::isStale', () => {
  it('returns false when no record', () => {
    expect(isStale('s1', {})).toBe(true)
  })

  it('returns false when fresh (< 1h)', () => {
    const r = makeHealth({ checkedAt: Date.now() - 30 * MIN })
    expect(isStale('s1', { s1: r })).toBe(false)
  })

  it('returns true when older than 1h', () => {
    const r = makeHealth({ checkedAt: Date.now() - 2 * HOUR })
    expect(isStale('s1', { s1: r })).toBe(true)
  })
})

describe('site-health/format::dotClassFor', () => {
  it('returns unknown when no record', () => {
    expect(dotClassFor('s1', {})).toBe('dot-unknown')
  })

  it('returns healthy for fresh healthy record', () => {
    const r = makeHealth({ status: 'healthy' })
    expect(dotClassFor('s1', { s1: r })).toBe('dot-healthy')
  })

  it('returns unhealthy for fresh unhealthy record', () => {
    const r = makeHealth({ status: 'unhealthy', error: 'timeout' })
    expect(dotClassFor('s1', { s1: r })).toBe('dot-unhealthy')
  })

  it('returns degraded for fresh degraded record', () => {
    const r = makeHealth({ status: 'degraded', capabilities: { list: 'ok', search: 'fail' } })
    expect(dotClassFor('s1', { s1: r })).toBe('dot-degraded')
  })

  it('returns unknown when stale regardless of status', () => {
    const r = makeHealth({ status: 'healthy', checkedAt: Date.now() - 2 * HOUR })
    expect(dotClassFor('s1', { s1: r })).toBe('dot-unknown')
  })
})

describe('site-health/format::formatRelativeTime', () => {
  it('returns 刚刚 for < 60s', () => {
    expect(formatRelativeTime(Date.now() - 30 * 1000)).toBe('刚刚')
  })

  it('returns N 分钟前 for < 1h', () => {
    expect(formatRelativeTime(Date.now() - 5 * MIN)).toBe('5 分钟前')
  })

  it('returns N 小时前 for >= 1h', () => {
    expect(formatRelativeTime(Date.now() - 2 * HOUR)).toBe('2 小时前')
  })

  it('returns 过期 for >= 24h', () => {
    expect(formatRelativeTime(Date.now() - 25 * HOUR)).toBe('过期')
  })
})

describe('site-health/format::summarizeTestResult', () => {
  it('formats healthy result with latency and category count', () => {
    const r = makeHealth({ status: 'healthy', latencyMs: 320, categoryCount: 24 })
    expect(summarizeTestResult(r)).toBe('健康 (320ms · 24 分类)')
  })

  it('formats healthy result with zero categories', () => {
    const r = makeHealth({ status: 'healthy', latencyMs: 100, categoryCount: 0 })
    expect(summarizeTestResult(r)).toBe('健康 (100ms · 无分类数据)')
  })

  it('formats unhealthy result with error message', () => {
    const r = makeHealth({ status: 'unhealthy', error: 'request:fail' })
    expect(summarizeTestResult(r)).toBe('失败: request:fail')
  })

  it('formats degraded result with failed search capability', () => {
    const r = makeHealth({ status: 'degraded', capabilities: { list: 'ok', search: 'fail' } })
    expect(summarizeTestResult(r)).toBe('部分异常 (search)')
  })

  it('formats degraded result with failed list capability', () => {
    const r = makeHealth({ status: 'degraded', capabilities: { list: 'fail', search: 'ok' } })
    expect(summarizeTestResult(r)).toBe('部分异常 (list)')
  })
})

describe('site-health/format::pruneOrphans', () => {
  it('removes entries whose siteId is not in validIds', () => {
    const results = {
      s1: makeHealth({ siteId: 's1' }),
      s2: makeHealth({ siteId: 's2' }),
      s3: makeHealth({ siteId: 's3' }),
    }
    const out = pruneOrphans(results, ['s1', 's3'])
    expect(Object.keys(out).sort()).toEqual(['s1', 's3'])
  })

  it('returns empty object when validIds is empty', () => {
    const results = { s1: makeHealth({ siteId: 's1' }) }
    expect(pruneOrphans(results, [])).toEqual({})
  })

  it('does not mutate the input results', () => {
    const results = { s1: makeHealth({ siteId: 's1' }) }
    const before = JSON.stringify(results)
    pruneOrphans(results, [])
    expect(JSON.stringify(results)).toBe(before)
  })
})
