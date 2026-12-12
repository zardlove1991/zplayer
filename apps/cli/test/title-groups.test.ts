import { describe, expect, it } from 'vitest'
import type { CrossSearchHit } from '@zplayer/shared/cli-kit'
import { groupTitles, normalizeForGroup } from '../src/core/title-groups'

const hit = (sourceId: string, name: string, year: string, score: number, last?: string): CrossSearchHit => ({
  source: `源${sourceId}`,
  sourceId,
  video: { id: `${sourceId}-${name}`, name, year, last } as CrossSearchHit['video'],
})

describe('归一化', () => {
  it('繁简与全半角差异归一到同一 key', () => {
    expect(normalizeForGroup('慶餘年').key).toBe(normalizeForGroup('庆余年').key)
    expect(normalizeForGroup('慶餘年　第二季').key).toBe(normalizeForGroup('庆余年 第2季').key)
  })
})

describe('同名合并', () => {
  it('同名不同源合成一条，源挂在下面并带句柄', () => {
    const groups = groupTitles([
      hit('a', '庆余年', '2019', 100, '全46集'),
      hit('b', '庆余年', '2019', 70, '更新至20集'),
    ], h => h.video.id === 'a-庆余年' ? 100 : 70)
    expect(groups).toHaveLength(1)
    expect(groups[0].handle).toBe('t1')
    expect(groups[0].name).toBe('庆余年')
    expect(groups[0].year).toBe('2019')
    expect(groups[0].sources.map(s => s.handle)).toEqual(['t1s1', 't1s2'])
    expect(groups[0].sources.map(s => s.siteName)).toEqual(['源a', '源b'])
    expect(groups[0].sources[0].remarks).toBe('全46集')
  })

  it('同名不同季分成两条', () => {
    const groups = groupTitles([
      hit('a', '庆余年', '2019', 100),
      hit('b', '庆余年 第二季', '2024', 100),
    ], () => 100)
    expect(groups).toHaveLength(2)
    expect(groups.map(g => g.season).sort()).toEqual([1, 2])
  })

  it('同名不同年份分成两条', () => {
    const groups = groupTitles([
      hit('a', '射雕英雄传', '1983', 100),
      hit('b', '射雕英雄传', '2003', 100),
    ], () => 100)
    expect(groups).toHaveLength(2)
    expect(groups.map(g => g.year).sort()).toEqual(['1983', '2003'])
  })

  it('繁简与全半角写法合并，且出参不含播放地址', () => {
    const groups = groupTitles([
      hit('a', '慶餘年', '2019', 100),
      hit('b', '庆余年（第二季）', '2019', 90),
    ], () => 100)
    // 繁简合并；带第二季的独立成组
    expect(groups).toHaveLength(2)
    const json = JSON.stringify(groups)
    expect(json).not.toContain('http')
    expect(json).not.toContain('m3u8')
  })
})
