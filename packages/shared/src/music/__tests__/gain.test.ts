import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizedVolume, perceivedVolume } from '../gain'
import { createVolumeController } from '../volume-controller'

describe('perceivedVolume', () => {
  it('平方曲线 + 夹取 [0,1]', () => {
    expect(perceivedVolume(0.5)).toBeCloseTo(0.25, 5)
    expect(perceivedVolume(0)).toBe(0)
    expect(perceivedVolume(1)).toBe(1)
    expect(perceivedVolume(2)).toBe(1)
    expect(perceivedVolume(-1)).toBe(0)
  })
})

describe('normalizedVolume', () => {
  it('gain 缺省 → 纯感知音量（不放大）', () => {
    expect(normalizedVolume(0.5)).toBeCloseTo(0.25, 5)
    expect(normalizedVolume(0.5, undefined, 0.9)).toBeCloseTo(0.25, 5)
  })

  it('gain=0 且 peak 无效 → 视为未知数据，不放大', () => {
    expect(normalizedVolume(0.5, 0, 0)).toBeCloseTo(0.25, 5)
    expect(normalizedVolume(0.5, 0, undefined)).toBeCloseTo(0.25, 5)
  })

  it('负 gain（偏响歌）衰减：+4dB preamp 后仍 <1', () => {
    // ReplayGain 语义：gain = 把该歌拉齐到基准所需的修正量。负 = 这首歌偏响需压低。
    // k = 10^((-7.13+4)/20) ≈ 0.6965；0.25 × 0.6965 ≈ 0.1741（衰减，不是放大）
    const v = normalizedVolume(0.5, -7.13, 0)
    expect(v).toBeCloseTo(0.25 * Math.pow(10, (-7.13 + 4) / 20), 5)
    expect(v).toBeLessThan(0.25)
  })

  it('正 gain 放大但受 1/peak 上限约束（防削波）', () => {
    // 10^((6+4)/20)=3.16 会被 1/0.5=2 封顶
    const v = normalizedVolume(1, 6, 0.5)
    expect(v).toBeCloseTo(Math.min(1, 1 * 2), 5)
  })

  it('合成结果永不超 1', () => {
    expect(normalizedVolume(1, 12, 0.1)).toBe(1)
  })
})

describe('createVolumeController', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('三因子相乘：user² × 均衡增益 × fade 电平', () => {
    const applied: number[] = []
    const ctl = createVolumeController(v => applied.push(v))
    ctl.setUser(0.5)             // 0.25
    ctl.setTrackGain(2.02, 0.5)  // k = min(10^((2.02+4)/20), 1/0.5) = min(2, 2) = 2 → 0.5
    ctl.setNormalize(true)
    ctl.fadeTo(0.5, 0)           // ×0.5 → 0.25（duration 0 立即生效）
    expect(applied.at(-1)).toBeCloseTo(0.25, 4) // 10^(6.02/20)=1.99986 非 2，5 位小数装不下
  })

  it('normalize 关闭时 trackGain 不参与合成', () => {
    const applied: number[] = []
    const ctl = createVolumeController(v => applied.push(v))
    ctl.setUser(0.5)
    ctl.setTrackGain(20, 0.01)
    ctl.setNormalize(false)
    expect(applied.at(-1)).toBeCloseTo(0.25, 5)
  })

  it('fadeTo 渐变到目标并回调 done（cos easing）', () => {
    const applied: number[] = []
    const done = vi.fn()
    const ctl = createVolumeController(v => applied.push(v))
    ctl.fadeTo(0, 180, done)
    vi.advanceTimersByTime(180)
    expect(done).toHaveBeenCalled()
    expect(applied.at(-1)).toBe(0)
    ctl.dispose()
  })

  it('fade 中途新 fade 超越：旧 done 不触发、新目标生效', () => {
    const doneOld = vi.fn()
    const applied: number[] = []
    const ctl = createVolumeController(v => applied.push(v))
    ctl.fadeTo(0, 200, doneOld)
    vi.advanceTimersByTime(100)
    ctl.fadeTo(1, 100)
    vi.advanceTimersByTime(100)
    expect(doneOld).not.toHaveBeenCalled()
    expect(applied.at(-1)).toBe(1)
    ctl.dispose()
  })

  it('cancelFade 停在当前电平且不再回调', () => {
    const done = vi.fn()
    const ctl = createVolumeController(() => {})
    ctl.fadeTo(0, 200, done)
    vi.advanceTimersByTime(100)
    const mid = ctl.currentVolume()
    ctl.cancelFade()
    vi.advanceTimersByTime(500)
    expect(done).not.toHaveBeenCalled()
    expect(ctl.currentVolume()).toBe(mid)
  })

  it('applyNow 重放当前合成值（引擎重建后）', () => {
    const applied: number[] = []
    const ctl = createVolumeController(v => applied.push(v))
    ctl.setUser(0.8)
    applied.length = 0
    ctl.applyNow()
    expect(applied).toHaveLength(1)
    expect(applied[0]).toBeCloseTo(0.64, 5)
  })

  it('fade 进行中 dispose：立即停 tick 且不再 emit/done', () => {
    const applied: number[] = []
    const done = vi.fn()
    const ctl = createVolumeController(v => applied.push(v))
    ctl.fadeTo(0, 200, done)
    vi.advanceTimersByTime(100)
    const countAtDispose = applied.length
    ctl.dispose()
    vi.advanceTimersByTime(500)
    expect(applied.length).toBe(countAtDispose) // dispose 后零写入
    expect(done).not.toHaveBeenCalled()
  })
})