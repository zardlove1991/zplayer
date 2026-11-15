/**
 * 聚合插件加载器测试（mobile / desktop 共用）。
 *
 * 插件清单本体已拆分到私有仓库 zplayer-plugin 构建，这里只测主仓库加载器：
 * - parseAggregatePlugin 沙箱解析并校验 platform
 * - applyAggregatePlugin 把清单分发到各 store，坏条目只跳过自身
 * - musicBuiltins 启用、聚合托管音乐插件卸载、重复加载幂等
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { setPlatformHttp, type HttpClient } from '../../core'
import { getAllMusicPlatforms, useMusicPluginStore } from '../../music'
import { useIptvStore, type IptvSource } from '../../live'
import { useNovelSourceStore } from '../../novel'
import { useComicSourceStore } from '../../comic'
import { useSiteStore } from '../../video'
import {
  applyAggregatePlugin,
  createAggregatePluginAutoRefresher,
  loadAggregatePlugin,
  parseAggregatePlugin,
  setAggregateLiveImporter,
  type AggregatePluginLoadResult,
} from '../index'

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

const LOAD_RESULT: AggregatePluginLoadResult = {
  manifest: { id: 'auto-refresh-test', name: '自动刷新测试', version: '0.0.1' },
  total: { novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 },
  added: { novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 },
  skipped: { novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 },
}

/** 最小可应用清单：每类 1 条合法数据 + 1 个 comic/music builtin。 */
const APPLY_MANIFEST = {
  platform: 'zplayer-aggregate',
  id: 'zplayer-aggregate',
  name: '加载器测试清单',
  version: '0.0.1',
  sources: {
    novel: [VALID_NOVEL_RULE],
    comic: [VALID_COMIC_RULE],
    comicBuiltins: [{ key: 'copymanga', name: '拷贝漫画' }],
    video: [VALID_VIDEO_SITE],
    live: [{ id: 'aggregate-live-test', name: '测试直播', url: 'https://aggregate-live.test/live.m3u8' }],
    music: [],
    musicBuiltins: [{ key: 'netease', name: '网易云音乐' }],
  },
}

/** 每个分类 1 个合法条目 + 1 个坏条目，验证坏数据不阻塞整体。 */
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

afterEach(() => {
  vi.useRealTimers()
})

