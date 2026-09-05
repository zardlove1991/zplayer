/**
 * 小说缓存 —— 章节级离线缓存（mobile 端，参照 desktop utils/novel-cache.ts）。
 *
 * 磁盘结构（每章一个目录 + content.txt + _meta.json；缓存全书时额外写 book.json）：
 *
 *   _doc/zplayer/下载/novel/<书名> (<6位hash>)/
 *       ├── book.json                        ← 详情 + 完整目录（缓存全书时写入）
 *       └── <章节名> (<6位hash>)/
 *           ├── content.txt                  ← 完整章正文（章内分页源已拼接全部页）
 *           └── _meta.json                   ← NovelCacheMeta，mediaType: 'novel'
 *
 * 跟 desktop 差异：
 * - fs 走 cache-video/fs.ts 的 plus.io + Android Java bridge（不像 desktop Electron IPC）
 * - mobile cache-video queue 不支持自定义 run，downloadNovelBook 自带并发池（concurrency=2）
 * - findNovelBookDir 不扫目录（mobile fs 没 listDir），改用 store.getBookTitle（reconcile 重建索引）
 *
 * 读穿/写穿：
 *   - novel-reader.openChapter 先读本地 content.txt，命中即离线渲染
 *   - 网络加载成功后异步写盘（写穿）；批量下载走自带并发池
 *
 * 批量下载容错：单章失败不中断整本，失败章节记录到结果，全部结束后汇总。
 */

import { getNovelChapterContent, getNovelChapterPage, utf8ByteLength } from '@zplayer/shared/novel'
import type { NovelBook, NovelChapter } from '@zplayer/shared/novel'
import {
  ensureDir,
  readTextFile,
  removeDirRecursively,
  writeTextFile,
} from './cache-video/fs'
import {
  NOVEL_CACHE_ROOT,
  novelBookDir,
  novelChapterContentPath,
  novelChapterDir,
  novelChapterMetaPath,
} from './cache/paths'
import { CACHE_META_SCHEMA_VERSION } from './cache/types'
import type { NovelCacheMeta } from './cache/types'
import { useNovelCacheStore } from '@/stores/novel-cache'

/** 章内分页源单章最大页数保护（防止上游异常 totalPages 导致死循环）。 */
const MAX_CHAPTER_PAGES = 500
/** 整本下载并发数（mobile 资源受限：2 跟视频缓存 queue 一致）。 */
const DOWNLOAD_CONCURRENCY = 2

// ─── 取正文 ───────────────────────────────────────────────

/**
 * 拉取完整章正文。
 * 优先走章内分页接口（拼接全部页），不支持分页的源走整章接口。
 */
export async function fetchNovelChapterText(
  site: string,
  bookId: string,
  chapter: NovelChapter,
): Promise<string> {
  if (chapter.url) {
    const first = await getNovelChapterPage(site, chapter.url, 1).catch(() => null)
    if (first) {
      const parts = [first.content || '']
      const total = Math.min(Math.max(1, first.totalPages || 1), MAX_CHAPTER_PAGES)
      for (let i = 2; i <= total; i++) {
        const page = await getNovelChapterPage(site, chapter.url, i)
        if (page?.content) parts.push(page.content)
        else throw new Error(`第 ${i} 页获取失败`)
      }
      return parts.join('\n')
    }
  }
  return getNovelChapterContent(site, bookId, chapter.id, chapter.url)
}

// ─── 写盘 / 读盘 ──────────────────────────────────────────

// APP 逻辑层（部分安卓 webview）没有 TextEncoder，用 shared 的手写 UTF-8 实现
// （与 novel-txt-export 同款，netease-crypto / sync/crypto 均有同类兜底先例）
function textBytes(text: string): number {
  return utf8ByteLength(text)
}

/** 构建章节 _meta.json（章节是缓存单元，title=章节名，subtitle=书名）。 */
function buildNovelChapterMeta(params: {
  site: string
  bookId: string
  bookTitle: string
  author?: string
  coverUrl?: string
  chapter: NovelChapter
  content: string
  lastAccessedAt?: number
}): NovelCacheMeta {
  const now = Date.now()
  return {
    mediaType: 'novel',
    schemaVersion: CACHE_META_SCHEMA_VERSION,
    status: 'completed',
    title: params.chapter.title || '未知章节',
    subtitle: params.bookTitle,
    coverUrl: params.coverUrl,
    bytes: textBytes(params.content),
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    lastAccessedAt: params.lastAccessedAt ?? now,
    site: params.site,
    bookId: params.bookId,
    chapterId: params.chapter.id,
    author: params.author,
    chapterCount: 1,
  }
}

