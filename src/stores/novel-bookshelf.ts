/**
 * Novel bookshelf store — manages the user's saved/favorite books.
 *
 * Follows the same pattern as stores/favorite.ts:
 *   - defineStore + composition API setup function
 *   - ref for state, explicit actions for mutations
 *   - persist: true
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export interface BookshelfItem {
  /** Composite key: `${site}:${bookId}` */
  id: string
  site: string
  bookId: string
  title: string
  author: string
  description?: string
  coverUrl?: string
  latestChapter?: string
  sourceUrl?: string
  addedAt: number
}

export const useNovelBookshelfStore = defineStore('novel-bookshelf', () => {
  const books = ref<BookshelfItem[]>([])

  const bookCount = computed(() => books.value.length)

  function makeId(site: string, bookId: string): string {
    return `${site}:${bookId}`
  }

  function isBookmarked(site: string, bookId: string): boolean {
    const id = makeId(site, bookId)
    return books.value.some(b => b.id === id)
  }

  function addBook(item: Omit<BookshelfItem, 'id' | 'addedAt'>): void {
    const id = makeId(item.site, item.bookId)
    if (books.value.some(b => b.id === id))
      return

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

  function toggleBookmark(item: Omit<BookshelfItem, 'id' | 'addedAt'>): void {
    if (isBookmarked(item.site, item.bookId)) {
      removeBook(item.site, item.bookId)
    }
    else {
      addBook(item)
    }
  }

  /** Update metadata (title, cover, latestChapter) for an existing book. */
  function updateMeta(site: string, bookId: string, meta: Partial<Pick<BookshelfItem, 'title' | 'author' | 'description' | 'coverUrl' | 'latestChapter'>>): void {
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
