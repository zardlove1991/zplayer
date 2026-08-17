import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useNovelBookmarkStore } from './novel-bookmark'

describe('novel-bookmark', () => {
  beforeEach(() => setActivePinia(createPinia()))

  const bm = { site: 'sourceB', bookId: 'b1', chapterId: 'c1', chapterTitle: '第一章', paragraphIndex: 5, excerpt: '夜雨寄北' }

  it('add + isBookmarked + bookmarksOfBook', () => {
    const s = useNovelBookmarkStore()
    s.addBookmark(bm)
    expect(s.isBookmarked('sourceB', 'b1', 'c1', 5)).toBe(true)
    expect(s.bookmarksOfBook('sourceB', 'b1')).toHaveLength(1)
  })

  it('toggle 两次回到未加状态', () => {
    const s = useNovelBookmarkStore()
    expect(s.toggleBookmark(bm)).toBe(true)
    expect(s.toggleBookmark(bm)).toBe(false)
    expect(s.bookmarksOfBook('sourceB', 'b1')).toHaveLength(0)
  })

  it('同位置重复添加去重', () => {
    const s = useNovelBookmarkStore()
    s.addBookmark(bm)
    s.addBookmark(bm)
    expect(s.bookmarksOfBook('sourceB', 'b1')).toHaveLength(1)
  })
})