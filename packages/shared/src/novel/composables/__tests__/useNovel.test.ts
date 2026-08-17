/**
 * lookupBook 单元测试（spec §6.1 + 3 边界 case）
 *
 * 使用 __setTestAdapters 测试钩子注入假 adapter，避免 mock factory 触发 Pinia 副作用。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  lookupBook,
  __setTestAdapters,
  __adapterMapOverride,
  __resolveSourcesOverride,
  type BookLookupHint,
} from '../useNovel'
import type { INovelAdapter, NovelBook, NovelSearchResult } from '../../adapters/types'

// ─── helpers ────────────────────────────────────────────────

function mkBook(overrides: Partial<NovelBook> & { site: string, bookId: string }): NovelBook {
  return {
    title: '测试书',
    author: '测试作者',
    chapters: overrides.chapters ?? [{ id: 'ch1', title: '第一章', url: 'http://test/ch1' }],
    description: '',
    coverUrl: '',
    tags: [],
    sourceUrl: '',
    ...overrides,
  }
}

function mkAdapter(overrides: Partial<INovelAdapter> & { key: string }): INovelAdapter {
  return {
    name: overrides.key,
    capabilities: overrides.capabilities ?? { search: true, detail: true, read: true, rank: false, category: false },
    ...overrides,
  } as INovelAdapter
}

function mkSearchResult(site: string, bookId: string, title = '测试书', author = '测试作者'): NovelSearchResult {
  return { site, bookId, title, author, url: `http://${site}/${bookId}` }
}

function resetOverrides() {
  __setTestAdapters(new Map(), undefined)
}

// ─── tests ───────────────────────────────────────────────────

describe('lookupBook', () => {
  beforeEach(resetOverrides)

  it('1. 原 site 成功 → switched: false', async () => {
    const expectedBook = mkBook({ site: 'sourceA', bookId: '43/43715' })
    const adapter = mkAdapter({
      key: 'sourceA',
      getBookDetail: async () => expectedBook,
    })
    __setTestAdapters(new Map([['sourceA', adapter]]))

    const result = await lookupBook('sourceA', '43/43715', { title: '测试书', author: '测试作者' })

    expect(result.switched).toBe(false)
    expect(result.resolvedSite).toBe('sourceA')
    expect(result.requestedSite).toBe('sourceA')
    expect(result.book).toEqual(expectedBook)
  })

  it('2. 原 site 抛错 + fallback ≥1 候选 → switched: true', async () => {
    const failingAdapter = mkAdapter({
      key: 'sourceA',
      getBookDetail: async () => { throw new Error('挂了') },
    })
    const fallbackBook = mkBook({ site: 'sourceB', bookId: '275' })
    const fallbackAdapter = mkAdapter({
      key: 'sourceB',
      getBookDetail: async () => fallbackBook,
    })
    const map = new Map([['sourceA', failingAdapter], ['sourceB', fallbackAdapter]])
    __setTestAdapters(map, async () => [mkSearchResult('sourceB', '275')])

    const result = await lookupBook('sourceA', '43/43715', { title: '测试书', author: '测试作者' })

    expect(result.switched).toBe(true)
    expect(result.resolvedSite).toBe('sourceB')
    expect(result.requestedSite).toBe('sourceA')
    expect(result.book.bookId).toBe('275')
  })

  it('3. 原 site 抛错 + resolveBookSources 返回空数组 → throw', async () => {
    const failingAdapter = mkAdapter({
      key: 'sourceA',
      getBookDetail: async () => { throw new Error('挂了') },
    })
    __setTestAdapters(new Map([['sourceA', failingAdapter]]), async () => [])

    await expect(
      lookupBook('sourceA', '43/43715', { title: '测试书', author: '测试作者' }),
    ).rejects.toThrow('fallback 0 命中')
  })

  it('4. 原 site 抛错 + 无 hint → throw（不尝试 fallback）', async () => {
    const failingAdapter = mkAdapter({
      key: 'sourceA',
      getBookDetail: async () => { throw new Error('挂了') },
    })
    __setTestAdapters(new Map([['sourceA', failingAdapter]]))

    await expect(
      lookupBook('sourceA', '43/43715'),
    ).rejects.toThrow('挂了')
  })

  it('5. fallback 第 1 候选与原 site 相同 → 跳过取第 2 候选', async () => {
    const failingAdapter = mkAdapter({
      key: 'sourceA',
      getBookDetail: async () => { throw new Error('挂了') },
    })
    const sourceBBook = mkBook({ site: 'sourceB', bookId: '275' })
    const sourceBAdapter = mkAdapter({
      key: 'sourceB',
      getBookDetail: async () => sourceBBook,
    })
    const map = new Map([['sourceA', failingAdapter], ['sourceB', sourceBAdapter]])
    // resolveSources 返回 [sourceA（同原 site）, sourceB（不同）]
    __setTestAdapters(map, async () => [
      mkSearchResult('sourceA', '43/43715'), // 应被跳过（同原 site）
      mkSearchResult('sourceB', '275'),         // 应被选中
    ])

    const result = await lookupBook('sourceA', '43/43715', { title: '测试书', author: '测试作者' })

    expect(result.resolvedSite).toBe('sourceB')
    expect(result.book.bookId).toBe('275')
  })

  it('6. fallback 所有候选与原 site 相同 → throw', async () => {
    const failingAdapter = mkAdapter({
      key: 'sourceA',
      getBookDetail: async () => { throw new Error('挂了') },
    })
    __setTestAdapters(new Map([['sourceA', failingAdapter]]), async () => [
      mkSearchResult('sourceA', '43/43715'), // 与原 site 相同，被跳过
    ])

    await expect(
      lookupBook('sourceA', '43/43715', { title: '测试书', author: '测试作者' }),
    ).rejects.toThrow('fallback 0 命中')
  })

  it('7. fallback 命中但适配器无 getBookDetail → throw', async () => {
    const failingAdapter = mkAdapter({
      key: 'sourceA',
      getBookDetail: async () => { throw new Error('挂了') },
    })
    const noDetailAdapter = mkAdapter({
      key: 'sourceB',
      capabilities: { search: true, detail: false, read: true, rank: false, category: false },
      getBookDetail: undefined,
    })
    const map = new Map([['sourceA', failingAdapter], ['sourceB', noDetailAdapter as any]])
    __setTestAdapters(map, async () => [mkSearchResult('sourceB', '275')])

    await expect(
      lookupBook('sourceA', '43/43715', { title: '测试书', author: '测试作者' }),
    ).rejects.toThrow('不支持详情查询')
  })

  it('8. 原 site 成功时不调 resolveBookSources', async () => {
    const adapter = mkAdapter({
      key: 'sourceA',
      getBookDetail: async () => mkBook({ site: 'sourceA', bookId: '43/43715' }),
    })
    let resolveCalled = false
    __setTestAdapters(new Map([['sourceA', adapter]]), async () => {
      resolveCalled = true
      return []
    })

    await lookupBook('sourceA', '43/43715', { title: '测试书', author: '测试作者' })

    expect(resolveCalled).toBe(false)
  })

  it('9. fallback 单候选直接取（只有 sourceB）', async () => {
    // 当前 fallback 池仅 sourceB 有 search，测试单候选路径
    const failingAdapter = mkAdapter({
      key: 'sourceA',
      getBookDetail: async () => { throw new Error('挂了') },
    })
    const sourceBAdapter = mkAdapter({
      key: 'sourceB',
      getBookDetail: async () => mkBook({ site: 'sourceB', bookId: '999' }),
    })
    __setTestAdapters(
      new Map([['sourceA', failingAdapter], ['sourceB', sourceBAdapter]]),
      async () => [mkSearchResult('sourceB', '999')],
    )

    const result = await lookupBook('sourceA', '43/43715', { title: '测试书', author: '测试作者' })

    expect(result.switched).toBe(true)
    expect(result.book.bookId).toBe('999')
  })

  it('10. 原 site 适配器不存在 + 有 hint + resolveSources 空 → throw', async () => {
    __setTestAdapters(new Map(), async () => [])

    await expect(
      lookupBook('nonexistent', '123', { title: '测试书', author: '测试作者' }),
    ).rejects.toThrow('fallback 0 命中')
  })
})
