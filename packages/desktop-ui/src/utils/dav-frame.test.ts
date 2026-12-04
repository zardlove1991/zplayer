// 抽帧取时间点：太短的视频从 3s 起，长视频最多 30s。
import { describe, expect, it } from 'vitest'
import { clampSeekTime } from './dav-frame'

describe('clampSeekTime', () => {
  it('取 15% 时长，夹在 3–30 秒', () => {
    expect(clampSeekTime(10)).toBe(3)
    expect(clampSeekTime(100)).toBe(15)
    expect(clampSeekTime(1000)).toBe(30)
    expect(clampSeekTime(0)).toBe(3)
    expect(clampSeekTime(Number.NaN)).toBe(3)
  })
})