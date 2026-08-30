import { describe, expect, it } from 'vitest'
import { buildSkipPlan } from '../intro-skip/plan'
import type { IntroSkipItem } from '../stores/intro-skip'

const defaults = { skipHeadSeconds: 90, skipEndSeconds: 90 }

describe('buildSkipPlan 两级降级（番级标记 > 全局默认值）', () => {
  it('番级标记转区间：head→op / tail→ed', () => {
    const item: IntroSkipItem = { id: 'b|s1', head: 85, tail: 500, updatedAt: 1 }
    const plan = buildSkipPlan(item, 1400, defaults)
    expect(plan.source).toBe('behavior')
    expect(plan.op).toEqual({ start: 0, end: 85 })
    expect(plan.ed).toEqual({ start: 900, end: 1400 })
  })

  it('有标记时优先于全局默认值', () => {
    const item: IntroSkipItem = { id: 'b2|s1', head: 32, tail: 45, updatedAt: 1 }
    const plan = buildSkipPlan(item, 1400, defaults)
    expect(plan.source).toBe('behavior')
    expect(plan.op).toEqual({ start: 0, end: 32 })
    expect(plan.ed).toEqual({ start: 1355, end: 1400 })
  })

  it('无标记时用全局默认值', () => {
    const plan = buildSkipPlan(null, 1400, defaults)
    expect(plan.source).toBe('default')
    expect(plan.op).toEqual({ start: 0, end: 90 })
    expect(plan.ed).toEqual({ start: 1310, end: 1400 })
  })

  it('duration 未知时不出 ed 区间', () => {
    const item: IntroSkipItem = { id: 'c|s1', head: 85, tail: 500, updatedAt: 1 }
    const plan = buildSkipPlan(item, 0, defaults)
    expect(plan.op).toEqual({ start: 0, end: 85 })
    expect(plan.ed).toBeUndefined()
  })

  it('只标片头时 ed 缺省；head=0 视为无片头', () => {
    const onlyHead: IntroSkipItem = { id: 'd|s1', head: 88, updatedAt: 1 }
    expect(buildSkipPlan(onlyHead, 1400, defaults)!.ed).toBeUndefined()
    const zeroHead: IntroSkipItem = { id: 'e|s1', head: 0, tail: 90, updatedAt: 1 }
    expect(buildSkipPlan(zeroHead, 1400, defaults)!.op).toBeUndefined()
  })

  it('全部无数据 → source null', () => {
    expect(buildSkipPlan(null, 1400, { skipHeadSeconds: 0, skipEndSeconds: 0 })).toEqual({ source: null })
  })
})