describe('aggregate-plugin loader', () => {
  it('createAggregatePluginAutoRefresher：合并并发刷新并按间隔节流', async () => {
    vi.useFakeTimers()
    let releaseLoad!: (value: AggregatePluginLoadResult) => void
    const calls: number[] = []
    const loaded: AggregatePluginLoadResult[] = []
    const refresher = createAggregatePluginAutoRefresher({
      intervalMs: 60_000,
      load: () => new Promise((resolve) => {
        calls.push(Date.now())
        if (calls.length === 1) {
          releaseLoad = resolve
          return
        }
        resolve(LOAD_RESULT)
      }),
      onLoaded: result => loaded.push(result),
    })

    const first = refresher.refresh(true)
    const second = refresher.refresh(true)
    expect(calls).toHaveLength(1)
    expect(loaded).toHaveLength(0)

    releaseLoad(LOAD_RESULT)
    await first
    await second
    expect(loaded).toEqual([LOAD_RESULT])

    await refresher.refresh()
    expect(calls).toHaveLength(1)

    vi.setSystemTime(Date.now() + 60_001)
    await refresher.refresh()
    expect(calls).toHaveLength(2)
    expect(calls[1]).toBeGreaterThan(calls[0])
  })

  it('parseAggregatePlugin：沙箱解析清单并校验 platform', () => {
    const code = `module.exports = ${JSON.stringify(APPLY_MANIFEST)}`
    const raw = parseAggregatePlugin(code, 'webdav:test.js')
    expect(raw.platform).toBe('zplayer-aggregate')
    expect(raw.sources?.video).toHaveLength(1)
  })

  it('applyAggregatePlugin：内置开关与四类源分发到各 store', async () => {
    setActivePinia(createPinia())

    let liveImported: IptvSource[] = []
    setAggregateLiveImporter((sources) => {
      liveImported = sources
      return { added: sources.length, updated: 0 }
    })

    const result = await applyAggregatePlugin(APPLY_MANIFEST as any)

    const musicStore = useMusicPluginStore()
    expect(result.total).toEqual({ novel: 1, comic: 2, video: 1, live: 1, music: 1, audio: 0, torrent: 0 })
    expect(result.added).toEqual({ novel: 1, comic: 2, video: 1, live: 1, music: 1, audio: 0, torrent: 0 })
    expect(result.skipped).toEqual({ novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 })
    expect(musicStore.enabledBuiltinKeys.sort()).toEqual(['netease'])
    expect(getAllMusicPlatforms().map(p => p.source)).toContain('netease')
    expect(musicStore.plugins).toHaveLength(0)
    expect(liveImported.map(s => s.id)).toEqual(['aggregate-live-test'])
  })

  it('applyAggregatePlugin：清单可撤销内置源，并更新同 id 视频/直播配置', async () => {
    setActivePinia(createPinia())

    const comicStore = useComicSourceStore()
    comicStore.enableBuiltinKey('copymanga')
    comicStore.enableBuiltinKey('rela1')
    const musicStore = useMusicPluginStore()
    musicStore.enableBuiltinKeys(['netease', 'kuwo'])

    const siteStore = useSiteStore()
    const liveStore = useIptvStore()
    setAggregateLiveImporter(sources => liveStore.importSources(sources))

    const baseManifest = {
      ...APPLY_MANIFEST,
      sources: {
        ...APPLY_MANIFEST.sources,
        video: [{ ...VALID_VIDEO_SITE, url: 'https://old-video.test/api' }],
        live: [{ id: 'aggregate-live-test', name: '测试直播', url: 'https://old-live.test/live.m3u8' }],
      },
    }
    await applyAggregatePlugin(baseManifest as any)

    const changedManifest = {
      ...APPLY_MANIFEST,
      sources: {
        ...APPLY_MANIFEST.sources,
        comicBuiltins: [],
        musicBuiltins: [],
        video: [{ ...VALID_VIDEO_SITE, url: 'https://aggregate-video-v2.test/api' }],
        live: [{ id: 'aggregate-live-test', name: '测试直播 v2', url: 'https://aggregate-live-v2.test/live.m3u8', epgUrl: 'https://epg.test/xml' }],
      },
    }
    const result = await applyAggregatePlugin(changedManifest as any)

    expect(comicStore.enabledBuiltinKeys).toEqual([])
    expect(musicStore.enabledBuiltinKeys).toEqual([])
    expect(result.added.video).toBe(0)
    expect(siteStore.sites[0].url).toBe('https://aggregate-video-v2.test/api')
    expect(result.added.live).toBe(0)
    expect(liveStore.sources[0]).toMatchObject({
      id: 'aggregate-live-test',
      name: '测试直播 v2',
      url: 'https://aggregate-live-v2.test/live.m3u8',
      epgUrl: 'https://epg.test/xml',
    })
  })

  it('applyAggregatePlugin：清单不再下发的聚合托管音乐插件自动卸载，用户插件保留', async () => {
    setActivePinia(createPinia())

    const store = useMusicPluginStore()
    await store.installPlugin(VALID_MUSIC_PLUGIN.code, 'aggregate:legacy-plugin')
    await store.installPlugin(USER_MUSIC_PLUGIN.code, 'user:local-plugin')
    expect(store.plugins).toHaveLength(2)

    const result = await applyAggregatePlugin(APPLY_MANIFEST as any)

    expect(result.added.music).toBe(1)
    expect(store.plugins.map(p => p.path)).toEqual(['user:local-plugin'])
  })

  it('applyAggregatePlugin：坏条目只跳过自身，不阻塞其他分类；重复加载幂等', async () => {
    setActivePinia(createPinia())

    const importedLiveIds = new Set<string>()
    setAggregateLiveImporter((sources) => {
      const fresh = sources.filter(s => !importedLiveIds.has(s.id))
      for (const s of fresh) importedLiveIds.add(s.id)
      return { added: fresh.length, updated: 0 }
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
    expect(second.added).toEqual({ novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 })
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
})

describe('loadAggregatePlugin 304 未变化', () => {
  const CONFIG = { url: 'https://dav.test', username: 'u', password: 'p', remotePath: '/sync' }

  it("getter 返回 ''（304 未变）→ 静默返回零变更结果，不抛错", async () => {
    const getter = vi.fn(async () => '')
    const result = await loadAggregatePlugin(getter, CONFIG as any, 'zplayer-aggregate.js')
    expect(getter).toHaveBeenCalledOnce()
    expect(result.manifest.id).toBe('aggregate-unchanged')
    expect(result.added).toEqual({ novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 })
  })

  it('getter 返回 null（文件不存在）→ 仍抛「请先构建并上传」', async () => {
    const getter = vi.fn(async () => null)
    await expect(loadAggregatePlugin(getter, CONFIG as any, 'zplayer-aggregate.js'))
      .rejects.toThrow('请先构建并上传聚合插件')
  })
})
