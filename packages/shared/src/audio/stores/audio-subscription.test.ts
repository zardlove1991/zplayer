/**
 * useAudioSubscriptionStore 单元测试 —— applyPluginImports + migrateStore 行为。
 *
 * applyPluginImports 是 zplayer-plugin sources.audio 的注入入口：
 * - 接受 legacy 格式（feedUrl + sourceKind）和新格式（id）
 * - 按 `kind:sourceId` 形式 id upsert
 * - prev 不存在 → 新增，subscribed=true（plugin 默认启用，用户在 UI 取消）
 * - prev 存在 → 保留 prev.subscribed（不打扰用户的订阅决策）
 * - lastFetchedAt 固定 0（plugin 是离线元数据，未拉过 feed）
 *
 * migrateStore 是升级期迁移：老 `Record<feedUrl, AudioShow>` → 新 `Record<id, AudioShow>`。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAudioSubscriptionStore } from './audio-subscription'
import type { AudioShow } from '../types'

beforeEach(() => setActivePinia(createPinia()))

function rssShow(id: string, overrides: Partial<AudioShow> = {}): AudioShow {
  return {
    id,
    sourceKind: 'rss',
    feedUrl: id.replace(/^rss:/, ''),
    title: '节目',
    author: '主播',
    cover: '',
    lastFetchedAt: 0,
    ...overrides,
  }
}

describe('useAudioSubscriptionStore.applyPluginImports', () => {
  it('新增节目（feedUrl 形式）默认 subscribed=true', () => {
    const s = useAudioSubscriptionStore()
    const result = s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: '节目A', author: '主播A' },
    ])
    expect(result).toEqual({ added: 1, updated: 0, skipped: 0 })
    const item = s.getShow('rss:https://example.com/a.xml')
    expect(item?.subscribed).toBe(true)
    expect(item?.title).toBe('节目A')
    expect(item?.author).toBe('主播A')
    expect(item?.lastFetchedAt).toBe(0)
    expect(item?.sourceKind).toBe('rss')
  })

  it('新增节目（id 形式）默认 subscribed=true', () => {
    const s = useAudioSubscriptionStore()
    const result = s.applyPluginImports([
      { id: 'lrts:73463570', sourceKind: 'lrts', title: '史上最强炼气期', author: '李道然' },
    ])
    expect(result).toEqual({ added: 1, updated: 0, skipped: 0 })
    const item = s.getShow('lrts:73463570')
    expect(item?.subscribed).toBe(true)
    expect(item?.title).toBe('史上最强炼气期')
    expect(item?.sourceKind).toBe('lrts')
    expect(item?.feedUrl).toBe('') // LRTS 无 feedUrl
  })

  it('保留用户已有的 subscribed=true 状态', () => {
    const s = useAudioSubscriptionStore()
    s.subscribe(rssShow('rss:https://example.com/a.xml', { title: '本地版', lastFetchedAt: 9999 }))
    const result = s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'plugin版', author: 'plugin作者' },
    ])
    expect(result).toEqual({ added: 0, updated: 1, skipped: 0 })
    const item = s.getShow('rss:https://example.com/a.xml')
    expect(item?.subscribed).toBe(true)
    expect(item?.title).toBe('plugin版')
    expect(item?.author).toBe('plugin作者')
    expect(item?.lastFetchedAt).toBe(9999)
  })

  it('保留用户已有的 subscribed=false 状态（不擅自激活）', () => {
    const s = useAudioSubscriptionStore()
    s.subscribe(rssShow('rss:https://example.com/a.xml', { title: '老节目', lastFetchedAt: 5000 }))
    s.unsubscribe('rss:https://example.com/a.xml')
    expect(s.isSubscribed('rss:https://example.com/a.xml')).toBe(false)

    s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'plugin版', author: 'plugin作者' },
    ])
    expect(s.isSubscribed('rss:https://example.com/a.xml')).toBe(false)
  })

  it('保留用户首次 addedAt（避免重排订阅列表顺序）', async () => {
    const s = useAudioSubscriptionStore()
    const originalAddedAt = Date.now()
    s.subscribe(rssShow('rss:https://example.com/a.xml', { title: '原', lastFetchedAt: 0 }))
    const before = s.getShow('rss:https://example.com/a.xml')!.addedAt
    await new Promise(r => setTimeout(r, 5))
    s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'plugin' },
    ])
    const after = s.getShow('rss:https://example.com/a.xml')!.addedAt
    expect(after).toBe(before)
    expect(before).toBeGreaterThanOrEqual(originalAddedAt)
  })

  it('缺 title 计入 skipped', () => {
    const s = useAudioSubscriptionStore()
    const result = s.applyPluginImports([
      { feedUrl: '', title: '空 feedUrl' },
      { feedUrl: 'https://example.com/c.xml', title: '' },
      null as any,
      undefined as any,
      { feedUrl: 'https://example.com/a.xml', title: '节目A' },
    ])
    expect(result).toEqual({ added: 1, updated: 0, skipped: 4 })
    expect(s.subscribedCount).toBe(1)
    expect(s.getShow('rss:https://example.com/a.xml')?.title).toBe('节目A')
  })

  it('混合新增 / 更新 / 跳过 → 返回值分项计数正确', () => {
    const s = useAudioSubscriptionStore()
    s.subscribe(rssShow('rss:https://example.com/a.xml', { title: '原' }))
    const result = s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: '更新' }, // updated
      { feedUrl: 'https://example.com/b.xml', title: '新增' }, // added
      { feedUrl: '', title: '坏' }, // skipped
    ])
    expect(result).toEqual({ added: 1, updated: 1, skipped: 1 })
  })

  it('空数组 → 全部 0，不影响 store', () => {
    const s = useAudioSubscriptionStore()
    const result = s.applyPluginImports([])
    expect(result).toEqual({ added: 0, updated: 0, skipped: 0 })
    expect(s.subscribedCount).toBe(0)
  })

  it('两次导入同一个节目 → 第一次 added，第二次 updated', () => {
    const s = useAudioSubscriptionStore()
    const r1 = s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'A' },
    ])
    expect(r1.added).toBe(1)
    const r2 = s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'A（再注入）' },
    ])
    expect(r2.added).toBe(0)
    expect(r2.updated).toBe(1)
  })

  it('plugin 注入后能在 subscribedShows 列表里看到', () => {
    const s = useAudioSubscriptionStore()
    s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'A' },
      { feedUrl: 'https://example.com/b.xml', title: 'B' },
    ])
    expect(s.subscribedCount).toBe(2)
    expect(s.subscribedShows.map(x => x.title).sort()).toEqual(['A', 'B'])
  })
})

describe('useAudioSubscriptionStore.migrateStore', () => {
  it('老 key (feedUrl) 升级到新 key (id) 后 getShow 用新 id 查得到', () => {
    const s = useAudioSubscriptionStore()
    // 模拟老格式数据（pinia persist 加载后的初始状态）
    s.subscriptions['https://example.com/a.xml'] = {
      id: 'https://example.com/a.xml', // 老 id = feedUrl
      sourceKind: 'rss',
      feedUrl: 'https://example.com/a.xml',
      title: '老节目',
      author: '老作者',
      cover: '',
      subscribed: true,
      addedAt: 1000,
      lastFetchedAt: 5000,
    }

    const result = s.migrateStore()
    expect(result.migrated).toBe(1)

    // 新 key 查得到
    expect(s.getShow('rss:https://example.com/a.xml')?.title).toBe('老节目')
    // 老 key 在迁移后已无
    expect(s.getShow('https://example.com/a.xml')).toBeUndefined()
    // subscribed 状态保留
    expect(s.isSubscribed('rss:https://example.com/a.xml')).toBe(true)
    // lastFetchedAt 保留
    expect(s.getShow('rss:https://example.com/a.xml')?.lastFetchedAt).toBe(5000)
  })

  it('已经是新格式时 migrateStore 是 no-op（不重复加 rss: 前缀）', () => {
    const s = useAudioSubscriptionStore()
    s.subscriptions['rss:https://example.com/a.xml'] = {
      id: 'rss:https://example.com/a.xml',
      sourceKind: 'rss',
      feedUrl: 'https://example.com/a.xml',
      title: '新版',
      author: '',
      cover: '',
      subscribed: true,
      addedAt: 1000,
      lastFetchedAt: 5000,
    }
    const result = s.migrateStore()
    expect(result.migrated).toBe(0)
    expect(result.skipped).toBe(0)
    expect(s.getShow('rss:https://example.com/a.xml')?.title).toBe('新版')
    // 不能有 rss:rss:... 这种重复前缀
    expect(s.getShow('rss:rss:https://example.com/a.xml')).toBeUndefined()
  })

  it('混合老新格式时只迁移老格式，新格式保留', () => {
    const s = useAudioSubscriptionStore()
    s.subscriptions['https://example.com/a.xml'] = {
      id: 'https://example.com/a.xml',
      sourceKind: 'rss',
      feedUrl: 'https://example.com/a.xml',
      title: '老',
      author: '',
      cover: '',
      subscribed: true,
      addedAt: 1000,
      lastFetchedAt: 5000,
    }
    s.subscriptions['rss:https://example.com/b.xml'] = {
      id: 'rss:https://example.com/b.xml',
      sourceKind: 'rss',
      feedUrl: 'https://example.com/b.xml',
      title: '新',
      author: '',
      cover: '',
      subscribed: true,
      addedAt: 2000,
      lastFetchedAt: 6000,
    }
    const result = s.migrateStore()
    expect(result.migrated).toBe(1)
    expect(s.subscribedCount).toBe(2)
    expect(s.getShow('rss:https://example.com/a.xml')?.title).toBe('老')
    expect(s.getShow('rss:https://example.com/b.xml')?.title).toBe('新')
  })
})