/**
 * Comic reading history store — 漫画阅读历史。
 *
 * 沿用 novel-history 模式：
 *   - 按 (site, bookId) upsert，最新阅读移到最前
 *   - 每章进度 chapterProgressMap: chapterId -> { progress, scrollTop }
 *   - MAX_HISTORY = 500（spec 约定，超出 FIFO 淘汰）
 *   - persist: true
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export interface ComicChapterProgress {
  /** 章节内滚动进度 0-1（桌面阅读器用 scrollTop 换算） */
  progress: number
  /** 桌面阅读器滚动位置（px）。移动端无此字段，向后兼容。 */
  scrollTop?: number
  /** 横向阅读模式滚动位置（px）。移动端无此字段，向后兼容。 */
  scrollLeft?: number
}

export interface ComicHistoryItem {
  /** Composite key: `${site}:${bookId}` */
  id: string
  site: string
  bookId: string
  title: string
  authors?: string[]
  coverUrl?: string
  lastChapter?: string
  /** 当前阅读章节 ID */
  chapterId: string
  /** 当前阅读章节名 */
  chapterTitle: string
  /** 当前章节在目录中的序号 */
  chapterIndex: number
  /** 阅读时的总章节数（用于进度展示） */
  totalChapters: number
  updatedAt: number
  /** 每章滚动进度：chapterId -> { progress, scrollTop } */
  chapterProgressMap: Record<string, ComicChapterProgress>
}

// 导出供 sync 合并后统一截断用(单端 add() 只管本端上限,多端并集会超)
export const MAX_HISTORY = 500

export const useComicHistoryStore = defineStore('comic-history', () => {
  const history = ref<ComicHistoryItem[]>([])

  const historyCount = computed(() => history.value.length)

  function makeId(site: string, bookId: string): string {
    return `${site}:${bookId}`
  }

  /**
   * Upsert a history entry. If the book already exists, its position is moved
   * to the front and chapter progress is merged.
   */
  function upsert(item: Omit<ComicHistoryItem, 'id' | 'updatedAt' | 'chapterProgressMap'> & { chapterProgressMap?: Record<string, ComicChapterProgress> }): void {
    const id = makeId(item.site, item.bookId)
    const idx = history.value.findIndex(h => h.id === id)

    if (idx !== -1) {
      const existing = history.value[idx]
      const mergedMap = { ...existing.chapterProgressMap, ...item.chapterProgressMap }
      history.value.splice(idx, 1)
      history.value.unshift({
        ...existing,
        ...item,
        id,
        // 元数据防御性合并：调用方可能只传部分字段（如 mobile reader 无封面/目录序号），
        // 避免 undefined / 0 覆盖已有值导致跨端历史封面、最新章节信息丢失。
        title: item.title || existing.title,
        authors: item.authors ?? existing.authors,
        coverUrl: item.coverUrl ?? existing.coverUrl,
        lastChapter: item.lastChapter ?? existing.lastChapter,
        chapterIndex: item.chapterIndex || existing.chapterIndex,
        totalChapters: item.totalChapters || existing.totalChapters,
        chapterProgressMap: mergedMap,
        updatedAt: Date.now(),
      })
    }
    else {
      history.value.unshift({
        ...item,
        id,
        chapterProgressMap: item.chapterProgressMap || {},
        updatedAt: Date.now(),
      })
    }

    if (history.value.length > MAX_HISTORY) {
      history.value.splice(MAX_HISTORY)
    }
  }

  function getLastChapter(site: string, bookId: string): ComicHistoryItem | null {
    const id = makeId(site, bookId)
    return history.value.find(h => h.id === id) || null
  }

  function saveChapterProgress(
    site: string,
    bookId: string,
    chapterId: string,
    progress: number,
    scrollTop?: number,
    scrollLeft?: number,
  ): void {
    const item = getLastChapter(site, bookId)
    if (!item) return
    item.chapterProgressMap[chapterId] = {
      ...item.chapterProgressMap[chapterId],
      progress,
      ...(scrollTop !== undefined ? { scrollTop } : {}),
      ...(scrollLeft !== undefined ? { scrollLeft } : {}),
    }
  }

  function getChapterProgress(site: string, bookId: string, chapterId: string): number {
    const item = getLastChapter(site, bookId)
    return item?.chapterProgressMap[chapterId]?.progress ?? 0
  }

  function getChapterScrollTop(site: string, bookId: string, chapterId: string): number {
    const item = getLastChapter(site, bookId)
    return item?.chapterProgressMap[chapterId]?.scrollTop ?? 0
  }

  function getChapterScrollLeft(site: string, bookId: string, chapterId: string): number {
    const item = getLastChapter(site, bookId)
    return item?.chapterProgressMap[chapterId]?.scrollLeft ?? 0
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
    getChapterScrollLeft,
    removeHistory,
    clearHistory,
  }
}, {
  persist: true,
})
