import { describe, it, expect } from 'vitest'
import {
  migrateHistoryV0toV1,
  migrateNovelSourceV0toV1,
  migrateSiteV0toV1,
} from '../persist-migrations'

describe('migrateNovelSourceV0toV1（唯一真实启用的迁移）', () => {
  it('缺 updatedAt 的规则补 0', () => {
    const out = migrateNovelSourceV0toV1({
      customRules: [{ name: 'a', origin: 'https://a.com', rule: {} }],
      currentSourceKey: '',
    }) as { customRules: Array<{ updatedAt: number }>, currentSourceKey: string }
    expect(out.customRules[0].updatedAt).toBe(0)
    expect(out.currentSourceKey).toBe('') // 其余字段原样保留
  })

  it('丢弃缺 name / origin 的脏条目', () => {
    const out = migrateNovelSourceV0toV1({
      customRules: [
        { name: 'ok', origin: 'https://a.com' },
        { origin: 'https://b.com' }, // 缺 name
        { name: 'c' }, // 缺 origin
        null, // 非对象
        'junk', // 非对象
      ],
    }) as { customRules: unknown[] }
    expect(out.customRules).toHaveLength(1)
    expect(out.customRules[0]).toMatchObject({ name: 'ok' })
  })

  it('非对象 / customRules 缺失：原样透传', () => {
    expect(migrateNovelSourceV0toV1(null)).toBeNull()
    expect(migrateNovelSourceV0toV1('x')).toBe('x')
    const bare = { other: 1 }
    expect(migrateNovelSourceV0toV1(bare)).toEqual(bare)
    expect(migrateNovelSourceV0toV1({ customRules: 'not-array' })).toEqual({ customRules: 'not-array' })
  })
})

describe('migrateHistoryV0toV1（随真实结构演进任务登记）', () => {
  it('数字集数键 → `playFlag::epIndex` 复合键，补 updatedAt', () => {
    const out = migrateHistoryV0toV1([
      {
        id: 'v1', name: '剧', siteId: 's1', playFlag: '线路A', episodeIndex: 2,
        updatedAt: 1000, playUrls: [],
        episodeProgressMap: { 2: { progress: 60, duration: 100 }, 1: { progress: 99, duration: 100 } },
      },
    ]) as Array<{ episodeProgressMap: Record<string, { progress: number, duration: number, updatedAt: number }> }>
    // 整数键按数值序遍历（JS 语言行为），断言只看键集与内容
    expect(Object.keys(out[0].episodeProgressMap).sort()).toEqual(['线路A::1', '线路A::2'])
    expect(out[0].episodeProgressMap['线路A::2']).toEqual({ progress: 60, duration: 100, updatedAt: 1000 })
    expect(out[0].episodeProgressMap['线路A::1']).toEqual({ progress: 99, duration: 100, updatedAt: 1000 })
  })

  it('非数组 / 脏条目容错', () => {
    expect(migrateHistoryV0toV1('x')).toBe('x')
    const out = migrateHistoryV0toV1([null, { id: 'v1' }]) as Array<unknown>
    expect(out[0]).toBeNull()
    expect((out[1] as { episodeProgressMap: Record<string, unknown> }).episodeProgressMap).toEqual({})
  })
})

describe('migrateSiteV0toV1（随真实结构演进任务登记）', () => {
  it('updatedAt 补 0 + 早期 t3 type 收敛为 t3-alist', () => {
    const out = migrateSiteV0toV1({
      sites: [
        { id: 's1', name: 'A', url: 'https://a.com', type: 't3' },
        { id: 's2', name: 'B', url: 'https://b.com', type: 't1', updatedAt: 42 },
        'junk',
      ],
    }) as { sites: Array<Record<string, unknown>> }
    expect(out.sites[0]).toMatchObject({ type: 't3-alist', updatedAt: 0 })
    expect(out.sites[1]).toMatchObject({ type: 't1', updatedAt: 42 })
    expect(out.sites[2]).toBe('junk')
  })

  it('非对象 / sites 缺失：原样透传', () => {
    expect(migrateSiteV0toV1(123)).toBe(123)
    expect(migrateSiteV0toV1({})).toEqual({})
  })
})
