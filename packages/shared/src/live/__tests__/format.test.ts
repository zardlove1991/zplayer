import { describe, it, expect, afterEach } from 'vitest'
import {
  isStale,
  dotClassFor,
  formatRelativeTime,
  summarizeTestResult,
  pruneOrphans,
  epgTitleToSearchKeyword,
} from '../format'
import type { LiveHealth } from '../types'

const HOUR = 60 * 60 * 1000
const MIN = 60 * 1000

afterEach(() => {
  // vi.useRealTimers() — not needed, we don't use fake timers
})

function makeHealth(overrides: Partial<LiveHealth> = {}): LiveHealth {
  return {
    sourceId: 's1',
    status: 'healthy',
    latencyMs: 320,
    channelCount: 362,
    checkedAt: Date.now(),
    ...overrides,
  }
}

describe('live-health/format::isStale', () => {
  it('returns true when no record', () => {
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

describe('live-health/format::dotClassFor', () => {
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
    const r = makeHealth({ status: 'degraded', capabilities: { list: 'ok', stream: 'fail' } })
    expect(dotClassFor('s1', { s1: r })).toBe('dot-degraded')
  })

  it('returns unknown when stale regardless of status', () => {
    const r = makeHealth({ status: 'healthy', checkedAt: Date.now() - 2 * HOUR })
    expect(dotClassFor('s1', { s1: r })).toBe('dot-unknown')
  })
})

describe('live-health/format::formatRelativeTime', () => {
  it('returns 刚刚 for < 60s', () => {
    expect(formatRelativeTime(Date.now() - 30 * 1000)).toBe('刚刚')
  })

  it('returns N 分钟前 for < 1h', () => {
    expect(formatRelativeTime(Date.now() - 5 * MIN)).toBe('5 分钟前')
  })

  it('returns N 小时前 for < 24h', () => {
    expect(formatRelativeTime(Date.now() - 2 * HOUR)).toBe('2 小时前')
  })

  it('returns 过期 for >= 24h', () => {
    expect(formatRelativeTime(Date.now() - 25 * HOUR)).toBe('过期')
  })
})

describe('live-health/format::summarizeTestResult', () => {
  it('formats healthy result with latency and channel count', () => {
    const r = makeHealth({ status: 'healthy', latencyMs: 320, channelCount: 362 })
    expect(summarizeTestResult(r)).toBe('健康 (320ms · 362 频道)')
  })

  it('formats healthy result without channel count', () => {
    const r = makeHealth({ status: 'healthy', latencyMs: 100, channelCount: undefined })
    expect(summarizeTestResult(r)).toBe('健康 (100ms)')
  })

  it('formats unhealthy result with error message', () => {
    const r = makeHealth({ status: 'unhealthy', error: 'request:fail' })
    expect(summarizeTestResult(r)).toBe('失败: request:fail')
  })

  it('formats degraded result with failed stream capability', () => {
    const r = makeHealth({ status: 'degraded', capabilities: { list: 'ok', stream: 'fail' } })
    expect(summarizeTestResult(r)).toBe('部分异常 (stream)')
  })

  it('formats degraded result with failed list capability', () => {
    const r = makeHealth({ status: 'degraded', capabilities: { list: 'fail', stream: 'ok' } })
    expect(summarizeTestResult(r)).toBe('部分异常 (list)')
  })
})

describe('live-health/format::pruneOrphans', () => {
  it('removes entries whose sourceId is not in validIds', () => {
    const results = {
      s1: makeHealth({ sourceId: 's1' }),
      s2: makeHealth({ sourceId: 's2' }),
      s3: makeHealth({ sourceId: 's3' }),
    }
    const out = pruneOrphans(results, ['s1', 's3'])
    expect(Object.keys(out).sort()).toEqual(['s1', 's3'])
  })

  it('returns empty object when validIds is empty', () => {
    const results = { s1: makeHealth({ sourceId: 's1' }) }
    expect(pruneOrphans(results, [])).toEqual({})
  })

  it('does not mutate the input results', () => {
    const results = { s1: makeHealth({ sourceId: 's1' }) }
    const before = JSON.stringify(results)
    pruneOrphans(results, [])
    expect(JSON.stringify(results)).toBe(before)
  })
})

describe('epgTitleToSearchKeyword', () => {
  it('strips trailing date/episode suffixes (51zmt real-world shapes)', () => {
    expect(epgTitleToSearchKeyword('今日说法-2026-173')).toBe('今日说法')
    expect(epgTitleToSearchKeyword('开讲啦-2026-29')).toBe('开讲啦')
    expect(epgTitleToSearchKeyword('生活早参考-特别节目(生活圈)2026-256')).toBe('生活早参考-特别节目(生活圈)')
  })

  it('strips bare 8-digit date suffixes and keeps clean titles', () => {
    expect(epgTitleToSearchKeyword('新闻联播 20260919')).toBe('新闻联播')
    expect(epgTitleToSearchKeyword('晚间新闻')).toBe('晚间新闻')
    expect(epgTitleToSearchKeyword('天气预报20260919')).toBe('天气预报')
  })

  it('never returns empty (falls back to trimmed original)', () => {
    expect(epgTitleToSearchKeyword('2026')).toBe('2026')
    expect(epgTitleToSearchKeyword('  战狼2  ')).toBe('战狼2')
  })
})
