// packages/shared/src/video/douban.test.ts
import { describe, expect, it } from 'vitest'
import { parseDoubanComments, type DoubanRawInterests } from './douban'
import { normalizeDoubanId } from './adapters/types'

describe('parseDoubanComments', () => {
  it('解析 interests 响应为评论列表', () => {
    const raw = {
      start: 0,
      count: 2,
      total: 654487,
      interests: [
        {
          id: '32514679',
          comment: '恐惧让你沦为囚犯，希望让你重获自由。——《肖申克的救赎》',
          create_time: '2008-02-27 21:43:23',
          vote_count: 25911,
          ip_location: '',
          rating: { value: 5 },
          user: { name: '如小果', avatar: 'https://img1.doubanio.com/icon/up1289463-30.jpg', url: 'https://www.douban.com/people/1289463/' },
        },
        { id: 'x2', comment: '   ', create_time: '2020-01-01 00:00:00' },
        { id: 'x3', comment: '没有评分', rating: {} },
      ],
    } as DoubanRawInterests

    const r = parseDoubanComments(raw)
    expect(r.total).toBe(654487)
    expect(r.start).toBe(0)
    expect(r.hasMore).toBe(true)
    expect(r.comments).toHaveLength(2)
    expect(r.comments[0]).toMatchObject({
      id: '32514679',
      content: '恐惧让你沦为囚犯，希望让你重获自由。——《肖申克的救赎》',
      rating: 5,
      votes: 25911,
    })
    expect(r.comments[0].user.name).toBe('如小果')
    expect(r.comments[1].rating).toBeNull()
  })

  it('total 为 0 且未取满一页时 hasMore=false', () => {
    const r = parseDoubanComments({ start: 0, count: 20, total: 0, interests: [{ id: 'a', comment: 'c' }] })
    expect(r.hasMore).toBe(false)
  })
})

describe('normalizeDoubanId', () => {
  it('空值/0/null/undefined 均返回 undefined', () => {
    expect(normalizeDoubanId(undefined)).toBeUndefined()
    expect(normalizeDoubanId(null)).toBeUndefined()
    expect(normalizeDoubanId('')).toBeUndefined()
    expect(normalizeDoubanId('   ')).toBeUndefined()
    expect(normalizeDoubanId('0')).toBeUndefined()
    expect(normalizeDoubanId('0000')).toBeUndefined()
  })

  it('trim 后返回有效 doubanId', () => {
    expect(normalizeDoubanId('  123  ')).toBe('123')
    expect(normalizeDoubanId(1292052)).toBe('1292052')
    expect(normalizeDoubanId('1292052')).toBe('1292052')
  })
})

describe('parseDoubanComments 翻页', () => {
  it('用 raw start+count 计算下一页偏移，不依赖过滤后评论条数', () => {
    const r = parseDoubanComments({
      start: 20,
      count: 20,
      total: 654487,
      interests: [{ id: 'a', comment: '仅 1 条有效评论（其余被过滤）' }],
    })
    expect(r.start).toBe(20)
    expect(r.count).toBe(20)
    expect(r.hasMore).toBe(true)
    // 调用方应使用 raw 偏移：20 + 20 = 40，而不是 20 + 过滤后条数
    expect(r.start + r.count).toBe(40)
  })

  it('最后一页 hasMore=false', () => {
    const r = parseDoubanComments({
      start: 40,
      count: 20,
      total: 60,
      interests: [{ id: 'a', comment: '最后一条' }],
    })
    expect(r.hasMore).toBe(false)
  })
})
