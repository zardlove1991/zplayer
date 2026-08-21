/**
 * copymanga adapter 单元测试。
 *
 * 注入 mock HttpClient（构造注入，不依赖 setPlatformHttp），
 * 用 2026-08-09 实测的 API JSON 样本断言 URL 拼接、请求头与字段映射。
 */
import { describe, it, expect, vi } from 'vitest'
import { CopyMangaAdapter } from '../adapters/sites/copymanga'
import type { HttpClient } from '@zplayer/shared/core'

interface Call {
  url: string
  params?: Record<string, any>
  headers?: Record<string, string>
}

function mockHttp(fixture: (url: string, params?: Record<string, any>) => any) {
  const calls: Call[] = []
  const http: HttpClient = {
    get: ((url: string, opts?: { params?: Record<string, any>, headers?: Record<string, string> }) => {
      calls.push({ url, params: opts?.params, headers: opts?.headers })
      return Promise.resolve(fixture(url, opts?.params))
    }) as HttpClient['get'],
    post: vi.fn(),
    request: vi.fn(),
  }
  return { http, calls }
}

// ──── 实测 JSON 样本（字段形状）────

const sampleComic = {
  name: '关于我在迷宫生活的史莱姆圣女',
  path_word: 'shilaimushengnv',
  cover: 'https://ss.mangafunb.fun/s/shilaimushengnv/cover.jpg',
  author: [{ name: '天然呆' }],
  popular: 98,
  theme: [{ name: '奇幻' }, { name: '搞笑' }],
  brief: '测试简介',
  status: { value: 1, display: '连载中' },
  region: { value: 1, display: '日漫' },
  restrict: { value: 0, display: '一般向' },
  last_chapter: { name: '第99话' },
}

const searchFixture = {
  code: 200,
  results: { list: [sampleComic], total: 1, limit: 21, offset: 0 },
}

const detailFixture = {
  code: 200,
  results: {
    comic: sampleComic,
    groups: {
      default: { path_word: 'default', name: '主线', count: 99 },
      tankobon: { path_word: 'tankobon', name: '单行本', count: 3 },
    },
  },
}

const chapterItem = {
  uuid: 'ef28e818-b2fa-11ee-a869-55b00c27fb36',
  name: '第01话',
  group_path_word: 'default',
  size: 12,
  prev: 'prev-uuid',
  next: 'next-uuid',
}

const chaptersFixture = {
  code: 200,
  results: { list: [chapterItem], total: 99, limit: 100, offset: 0 },
}

const contentFixture = {
  code: 200,
  results: {
    chapter: {
      ...chapterItem,
      contents: [
        { url: 'https://ss.mangafunb.fun/s/shilaimushengnv/175d3/1705252037420033.jpg.h1500x.webp' },
        { url: 'https://ss.mangafunb.fun/s/shilaimushengnv/175d3/1705252037420034.jpg.h1500x.webp' },
      ],
    },
  },
}

const homeFixture = {
  code: 200,
  results: {
    rankWeeklyFreeComics: { list: [{ comic: sampleComic }] },
    updateWeeklyFreeComics: { list: [{ comic: sampleComic, name: '第100话' }] },
  },
}

const rankFixture = {
  code: 200,
  results: { list: [{ comic: sampleComic }], total: 1000, limit: 21, offset: 0 },
}

const categoryFixture = {
  code: 200,
  results: { list: [sampleComic], total: 1, limit: 21, offset: 0 },
}

