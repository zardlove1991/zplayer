/**
 * useAudioSubscriptionStore 单元测试 —— applyPluginImports 行为。
 *
 * applyPluginImports 是 zplayer-plugin sources.audio 的注入入口：
 * - 按 feedUrl upsert
 * - prev 不存在 → 新增，subscribed=true（plugin 默认启用，用户在 UI 取消）
 * - prev 存在 → 保留 prev.subscribed（不打扰用户的订阅决策）
 * - lastFetchedAt 固定 0（plugin 是离线元数据，未拉过 feed）
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAudioSubscriptionStore } from './audio-subscription'

beforeEach(() => setActivePinia(createPinia()))

describe('useAudioSubscriptionStore.applyPluginImports', () => {
  it('新增节目默认 subscribed=true', () => {
    const s = useAudioSubscriptionStore()
    const result = s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: '节目A', author: '主播A' },
    ])
    expect(result).toEqual({ added: 1, updated: 0, skipped: 0 })
    const item = s.getShow('https://example.com/a.xml')
    expect(item?.subscribed).toBe(true)
    expect(item?.title).toBe('节目A')
    expect(item?.author).toBe('主播A')
    expect(item?.lastFetchedAt).toBe(0)
    expect(item?.sourceKind).toBe('rss')
  })

  it('保留用户已有的 subscribed=true 状态', () => {
    const s = useAudioSubscriptionStore()
    // 用户先手动订阅
    s.subscribe({
      id: 'https://example.com/a.xml',
      sourceKind: 'rss',
      feedUrl: 'https://example.com/a.xml',
      title: '本地版',
      author: '本地作者',
      cover: '',
      lastFetchedAt: 9999,
    })
    // plugin 再注入同名 feedUrl + 不同 title
    const result = s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'plugin版', author: 'plugin作者' },
    ])
    expect(result).toEqual({ added: 0, updated: 1, skipped: 0 })
    const item = s.getShow('https://example.com/a.xml')
    expect(item?.subscribed).toBe(true)
    expect(item?.title).toBe('plugin版') // 元数据用 plugin 版（更新）
    expect(item?.author).toBe('plugin作者')
    // lastFetchedAt 来自本地的真实拉取时间，不被 plugin 抹掉
    expect(item?.lastFetchedAt).toBe(9999)
  })

  it('保留用户已有的 subscribed=false 状态（不擅自激活）', () => {
    const s = useAudioSubscriptionStore()
    // 用户先手动订阅再取消
    s.subscribe({
      id: 'https://example.com/a.xml',
      sourceKind: 'rss',
      feedUrl: 'https://example.com/a.xml',
      title: '老节目',
      author: '老作者',
      cover: '',
      lastFetchedAt: 5000,
    })
    s.unsubscribe('https://example.com/a.xml')
    expect(s.isSubscribed('https://example.com/a.xml')).toBe(false)

    // plugin 注入同名节目
    s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'plugin版', author: 'plugin作者' },
    ])
    // 用户已经决定不订阅 → plugin 不应该擅自改回 subscribed=true
    expect(s.isSubscribed('https://example.com/a.xml')).toBe(false)
  })

  it('保留用户首次 addedAt（避免重排订阅列表顺序）', async () => {
    const s = useAudioSubscriptionStore()
    const originalAddedAt = Date.now()
    s.subscribe({
      id: 'https://example.com/a.xml',
      sourceKind: 'rss',
      feedUrl: 'https://example.com/a.xml',
      title: '原',
      author: '',
      cover: '',
      lastFetchedAt: 0,
    })
    const before = s.getShow('https://example.com/a.xml')!.addedAt
    await new Promise(r => setTimeout(r, 5))
    s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'plugin', author: '' },
    ])
    const after = s.getShow('https://example.com/a.xml')!.addedAt
    expect(after).toBe(before) // 保持首次订阅时间，避免 subscribedShows 列表顺序跳来跳去
    expect(before).toBeGreaterThanOrEqual(originalAddedAt)
  })

  it('缺 feedUrl / 缺 title 计入 skipped，不写入 store', () => {
    const s = useAudioSubscriptionStore()
    const result = s.applyPluginImports([
      { feedUrl: '', title: '空 feedUrl' },
      { feedUrl: '   ', title: '空白 feedUrl' },
      { feedUrl: 'https://example.com/c.xml', title: '' },
      null as any,
      undefined as any,
      { feedUrl: 'https://example.com/a.xml', title: '节目A' },
    ])
    expect(result).toEqual({ added: 1, updated: 0, skipped: 5 })
    expect(s.subscribedCount).toBe(1)
    expect(s.getShow('https://example.com/a.xml')?.title).toBe('节目A')
  })

  it('混合新增 / 更新 / 跳过 → 返回值分项计数正确', () => {
    const s = useAudioSubscriptionStore()
    // 准备一个已存在 + 已订阅
    s.subscribe({
      id: 'https://example.com/a.xml',
      sourceKind: 'rss',
      feedUrl: 'https://example.com/a.xml',
      title: '原',
      author: '',
      cover: '',
      lastFetchedAt: 0,
    })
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

  it('缺省 author / cover 时填空字符串（不破坏 AudioShow 必填字段）', () => {
    const s = useAudioSubscriptionStore()
    s.applyPluginImports([
      { feedUrl: 'https://example.com/a.xml', title: 'A' },
    ])
    const item = s.getShow('https://example.com/a.xml')
    expect(item?.author).toBe('')
    expect(item?.cover).toBe('')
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
