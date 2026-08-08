/**
 * comic-health 纯函数单元测试（对齐 mobile site-health format.test.ts）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  isComicHealthStale,
  comicDotClassFor,
  comicFormatRelativeTime,
  summarizeComicHealth,
  pruneComicHealthOrphans,
} from '../utils/comic-health'
import type { ComicSourceHealth } from '../types/comic-health'

const HOUR = 60 * 60 * 1000
const MIN = 60 * 1000

afterEach(() => {
  vi.useRealTimers()
})

function makeHealth(overrides: Partial<ComicSourceHealth> = {}): ComicSourceHealth {
  return {
    siteId: 'copymanga',
    siteName: '拷贝漫画',
    status: 'healthy',
    latencyMs: 320,
    searchResultCount: 21,
    checkedAt: Date.now(),
    ...overrides,
  }
}

describe('comic-health::isComicHealthStale', () => {
  it('no record -> stale', () => {
    expect(isComicHealthStale('copymanga', {})).toBe(true)
  })

  it('fresh (< 1h) -> not stale', () => {
    const r = makeHealth({ checkedAt: Date.now() - 30 * MIN })
    expect(isComicHealthStale('copymanga', { copymanga: r })).toBe(false)
  })

  it('older than 1h -> stale', () => {
    const r = makeHealth({ checkedAt: Date.now() - 2 * HOUR })
    expect(isComicHealthStale('copymanga', { copymanga: r })).toBe(true)
  })
})

describe('comic-health::comicDotClassFor', () => {
  it('no record -> unknown', () => {
    expect(comicDotClassFor('copymanga', {})).toBe('dot-unknown')
  })

  it('fresh healthy -> healthy', () => {
    const r = makeHealth({ status: 'healthy' })
    expect(comicDotClassFor('copymanga', { copymanga: r })).toBe('dot-healthy')
  })

  it('fresh unhealthy -> unhealthy', () => {
    const r = makeHealth({ status: 'unhealthy', error: 'timeout' })
    expect(comicDotClassFor('copymanga', { copymanga: r })).toBe('dot-unhealthy')
  })

  it('fresh degraded -> degraded', () => {
    const r = makeHealth({ status: 'degraded', capabilities: { home: 'ok', search: 'fail' } })
    expect(comicDotClassFor('copymanga', { copymanga: r })).toBe('dot-degraded')
  })

  it('stale regardless of status -> unknown', () => {
    const r = makeHealth({ status: 'healthy', checkedAt: Date.now() - 2 * HOUR })
    expect(comicDotClassFor('copymanga', { copymanga: r })).toBe('dot-unknown')
  })
})

describe('comic-health::comicFormatRelativeTime', () => {
  it('< 60s -> 刚刚', () => {
    expect(comicFormatRelativeTime(Date.now() - 30 * 1000)).toBe('刚刚')
  })

  it('< 1h -> N 分钟前', () => {
    expect(comicFormatRelativeTime(Date.now() - 5 * MIN)).toBe('5 分钟前')
  })

  it('>= 1h -> N 小时前', () => {
    expect(comicFormatRelativeTime(Date.now() - 2 * HOUR)).toBe('2 小时前')
  })

  it('>= 24h -> 过期', () => {
    expect(comicFormatRelativeTime(Date.now() - 25 * HOUR)).toBe('过期')
  })
})

describe('comic-health::summarizeComicHealth', () => {
  it('healthy with search result count', () => {
    const r = makeHealth({ status: 'healthy', latencyMs: 320, searchResultCount: 21 })
    expect(summarizeComicHealth(r)).toBe('健康 (320ms · 21 条结果)')
  })

  it('healthy without search result count', () => {
    const r = makeHealth({ status: 'healthy', latencyMs: 100, searchResultCount: undefined })
    expect(summarizeComicHealth(r)).toBe('健康 (100ms · 可达)')
  })

  it('unhealthy with error message', () => {
    const r = makeHealth({ status: 'unhealthy', error: 'request:fail' })
    expect(summarizeComicHealth(r)).toBe('失败: request:fail')
  })

  it('degraded with failed search capability', () => {
    const r = makeHealth({ status: 'degraded', capabilities: { home: 'ok', search: 'fail' } })
    expect(summarizeComicHealth(r)).toBe('部分异常 (search)')
  })

  it('degraded with failed home capability', () => {
    const r = makeHealth({ status: 'degraded', capabilities: { home: 'fail', search: 'ok' } })
    expect(summarizeComicHealth(r)).toBe('部分异常 (home)')
  })
})

describe('comic-health::pruneComicHealthOrphans', () => {
  it('removes entries whose siteId is not in validIds', () => {
    const results = {
      copymanga: makeHealth({ siteId: 'copymanga' }),
      oldsite: makeHealth({ siteId: 'oldsite' }),
    }
    const out = pruneComicHealthOrphans(results, ['copymanga'])
    expect(Object.keys(out).sort()).toEqual(['copymanga'])
  })

  it('returns empty object when validIds is empty', () => {
    const results = { copymanga: makeHealth({ siteId: 'copymanga' }) }
    expect(pruneComicHealthOrphans(results, [])).toEqual({})
  })

  it('does not mutate the input results', () => {
    const results = { copymanga: makeHealth({ siteId: 'copymanga' }) }
    const before = JSON.stringify(results)
    pruneComicHealthOrphans(results, [])
    expect(JSON.stringify(results)).toBe(before)
  })
})