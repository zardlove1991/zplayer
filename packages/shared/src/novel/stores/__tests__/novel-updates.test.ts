import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  useNovelUpdatesStore,
  refreshNovelUpdates,
  diffNovelItem,
  chapterCountFromBook,
  NOVEL_REFRESH_THROTTLE_MS,
  type TrackedNovel,
} from '../novel-updates'
import { useNovelBookshelfStore } from '../novel-bookshelf'
import { getNovelAdapter } from '../../adapters/factory'
import type { NovelBook } from '../../adapters/types'

vi.mock('../../adapters/factory', () => ({ getNovelAdapter: vi.fn() }))
const mockedGet = vi.mocked(getNovelAdapter)

function detailResp(chapterCount: number, latestChapter?: string, status?: string): NovelBook {
  return {
    site: 's1',
    bookId: 'b1',
    title: '书',
    author: '作者',
    status,
    latestChapter,
    chapters: Array.from({ length: chapterCount }, (_, i) => ({ id: `c${i + 1}`, title: `第${i + 1}章` })),
  }
}

/** 可编程 adapter：detail 由 state.route 按 bookId 产出，记录调用 */
const state = {
  calls: [] as string[],
  route: null as null | ((bookId: string) => NovelBook),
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
      capabilities: { search: false, detail: opts.detail !== false, read: false, rank: false, category: false },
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

describe('chapterCountFromBook（totalChapters 与目录页取大）', () => {
  it('分页源：totalChapters 320 > 第一页 100 → 320', () => {
    expect(chapterCountFromBook({ totalChapters: 320, chapters: Array.from({ length: 100 }, () => ({})) })).toBe(320)
  })
  it('全量源：无 totalChapters → chapters.length', () => {
    expect(chapterCountFromBook({ chapters: [{}, {}, {}, {}, {}] })).toBe(5)
  })
  it('空详情 → 0', () => {
    expect(chapterCountFromBook({})).toBe(0)
  })
})

describe('diffNovelItem（更新信号判定）', () => {
  const base: TrackedNovel = {
    id: 's1:b1', site: 's1', bookId: 'b1', title: '书', author: '', addedAt: 1,
    lastChapterCount: 100, lastLatestChapter: '第100章', lastCheckedAt: 1000,
    status: 'unknown', newCount: 0, events: [],
  }
  const found = (over: Partial<Parameters<typeof diffNovelItem>[1]> = {}) =>
    ({ chapterCount: 100, latestChapter: '第100章', statusKind: 'unknown' as const, checkedAt: 2000, ...over })

  it('首检只建基线 → null', () => {
    expect(diffNovelItem({ ...base, lastCheckedAt: 0 }, found({ chapterCount: 120 }))).toBeNull()
  })

  it('章数增长 → 事件（速递主体是最新章节名）', () => {
    const e = diffNovelItem(base, found({ chapterCount: 102, latestChapter: '第102章 大战' }))
    expect(e).toMatchObject({ chapterCount: 102, remark: '第102章 大战' })
    expect(e?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('分页源：章数恒定但最新章节名变化 → 事件（第二信号兜底）', () => {
    expect(diffNovelItem(base, found({ chapterCount: 100, latestChapter: '第101章（站方只给最新章名）' }))).not.toBeNull()
  })

  it('无变化 / 缩水 → null', () => {
    expect(diffNovelItem(base, found())).toBeNull()
    expect(diffNovelItem(base, found({ chapterCount: 99 }))).toBeNull()
  })

  it('完结（基线或本轮）不生成事件', () => {
    expect(diffNovelItem({ ...base, status: 'finished' }, found({ chapterCount: 120 }))).toBeNull()
    expect(diffNovelItem(base, found({ chapterCount: 120, statusKind: 'finished' }))).toBeNull()
  })
})

describe('refreshNovelUpdates（mock adapter 全链路）', () => {
  function addShelfBook(id = 'b1', title = '书') {
    const shelf = useNovelBookshelfStore()
    shelf.addBook({ site: 's1', bookId: id, title, author: '作者' })
  }

  it('首检建基线不生成事件；增长检出；完结后停检（不再发请求）', async () => {
    addShelfBook()
    installAdapter('s1')
    state.route = () => detailResp(100, '第100章', '连载中')
    const store = useNovelUpdatesStore()

    await refreshNovelUpdates({ force: true })
    expect(store.tracked[0].lastChapterCount).toBe(100)
    expect(store.tracked[0].status).toBe('ongoing')
    expect(store.tracked[0].newCount).toBe(0)
    expect(store.tracked[0].events).toHaveLength(0)
    expect(state.calls).toHaveLength(1)

    // 增长：102 章 → 事件 + 角标
    state.route = () => detailResp(102, '第102章 大战')
    await refreshNovelUpdates({ force: true, now: Date.now() + NOVEL_REFRESH_THROTTLE_MS + 1 })
    expect(store.tracked[0].newCount).toBe(1)
    expect(store.tracked[0].events[0]).toMatchObject({ chapterCount: 102, remark: '第102章 大战' })

    store.markRead('s1:b1')
    expect(store.tracked[0].newCount).toBe(0)

    // 完结：本轮学得 finished；下一轮直接跳过（不发请求）
    state.route = () => detailResp(102, '第102章 大战', '已完结')
    await refreshNovelUpdates({ force: true, now: Date.now() + 2 * (NOVEL_REFRESH_THROTTLE_MS + 1) })
    expect(store.tracked[0].status).toBe('finished')
    expect(state.calls).toHaveLength(3)

    await refreshNovelUpdates({ force: true, now: Date.now() + 3 * (NOVEL_REFRESH_THROTTLE_MS + 1) })
    expect(state.calls).toHaveLength(3)
  })

  it('30 分钟节流：非 force 不发请求；in-flight 期间重入被短路', async () => {
    addShelfBook()
    installAdapter('s1')
    state.route = () => detailResp(100)
    const store = useNovelUpdatesStore()

    await refreshNovelUpdates({ force: true })
    expect(state.calls).toHaveLength(1)
    await refreshNovelUpdates() // 节流窗口内
    expect(state.calls).toHaveLength(1)

    // in-flight 短路：detail 挂起时重入，只应有一次网络调用
    const pending: Array<(v: NovelBook) => void> = []
    const t = useNovelBookshelfStore()
    t.addBook({ site: 's1', bookId: 'b2', title: '书2', author: '' })
    mockedGet.mockImplementation(() => ({
      key: 's1',
      name: 's1',
      capabilities: { search: false, detail: true, read: false, rank: false, category: false },
      getBookDetail: () => new Promise<NovelBook>((resolve) => { pending.push(resolve) }),
    }))
    const p1 = refreshNovelUpdates({ force: true, now: Date.now() + NOVEL_REFRESH_THROTTLE_MS + 1 })
    const p2 = refreshNovelUpdates({ force: true })
    await p2
    pending.forEach(r => r(detailResp(1))) // 并发 2，两个 worker 的挂起请求都要放行
    await p1
    expect(store.refreshing).toBe(false)
  })

  it('单源失败只记 lastCheckedAt，不阻塞其他书', async () => {
    const shelf = useNovelBookshelfStore()
    shelf.addBook({ site: 's1', bookId: 'good', title: '好书', author: '' })
    shelf.addBook({ site: 's1', bookId: 'dead', title: '坏书', author: '' })
    installAdapter('s1', { throwBookId: 'dead' })
    state.route = bookId => detailResp(bookId === 'good' ? 50 : 999)

    const store = useNovelUpdatesStore()
    await refreshNovelUpdates({ force: true })
    const good = store.tracked.find(t => t.bookId === 'good')!
    const dead = store.tracked.find(t => t.bookId === 'dead')!
    expect(good.lastChapterCount).toBe(50)
    expect(good.lastCheckedAt).toBeGreaterThan(0)
    expect(dead.lastCheckedAt).toBeGreaterThan(0)
    expect(dead.lastChapterCount).toBe(0)
  })

  it('移出书架 → 跟踪集同步移除；未检过的书空态判定用（lastCheckedAt=0）', async () => {
    const shelf = useNovelBookshelfStore()
    shelf.addBook({ site: 's1', bookId: 'b1', title: '书', author: '' })
    installAdapter('s1')
    const store = useNovelUpdatesStore()
    await refreshNovelUpdates({ force: true })
    expect(store.tracked).toHaveLength(1)

    shelf.removeBook('s1', 'b1')
    store.syncTracking(shelf.books)
    expect(store.tracked).toHaveLength(0)
  })

  it('已删源（adapter undefined）跳过不崩', async () => {
    addShelfBook()
    installAdapter('s1')
    mockedGet.mockReturnValue(undefined)
    const store = useNovelUpdatesStore()
    await refreshNovelUpdates({ force: true })
    expect(store.tracked[0].lastChapterCount).toBe(0)
    expect(store.refreshing).toBe(false)
  })
})
