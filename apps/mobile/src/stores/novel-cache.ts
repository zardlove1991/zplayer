import type { NovelCacheMeta } from '@/utils/cache/types'
import { defineStore } from 'pinia'
/**
 * 小说缓存索引 store —— 章节级索引 + 按书聚合（mobile 端，参照 desktop stores/novel-cache.ts）。
 *
 * 磁盘 _meta.json（mediaType: 'novel'）是 source of truth；
 * chapters 持久化只是缓存索引（可能落后/缺失），启动 reconcile() 扫盘重建。
 * active 记录进行中的整本批量下载（不持久化）。
 *
 * mobile 差异：
 * - fs 走 cache-video/fs.ts 的 plus.io + Android Java bridge（不像 desktop Electron IPC）
 * - listDir 在 mobile 没有封装，所以 store.reconcile() 直接复用 scanAllEpisodeMetas
 *   （扫所有 _meta.json，过滤 mediaType='novel'）
 */
import { computed, ref } from 'vue'
import { scanAllEpisodeMetas } from '@zplayer/shared/video-cache'
import { novelCacheRoot } from '@/utils/cache/paths'
import { CACHE_META_SCHEMA_VERSION, isNovelCacheMeta } from '@/utils/cache/types'

export interface CachedNovelChapter {
  site: string
  bookId: string
  bookTitle: string
  chapterId: string
  chapterTitle: string
  author?: string
  coverUrl?: string
  bytes: number
  status: 'completed' | 'partial' | 'failed'
  updatedAt: number
  lastAccessedAt?: number
}

export interface CachedNovelBook {
  key: string
  site: string
  bookId: string
  title: string
  author?: string
  coverUrl?: string
  chapterCount: number
  totalBytes: number
  lastAccessedAt?: number
  updatedAt: number
}

export interface ActiveNovelDownload {
  key: string
  site: string
  bookId: string
  title: string
  done: number
  total: number
  failed: number
  status: 'downloading' | 'completed' | 'failed' | 'cancelled'
}

