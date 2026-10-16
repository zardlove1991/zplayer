/**
 * 追番看板合并视图（批次 F）——mergeTrackedBoard 纯函数单测。
 * 锁定：siteId::id 归一去重、三源标志、status 归一、活跃度排序与取最大。
 */
import { describe, expect, it } from 'vitest'
import { mergeTrackedBoard } from '../composables/useTrackedBoard'
import type { FavoriteItem } from '../stores/favorite'
import type { HistoryItem } from '../stores/history'
import type { TrackedItem } from '../stores/updates'

const fav = (id: string, siteId: string, over: Partial<FavoriteItem> = {}): FavoriteItem =>
  ({ id, siteId, name: `剧${id}`, addedAt: 100, ...over })

const hist = (id: string, siteId: string, over: Partial<HistoryItem> = {}): HistoryItem =>
  ({ id, siteId, name: `剧${id}`, playFlag: 'f', episodeIndex: 1, episodeName: '第1集', playUrls: ['a$b'], progress: 1, duration: 100, updatedAt: 200, ...over } as HistoryItem)

const tracked = (id: string, siteId: string, over: Partial<TrackedItem> = {}): TrackedItem =>
  ({ id, siteId, name: `剧${id}`, addedAt: 50, lastEpisodeCount: 5, lastCheckedAt: 300, newCount: 0, events: [], ...over })

describe('mergeTrackedBoard', () => {
  it('三源同剧归一成一行，标志位各自正确', () => {
    const rows = mergeTrackedBoard(
      [fav('v1', 's1')],
      [hist('v1', 's1')],
      [tracked('v1', 's1', { newCount: 2 })],
    )
    expect(rows).toHaveLength(1)
    const r = rows[0]
    expect(r.key).toBe('s1::v1')
    expect(r.isFavorite && r.inHistory && r.isTracked).toBe(true)
    expect(r.newCount).toBe(2)
    expect(r.status).toBe('watching') // 缺省归一
  })

  it('只在其中一套数据里的剧也成行（标志位区分）', () => {
    const rows = mergeTrackedBoard([fav('a', 's1')], [hist('b', 's2')], [tracked('c', 's3', { status: 'done' })])
    expect(rows).toHaveLength(3)
    const byId = Object.fromEntries(rows.map(r => [r.id, r]))
    expect(byId.a.isFavorite && !byId.a.inHistory && !byId.a.isTracked).toBe(true)
    expect(byId.c.status).toBe('done')
    expect(byId.b.status).toBe('watching') // 无跟踪项 → 默认在看
  })

  it('同剧不同源不误并（siteId 是 key 的一部分）；status 脏值归一 watching', () => {
    const rows = mergeTrackedBoard(
      [],
      [],
      [tracked('v1', 's1'), tracked('v1', 's2', { status: 'garbage' as any })],
    )
    expect(rows).toHaveLength(2)
    expect(rows.find(r => r.siteId === 's2')!.status).toBe('watching')
  })

  it('lastActivityAt 取三源最大值并按其降序；lastEvent 传最新事件', () => {
    const rows = mergeTrackedBoard(
      [fav('old', 's1', { addedAt: 10 })],
      [hist('new', 's1', { updatedAt: 9999 })],
      [tracked('old', 's1', { events: [{ date: '2026-10-14', episodeCount: 9, timeSource: 'site' }], lastCheckedAt: 5 })],
    )
    expect(rows[0].id).toBe('new') // updatedAt 9999 最大
    const old = rows.find(r => r.id === 'old')!
    expect(old.lastActivityAt).toBe(50) // fav.addedAt 被覆写为 10 → 最大来自 tracked.addedAt(50)
    expect(old.lastEvent?.episodeCount).toBe(9)
  })
})