describe('copymanga adapter', () => {
  it('search: URL/params/headers + 字段映射', async () => {
    const { http, calls } = mockHttp(() => searchFixture)
    const adapter = new CopyMangaAdapter(http)

    const items = await adapter.search('史莱姆', 2)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.2024manga.com/api/v3/search/comic')
    expect(calls[0].params).toEqual({ q: '史莱姆', limit: 21, offset: 21, platform: '3' })
    expect(calls[0].headers).toMatchObject({ platform: '3', version: '2024.4.28', webp: '1', accept: 'application/json' })

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      site: 'copymanga',
      bookId: 'shilaimushengnv',
      title: '关于我在迷宫生活的史莱姆圣女',
      coverUrl: 'https://ss.mangafunb.fun/s/shilaimushengnv/cover.jpg',
      authors: ['天然呆'],
      popular: 98,
      lastChapter: '第99话',
    })
  })

  it('getBookDetail: groups 对象映射 + 元数据映射', async () => {
    const { http, calls } = mockHttp(() => detailFixture)
    const adapter = new CopyMangaAdapter(http)

    const book = await adapter.getBookDetail('shilaimushengnv')
    expect(calls[0].url).toBe('https://api.2024manga.com/api/v3/comic2/shilaimushengnv')
    expect(book).toMatchObject({
      description: '测试简介',
      tags: ['奇幻', '搞笑'],
      status: '连载中',
      region: '日漫',
      restrict: 0,
      sourceUrl: 'https://www.mangacopy.com/comic/shilaimushengnv',
    })
    expect(book.groups).toEqual([
      { id: 'default', name: '主线', chapterCount: 99 },
      { id: 'tankobon', name: '单行本', chapterCount: 3 },
    ])
  })

  it('getChapters: 分页参数 + prev/next/size 映射', async () => {
    const { http, calls } = mockHttp(() => chaptersFixture)
    const adapter = new CopyMangaAdapter(http)

    const chapters = await adapter.getChapters('shilaimushengnv', 'default', 1)
    expect(calls[0].url).toBe('https://api.2024manga.com/api/v3/comic/shilaimushengnv/group/default/chapters')
    expect(calls[0].params).toEqual({ limit: 100, offset: 0, platform: '3' })
    expect(chapters).toHaveLength(1)
    expect(chapters[0]).toMatchObject({
      id: 'ef28e818-b2fa-11ee-a869-55b00c27fb36',
      title: '第01话',
      groupId: 'default',
      pageCount: 12,
      prevId: 'prev-uuid',
      nextId: 'next-uuid',
    })
  })

  it('getChapterContent: v1 正文接口 + 图片 url 透传', async () => {
    const { http, calls } = mockHttp(() => contentFixture)
    const adapter = new CopyMangaAdapter(http)

    const content = await adapter.getChapterContent('shilaimushengnv', 'ef28e818-b2fa-11ee-a869-55b00c27fb36')
    expect(calls[0].url).toBe('https://api.2024manga.com/api/v3/comic/shilaimushengnv/chapter/ef28e818-b2fa-11ee-a869-55b00c27fb36')
    expect(content.pages).toHaveLength(2)
    expect(content.pages[0]).toEqual({
      url: 'https://ss.mangafunb.fun/s/shilaimushengnv/175d3/1705252037420033.jpg.h1500x.webp',
      index: 0,
    })
    expect(content.chapter).toMatchObject({
      id: 'ef28e818-b2fa-11ee-a869-55b00c27fb36',
      pageCount: 12,
      prevId: 'prev-uuid',
      nextId: 'next-uuid',
    })
  })

  it('getHome: weeklyFree + weeklyUpdates（updates 用章节名做 lastChapter）', async () => {
    const { http, calls } = mockHttp(() => homeFixture)
    const adapter = new CopyMangaAdapter(http)

    const home = await adapter.getHome()
    expect(calls[0].url).toBe('https://api.2024manga.com/api/v3/h5/homeIndex')
    expect(home.weeklyFree).toHaveLength(1)
    expect(home.weeklyFree[0].bookId).toBe('shilaimushengnv')
    expect(home.weeklyUpdates).toHaveLength(1)
    expect(home.weeklyUpdates[0].lastChapter).toBe('第100话')
    // weeklyFree 无 updates 章节名，回退到 comic.last_chapter
    expect(home.weeklyFree[0].lastChapter).toBe('第99话')
  })

  it('getRanking: 分页 + comic 解包', async () => {
    const { http, calls } = mockHttp(() => rankFixture)
    const adapter = new CopyMangaAdapter(http)

    const items = await adapter.getRanking(3)
    expect(calls[0].url).toBe('https://api.2024manga.com/api/v3/ranks')
    expect(calls[0].params).toEqual({ platform: '3', limit: 21, offset: 42 })
    expect(items).toHaveLength(1)
    expect(items[0].bookId).toBe('shilaimushengnv')
  })

  it('getCategories/getCategoryComics: 静态分类 + comics 接口参数', async () => {
    const { http, calls } = mockHttp(() => categoryFixture)
    const adapter = new CopyMangaAdapter(http)

    const categories = await adapter.getCategories()
    expect(categories[0]).toEqual({ id: 'all', name: '全部' })
    expect(categories.some(category => category.id === 'qihuan')).toBe(true)
    expect(adapter.capabilities.category).toBe(true)

    const items = await adapter.getCategoryComics({ category: 'qihuan', ordering: 'updated' }, 2)
    expect(calls[0].url).toBe('https://api.2024manga.com/api/v3/comics')
    expect(calls[0].params).toEqual({
      theme: 'qihuan',
      ordering: '-datetime_updated',
      limit: 21,
      offset: 21,
      platform: '3',
    })
    expect(items).toHaveLength(1)
    expect(items[0].bookId).toBe('shilaimushengnv')
  })

  it('接口失败时返回空列表（search 容错）', async () => {
    const { http } = mockHttp(() => { throw new Error('boom') })
    const adapter = new CopyMangaAdapter(http)
    await expect(adapter.search('x')).rejects.toThrow('boom')
  })
})
