import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAudioHistoryStore } from './audio-history'

beforeEach(() => setActivePinia(createPinia()))

describe('useAudioHistoryStore', () => {
  it('upsertProgress 写入新条目', () => {
    const s = useAudioHistoryStore()
    s.upsertProgress('feed-A', 'ep-1', 60, 600)
    const e = s.get('feed-A', 'ep-1')
    expect(e?.position).toBe(60)
    expect(e?.duration).toBe(600)
    expect(e?.progress).toBeCloseTo(0.1, 2)
    expect(e?.completedAt).toBeUndefined()
  })

  it('同 key 二次写入覆盖 position 并刷新 lastPlayedAt', async () => {
    const s = useAudioHistoryStore()
    s.upsertProgress('feed-A', 'ep-1', 60, 600)
    const before = s.get('feed-A', 'ep-1')!.lastPlayedAt
    await new Promise(r => setTimeout(r, 5))
    s.upsertProgress('feed-A', 'ep-1', 120, 600)
    const after = s.get('feed-A', 'ep-1')
    expect(after?.position).toBe(120)
    expect(after?.progress).toBeCloseTo(0.2, 2)
    expect(after!.lastPlayedAt).toBeGreaterThan(before)
  })

  it('markCompleted 写入 completedAt + progress=1', () => {
    const s = useAudioHistoryStore()
    s.upsertProgress('feed-A', 'ep-1', 30, 600)
    s.markCompleted('feed-A', 'ep-1')
    const e = s.get('feed-A', 'ep-1')
    expect(e?.completedAt).toBeGreaterThan(0)
    expect(e?.progress).toBe(1)
    expect(e?.position).toBe(600)
  })

  it('markCompleted 对不存在的条目是 no-op', () => {
    const s = useAudioHistoryStore()
    s.markCompleted('feed-X', 'ep-X')
    expect(s.get('feed-X', 'ep-X')).toBeUndefined()
  })

  it('不同 key 之间互不污染', () => {
    const s = useAudioHistoryStore()
    s.upsertProgress('feed-A', 'ep-1', 10, 100)
    s.upsertProgress('feed-B', 'ep-2', 20, 200)
    expect(s.count).toBe(2)
    expect(s.get('feed-A', 'ep-1')?.duration).toBe(100)
    expect(s.get('feed-B', 'ep-2')?.duration).toBe(200)
  })

  it('同一 show 不同 episode 共存', () => {
    const s = useAudioHistoryStore()
    s.upsertProgress('feed-A', 'ep-1', 30, 100)
    s.upsertProgress('feed-A', 'ep-2', 50, 200)
    expect(s.count).toBe(2)
    expect(s.get('feed-A', 'ep-1')?.position).toBe(30)
    expect(s.get('feed-A', 'ep-2')?.position).toBe(50)
  })

  it('remove 删除指定条目', () => {
    const s = useAudioHistoryStore()
    s.upsertProgress('feed-A', 'ep-1', 30, 100)
    s.remove('feed-A', 'ep-1')
    expect(s.get('feed-A', 'ep-1')).toBeUndefined()
  })

  it('clear 清空所有条目', () => {
    const s = useAudioHistoryStore()
    s.upsertProgress('feed-A', 'ep-1', 30, 100)
    s.upsertProgress('feed-B', 'ep-2', 40, 200)
    s.clear()
    expect(s.count).toBe(0)
  })

  it('upsertProgress 接受 0 / 负数 position 截到 0', () => {
    const s = useAudioHistoryStore()
    s.upsertProgress('feed-A', 'ep-1', -5, 100)
    expect(s.get('feed-A', 'ep-1')?.position).toBe(0)
    s.upsertProgress('feed-A', 'ep-1', -5, 0) // duration=0 时 progress=0
    expect(s.get('feed-A', 'ep-1')?.progress).toBe(0)
  })

  it('MAX=500 上限保护：先清，再加 501 条，溢出最早的', () => {
    const s = useAudioHistoryStore()
    s.clear()
    for (let i = 0; i < 501; i++) {
      s.upsertProgress(`feed-${i}`, `ep-${i}`, 10, 100)
    }
    expect(s.count).toBe(500)
    // 最旧条目（feed-0/ep-0）应该被淘汰
    expect(s.get('feed-0', 'ep-0')).toBeUndefined()
    // 最新条目（feed-500/ep-500）保留
    expect(s.get('feed-500', 'ep-500')).toBeDefined()
  })

  it('history 按 lastPlayedAt 倒序', async () => {
    const s = useAudioHistoryStore()
    s.upsertProgress('feed-A', 'ep-1', 10, 100)
    await new Promise(r => setTimeout(r, 5))
    s.upsertProgress('feed-B', 'ep-2', 20, 200)
    await new Promise(r => setTimeout(r, 5))
    s.upsertProgress('feed-C', 'ep-3', 30, 300)
    const list = s.history
    expect(list.map(e => e.episodeId)).toEqual(['ep-3', 'ep-2', 'ep-1'])
  })

  it('add + enforceLimit 单独调用', () => {
    const s = useAudioHistoryStore()
    s.clear()
    s.add({
      showId: 'a', episodeId: 'b', position: 0, duration: 100,
      lastPlayedAt: Date.now(),
    })
    expect(s.count).toBe(1)
  })
})
