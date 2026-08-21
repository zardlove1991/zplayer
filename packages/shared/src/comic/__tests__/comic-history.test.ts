/**
 * comic-history store 单元测试。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useComicHistoryStore } from '../stores/comic-history'

describe('comic-history', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  function addEntry(store: ReturnType<typeof useComicHistoryStore>, site: string, bookId: string, chapterId = 'c1', chapterTitle = '第1话') {
    store.upsert({
      site,
      bookId,
      title: '测试漫画',
      chapterId,
      chapterTitle,
      chapterIndex: 0,
      totalChapters: 10,
    })
  }

  it('upsert 新书 + getLastChapter', () => {
    const store = useComicHistoryStore()
    addEntry(store, 'copymanga', 'shilaimushengnv')
    const last = store.getLastChapter('copymanga', 'shilaimushengnv')
    expect(last).not.toBeNull()
    expect(last!.chapterTitle).toBe('第1话')
    expect(store.history).toHaveLength(1)
  })

  it('同书再次 upsert 去重并移到最前', () => {
    const store = useComicHistoryStore()
    addEntry(store, 'copymanga', 'a', 'c1', '第1话')
    addEntry(store, 'copymanga', 'b', 'c1', '第1话')
    addEntry(store, 'copymanga', 'a', 'c2', '第2话')
    expect(store.history).toHaveLength(2)
    expect(store.history[0].bookId).toBe('a')
    expect(store.history[0].chapterId).toBe('c2')
  })

  it('saveChapterProgress / getChapterProgress / getChapterScrollTop', () => {
    const store = useComicHistoryStore()
    addEntry(store, 'copymanga', 'a')
    store.saveChapterProgress('copymanga', 'a', 'c1', 0.5, 1200)
    expect(store.getChapterProgress('copymanga', 'a', 'c1')).toBe(0.5)
    expect(store.getChapterScrollTop('copymanga', 'a', 'c1')).toBe(1200)
    // 未读章节默认 0
    expect(store.getChapterProgress('copymanga', 'a', 'c2')).toBe(0)
  })

  it('saveChapterProgress 分模式保留滚动位置且更新归一化进度', () => {
    const store = useComicHistoryStore()
    addEntry(store, 'copymanga', 'a')
    store.saveChapterProgress('copymanga', 'a', 'c1', 0.5, 1200)
    store.saveChapterProgress('copymanga', 'a', 'c1', 0.75, undefined, 900)

    expect(store.getChapterProgress('copymanga', 'a', 'c1')).toBe(0.75)
    expect(store.getChapterScrollTop('copymanga', 'a', 'c1')).toBe(1200)
    expect(store.getChapterScrollLeft('copymanga', 'a', 'c1')).toBe(900)
  })

  it('removeHistory / clearHistory', () => {
    const store = useComicHistoryStore()
    addEntry(store, 'copymanga', 'a')
    store.removeHistory('copymanga', 'a')
    expect(store.getLastChapter('copymanga', 'a')).toBeNull()

    addEntry(store, 'copymanga', 'b')
    store.clearHistory()
    expect(store.history).toHaveLength(0)
  })

  it('超出上限 FIFO 淘汰（MAX_HISTORY = 500）', () => {
    const store = useComicHistoryStore()
    for (let i = 0; i < 510; i++) {
      store.upsert({
        site: 'copymanga',
        bookId: `book-${i}`,
        title: `漫画${i}`,
        chapterId: 'c1',
        chapterTitle: '第1话',
        chapterIndex: 0,
        totalChapters: 1,
      })
    }
    expect(store.history).toHaveLength(500)
    // unshift 后最旧的在末尾：book-10
    expect(store.history[499].bookId).toBe('book-10')
  })
})
