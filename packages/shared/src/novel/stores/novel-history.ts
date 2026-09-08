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
  /** 听书（TTS）段落位置，与阅读滚动进度隔离。 */
  ttsParagraphIndex?: number
  /** 分页阅读器（移动端）章内页码，0-based。与 totalPages 搭配恢复「继续阅读」位置。 */
  page?: number
  /** 保存时的排版总页数（字号变化后排版会漂移，恢复时仅做边界钳制）。 */
  totalPages?: number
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

// 导出供 sync 合并后统一截断用(单端 add() 只管本端上限,多端并集会超)
export const MAX_HISTORY = 200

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
    // 展开保留已有字段（移动端的 page/totalPages、TTS 段落），避免桌面滚动写入把移动端页码抹掉
    const cur = item.chapterProgressMap[chapterId] || { progress: 0 }
    item.chapterProgressMap[chapterId] = { ...cur, progress, scrollTop }
    item.updatedAt = Date.now()
  }

  /** 保存分页阅读器（移动端）章内页码。保留其他字段（桌面 scrollTop / TTS 段落）。 */
  function saveChapterPage(site: string, bookId: string, chapterId: string, page: number, totalPages: number): void {
    if (!chapterId) return
    const id = makeId(site, bookId)
    const item = history.value.find(h => h.id === id)
    if (!item) return
    const cur = item.chapterProgressMap[chapterId] || { progress: 0 }
    item.chapterProgressMap[chapterId] = { ...cur, page, totalPages }
    item.updatedAt = Date.now()
  }

  /** 获取分页阅读器（移动端）章内页码。无记录返回 null。 */
  function getChapterPage(site: string, bookId: string, chapterId: string): { page: number, totalPages: number } | null {
    const id = makeId(site, bookId)
    const item = history.value.find(h => h.id === id)
    const entry = item?.chapterProgressMap[chapterId]
    if (!entry || typeof entry.page !== 'number') return null
    return { page: entry.page, totalPages: entry.totalPages ?? 0 }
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

  /** 保存听书（TTS）段落位置。 */
  function saveTtsParagraph(site: string, bookId: string, chapterId: string, index: number): void {
    const id = makeId(site, bookId)
    const item = history.value.find(h => h.id === id)
    if (!item) return
    const cur = item.chapterProgressMap[chapterId] || { progress: 0 }
    item.chapterProgressMap[chapterId] = { ...cur, ttsParagraphIndex: index }
    item.updatedAt = Date.now()
  }

  /** 获取听书（TTS）段落位置，无记录返回 -1。 */
  function getTtsParagraph(site: string, bookId: string, chapterId: string): number {
    const id = makeId(site, bookId)
    const item = history.value.find(h => h.id === id)
    if (!item) return -1
    return item.chapterProgressMap[chapterId]?.ttsParagraphIndex ?? -1
  }

  function removeHistory(site: string, bookId: string): void {
    const id = makeId(site, bookId)
    history.value = history.value.filter(h => h.id !== id)
  }

  /**
   * 用户主动换源后，把 history 记录从旧 key (oldSite:oldBookId) 迁移到新 key。
   * 保留 chapterProgressMap，只改 site / bookId / title / author 字段。
   * 如果新 key 已有记录则合并 chapterProgressMap（新值覆盖旧值）。
   */
  function migrateRecord(
    oldSite: string,
    oldBookId: string,
    newSite: string,
    newBookId: string,
    meta: { title: string, author: string },
  ): void {
    const oldId = makeId(oldSite, oldBookId)
    const oldItem = history.value.find(h => h.id === oldId)
    if (!oldItem) return // 幂等：旧记录不存在，不创建新 key

    const newId = makeId(newSite, newBookId)
    const newExisting = history.value.find(h => h.id === newId)

    // 浅合并 chapterProgressMap（新值覆盖旧值同 key）
    const mergedMap = newExisting
      ? { ...newExisting.chapterProgressMap, ...oldItem.chapterProgressMap }
      : { ...oldItem.chapterProgressMap }

    // 删旧记录
    history.value = history.value.filter(h => h.id !== oldId)

    // upsert 到新 key
    if (newExisting) {
      // 已存在：合并 progress map + 改 meta，移到最前
      history.value = history.value.filter(h => h.id !== newId)
      history.value.unshift({
        ...newExisting,
        title: meta.title,
        author: meta.author,
        chapterProgressMap: mergedMap,
        updatedAt: Date.now(),
      })
    }
    else {
      // 不存在：新建记录
      history.value.unshift({
        ...oldItem,
        id: newId,
        site: newSite,
        bookId: newBookId,
        title: meta.title,
        author: meta.author,
        chapterProgressMap: mergedMap,
        updatedAt: Date.now(),
      })
    }

    // Cap length
    if (history.value.length > MAX_HISTORY) {
      history.value.splice(MAX_HISTORY)
    }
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
    saveChapterPage,
    getChapterPage,
    saveTtsParagraph,
    getTtsParagraph,
    removeHistory,
    migrateRecord,
    clearHistory,
  }
}, {
  persist: true,
})
