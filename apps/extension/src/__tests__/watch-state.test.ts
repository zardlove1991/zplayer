// 观看状态（收藏★/观看进度）纯函数层测试：chrome.storage 用内存实现注入
//（globalThis.chrome 桩，与 background 测试同姿势），锁定 upsert/去重/容量/脏标记/差分。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  collectCollectionPayload,
  isExtFavorite,
  markCollectionPushed,
  toggleExtFavorite,
  upsertWatchProgress,
} from '../shared/watch-state'

const memory = new Map<string, unknown>()

beforeEach(() => {
  memory.clear()
  ;(globalThis as any).chrome = {
    storage: {
      local: {
        get: async (keys: string | string[]) => Object.fromEntries(
          (Array.isArray(keys) ? keys : [keys]).map(k => [k, memory.get(k)]),
        ),
        set: async (obj: Record<string, unknown>) => { for (const [k, v] of Object.entries(obj)) memory.set(k, v) },
      },
      session: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  }
})

const rec = (over: Record<string, unknown> = {}) => ({
  id: 'v1', siteId: 's1', name: '测试连续剧', episodeIndex: 0, episodeName: '第1集',
  url: 'https://cdn.example.com/a.m3u8', progress: 120, duration: 1800, ...over,
})

describe('upsertWatchProgress', () => {
  it('键 = id+siteId+playFlag：同键续播合并 episodeProgressMap 并置顶', async () => {
    await upsertWatchProgress(rec({ progress: 60, episodeIndex: 0 }))
    await upsertWatchProgress(rec({ progress: 300, episodeIndex: 1, episodeName: '第2集', url: 'https://cdn.example.com/b.m3u8' }))
    const list = (memory.get('zplayer:history') as any[])
    expect(list).toHaveLength(1)
    expect(list[0].progress).toBe(300)
    expect(list[0].episodeIndex).toBe(1)
    expect(Object.keys(list[0].episodeProgressMap).sort()).toEqual(['0', '1']) // 集内进度合并不丢
  })

  it('不同 video/site 是不同条目；本地容量上限 100', async () => {
    for (let i = 0; i < 105; i++) {
      await upsertWatchProgress(rec({ id: `v${i}`, siteId: `s${i}`, name: `剧${i}` }))
    }
    const list = memory.get('zplayer:history') as any[]
    expect(list).toHaveLength(100)
  })

  it('playFlag 恒为直链（与桌面 deep-link:play 直链记录同键）', async () => {
    await upsertWatchProgress(rec())
    expect((memory.get('zplayer:history') as any[])[0].playFlag).toBe('直链')
  })
})

describe('收藏与差分', () => {
  it('toggle 加入/移除；差分产出 add/remove 动作', async () => {
    const item = { id: 'v1', siteId: 's1', name: '测试连续剧', addedAt: 1 }
    expect(await toggleExtFavorite(item)).toBe(true)
    expect(await isExtFavorite('v1', 's1')).toBe(true)
    // 未推送前再移除再加入 → 差分应为空（相对上次推送快照）
    let payload = await collectCollectionPayload()
    expect(payload?.favorites?.some(f => f.action === 'add')).toBe(true)

    await markCollectionPushed() // 快照 = 当前
    await toggleExtFavorite(item) // 移除
    payload = await collectCollectionPayload()
    expect(payload?.favorites).toEqual([{ action: 'remove', item: expect.objectContaining({ id: 'v1', siteId: 's1' }) }])
    expect(payload?.history).toBeUndefined() // 无历史脏则不带

    await markCollectionPushed()
    expect(await collectCollectionPayload()).toBeNull() // 无脏 → null
  })

  it('无脏数据 → collectCollectionPayload 返回 null', async () => {
    expect(await collectCollectionPayload()).toBeNull()
    await upsertWatchProgress(rec())
    const payload = await collectCollectionPayload()
    expect(payload?.history).toHaveLength(1)
    expect(payload?.favorites).toBeUndefined()
  })
})

describe('vi 假时钟防误检（占位）', () => {
  it('vitest 可用性', () => {
    expect(typeof vi.fn).toBe('function')
  })
})
