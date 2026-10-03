// core/history-upsert 骨架单测（C15：novel/comic upsert 收编的共享骨架）。
import { describe, expect, it } from 'vitest'
import { upsertHistoryItem, type FallbackMode } from '../history-upsert'

interface Item {
  id: string
  title: string
  coverUrl?: string
  chapterIndex: number
  updatedAt: number
  chapterProgressMap: Record<string, { progress: number }>
}

function make(id: string, overrides: Partial<Item> = {}): Item {
  return { id, title: `书 ${id}`, chapterIndex: 0, updatedAt: 0, chapterProgressMap: {}, ...overrides }
}

const OPTS = { cap: 3, fallback: { title: 'truthy', coverUrl: 'notNull', chapterIndex: 'truthy' } as Record<string, FallbackMode> }

describe('upsertHistoryItem', () => {
  it('新条目 unshift 到最前；已存在条目合并进度 map 并移到最前', () => {
    const list = [make('a'), make('b'), make('c')]
    upsertHistoryItem(list, make('c', { chapterProgressMap: { ch1: { progress: 0.5 } } }), OPTS)
    expect(list.map(i => i.id)).toEqual(['c', 'a', 'b'])
    expect(list[0].chapterProgressMap.ch1).toEqual({ progress: 0.5 })
  })

  it('同名章 incoming 覆盖 existing，其它章保留', () => {
    const list = [make('a', { chapterProgressMap: { ch1: { progress: 0.1 }, ch2: { progress: 0.9 } } })]
    upsertHistoryItem(list, make('a', { chapterProgressMap: { ch1: { progress: 0.8 } } }), OPTS)
    expect(list[0].chapterProgressMap.ch1).toEqual({ progress: 0.8 })
    expect(list[0].chapterProgressMap.ch2).toEqual({ progress: 0.9 })
  })

  it('fallback truthy：incoming 0/空串保底 existing；notNull：仅 null/undefined 保底', () => {
    const list = [make('a', { title: '原标题', coverUrl: 'http://old/cover.png', chapterIndex: 7 })]
    upsertHistoryItem(list, make('a', { title: '', coverUrl: undefined, chapterIndex: 0 }), OPTS)
    expect(list[0].title).toBe('原标题')
    expect(list[0].coverUrl).toBe('http://old/cover.png')
    expect(list[0].chapterIndex).toBe(7)
  })

  it('incoming 有效字段正常覆盖', () => {
    const list = [make('a', { title: '旧', coverUrl: 'http://old.png' })]
    upsertHistoryItem(list, make('a', { title: '新', coverUrl: 'http://new.png' }), OPTS)
    expect(list[0].title).toBe('新')
    expect(list[0].coverUrl).toBe('http://new.png')
  })

  it('cap 超限 FIFO 淘汰；finalize 对新增与合并分支都生效', () => {
    const list = [make('a'), make('b'), make('c')]
    const seen: string[] = []
    upsertHistoryItem(list, make('d'), {
      cap: 3,
      finalize: (e) => { seen.push(e.id); return e },
    })
    expect(list.map(i => i.id)).toEqual(['d', 'a', 'b']) // c 被淘汰
    upsertHistoryItem(list, make('a'), { cap: 3, finalize: (e) => { seen.push(e.id); return e } })
    expect(seen).toEqual(['d', 'a']) // 合并分支也经过 finalize
  })

  it('updatedAt 由骨架统一写入 Date.now', () => {
    const list = [make('a')]
    const before = Date.now()
    upsertHistoryItem(list, make('a'), OPTS)
    expect(list[0].updatedAt).toBeGreaterThanOrEqual(before)
  })
})