export const useNovelCacheStore = defineStore('novel-cache', () => {
  const chapters = ref<Record<string, CachedNovelChapter>>({})
  const active = ref<Record<string, ActiveNovelDownload>>({})
  /**
   * 磁盘 meta schema 版本。不持久化（persist 只存 chapters），
   * 每次启动默认 0 → reconcile() 扫盘重建，保证磁盘是 source of truth。
   */
  const schemaVersion = ref(0)

  function makeChapterKey(site: string, bookId: string, chapterId: string): string {
    return `${site}:${bookId}:${chapterId}`
  }

  function makeBookKey(site: string, bookId: string): string {
    return `${site}:${bookId}`
  }

  /** 按书聚合（书名/作者/章节数/占用/最后访问）。 */
  const cachedBooks = computed<CachedNovelBook[]>(() => {
    const map = new Map<string, CachedNovelBook>()
    for (const c of Object.values(chapters.value)) {
      const key = makeBookKey(c.site, c.bookId)
      let b = map.get(key)
      if (!b) {
        b = {
          key,
          site: c.site,
          bookId: c.bookId,
          title: c.bookTitle,
          author: c.author,
          coverUrl: c.coverUrl,
          chapterCount: 0,
          totalBytes: 0,
          lastAccessedAt: c.lastAccessedAt,
          updatedAt: c.updatedAt,
        }
        map.set(key, b)
      }
      b.chapterCount++
      b.totalBytes += c.bytes
      b.updatedAt = Math.max(b.updatedAt, c.updatedAt)
      if (c.lastAccessedAt) b.lastAccessedAt = Math.max(b.lastAccessedAt || 0, c.lastAccessedAt)
    }
    return Array.from(map.values()).sort(
      (a, b) => (b.lastAccessedAt || b.updatedAt) - (a.lastAccessedAt || a.updatedAt),
    )
  })

  const activeBooks = computed(() => Object.values(active.value))

  const totalBytes = computed(() =>
    Object.values(chapters.value).reduce((sum, c) => sum + c.bytes, 0),
  )

  const totalChapters = computed(() => Object.keys(chapters.value).length)

  function isChapterCached(site: string, bookId: string, chapterId: string): boolean {
    return !!chapters.value[makeChapterKey(site, bookId, chapterId)]
  }

  /** 写盘完成后由 utils/novel-cache 调用来同步索引。 */
  function upsertChapter(meta: NovelCacheMeta) {
    const chapterId = meta.chapterId || meta.title
    const id = makeChapterKey(meta.site, meta.bookId, chapterId)
    chapters.value[id] = {
      site: meta.site,
      bookId: meta.bookId,
      bookTitle: meta.subtitle || meta.title,
      chapterId,
      chapterTitle: meta.title,
      author: meta.author,
      coverUrl: meta.coverUrl,
      bytes: meta.bytes ?? 0,
      status: meta.status === 'partial' ? 'partial' : 'completed',
      updatedAt: meta.updatedAt || Date.now(),
      lastAccessedAt: meta.lastAccessedAt,
    }
  }

  /** 离线读取命中时刷新访问时间（内存索引 + 磁盘 meta 由 utils 负责）。 */
  function touchChapter(site: string, bookId: string, chapterId: string, ts = Date.now()) {
    const c = chapters.value[makeChapterKey(site, bookId, chapterId)]
    if (c) {
      c.lastAccessedAt = ts
      c.updatedAt = ts
    }
  }

  /** 按 site+bookId 查 bookTitle（替代 desktop 的 findNovelBookDir 扫目录）。 */
  function getBookTitle(site: string, bookId: string): string | null {
    const key = makeBookKey(site, bookId)
    const book = cachedBooks.value.find(b => b.key === key)
    return book?.title ?? null
  }

  function removeBook(site: string, bookId: string) {
    const key = makeBookKey(site, bookId)
    for (const [id, c] of Object.entries(chapters.value)) {
      if (makeBookKey(c.site, c.bookId) === key) delete chapters.value[id]
    }
    delete active.value[key]
  }

  function clear() {
    chapters.value = {}
    active.value = {}
  }

  // ─── 批量下载进度（不持久化） ───

  function startBookDownload(
    book: { site: string, bookId: string, title: string },
    total: number,
  ): string {
    const key = makeBookKey(book.site, book.bookId)
    active.value[key] = {
      key,
      site: book.site,
      bookId: book.bookId,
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
    // 保留 3 秒供 UI 展示终态后自动消失
    setTimeout(() => {
      if (active.value[key]?.status === status) delete active.value[key]
    }, 3000)
  }

  /**
   * 启动时扫盘重建索引（与视频/音乐同一套 scan-metas 协议）。
   * 磁盘 _meta.json（mediaType: 'novel'）是 source of truth。
   */
  async function reconcile(): Promise<void> {
    try {
      const metas = (await scanAllEpisodeMetas(novelCacheRoot())) as unknown as NovelCacheMeta[]
      const next: Record<string, CachedNovelChapter> = {}
      for (const meta of metas) {
        if (!isNovelCacheMeta(meta)) continue
        const chapterId = meta.chapterId || meta.title
        const id = makeChapterKey(meta.site, meta.bookId, chapterId)
        next[id] = {
          site: meta.site,
          bookId: meta.bookId,
          bookTitle: meta.subtitle || meta.title,
          chapterId,
          chapterTitle: meta.title,
          author: meta.author,
          coverUrl: meta.coverUrl,
          bytes: meta.bytes ?? 0,
          status: meta.status === 'partial' ? 'partial' : 'completed',
          updatedAt: meta.updatedAt || Date.now(),
          lastAccessedAt: meta.lastAccessedAt,
        }
      }
      chapters.value = next
      schemaVersion.value = CACHE_META_SCHEMA_VERSION
      console.log(`[novel-cache] reconcile: ${Object.keys(next).length} 章 / ${cachedBooks.value.length} 本书`)
    }
    catch (e) {
      console.warn('[novel-cache] reconcile failed:', e)
    }
  }

  return {
    chapters,
    active,
    schemaVersion,
    cachedBooks,
    activeBooks,
    totalBytes,
    totalChapters,
    makeBookKey,
    isChapterCached,
    upsertChapter,
    touchChapter,
    getBookTitle,
    removeBook,
    clear,
    startBookDownload,
    updateBookProgress,
    finishBookDownload,
    reconcile,
  }
}, {
  persist: {
    pick: ['chapters'],
  },
})
