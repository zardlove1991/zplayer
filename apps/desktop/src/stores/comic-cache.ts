/**
 * 漫画缓存索引 store —— 章节级索引 + 按书聚合。
 *
 * 磁盘 `_meta.json`（mediaType: 'comic'）是 source of truth；
 * chapters 持久化只是索引缓存，启动 reconcile 后会被扫盘结果替换。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { scanAllEpisodeMetas } from '@/utils/video-cache/fs'
import { COMIC_CACHE_ROOT } from '@/utils/cache/paths'
import { CACHE_META_SCHEMA_VERSION, isComicCacheMeta } from '@/utils/cache/types'
import type { ComicCacheMeta } from '@/utils/cache/types'

export interface CachedComicChapter {
  site: string
  comicId: string
  comicTitle: string
  chapterId: string
  chapterTitle: string
  author?: string
  coverUrl?: string
  pageCount: number
  bytes: number
  status: 'completed' | 'partial' | 'failed'
  updatedAt: number
  lastAccessedAt?: number
}

export interface CachedComicBook {
  key: string
  site: string
  comicId: string
  title: string
  author?: string
  coverUrl?: string
  chapterCount: number
  totalBytes: number
  lastAccessedAt?: number
  updatedAt: number
}

export interface ActiveComicDownload {
  key: string
  site: string
  comicId: string
  title: string
  done: number
  total: number
  failed: number
  status: 'downloading' | 'completed' | 'failed' | 'cancelled'
}

function makeChapterKey(site: string, comicId: string, chapterId: string): string {
  return `${site}:${comicId}:${chapterId}`
}

function makeBookKey(site: string, comicId: string): string {
  return `${site}:${comicId}`
}

function fromMeta(meta: ComicCacheMeta): CachedComicChapter {
  return {
    site: meta.site,
    comicId: meta.comicId,
    comicTitle: meta.subtitle || meta.title,
    chapterId: meta.chapterId,
    chapterTitle: meta.title,
    author: meta.author,
    coverUrl: meta.coverUrl,
    pageCount: meta.pageCount ?? 0,
    bytes: meta.bytes ?? 0,
    status: meta.status === 'partial' ? 'partial' : 'completed',
    updatedAt: meta.updatedAt || Date.now(),
    lastAccessedAt: meta.lastAccessedAt,
  }
}

export const useComicCacheStore = defineStore('comic-cache', () => {
  const chapters = ref<Record<string, CachedComicChapter>>({})
  const active = ref<Record<string, ActiveComicDownload>>({})
  const schemaVersion = ref(0)

  const cachedBooks = computed<CachedComicBook[]>(() => {
    const map = new Map<string, CachedComicBook>()
    for (const chapter of Object.values(chapters.value)) {
      const key = makeBookKey(chapter.site, chapter.comicId)
      let book = map.get(key)
      if (!book) {
        book = {
          key,
          site: chapter.site,
          comicId: chapter.comicId,
          title: chapter.comicTitle,
          author: chapter.author,
          coverUrl: chapter.coverUrl,
          chapterCount: 0,
          totalBytes: 0,
          lastAccessedAt: chapter.lastAccessedAt,
          updatedAt: chapter.updatedAt,
        }
        map.set(key, book)
      }
      book.chapterCount++
      book.totalBytes += chapter.bytes
      book.updatedAt = Math.max(book.updatedAt, chapter.updatedAt)
      book.lastAccessedAt = Math.max(book.lastAccessedAt || 0, chapter.lastAccessedAt || 0)
    }
    return Array.from(map.values()).sort(
      (a, b) => (b.lastAccessedAt || b.updatedAt) - (a.lastAccessedAt || a.updatedAt),
    )
  })

  const activeBooks = computed(() => Object.values(active.value))
  const totalBytes = computed(() =>
    Object.values(chapters.value).reduce((sum, chapter) => sum + chapter.bytes, 0),
  )

  function isChapterCached(site: string, comicId: string, chapterId: string): boolean {
    const chapter = chapters.value[makeChapterKey(site, comicId, chapterId)]
    return !!chapter && chapter.status === 'completed'
  }

  function getChapter(site: string, comicId: string, chapterId: string): CachedComicChapter | null {
    return chapters.value[makeChapterKey(site, comicId, chapterId)] ?? null
  }

  function getCachedChapters(site: string, comicId: string): CachedComicChapter[] {
    const key = makeBookKey(site, comicId)
    return Object.values(chapters.value).filter(chapter =>
      makeBookKey(chapter.site, chapter.comicId) === key && chapter.status === 'completed',
    )
  }

  function upsertChapter(meta: ComicCacheMeta) {
    chapters.value[makeChapterKey(meta.site, meta.comicId, meta.chapterId)] = fromMeta(meta)
  }

  function touchChapter(site: string, comicId: string, chapterId: string, ts = Date.now()) {
    const chapter = chapters.value[makeChapterKey(site, comicId, chapterId)]
    if (!chapter) return
    chapter.lastAccessedAt = ts
    chapter.updatedAt = ts
  }

  function removeBook(site: string, comicId: string) {
    const key = makeBookKey(site, comicId)
    for (const [id, chapter] of Object.entries(chapters.value)) {
      if (makeBookKey(chapter.site, chapter.comicId) === key) delete chapters.value[id]
    }
    delete active.value[key]
  }

  function removeChapter(site: string, comicId: string, chapterId: string) {
    delete chapters.value[makeChapterKey(site, comicId, chapterId)]
  }

  function clear() {
    chapters.value = {}
    active.value = {}
  }

  function startBookDownload(book: { site: string, comicId: string, title: string }, total: number): string {
    const key = makeBookKey(book.site, book.comicId)
    active.value[key] = {
      key,
      site: book.site,
      comicId: book.comicId,
      title: book.title,
      done: 0,
      total,
      failed: 0,
      status: 'downloading',
    }
    return key
  }

  function updateBookProgress(key: string, done: number, failed: number) {
    const entry = active.value[key]
    if (!entry) return
    entry.done = done
    entry.failed = failed
  }

  function finishBookDownload(key: string, status: 'completed' | 'failed' | 'cancelled') {
    const entry = active.value[key]
    if (!entry) return
    entry.status = status
    setTimeout(() => {
      if (active.value[key]?.status === status) delete active.value[key]
    }, 3000)
  }

  async function reconcile(): Promise<void> {
    try {
      const metas = await scanAllEpisodeMetas(COMIC_CACHE_ROOT)
      const next: Record<string, CachedComicChapter> = {}
      for (const meta of metas) {
        if (!isComicCacheMeta(meta)) continue
        next[makeChapterKey(meta.site, meta.comicId, meta.chapterId)] = fromMeta(meta)
      }
      chapters.value = next
      schemaVersion.value = CACHE_META_SCHEMA_VERSION
      console.log(`[comic-cache] reconcile: ${Object.keys(next).length} 章 / ${cachedBooks.value.length} 本书`)
    }
    catch (error) {
      console.warn('[comic-cache] reconcile failed:', error)
    }
  }

  return {
    chapters,
    active,
    schemaVersion,
    cachedBooks,
    activeBooks,
    totalBytes,
    makeBookKey,
    isChapterCached,
    getChapter,
    getCachedChapters,
    upsertChapter,
    touchChapter,
    removeBook,
    removeChapter,
    clear,
    startBookDownload,
    updateBookProgress,
    finishBookDownload,
    reconcile,
  }
}, {
  // desktop 现有 tsconfig 未引入 persistedstate module augmentation；与其它缓存 store 保持同一运行时配置。
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-expect-error persist option is augmented at runtime by pinia-plugin-persistedstate.
  persist: {
    paths: ['chapters'],
  },
})
