// packages/shared/src/video/douban.test.ts
import { describe, expect, it } from 'vitest'
import { parseDoubanComments, type DoubanRawInterests } from './douban'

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
