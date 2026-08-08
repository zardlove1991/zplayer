/**
 * comic-bookshelf store 单元测试。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useComicBookshelfStore } from '../stores/comic-bookshelf'

describe('comic-bookshelf', () => {
  beforeEach(() => setActivePinia(createPinia()))

  const item = {
    site: 'copymanga',
    bookId: 'shilaimushengnv',
    title: '史莱姆圣女',
    authors: ['作者A'],
    coverUrl: 'https://ss.mangafunb.fun/s/shilaimushengnv/cover.jpg',
  }

  it('addBook + isBookmarked + updateMeta + 去重', () => {
    const s = useComicBookshelfStore()
    s.addBook(item)
    expect(s.isBookmarked('copymanga', 'shilaimushengnv')).toBe(true)

    s.updateMeta('copymanga', 'shilaimushengnv', { lastChapter: '第3话' })
    expect(s.books[0].lastChapter).toBe('第3话')

    s.addBook(item)
    expect(s.books).toHaveLength(1)
  })

  it('toggleBookmark 两次回到未收藏', () => {
    const s = useComicBookshelfStore()
    s.toggleBookmark(item)
    expect(s.isBookmarked('copymanga', 'shilaimushengnv')).toBe(true)
    s.toggleBookmark(item)
    expect(s.isBookmarked('copymanga', 'shilaimushengnv')).toBe(false)
  })

  it('removeBook / clearAll', () => {
    const s = useComicBookshelfStore()
    s.addBook(item)
    s.removeBook('copymanga', 'shilaimushengnv')
    expect(s.books).toHaveLength(0)

    s.addBook(item)
    s.clearAll()
    expect(s.books).toHaveLength(0)
  })
})