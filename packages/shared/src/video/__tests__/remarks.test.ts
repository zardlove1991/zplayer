// 播放备注归一化单测（批次 A3）。口径对标 LibreTV src/lib/remarks.ts。
import { describe, expect, it } from 'vitest'
import { compactRemarks, formatRemarks, inferGroupRemarks } from '../utils/remarks'

describe('formatRemarks 三态归一', () => {
  it('完结 + 集数 → 全N集（前置全称 / 后置全称 / 完结词 / 第N集已完结）', () => {
    expect(formatRemarks('全34集')).toBe('全34集')
    expect(formatRemarks('共24集')).toBe('全24集')
    expect(formatRemarks('34集全')).toBe('全34集')
    expect(formatRemarks('第34集已完结')).toBe('全34集')
    expect(formatRemarks('更新至12集 完结')).toBe('全12集')
  })

  it('连载 + 集数 → 更新至N集', () => {
    expect(formatRemarks('更新至12集')).toBe('更新至12集')
    expect(formatRemarks('第12集')).toBe('更新至12集')
  })

  it('完结但无集数 → 已完结', () => {
    expect(formatRemarks('已完结')).toBe('已完结')
    expect(formatRemarks('大结局')).toBe('已完结')
    expect(formatRemarks('剧终')).toBe('已完结')
  })

  it('「终极版」不算完结（只认「剧终」不认「终」）', () => {
    expect(formatRemarks('终极版 HD')).toBe('终极版 HD')
  })

  it('非集数备注原样返回', () => {
    expect(formatRemarks('HD国语')).toBe('HD国语')
    expect(formatRemarks('正片')).toBe('正片')
    expect(formatRemarks('2024-01-01')).toBe('2024-01-01')
  })

  it('空值返回 undefined', () => {
    expect(formatRemarks(undefined)).toBeUndefined()
    expect(formatRemarks('   ')).toBeUndefined()
  })

  it('幂等：归一后的文案再跑一次不变', () => {
    for (const raw of ['全34集', '更新至12集', '已完结', 'HD国语', '34集全', '第34集已完结']) {
      const once = formatRemarks(raw)
      expect(formatRemarks(once)).toBe(once)
    }
  })
})

describe('compactRemarks 压宽度', () => {
  it('N 集只保留数字（>1）', () => {
    expect(compactRemarks('更新至1277集')).toBe('1277 集')
    expect(compactRemarks('全34集')).toBe('34 集')
  })

  it('单集不显示集数', () => {
    expect(compactRemarks('全1集')).toBeUndefined()
    expect(compactRemarks('第1集')).toBeUndefined()
  })

  it('剥掉无意义前缀后保留非集数备注', () => {
    expect(compactRemarks('全 HD国语')).toBe('HD国语')
    expect(compactRemarks('更新至 正片')).toBe('正片')
  })
})

describe('inferGroupRemarks 组内推断', () => {
  it('总集数优先于完结与进度', () => {
    expect(inferGroupRemarks(['已完结', '更新至20集', '全34集'])).toBe('全34集')
  })

  it('无总集数时完结优先于进度', () => {
    expect(inferGroupRemarks(['更新至20集', '已完结'])).toBe('已完结')
  })

  it('只有进度时取最大进度', () => {
    expect(inferGroupRemarks(['更新至5集', '更新至12集'])).toBe('更新至12集')
  })

  it('全空返回 undefined；非集数备注兜底首条', () => {
    expect(inferGroupRemarks([undefined, '   '])).toBeUndefined()
    expect(inferGroupRemarks([undefined, 'HD国语'])).toBe('HD国语')
  })
})
