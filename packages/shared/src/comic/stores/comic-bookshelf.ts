/**
 * Comic bookshelf store — 漫画书架。
 *
 * 沿用 novel-bookshelf 模式：
 *   - defineStore + composition API setup
 *   - id = `${site}:${bookId}`
 *   - persist: true
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export interface ComicBookshelfItem {
  /** Composite key: `${site}:${bookId}` */
  id: string
  site: string
  bookId: string
  title: string
  authors?: string[]
  description?: string
  coverUrl?: string
  lastChapter?: string
  sourceUrl?: string
  addedAt: number
}

export const useComicBookshelfStore = defineStore('comic-bookshelf', () => {
  const books = ref<ComicBookshelfItem[]>([])

  const bookCount = computed(() => books.value.length)

  function makeId(site: string, bookId: string): string {
    return `${site}:${bookId}`
  }

  function isBookmarked(site: string, bookId: string): boolean {
    const id = makeId(site, bookId)
    return books.value.some(b => b.id === id)
  }

  function addBook(item: Omit<ComicBookshelfItem, 'id' | 'addedAt'>): void {
    const id = makeId(item.site, item.bookId)
    if (books.value.some(b => b.id === id)) return

    books.value.unshift({
      ...item,
      id,
      addedAt: Date.now(),
    })
  }

  function removeBook(site: string, bookId: string): void {
    const id = makeId(site, bookId)
    const idx = books.value.findIndex(b => b.id === id)
    if (idx !== -1)
      books.value.splice(idx, 1)
  }

  function toggleBookmark(item: Omit<ComicBookshelfItem, 'id' | 'addedAt'>): void {
    if (isBookmarked(item.site, item.bookId))
      removeBook(item.site, item.bookId)
    else
      addBook(item)
  }

  /** Update metadata (title, coverUrl, lastChapter) for an existing book. */
  function updateMeta(site: string, bookId: string, meta: Partial<Pick<ComicBookshelfItem, 'title' | 'authors' | 'description' | 'coverUrl' | 'lastChapter'>>): void {
    const id = makeId(site, bookId)
    const book = books.value.find(b => b.id === id)
    if (book)
      Object.assign(book, meta)
  }

  function clearAll(): void {
    books.value = []
  }

  return {
    books,
    bookCount,
    isBookmarked,
    addBook,
    removeBook,
    toggleBookmark,
    updateMeta,
    clearAll,
  }
}, {
  persist: true,
})