/**
 * 聚合插件测试：
 * 1. 清单结构/数量与各分类内置源一致（music 不再内嵌插件，仅 musicBuiltins 开关）
 * 2. 构建产物可通过插件沙箱（mountPluginSync）加载并读取 sources（未构建时跳过）
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setActivePinia, createPinia } from 'pinia'
import { mountPluginSync } from '../../../shared/src/music/pluginEngine/sandbox'
import { setPlatformHttp, type HttpClient } from '../../../shared/src/core'
import { BUILTIN_MUSIC_SOURCES } from '../../../shared/src/music/adapters/types'
import { applyAggregatePlugin, setAggregateLiveImporter } from '../../../shared/src/aggregate-plugin'
import { getAllMusicPlatforms } from '../../../shared/src/music'
import { useMusicPluginStore } from '../../../shared/src/music'
import { DEFAULT_IPTV_SOURCES, type IptvSource } from '../../../shared/src/live'
import { useNovelSourceStore } from '../../../shared/src/novel'
import { useComicSourceStore } from '../../../shared/src/comic'
import { useSiteStore } from '../../../shared/src/video'
import manifest from '../index'

const here = path.dirname(fileURLToPath(import.meta.url))
const distFile = path.resolve(here, '../../dist/index.js')

const mockHttpClient: HttpClient = {
  get: async <T = any>(_url: string, _opts?: any): Promise<T> => ({ data: '', statusCode: 200 } as T),
  post: async <T = any>(_url: string, _data?: any, _opts?: any): Promise<T> => ({ data: '', statusCode: 200 } as T),
  request: async <T = any>(_opts: any): Promise<T> => ({ data: '', statusCode: 200 } as T),
}

const VALID_NOVEL_RULE = {
  name: '聚合测试书源',
  origin: 'https://aggregate-novel.test',
  search: {
    pathname: '/search',
    method: 'get',
    query: { q: '{{keyword}}' },
    rules: {
      wrapContainer: { selector: '#list' },
      infomation: {
        bookName: { selector: '.bookname' },
        author: { selector: '.author' },
        pathname: { selector: 'a' },
      },
    },
  },
}

const VALID_COMIC_RULE = {
  name: '聚合测试漫画源',
  origin: 'https://aggregate-comic.test',
  search: {
    pathname: '/search',
    method: 'get',
    query: { q: '{{keyword}}' },
    rules: {
      wrapContainer: { selector: '#list' },
      infomation: {
        bookName: { selector: '.bookname' },
        pathname: { selector: 'a' },
      },
    },
  },
  catalogs: {
    rules: {
      wrapContainer: { selector: '#chapters' },
      infomation: {},
    },
  },
  content: {
    rules: {
      image: { selector: 'img' },
    },
  },
}

const VALID_VIDEO_SITE = {
  id: 'aggregate-test-site',
  name: '聚合测试站点',
  url: 'https://aggregate-video.test',
  type: 't0',
  enabled: true,
}

const VALID_MUSIC_PLUGIN = {
  platform: 'aggregate-music-test',
  name: '聚合测试音乐',
  version: '1.0.0',
  code: `
    module.exports = {
      platform: 'aggregate-music-test',
      name: '聚合测试音乐',
      version: '1.0.0',
      async search() { return [] },
    }
  `,
}

const USER_MUSIC_PLUGIN = {
  platform: 'user-music-test',
  name: '用户音乐测试',
  version: '1.0.0',
  code: `
    module.exports = {
      platform: 'user-music-test',
      name: '用户音乐测试',
      version: '1.0.0',
      async search() { return [] },
    }
  `,
}

/** 最小聚合清单：每个分类 1 个合法条目 + 1 个坏条目，验证坏数据不阻塞整体。 */
const PARTIAL_BAD_MANIFEST = {
  platform: 'zplayer-aggregate',
  id: 'aggregate-partial-bad',
  name: '部分坏数据测试',
  version: '0.0.1',
  sources: {
    novel: [
      VALID_NOVEL_RULE,
      { name: '缺 origin 的书源', search: {} },
    ],
    comic: [
      VALID_COMIC_RULE,
      { origin: 'https://no-name-comic.test', search: {} },
    ],
    comicBuiltins: [
      { key: 'copymanga', name: '拷贝漫画' },
      { key: 'not-a-real-key', name: '非法内置' },
    ],
    video: [
      VALID_VIDEO_SITE,
      { id: 'bad-type', name: '坏类型', url: 'https://x.test', type: 'unknown-type' },
      { id: 'bad-field', url: 'https://x.test', type: 't0' },
    ],
    live: [
      { id: 'aggregate-live-test', name: '测试直播', url: 'https://aggregate-live.test/live.m3u8' },
      { id: 'aggregate-live-bad', url: '' },
    ],
    music: [
      VALID_MUSIC_PLUGIN,
      { platform: 'bad-music-plugin', code: 'module.exports = { platform: "x", syntax error }' },
    ],
    musicBuiltins: [
      { key: 'netease', name: '网易云音乐' },
      { key: 'not-a-real-key', name: '非法内置' },
    ],
  },
}