/** 写入一章到磁盘并更新 store（幂等覆盖）。 */
export async function saveNovelChapter(params: {
  site: string
  bookId: string
  bookTitle: string
  author?: string
  coverUrl?: string
  chapter: NovelChapter
  content: string
  lastAccessedAt?: number
}): Promise<void> {
  const { site, bookId, bookTitle, chapter, content } = params
  const dir = novelChapterDir(site, bookId, bookTitle, chapter.title, chapter.id)
  const meta = buildNovelChapterMeta(params)
  await ensureDir(dir)
  // 先写正文，meta 是「已完成」标记，最后写（避免半成品被 reconcile 扫成已缓存）
  await writeTextFile(novelChapterContentPath(site, bookId, bookTitle, chapter.title, chapter.id), content)
  await writeTextFile(novelChapterMetaPath(site, bookId, bookTitle, chapter.title, chapter.id), JSON.stringify(meta, null, 2))
  useNovelCacheStore().upsertChapter(meta)
}

/** 读本地章节正文（未缓存返回 null）。命中时异步刷新 lastAccessedAt。 */
export async function readNovelChapterContent(
  site: string,
  bookId: string,
  bookTitle: string,
  chapter: NovelChapter,
): Promise<string | null> {
  const text = await readTextFile(novelChapterContentPath(site, bookId, bookTitle, chapter.title, chapter.id))
  if (text == null) return null

  const store = useNovelCacheStore()
  store.touchChapter(site, bookId, chapter.id)
  // 刷新磁盘 meta 的访问时间（失败静默，不影响阅读）
  const metaPath = novelChapterMetaPath(site, bookId, bookTitle, chapter.title, chapter.id)
  const metaContent = await readTextFile(metaPath).catch(() => null)
  if (metaContent) {
    try {
      const meta = JSON.parse(metaContent) as NovelCacheMeta
      meta.lastAccessedAt = Date.now()
      meta.updatedAt = Date.now()
      await writeTextFile(metaPath, JSON.stringify(meta, null, 2)).catch(() => {})
    }
    catch { /* 忽略损坏 meta */ }
  }
  return text
}

// ─── 书目录（book.json，离线打开用） ───────────────────────

/** 写书目录（详情 + 章节列表），缓存全书时调用。 */
export async function saveNovelBookCatalog(book: NovelBook): Promise<void> {
  try {
    // 通过 store 拿到上次写入时的 title（避免换源后 title 漂移导致目录孤儿），
    // 没有则用当前 book.title
    const knownTitle = useNovelCacheStore().getBookTitle(book.site, book.bookId)
    const title = knownTitle || book.title
    const dir = novelBookDir(book.site, book.bookId, title)
    await ensureDir(dir)
    await writeTextFile(`${dir}/book.json`, JSON.stringify(book, null, 2))
  }
  catch (e) {
    console.warn('[novel-cache] saveNovelBookCatalog failed:', e)
  }
}

// ─── 单章缓存（阅读器「缓存本章」） ─────────────────────────

export interface CacheChapterResult {
  status: 'cached' | 'downloaded' | 'error'
  error?: string
}

/**
 * 缓存单个章节（已缓存则跳过）。
 * catalog 可选：传入时顺带写 book.json，保证单章缓存后也能离线打开目录。
 */
export async function cacheNovelChapter(params: {
  site: string
  bookId: string
  bookTitle: string
  author?: string
  coverUrl?: string
  chapter: NovelChapter
  catalog?: NovelBook
}): Promise<CacheChapterResult> {
  const { site, bookId, chapter } = params
  const store = useNovelCacheStore()
  if (store.isChapterCached(site, bookId, chapter.id)) {
    return { status: 'cached' }
  }
  try {
    const content = await fetchNovelChapterText(site, bookId, chapter)
    if (!content.trim()) throw new Error('章节正文为空')
    await saveNovelChapter({ ...params, content })
    if (params.catalog) await saveNovelBookCatalog(params.catalog)
    return { status: 'downloaded' }
  }
  catch (e) {
    return { status: 'error', error: e instanceof Error ? e.message : String(e) }
  }
}

// ─── 批量缓存（详情页「缓存全书」） ─────────────────────────

export interface DownloadBookOptions {
  site: string
  bookId: string
  bookTitle: string
  author?: string
  coverUrl?: string
  chapters: NovelChapter[]
  /** 完整目录（可选）：缓存开始前写入 book.json，保证离线可打开目录。 */
  catalog?: NovelBook
  /** 每完成一章触发（用于进度 UI）。 */
  onProgress?: (done: number, total: number, failed: number) => void
}

export interface DownloadBookResult {
  downloaded: number
  skipped: number
  failed: number
  total: number
  canceled: boolean
  failedChapters: Array<{ title: string, error: string }>
}

/** 进行中的批量下载（按 episodeKey 索引，cancel 用）。 */
const activeBookDownloads = new Map<string, { canceled: boolean }>()

/**
 * 批量缓存整本书。
 *
 * 自带并发池（DOWNLOAD_CONCURRENCY=2），不依赖 cache-video queue（mobile queue 不支持
 * 自定义 run + HTTP 抓取，跟视频二进制下载性质不同）。
 * 单章失败只计入 failed，不中断其他章节。cancel 用 canceled 标志，正在 await 的 fetch
 * 返回后丢弃 content 不写盘。
 */
