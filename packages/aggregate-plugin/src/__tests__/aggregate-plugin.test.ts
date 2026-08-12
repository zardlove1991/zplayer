/**
 * 聚合插件测试：
 * 1. 清单结构/数量与各分类内置源一致（M2 起含 2 个内嵌音乐插件：千千/QQ）
 * 2. 构建产物可通过插件沙箱（mountPluginSync）加载并读取 sources（未构建时跳过）
 */
import { describe, it, expect, beforeAll } from 'vitest'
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
import manifest from '../index'

const here = path.dirname(fileURLToPath(import.meta.url))
const distFile = path.resolve(here, '../../dist/index.js')

const mockHttpClient: HttpClient = {
  get: async <T = any>(_url: string, _opts?: any): Promise<T> => ({ data: '', statusCode: 200 } as T),
  post: async <T = any>(_url: string, _data?: any, _opts?: any): Promise<T> => ({ data: '', statusCode: 200 } as T),
  request: async <T = any>(_opts: any): Promise<T> => ({ data: '', statusCode: 200 } as T),
}

beforeAll(() => {
  setPlatformHttp({
    client: mockHttpClient,
    proxyUrl: (url: string) => url,
    proxyResourceUrl: (url: string) => url,
  })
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

  it('内置源数量与各分类现状一致（novel 13 / comic 1 / video ≥1 / music ≥2 + builtins）', () => {
    expect(manifest.sources.novel.length).toBeGreaterThanOrEqual(13)
    expect(manifest.sources.comic.length).toBeGreaterThanOrEqual(1)
    expect(manifest.sources.comicBuiltins.length).toBeGreaterThanOrEqual(1)
    expect(manifest.sources.video.length).toBeGreaterThanOrEqual(1)
    expect(manifest.sources.live).toEqual(DEFAULT_IPTV_SOURCES)
    expect(manifest.sources.music.length).toBeGreaterThanOrEqual(2)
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
    // 内置音乐适配器（netease 等）+ 内嵌 MusicFree 插件（千千/QQ）都注册
    const platforms = getAllMusicPlatforms().map(p => p.source)
    expect(platforms).toContain('netease')
    expect(platforms).toContain('kuwo')
    expect(platforms).toContain('qianqian-aggregate')
    expect(platforms).toContain('qq-aggregate')
    expect(result.added.music).toBeGreaterThanOrEqual(7) // 7 builtins + 2 plugins
    expect(result.added.live).toBe(manifest.sources.live.length)
    expect(result.total.live).toBe(manifest.sources.live.length)
    expect(result.skipped.live).toBe(0)
    expect(liveImported.map(s => s.id)).toEqual(manifest.sources.live.map(s => s.id))
  })

  it('规则源全部 JSON 可序列化（无函数）', () => {
    for (const rule of [...manifest.sources.novel, ...manifest.sources.comic]) {
      const round = JSON.parse(JSON.stringify(rule))
      expect(round.name).toBe(rule.name)
      expect(round.origin).toBe(rule.origin)
    }
  })

  it('每个内嵌音乐插件都可被插件沙箱加载（platform 非空、可 mount、暴露 search）', () => {
    expect(manifest.sources.music.length).toBeGreaterThanOrEqual(2)
    const platforms = manifest.sources.music.map(p => p.platform)
    expect(platforms).toContain('qianqian-aggregate')
    expect(platforms).toContain('qq-aggregate')
    for (const plugin of manifest.sources.music) {
      expect(plugin.platform).toBeTruthy()
      expect(plugin.code).toBeTruthy()
      const mounted = mountPluginSync(plugin.code, `aggregate:${plugin.platform}`)
      expect(mounted.platform).toBe(plugin.platform)
      expect(typeof mounted.raw.search).toBe('function')
      expect(mounted.raw.name).toBeTruthy()
    }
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