/**
 * 热辣漫画（rela1/rela2/rela3）镜像源测试。
 *
 * 与 copymanga adapter 共用同一实现，这里只验证：
 *   - 参数化构造（baseURL/key/name/webUrl/referer 生效）
 *   - 站点元信息唯一性 + 全 https
 *   - factory 注册后可通过 key 获取（结合 setPlatformHttp 注入）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { CopyMangaAdapter } from '../adapters/sites/copymanga'
import { RELA_SITES, createRelaAdapters } from '../adapters/sites/rela'
import { BUILTIN_COMIC_KEYS, getAllComicSites, getComicAdapter, getAllComicAdapters } from '../adapters/factory'
import { useComicSourceStore } from '../stores/comic-source'
import { setPlatformHttp } from '@zplayer/shared/core'
import type { HttpClient } from '@zplayer/shared/core'

interface Call {
  url: string
  headers?: Record<string, string>
}

function mockHttp(fixture?: (url: string, params?: Record<string, any>) => any) {
  const calls: Call[] = []
  const http: HttpClient = {
    get: ((url: string, opts?: { params?: Record<string, any>, headers?: Record<string, string> }) => {
      calls.push({ url, headers: opts?.headers })
      const fn = fixture || (() => ({ code: 200, results: { list: [], total: 0 } }))
      return Promise.resolve(fn(url, opts?.params))
    }) as HttpClient['get'],
    post: vi.fn(),
    request: vi.fn(),
  }
  return { http, calls }
}

const rela1Options = {
  baseURL: 'https://mapi.hotmangasd.com',
  key: 'rela1',
  name: '热辣漫画1',
  webUrl: 'https://www.relamanhua.org',
  referer: 'https://www.relamanhua.org/',
}

beforeEach(() => {
  setActivePinia(createPinia())
  const sourceStore = useComicSourceStore()
  for (const key of BUILTIN_COMIC_KEYS) sourceStore.enableBuiltinKey(key)
  setPlatformHttp({
    client: mockHttp().http,
    proxyUrl: (u: string) => u,
    proxyResourceUrl: (u: string) => u,
  })
})

describe('RELA_SITES', () => {
  it('3 个镜像 + key 唯一 + 全 https', () => {
    expect(RELA_SITES).toHaveLength(3)
    const keys = RELA_SITES.map(s => s.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).toEqual(['rela1', 'rela2', 'rela3'])
    for (const s of RELA_SITES) {
      expect(s.baseURL).toMatch(/^https:\/\//)
      expect(s.name).toMatch(/^热辣漫画/)
    }
  })

  it('createRelaAdapters 与 RELA_SITES 一一对应', () => {
    const adapters = createRelaAdapters()
    expect(adapters).toHaveLength(RELA_SITES.length)
    for (const a of adapters) {
      const meta = RELA_SITES.find(s => s.key === a.key)!
      expect(a.name).toBe(meta.name)
    }
  })
})

describe('CopyMangaAdapter 镜像参数化构造', () => {
  it('search: 用镜像 baseURL + 实例 Referer + site=key', async () => {
    const { http, calls } = mockHttp()
    const adapter = new CopyMangaAdapter(rela1Options, http)

    const items = await adapter.search('史莱姆')
    expect(calls[0].url).toBe('https://mapi.hotmangasd.com/api/v3/search/comic')
    expect(calls[0].headers?.Referer).toBe('https://www.relamanhua.org/')
    expect(items).toEqual([])
  })

  it('getBookDetail: sourceUrl 指向镜像网页端 + site=key', async () => {
    const fixture = {
      code: 200,
      results: {
        comic: { name: 'x', path_word: 'shilaimushengnv' },
        groups: { default: { path_word: 'default', name: '主线', count: 99 } },
      },
    }
    const { http, calls } = mockHttp(() => fixture)
    const adapter = new CopyMangaAdapter(rela1Options, http)

    const book = await adapter.getBookDetail('shilaimushengnv')
    expect(calls[0].url).toBe('https://mapi.hotmangasd.com/api/v3/comic2/shilaimushengnv')
    expect(book.site).toBe('rela1')
    expect(book.sourceUrl).toBe('https://www.relamanhua.org/comic/shilaimushengnv')
  })

  it('旧签名 new CopyMangaAdapter(http) 仍是拷贝漫画默认源', async () => {
    const { http, calls } = mockHttp()
    const adapter = new CopyMangaAdapter(http)
    expect(adapter.key).toBe('copymanga')
    await adapter.search('x')
    expect(calls[0].url).toBe('https://api.2024manga.com/api/v3/search/comic')
  })
})

describe('factory 注册', () => {
  it('未写入启用 key 时硬编码源默认不注册', () => {
    const sourceStore = useComicSourceStore()
    for (const key of BUILTIN_COMIC_KEYS) sourceStore.removeBuiltinKey(key)

    expect(getAllComicAdapters()).toEqual([])
  })

  it('getAllComicSites 包含 copymanga + rela1/2/3 且 key 唯一', () => {
    const sites = getAllComicSites()
    const keys = sites.map(s => s.key)
    expect(keys).toEqual(BUILTIN_COMIC_KEYS)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('getComicAdapter(rela2) 可拿到镜像实例且能力完整', () => {
    const adapter = getComicAdapter('rela2')
    expect(adapter?.key).toBe('rela2')
    expect(adapter?.name).toBe('热辣漫画2')
    expect(adapter?.capabilities).toMatchObject({
      search: true, detail: true, read: true, home: true, rank: true,
    })
  })

  it('getAllComicAdapters 恰好包含 4 个已启用硬编码源', () => {
    expect(getAllComicAdapters().map(a => a.key)).toEqual(BUILTIN_COMIC_KEYS)
  })
})