export function downloadNovelBook(opts: DownloadBookOptions): Promise<DownloadBookResult> {
  const store = useNovelCacheStore()
  const { site, bookId, bookTitle, chapters } = opts
  const episodeKey = `novel:${site}:${bookId}`
  const state = { canceled: false }
  activeBookDownloads.set(episodeKey, state)
  const activeKey = store.startBookDownload({ site, bookId, title: bookTitle }, chapters.length)
  // 先写目录（异步），离线打开 book.json 不依赖下载完成
  if (opts.catalog) void saveNovelBookCatalog(opts.catalog)

  let downloaded = 0
  let skipped = 0
  let failed = 0
  let finished = 0
  const failedChapters: Array<{ title: string, error: string }> = []
  const total = chapters.length

  const report = () => {
    opts.onProgress?.(downloaded + skipped, total, failed)
    store.updateBookProgress(activeKey, downloaded + skipped, failed)
  }

  return new Promise<DownloadBookResult>((resolve) => {
    // 同步预筛：已缓存的直接 skipped，不入并发池
    const queue: NovelChapter[] = []
    for (const chapter of chapters) {
      if (store.isChapterCached(site, bookId, chapter.id)) {
        skipped++
        finished++
      }
      else {
        queue.push(chapter)
      }
    }
    // 初始 skipped 也报一次进度（避免 UI 进度卡 0/total）
    report()

    if (!queue.length) {
      store.finishBookDownload(activeKey, failed > 0 ? 'failed' : 'completed')
      resolve({ downloaded, skipped, failed, total, canceled: false, failedChapters })
      return
    }

    const maybeFinish = () => {
      if (finished !== total || state.canceled) return
      store.finishBookDownload(activeKey, failed > 0 ? 'failed' : 'completed')
      resolve({ downloaded, skipped, failed, total, canceled: false, failedChapters })
    }

    // 并发池：N 个 worker 抢 queue
    const worker = async () => {
      while (queue.length) {
        if (state.canceled) return
        const chapter = queue.shift()!
        try {
          const content = await fetchNovelChapterText(site, bookId, chapter)
          // cancel guard 1: fetch 完成后立刻检查
          if (state.canceled) return
          if (!content.trim()) throw new Error('章节正文为空')
          // cancel guard 2: saveNovelChapter 前再检查（防 race 写盘留孤儿）
          if (state.canceled) return
          await saveNovelChapter({
            site,
            bookId,
            bookTitle,
            author: opts.author,
            coverUrl: opts.coverUrl,
            chapter,
            content,
          })
          downloaded++
        }
        catch (e) {
          if (state.canceled) return
          failed++
          failedChapters.push({ title: chapter.title, error: e instanceof Error ? e.message : String(e) })
        }
        finished++
        report()
      }
    }

    Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, queue.length) }, () => worker()))
      .then(() => {
        // 清理 activeBookDownloads map（cancelNovelBookDownload 已调过 finishBookDownload，
        // 这里只补 cancel 分支的 resolve + 删 map state，避免内存泄漏）
        activeBookDownloads.delete(episodeKey)
        if (state.canceled) {
          resolve({ downloaded, skipped, failed, total, canceled: true, failedChapters })
        }
        else {
          maybeFinish()
        }
      })
  })
}

/** 取消整本书的批量缓存（正在 await fetch 的 worker 返回后会丢弃 content 不写盘）。 */
export function cancelNovelBookDownload(site: string, bookId: string): void {
  const store = useNovelCacheStore()
  const episodeKey = `novel:${site}:${bookId}`
  const state = activeBookDownloads.get(episodeKey)
  if (state) state.canceled = true
  store.finishBookDownload(store.makeBookKey(site, bookId), 'cancelled')
}

// ─── 删除 / 清理 ──────────────────────────────────────────

/** 删除整本书的本地缓存（目录 + store 索引）。 */
export async function removeNovelBook(site: string, bookId: string): Promise<void> {
  cancelNovelBookDownload(site, bookId)
  // mobile 没 listDir/findNovelBookDir，按 store 索引里的 title 反查目录
  const title = useNovelCacheStore().getBookTitle(site, bookId)
  if (title) {
    const dir = novelBookDir(site, bookId, title)
    await removeDirRecursively(dir)
  }
  useNovelCacheStore().removeBook(site, bookId)
}

/** 清空全部小说缓存。 */
export async function clearNovelCache(): Promise<void> {
  const store = useNovelCacheStore()
  for (const dl of store.activeBooks) {
    cancelNovelBookDownload(dl.site, dl.bookId)
  }
  removeDirRecursively(NOVEL_CACHE_ROOT)
  store.clear()
}

/** 检查某章是否已缓存（供 UI 展示）。 */
export function isNovelChapterCached(site: string, bookId: string, chapterId: string): boolean {
  return useNovelCacheStore().isChapterCached(site, bookId, chapterId)
}

export { NOVEL_CACHE_ROOT }
