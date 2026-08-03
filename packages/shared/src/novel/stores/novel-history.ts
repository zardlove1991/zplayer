/**
 * Novel reading history store — tracks what the user has read and where.
 *
 * Follows the same pattern as stores/history.ts:
 *   - Upsert by composite key (site + bookId)
 *   - Per-chapter progress map (mirrors history store's episodeProgressMap)
 *   - MAX_HISTORY cap with FIFO eviction
 *   - persist: true
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export interface ChapterProgress {
  /** Reading progress as a fraction 0-1 within the chapter (for scroll position) */
  progress: number
  /** 桌面阅读器滚动位置（px）。移动端无此字段，向后兼容。 */
  scrollTop?: number
}

export interface NovelHistoryItem {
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
  /** Currently reading chapter ID */
  chapterId: string
  /** Currently reading chapter title (for display) */
  chapterTitle: string
  /** Currently reading chapter index in the book's chapter list */
  chapterIndex: number
  /** Total chapter count at the time of reading (for progress display) */
  totalChapters: number
  updatedAt: number
  /** Per-chapter scroll progress: chapterId → { progress } */
  chapterProgressMap: Record<string, ChapterProgress>
}

const MAX_HISTORY = 200

export const useNovelHistoryStore = defineStore('novel-history', () => {
  const history = ref<NovelHistoryItem[]>([])

  const historyCount = computed(() => history.value.length)

  function makeId(site: string, bookId: string): string {
    return `${site}:${bookId}`
  }

  /**
   * Upsert a history entry. If the book already exists, its position is moved
   * to the front and chapter progress is merged. The chapterProgressMap for
   * the current chapter is always updated.
   */
  function upsert(item: Omit<NovelHistoryItem, 'id' | 'updatedAt' | 'chapterProgressMap'> & { chapterProgressMap?: Record<string, ChapterProgress> }): void {
    const id = makeId(item.site, item.bookId)
    const idx = history.value.findIndex(h => h.id === id)

    if (idx !== -1) {
      const existing = history.value[idx]
      // Merge chapter progress maps
      const mergedMap = { ...existing.chapterProgressMap, ...item.chapterProgressMap }
      // Remove from current position, will be unshifted to front
      history.value.splice(idx, 1)

      const entry: NovelHistoryItem = {
        ...item,
        id,
        updatedAt: Date.now(),
        chapterProgressMap: mergedMap,
      }
      // Always record current chapter progress
      if (item.chapterId && !entry.chapterProgressMap[item.chapterId]) {
        entry.chapterProgressMap[item.chapterId] = { progress: 0 }
      }
      history.value.unshift(entry)
    }
    else {
      const chapterProgressMap = item.chapterProgressMap || {}
      if (item.chapterId && !chapterProgressMap[item.chapterId]) {
        chapterProgressMap[item.chapterId] = { progress: 0 }
      }

      history.value.unshift({
        ...item,
        id,
        updatedAt: Date.now(),
        chapterProgressMap,
      })
    }

    // Cap history length
    if (history.value.length > MAX_HISTORY) {
      history.value.splice(MAX_HISTORY)
    }
  }

  /** Get the last read chapter ID for a book, or null. */
  function getLastChapter(site: string, bookId: string): { chapterId: string, chapterIndex: number, chapterTitle: string } | null {
    const id = makeId(site, bookId)
    const item = history.value.find(h => h.id === id)
    if (!item)
      return null
    return { chapterId: item.chapterId, chapterIndex: item.chapterIndex, chapterTitle: item.chapterTitle }
  }

  /** Save chapter scroll progress. */
  function saveChapterProgress(site: string, bookId: string, chapterId: string, progress: number, scrollTop?: number): void {
    const id = makeId(site, bookId)
    const item = history.value.find(h => h.id === id)
    if (!item)
      return
    item.chapterProgressMap[chapterId] = { progress, scrollTop }
    item.updatedAt = Date.now()
  }

  /** Get chapter scroll progress. Returns 0 if not found. */
  function getChapterProgress(site: string, bookId: string, chapterId: string): number {
    const id = makeId(site, bookId)
    const item = history.value.find(h => h.id === id)
    if (!item)
      return 0
    return item.chapterProgressMap[chapterId]?.progress ?? 0
  }

  /** Get chapter scroll position. Returns 0 if not found. */
  function getChapterScrollTop(site: string, bookId: string, chapterId: string): number {
    const id = makeId(site, bookId)
    const item = history.value.find(h => h.id === id)
    if (!item)
      return 0
    return item.chapterProgressMap[chapterId]?.scrollTop ?? 0
  }

  function removeHistory(site: string, bookId: string): void {
    const id = makeId(site, bookId)
    history.value = history.value.filter(h => h.id !== id)
  }

  function clearHistory(): void {
    history.value = []
  }

  return {
    history,
    historyCount,
    upsert,
    getLastChapter,
    saveChapterProgress,
    getChapterProgress,
    getChapterScrollTop,
    removeHistory,
    clearHistory,
  }
}, {
  persist: true,
})
