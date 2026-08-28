import { describe, expect, it } from 'vitest'
import { buildSkipPlan } from '../intro-skip/plan'
import type { IntroSkipItem } from '../stores/intro-skip'

const defaults = { skipHeadSeconds: 90, skipEndSeconds: 90 }

describe('buildSkipPlan 三级降级（spec §4.3 统一区间模型）', () => {
  it('aniskip 集级区间优先', () => {
    const item: IntroSkipItem = {
      id: 'a|s1', malId: 1,
      episodes: { 1: { op: { start: 5, end: 95 }, ed: { start: 1300, end: 1390 }, fetchedAt: 1 } },
      head: 50, tail: 30, updatedAt: 1,
    }
    expect(buildSkipPlan(item, 1, 1420, defaults)).toEqual({
      op: { start: 5, end: 95 },
      ed: { start: 1300, end: 1390 },
      source: 'aniskip',
    })
  })

  it('aniskip 有本集空区间（found:false 落档）时降级 behavior', () => {
    const item: IntroSkipItem = {
      id: 'b|s1', malId: 1,
      episodes: { 1: { fetchedAt: 1 } },
      head: 85, tail: 500, updatedAt: 1,
    }
    const plan = buildSkipPlan(item, 1, 1400, defaults)
    expect(plan.source).toBe('behavior')
    expect(plan.op).toEqual({ start: 0, end: 85 })
    expect(plan.ed).toEqual({ start: 900, end: 1400 })
  })

  it('无逐片数据时用全局默认值', () => {
    const plan = buildSkipPlan(null, 1, 1400, defaults)
    expect(plan.source).toBe('default')
    expect(plan.op).toEqual({ start: 0, end: 90 })
    expect(plan.ed).toEqual({ start: 1310, end: 1400 })
  })

  it('duration 未知时不出 ed 区间', () => {
    const item: IntroSkipItem = { id: 'c|s1', head: 85, tail: 500, updatedAt: 1 }
    const plan = buildSkipPlan(item, 1, 0, defaults)
    expect(plan.op).toEqual({ start: 0, end: 85 })
    expect(plan.ed).toBeUndefined()
  })

  it('behavior 只学片头时 ed 缺省；head=0 视为无片头', () => {
    const onlyHead: IntroSkipItem = { id: 'd|s1', head: 88, updatedAt: 1 }
    expect(buildSkipPlan(onlyHead, 1, 1400, defaults)!.ed).toBeUndefined()
    const zeroHead: IntroSkipItem = { id: 'e|s1', head: 0, tail: 90, updatedAt: 1 }
    expect(buildSkipPlan(zeroHead, 1, 1400, defaults)!.op).toBeUndefined()
  })

  it('全部无数据 → source null', () => {
    expect(buildSkipPlan(null, 1, 1400, { skipHeadSeconds: 0, skipEndSeconds: 0 })).toEqual({ source: null })
  })
})
