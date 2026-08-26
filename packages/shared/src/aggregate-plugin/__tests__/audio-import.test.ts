/**
 * 聚合插件 → audio-subscription store 端到端测试。
 *
 * 关键约束：
 * - plugin-store.ts 在模块加载期 evaluate `storage: localStorage`，Node 环境没 localStorage；
 *   必须 vi.mock 掉整个 music 模块，才能让 aggregate-plugin/index.ts 加载不崩。
 * - audio-subscription 用 `persist: { paths: [...] }` 没显式 storage，不需要 localStorage。
 *
 * 覆盖：
 * - empty audio → total/added/skipped.audio 全 0
 * - 正常条目 → upsert 到 audio-subscription store（subscribed=true）
 * - 已有 feedUrl → 保留 prev.subscribed
 * - 坏条目（缺 feedUrl/title）→ 计入 skipped
 * - total.audio 反映原始 manifest 数量（包括被跳过的坏条目）
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

// 关键：先 mock music 模块（plugin-store.ts 顶层引用 localStorage，否则 import 失败）
vi.mock('../../music', () => ({
  useMusicPluginStore: () => ({
    plugins: [],
    installPlugin: vi.fn(async () => {}),
    replacePlugin: vi.fn(async () => {}),
    uninstallPlugin: vi.fn(),
    enableBuiltinKeys: vi.fn(() => 0),
    pruneBuiltinKeys: vi.fn(),
  }),
  mountPluginSync: vi.fn((code: string, path: string) => {
    // simple plugin parser mock: returns the default-export style
    const fn = new Function('module', 'exports', code)
    const mod = { exports: {} as any }
    fn(mod, mod.exports)
    return { raw: (mod.exports as any).default ?? mod.exports, path }
  }),
  sha256: vi.fn(() => 'mock-hash'),
  BUILTIN_MUSIC_SOURCES: ['netease', 'kuwo', 'kugou', 'qq', 'migu', 'bilibili', 'qianqian'],
}))

import { setPlatformHttp, type HttpClient } from '../../core'
import { useAudioSubscriptionStore } from '../../audio'
import { applyAggregatePlugin, type AggregatePluginManifest } from '../index'

const mockHttpClient: HttpClient = {
  get: async <T = any>() => ({ data: '', statusCode: 200 } as T),
  post: async <T = any>() => ({ data: '', statusCode: 200 } as T),
  request: async <T = any>() => ({ data: '', statusCode: 200 } as T),
}

beforeEach(() => {
  setActivePinia(createPinia())
  setPlatformHttp({
    client: mockHttpClient,
    proxyUrl: url => url,
    proxyResourceUrl: url => url,
  })
})

/** 构造一个最小可用的 manifest（其他字段都给空，专注测 audio 分发） */
function buildManifest(audio: unknown): AggregatePluginManifest {
  return {
    platform: 'zplayer-aggregate',
    id: 'test',
    name: 'test',
    version: '0.0.1',
    sources: { audio } as any,
  } as AggregatePluginManifest
}

