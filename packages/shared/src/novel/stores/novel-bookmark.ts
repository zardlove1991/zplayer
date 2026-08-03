/** 章节书签 store —— desktop 新增，迁自 mobile 的 __novel_marks_* localStorage key。 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface NovelBookmark {
  site: string
  bookId: string
  chapterId: string
  chapterTitle: string
  /** 段落索引（正文按 \n 分段后的下标，用于滚动定位） */
  paragraphIndex: number
  /** 书签摘录（展示用） */
  excerpt: string
  createdAt: number
}

export const useNovelBookmarkStore = defineStore('novel-bookmark', () => {
  const bookmarks = ref<NovelBookmark[]>([])

  function isBookmarked(site: string, bookId: string, chapterId: string, paragraphIndex: number): boolean {
    return bookmarks.value.some(x =>
      x.site === site && x.bookId === bookId && x.chapterId === chapterId && x.paragraphIndex === paragraphIndex)
  }

  function addBookmark(b: Omit<NovelBookmark, 'createdAt'>): void {
    if (isBookmarked(b.site, b.bookId, b.chapterId, b.paragraphIndex)) return
    bookmarks.value.unshift({ ...b, createdAt: Date.now() })
  }

  function removeBookmark(site: string, bookId: string, chapterId: string, paragraphIndex: number): void {
    bookmarks.value = bookmarks.value.filter(x =>
      !(x.site === site && x.bookId === bookId && x.chapterId === chapterId && x.paragraphIndex === paragraphIndex))
  }

  /** 切换书签状态，返回切换后的状态（true = 已加书签）。 */
  function toggleBookmark(b: Omit<NovelBookmark, 'createdAt'>): boolean {
    if (isBookmarked(b.site, b.bookId, b.chapterId, b.paragraphIndex)) {
      removeBookmark(b.site, b.bookId, b.chapterId, b.paragraphIndex)
      return false
    }
    addBookmark(b)
    return true
  }

  /** 某本书的书签列表（按时间倒序）。 */
  function bookmarksOfBook(site: string, bookId: string): NovelBookmark[] {
    return bookmarks.value.filter(x => x.site === site && x.bookId === bookId)
  }

  function clearBookmarks(site: string, bookId: string): void {
    bookmarks.value = bookmarks.value.filter(x => !(x.site === site && x.bookId === bookId))
  }

  return {
    bookmarks,
    isBookmarked,
    addBookmark,
    removeBookmark,
    toggleBookmark,
    bookmarksOfBook,
    clearBookmarks,
  }
}, {
  persist: true,
})