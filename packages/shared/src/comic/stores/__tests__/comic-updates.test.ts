import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  useComicUpdatesStore,
  refreshComicUpdates,
  diffComicItem,
  chapterCountFromComicBook,
  COMIC_REFRESH_THROTTLE_MS,
  type TrackedComic,
} from '../comic-updates'
import { useComicBookshelfStore } from '../comic-bookshelf'
import { getComicAdapter } from '../../adapters/factory'
import type { ComicBook } from '../../adapters/types'

vi.mock('../../adapters/factory', () => ({ getComicAdapter: vi.fn() }))
const mockedGet = vi.mocked(getComicAdapter)

function detailResp(groups: number[], lastChapter?: string, status?: string): ComicBook {
  return {
    site: 's1',
    bookId: 'b1',
    title: '漫',
    lastChapter,
    status,
    groups: groups.map((n, i) => ({ id: `g${i}`, name: `组${i}`, chapterCount: n })),
  } as ComicBook
}

/** 可编程 adapter：detail 由 state.route 按 bookId 产出，记录调用 */
const state = {
  calls: [] as string[],
  route: null as null | ((bookId: string) => ComicBook),
}

function installAdapter(site: string, opts: { detail?: boolean, throwBookId?: string } = {}) {
  state.calls = []
  state.route = null
  mockedGet.mockImplementation((key: string) => {
    if (key !== site) return undefined
    state.calls.push(key)
    return {
      key,
      name: site,
      capabilities: { search: false, detail: opts.detail !== false, read: false, home: false, rank: false, category: false },
      getBookDetail: async (bookId: string) => {
        if (opts.throwBookId === bookId) throw new Error('network dead')
        if (!state.route) throw new Error('no route')
        return state.route(bookId)
      },
    }
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  mockedGet.mockReset()
})

describe('chapterCountFromComicBook（分组加和 + -1 哨兵过滤）', () => {
  it('正常分组加和：[120, 30] → 150', () => {
    expect(chapterCountFromComicBook({ groups: [{ id: 'a', name: '主线', chapterCount: 120 }, { id: 'b', name: '番外', chapterCount: 30 }] })).toBe(150)
  })

  it('规则源 -1 哨兵（拿不到章数）按 0 计；全哨兵 → 0（只剩 lastChapter 信号）', () => {
    expect(chapterCountFromComicBook({ groups: [{ id: 'a', name: '主线', chapterCount: -1 }] })).toBe(0)
    expect(chapterCountFromComicBook({ groups: [{ id: 'a', name: '主线', chapterCount: -1 }, { id: 'b', name: 'x', chapterCount: 5 }] })).toBe(5)
  })

  it('空详情 → 0', () => {
    expect(chapterCountFromComicBook({ groups: [] })).toBe(0)
  })
})

describe('diffComicItem（更新信号判定）', () => {
  const base: TrackedComic = {
    id: 's1:b1', site: 's1', bookId: 'b1', title: '漫', addedAt: 1,
    lastChapterCount: 150, lastLastChapter: '第150话', lastCheckedAt: 1000,
    status: 'unknown', newCount: 0, events: [],
  }
  const found = (over: Partial<Parameters<typeof diffComicItem>[1]> = {}) =>
    ({ chapterCount: 150, lastChapter: '第150话', statusKind: 'unknown' as const, checkedAt: 2000, ...over })

  it('首检只建基线 → null', () => {
    expect(diffComicItem({ ...base, lastCheckedAt: 0 }, found({ chapterCount: 160 }))).toBeNull()
  })

  it('章数增长 → 事件', () => {
    const e = diffComicItem(base, found({ chapterCount: 152, lastChapter: '第152话 决战' }))
    expect(e).toMatchObject({ chapterCount: 152, remark: '第152话 决战' })
    expect(e?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('章数拿不到（全哨兵恒 0）但最新章节名变化 → 事件（第二信号兜底）', () => {
    expect(diffComicItem(base, found({ chapterCount: 0, lastChapter: '第151话（源无章数）' }))).not.toBeNull()
  })

  it('无变化 / 缩水 → null', () => {
    expect(diffComicItem(base, found())).toBeNull()
    expect(diffComicItem(base, found({ chapterCount: 149 }))).toBeNull()
  })

  it('完结（基线或本轮）不生成事件', () => {
    expect(diffComicItem({ ...base, status: 'finished' }, found({ chapterCount: 160 }))).toBeNull()
    expect(diffComicItem(base, found({ chapterCount: 160, statusKind: 'finished' }))).toBeNull()
  })
})

describe('refreshComicUpdates（mock adapter 全链路）', () => {
  function addShelfBook(id = 'b1', title = '漫') {
    const shelf = useComicBookshelfStore()
    shelf.addBook({ site: 's1', bookId: id, title })
  }

  it('首检建基线不生成事件；增长检出；完结后停检（不再发请求）', async () => {
    addShelfBook()
    installAdapter('s1')
    state.route = () => detailResp([120, 30], '第150话', '连载中')
    const store = useComicUpdatesStore()

    await refreshComicUpdates({ force: true })
    expect(store.tracked[0].lastChapterCount).toBe(150)
    expect(store.tracked[0].status).toBe('ongoing')
    expect(store.tracked[0].newCount).toBe(0)
    expect(store.tracked[0].events).toHaveLength(0)
    expect(state.calls).toHaveLength(1)

    state.route = () => detailResp([122, 30], '第152话 决战')
    await refreshComicUpdates({ force: true, now: Date.now() + COMIC_REFRESH_THROTTLE_MS + 1 })
    expect(store.tracked[0].newCount).toBe(1)
    expect(store.tracked[0].events[0]).toMatchObject({ chapterCount: 152, remark: '第152话 决战' })

    // 完结：本轮学得 finished；下一轮直接跳过（不发请求）
    state.route = () => detailResp([122, 30], '第152话 决战', '已完结')
    await refreshComicUpdates({ force: true, now: Date.now() + 2 * (COMIC_REFRESH_THROTTLE_MS + 1) })
    expect(store.tracked[0].status).toBe('finished')
    expect(state.calls).toHaveLength(3)

    await refreshComicUpdates({ force: true, now: Date.now() + 3 * (COMIC_REFRESH_THROTTLE_MS + 1) })
    expect(state.calls).toHaveLength(3)
  })

  it('30 分钟节流：非 force 不发请求', async () => {
    addShelfBook()
    installAdapter('s1')
    state.route = () => detailResp([10])
    await refreshComicUpdates({ force: true })
    expect(state.calls).toHaveLength(1)
    await refreshComicUpdates() // 节流窗口内
    expect(state.calls).toHaveLength(1)
  })

  it('in-flight 期间重入被短路（只有一轮网络调用）', async () => {
    const shelf = useComicBookshelfStore()
    shelf.addBook({ site: 's1', bookId: 'b1', title: '漫' })
    shelf.addBook({ site: 's1', bookId: 'b2', title: '漫2' })
    installAdapter('s1')
    const pending: Array<(v: ComicBook) => void> = []
    mockedGet.mockImplementation(() => ({
      key: 's1',
      name: 's1',
      capabilities: { search: false, detail: true, read: false, home: false, rank: false, category: false },
      getBookDetail: () => new Promise<ComicBook>((resolve) => { pending.push(resolve) }),
    }))
    const store = useComicUpdatesStore()
    const p1 = refreshComicUpdates({ force: true })
    const p2 = refreshComicUpdates({ force: true })
    await p2
    pending.forEach(r => r(detailResp([10]))) // 并发 2，两个 worker 的挂起请求都要放行
    await p1
    expect(store.refreshing).toBe(false)
  })

  it('单源失败只记 lastCheckedAt，不阻塞其他书', async () => {
    const shelf = useComicBookshelfStore()
    shelf.addBook({ site: 's1', bookId: 'good', title: '好书' })
    shelf.addBook({ site: 's1', bookId: 'dead', title: '坏书' })
    installAdapter('s1', { throwBookId: 'dead' })
    state.route = bookId => detailResp([bookId === 'good' ? 50 : 999])

    const store = useComicUpdatesStore()
    await refreshComicUpdates({ force: true })
    const good = store.tracked.find(t => t.bookId === 'good')!
    const dead = store.tracked.find(t => t.bookId === 'dead')!
    expect(good.lastChapterCount).toBe(50)
    expect(good.lastCheckedAt).toBeGreaterThan(0)
    expect(dead.lastCheckedAt).toBeGreaterThan(0)
    expect(dead.lastChapterCount).toBe(0)
  })

  it('移出书架 → 跟踪集同步移除；已删源跳过不崩', async () => {
    const shelf = useComicBookshelfStore()
    shelf.addBook({ site: 's1', bookId: 'b1', title: '漫' })
    installAdapter('s1')
    const store = useComicUpdatesStore()
    await refreshComicUpdates({ force: true })
    expect(store.tracked).toHaveLength(1)

    mockedGet.mockReturnValue(undefined)
    await refreshComicUpdates({ force: true, now: Date.now() + COMIC_REFRESH_THROTTLE_MS + 1 })
    expect(store.refreshing).toBe(false)

    shelf.removeBook('s1', 'b1')
    store.syncTracking(shelf.books)
    expect(store.tracked).toHaveLength(0)
  })
})
