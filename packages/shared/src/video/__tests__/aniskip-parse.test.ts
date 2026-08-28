import { describe, expect, it } from 'vitest'
import { buildAniskipUrl, parseAniskipResponse } from '../intro-skip/aniskip'

describe('parseAniskipResponse（spec §4.1 ③）', () => {
  it('正常响应：op/ed 各取一条', () => {
    const r = parseAniskipResponse({
      found: true,
      results: [
        { interval: { startTime: 0, endTime: 89.95 }, skipType: 'op', voteCount: 10 },
        { interval: { startTime: 1305.2, endTime: 1395.1 }, skipType: 'ed', voteCount: 20 },
        { interval: { startTime: 100, endTime: 130 }, skipType: 'recap', voteCount: 99 },
      ],
    })!
    expect(r.op).toEqual({ start: 0, end: 89.95 })
    expect(r.ed).toEqual({ start: 1305.2, end: 1395.1 })
    expect(typeof r.fetchedAt).toBe('number')
  })

  it('同 type 多条取 voteCount 最高（缺失当 0）', () => {
    const r = parseAniskipResponse({
      found: true,
      results: [
        { interval: { startTime: 0, endTime: 80 }, skipType: 'op', voteCount: 5 },
        { interval: { startTime: 0, endTime: 90 }, skipType: 'op', voteCount: 50 },
        { interval: { startTime: 0, endTime: 85 }, skipType: 'op' },
      ],
    })!
    expect(r.op!.end).toBe(90)
  })

  it('过滤 mixed-op/mixed-ed，区间非法丢弃', () => {
    const r = parseAniskipResponse({
      found: true,
      results: [
        { interval: { startTime: 0, endTime: 90 }, skipType: 'mixed-op', voteCount: 1 },
        { interval: { startTime: 90, endTime: 10 }, skipType: 'op', voteCount: 1 },
        { interval: { startTime: -5, endTime: 90 }, skipType: 'ed', voteCount: 1 },
      ],
    })
    expect(r).toBeNull()
  })

  it('found:false / 空 results / 坏结构 → null', () => {
    expect(parseAniskipResponse({ found: false, results: [] })).toBeNull()
    expect(parseAniskipResponse({ found: true, results: [] })).toBeNull()
    expect(parseAniskipResponse(null)).toBeNull()
  })

  it('只有 ed 也算命中', () => {
    const r = parseAniskipResponse({
      found: true,
      results: [{ interval: { startTime: 1300, endTime: 1390 }, skipType: 'ed', voteCount: 3 }],
    })!
    expect(r.op).toBeUndefined()
    expect(r.ed!.start).toBe(1300)
  })
})

describe('buildAniskipUrl', () => {
  it('拼装 types 参数 + 去尾部斜杠', () => {
    expect(buildAniskipUrl('https://api.aniskip.com/', 40748, 3))
      .toBe('https://api.aniskip.com/api/v2/skip-times/40748/3?types=op&types=ed')
  })
})