beforeAll(() => {
  setPlatformHttp({
    client: mockHttpClient,
    proxyUrl: (url: string) => url,
    proxyResourceUrl: (url: string) => url,
  })
})

// 各 store 开启 pinia persist，测试间 localStorage 会跨用例恢复状态；
// apply 用例每次从空 store 开始，避免把上个用例导入的数据计入 skipped。
beforeEach(() => {
  localStorage.clear()
})

describe('aggregate-plugin manifest', () => {
  it('platform 为 zplayer-aggregate 且包含四类 sources + 两类 builtins', () => {
    expect(manifest.platform).toBe('zplayer-aggregate')
    expect(manifest.id).toBe('zplayer-aggregate')
    expect(Array.isArray(manifest.sources.novel)).toBe(true)
    expect(Array.isArray(manifest.sources.comic)).toBe(true)
    expect(Array.isArray(manifest.sources.comicBuiltins)).toBe(true)
    expect(manifest.sources.comicBuiltins.length).toBeGreaterThanOrEqual(1)
    expect(manifest.sources.comicBuiltins.map(b => b.key)).toContain('copymanga')
    expect(Array.isArray(manifest.sources.video)).toBe(true)
    expect(Array.isArray(manifest.sources.live)).toBe(true)
    expect(manifest.sources.live.length).toBeGreaterThanOrEqual(1)
    expect(Array.isArray(manifest.sources.music)).toBe(true)
    expect(Array.isArray(manifest.sources.musicBuiltins)).toBe(true)
    // musicBuiltins 覆盖全部内置音乐源（netease/kuwo 等，App 端按 key 启用）
    expect(manifest.sources.musicBuiltins.length).toBe(BUILTIN_MUSIC_SOURCES.length)
    for (const s of BUILTIN_MUSIC_SOURCES) {
      expect(manifest.sources.musicBuiltins.map(b => b.key)).toContain(s)
    }
  })

  it('内置源数量与各分类现状一致（novel ≥11 / comic 1 / video ≥1 / music 0 + builtins）', () => {
    expect(manifest.sources.novel.length).toBeGreaterThanOrEqual(11)
    expect(manifest.sources.comic.length).toBeGreaterThanOrEqual(1)
    expect(manifest.sources.comicBuiltins.length).toBeGreaterThanOrEqual(1)
    expect(manifest.sources.video.length).toBeGreaterThanOrEqual(1)
    expect(manifest.sources.live).toEqual(DEFAULT_IPTV_SOURCES)
    expect(manifest.sources.music).toEqual([])
    expect(manifest.sources.musicBuiltins.length).toBeGreaterThanOrEqual(1)
  })

  it('applyAggregatePlugin：musicBuiltins 启用后 netease 等内置音乐适配器注册', async () => {
    setActivePinia(createPinia())

    let liveImported: IptvSource[] = []
    setAggregateLiveImporter((sources) => {
      liveImported = sources
      return sources.length
    })

    const result = await applyAggregatePlugin(manifest)

    // musicBuiltins 全部启用
    const store = useMusicPluginStore()
    expect(store.enabledBuiltinKeys.sort()).toEqual([...BUILTIN_MUSIC_SOURCES].sort())
    // musicBuiltins 全部启用；不再安装任何内嵌 MusicFree 插件
    const platforms = getAllMusicPlatforms().map(p => p.source)
    expect(platforms).toContain('netease')
    expect(platforms).toContain('kuwo')
    expect(platforms).not.toContain('qianqian-aggregate')
    expect(platforms).not.toContain('qq-aggregate')
    expect(result.added.music).toBe(BUILTIN_MUSIC_SOURCES.length)
    expect(store.plugins).toHaveLength(0)
    expect(result.added.live).toBe(manifest.sources.live.length)
    expect(result.total.live).toBe(manifest.sources.live.length)
    expect(result.skipped.live).toBe(0)
    expect(liveImported.map(s => s.id)).toEqual(manifest.sources.live.map(s => s.id))
  })

  it('applyAggregatePlugin：清单不再下发的聚合托管音乐插件自动卸载，用户插件保留', async () => {
    setActivePinia(createPinia())

    const store = useMusicPluginStore()
    await store.installPlugin(VALID_MUSIC_PLUGIN.code, 'aggregate:legacy-plugin')
    await store.installPlugin(USER_MUSIC_PLUGIN.code, 'user:local-plugin')
    expect(store.plugins).toHaveLength(2)

    const result = await applyAggregatePlugin(manifest)

    expect(result.added.music).toBe(BUILTIN_MUSIC_SOURCES.length)
    expect(store.plugins.map(p => p.path)).toEqual(['user:local-plugin'])
  })

  it('规则源全部 JSON 可序列化（无函数）', () => {
    for (const rule of [...manifest.sources.novel, ...manifest.sources.comic]) {
      const round = JSON.parse(JSON.stringify(rule))
      expect(round.name).toBe(rule.name)
      expect(round.origin).toBe(rule.origin)
    }
  })

  it('applyAggregatePlugin：坏条目只跳过自身，不阻塞其他分类；重复加载幂等', async () => {
    setActivePinia(createPinia())

    const importedLiveIds = new Set<string>()
    setAggregateLiveImporter((sources) => {
      const fresh = sources.filter(s => !importedLiveIds.has(s.id))
      for (const s of fresh) importedLiveIds.add(s.id)
      return fresh.length
    })

    const first = await applyAggregatePlugin(PARTIAL_BAD_MANIFEST as any)
    const novelStore = useNovelSourceStore()
    const comicStore = useComicSourceStore()
    const siteStore = useSiteStore()
    const musicStore = useMusicPluginStore()

    // 合法条目都进来了，坏条目被隔离
    expect(first.added.novel).toBe(1)
    expect(first.skipped.novel).toBe(1)
    expect(novelStore.customRules.map(r => r.origin)).toContain(VALID_NOVEL_RULE.origin)

    expect(first.added.comic).toBe(2) // 1 规则 + 1 copymanga builtin
    expect(first.skipped.comic).toBe(2) // 1 坏规则 + 1 非法 builtin
    expect(comicStore.customRules.map(r => r.origin)).toContain(VALID_COMIC_RULE.origin)
    expect(comicStore.enabledBuiltinKeys).toContain('copymanga')
    expect(comicStore.enabledBuiltinKeys).not.toContain('not-a-real-key')

    expect(first.added.video).toBe(1)
    expect(first.skipped.video).toBe(2)
    expect(siteStore.sites.map(s => s.id)).toContain(VALID_VIDEO_SITE.id)

    expect(first.added.live).toBe(1)
    expect(first.skipped.live).toBe(1)

    expect(first.added.music).toBe(2) // 1 插件 + 1 netease builtin
    expect(first.skipped.music).toBe(2) // 1 坏插件 + 1 非法 builtin
    expect(musicStore.plugins.map(p => p.platform)).toContain(VALID_MUSIC_PLUGIN.platform)
    expect(musicStore.enabledBuiltinKeys).toContain('netease')
    expect(musicStore.enabledBuiltinKeys).not.toContain('not-a-real-key')

    // 第二次加载：novel/comic 内容未变不重写，video/music 按 hash/id 去重，全部 skipped
    const second = await applyAggregatePlugin(PARTIAL_BAD_MANIFEST as any)
    expect(second.added).toEqual({ novel: 0, comic: 0, video: 0, live: 0, music: 0 })
    // 第二次导入：内容未变/已存在/坏条目都算 skipped
    expect(second.skipped.novel).toBe(2)
    expect(second.skipped.comic).toBe(4) // 规则 LWW + 坏规则 + builtin 已启用 + 非法 builtin
    expect(second.skipped.video).toBe(3) // 已存在 + 2 条坏条目
    expect(second.skipped.live).toBe(2) // 已导入 + 空 url 归一化跳过
    expect(second.skipped.music).toBe(4) // 插件 hash 相同 + 坏插件 + builtin 已启用 + 非法 builtin
    expect(importedLiveIds).toEqual(new Set(['aggregate-live-test']))
    expect(novelStore.customRules).toHaveLength(1)
    expect(comicStore.customRules).toHaveLength(1)
    expect(siteStore.sites).toHaveLength(1)
    expect(musicStore.plugins).toHaveLength(1)
  })

  it('构建产物可通过插件沙箱加载并读取 sources（dist 存在时）', () => {
    if (!fs.existsSync(distFile)) {
      console.warn('[aggregate-plugin] dist/index.js 未构建，跳过 bundle 测试（先跑 pnpm --filter @zplayer/aggregate-plugin build）')
      return
    }
    const code = fs.readFileSync(distFile, 'utf8')
    const mounted = mountPluginSync(code, 'webdav:zplayer-aggregate.js')
    const raw = mounted.raw as any
    expect(raw.platform).toBe('zplayer-aggregate')
    expect(raw.sources.novel).toHaveLength(manifest.sources.novel.length)
    expect(raw.sources.comic).toHaveLength(manifest.sources.comic.length)
    expect(raw.sources.comicBuiltins).toEqual(manifest.sources.comicBuiltins)
    expect(raw.sources.video).toHaveLength(manifest.sources.video.length)
    expect(raw.sources.live).toHaveLength(manifest.sources.live.length)
    expect(raw.sources.music).toHaveLength(manifest.sources.music.length)
    expect(raw.sources.musicBuiltins).toEqual(manifest.sources.musicBuiltins)
  })
})
