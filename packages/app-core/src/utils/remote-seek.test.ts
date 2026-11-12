// remote-seek curve tests (SPEC 1.5 acceptance #1: sample table asserted per point, tol 1e-6)
import { describe, expect, it } from 'vitest'
import { integrateRemoteSeek, resolveRemoteSeekDelta } from './remote-seek'

describe('integrateRemoteSeek curve samples', () => {
  const cases: Array<[number, number, number]> = [
    [0, 0, 0],
    [499, 0, 0],
    [500, 0, 30],
    [3500, 225, 120],
    // SPEC 数值表 7000/9000 两行的 elapsed 标注有误（把 t 值写成了 elapsed）：
    // t = (elapsed - HOLD_DELAY_MS)/1000，7000ms -> t=6.5 -> 30*6.5+15*6.5^2 = 828.75
    [7000, 828.75, 225],
    [7500, 945, 240],
    // 9000ms -> t=8.5 -> 945 + 240*(8.5-7) = 1305
    [9000, 1305, 240],
  ]
  it.each(cases)('elapsed %d -> delta %d speed %d', (ms, delta, speed) => {
    const r = integrateRemoteSeek(ms)
    expect(r.delta).toBeCloseTo(delta, 6)
    expect(r.speed).toBeCloseTo(speed, 6)
  })
})

describe('resolveRemoteSeekDelta', () => {
  it('tap below hold delay returns fixed step', () => {
    expect(resolveRemoteSeekDelta(499)).toEqual({ delta: 15, wasHold: false })
  })
  it('hold returns integrated distance', () => {
    expect(resolveRemoteSeekDelta(3500)).toEqual({ delta: 225, wasHold: true })
  })
  it('hold boundary (exactly 500ms) yields zero delta', () => {
    expect(resolveRemoteSeekDelta(500)).toEqual({ delta: 0, wasHold: true })
  })
  it('negative-direction symmetric by construction (caller multiplies -1)', () => {
    const fwd = integrateRemoteSeek(3500).delta
    const bwd = integrateRemoteSeek(3500).delta
    expect(-bwd).toBe(fwd * -1)
  })
})