describe('applyAggregatePlugin — audio sources dispatch', () => {
  it('audio 字段缺失 → total/added/skipped.audio 全 0', async () => {
    const result = await applyAggregatePlugin(buildManifest(undefined))
    expect(result.total.audio).toBe(0)
    expect(result.added.audio).toBe(0)
    expect(result.skipped.audio).toBe(0)
  })

  it('audio 空数组 → total/added/skipped.audio 全 0', async () => {
    const result = await applyAggregatePlugin(buildManifest([]))
    expect(result.total.audio).toBe(0)
    expect(result.added.audio).toBe(0)
    expect(result.skipped.audio).toBe(0)
  })

  it('正常条目 → 写入 audio-subscription store，subscribed=true', async () => {
    const result = await applyAggregatePlugin(buildManifest([
      { feedUrl: 'https://a.example.com/feed.xml', title: '节目A', author: '主播A', cover: 'https://a.example.com/cover.jpg' },
    ]))
    expect(result.added.audio).toBe(1)
    expect(result.skipped.audio).toBe(0)
    expect(result.total.audio).toBe(1)

    const audioStore = useAudioSubscriptionStore()
    const item = audioStore.getShow('https://a.example.com/feed.xml')
    expect(item).toBeDefined()
    expect(item?.subscribed).toBe(true)
    expect(item?.title).toBe('节目A')
    expect(item?.author).toBe('主播A')
    expect(item?.cover).toBe('https://a.example.com/cover.jpg')
    expect(item?.sourceKind).toBe('rss')
    // plugin 是离线元数据，未拉过 feed
    expect(item?.lastFetchedAt).toBe(0)
  })

  it('用户已订阅同名 feedUrl → 保留 subscribed=true，元数据更新为 plugin 版本', async () => {
    const audioStore = useAudioSubscriptionStore()
    audioStore.subscribe({
      id: 'https://a.example.com/feed.xml',
      sourceKind: 'rss',
      feedUrl: 'https://a.example.com/feed.xml',
      title: '本地版',
      author: '本地作者',
      cover: '',
      lastFetchedAt: 5000,
    })

    const result = await applyAggregatePlugin(buildManifest([
      { feedUrl: 'https://a.example.com/feed.xml', title: 'plugin版', author: 'plugin作者' },
    ]))
    expect(result.added.audio).toBe(0)
    expect(result.skipped.audio).toBe(0)

    const item = audioStore.getShow('https://a.example.com/feed.xml')
    expect(item?.subscribed).toBe(true) // 用户已订阅的不变
    expect(item?.title).toBe('plugin版') // 元数据被 plugin 覆盖
    expect(item?.lastFetchedAt).toBe(5000) // 用户的真实拉取时间不被抹掉
  })

  it('用户已取消同名 feedUrl → plugin 不擅自激活', async () => {
    const audioStore = useAudioSubscriptionStore()
    audioStore.subscribe({
      id: 'https://a.example.com/feed.xml',
      sourceKind: 'rss',
      feedUrl: 'https://a.example.com/feed.xml',
      title: '老',
      author: '',
      cover: '',
      lastFetchedAt: 0,
    })
    audioStore.unsubscribe('https://a.example.com/feed.xml')

    await applyAggregatePlugin(buildManifest([
      { feedUrl: 'https://a.example.com/feed.xml', title: 'plugin', author: '' },
    ]))
    expect(audioStore.isSubscribed('https://a.example.com/feed.xml')).toBe(false)
  })

  it('缺 feedUrl / 缺 title 的坏条目计入 skipped，不写入 store', async () => {
    const result = await applyAggregatePlugin(buildManifest([
      { feedUrl: '', title: '空 feedUrl' },
      { feedUrl: 'https://a.example.com/feed.xml', title: '' },
      null,
      { feedUrl: 'https://b.example.com/feed.xml', title: 'B' },
    ]))
    expect(result.total.audio).toBe(4) // total 反映原始清单
    expect(result.added.audio).toBe(1) // 只有 B 算 added
    expect(result.skipped.audio).toBe(3) // 3 个坏/空条目

    const audioStore = useAudioSubscriptionStore()
    expect(audioStore.getShow('https://b.example.com/feed.xml')).toBeDefined()
    expect(audioStore.getShow('')).toBeUndefined()
  })

  it('混合新增 / 更新 / 跳过 → 计数正确', async () => {
    const audioStore = useAudioSubscriptionStore()
    // 先预置一个已订阅
    audioStore.subscribe({
      id: 'https://existing.example.com/feed.xml',
      sourceKind: 'rss',
      feedUrl: 'https://existing.example.com/feed.xml',
      title: '原',
      author: '',
      cover: '',
      lastFetchedAt: 0,
    })

    const result = await applyAggregatePlugin(buildManifest([
      { feedUrl: 'https://existing.example.com/feed.xml', title: '更新' }, // updated
      { feedUrl: 'https://new.example.com/feed.xml', title: '新增' }, // added
      { feedUrl: '', title: '坏' }, // skipped
    ]))
    expect(result.added.audio).toBe(1)
    expect(result.skipped.audio).toBe(1)
    // total = raw 长度
    expect(result.total.audio).toBe(3)
  })

  it('audio 抛错时 → skipped.audio = total.audio（全部跳过），不影响其他 source 分发', async () => {
    // mock audio store 的 applyPluginImports 抛错
    const audioStore = useAudioSubscriptionStore()
    const orig = audioStore.applyPluginImports
    audioStore.applyPluginImports = vi.fn(() => {
      throw new Error('mock audio error')
    }) as any

    try {
      const result = await applyAggregatePlugin(buildManifest([
        { feedUrl: 'https://a.example.com/feed.xml', title: 'A' },
        { feedUrl: 'https://b.example.com/feed.xml', title: 'B' },
      ]))
      expect(result.added.audio).toBe(0)
      expect(result.skipped.audio).toBe(2) // rawAudioSources.length
      expect(result.total.audio).toBe(2)
    }
    finally {
      audioStore.applyPluginImports = orig
    }
  })
})
