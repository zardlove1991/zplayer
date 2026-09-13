/**
 * 小说缓存 —— 章节级离线缓存（Phase 2）。
 *
 * 磁盘结构（每章一个目录 + content.txt + _meta.json；缓存全书时额外写 book.json 目录）：
 *
 *   zplayer-cache/novel/<书名> (<6位hash>)/
 *       ├── book.json                        ← 详情 + 完整目录（缓存全书时写入，离线打开用）
*       └── <章节名> (<6位hash>)/
*           ├── content.txt                  ← 完整章正文（章内分页源已拼接全部页）
 *           └── _meta.json                   ← NovelCacheMeta，mediaType: 'novel'
 *
 * 读穿/写穿：
 *   - useNovelReader.openChapter 先读本地 content.txt，命中即离线渲染
 *   - 网络加载成功后异步写盘（写穿）；批量下载走通用 downloadQueue（全局并发 2）
 *
 * 批量下载容错：单章失败不中断整本，失败章节记录到结果，全部结束后汇总。
 */

import { fetchNovelChapterTextByAdapter, getNovelAdapter } from '@zplayer/shared/novel'
import type { NovelBook, NovelChapter } from '@zplayer/shared/novel'
import { downloadQueue } from './video-cache/queue'
import {
  ensureDir,
  fileExists,
  listDir,
  readTextFile,
  removeDirRecursively,
  writeTextFile,
} from './video-cache/fs'
import {
  NOVEL_CACHE_ROOT,
  novelBookDir,
  novelChapterContentPath,
  novelChapterDir,
  novelChapterMetaPath,
  shortTag,
} from './cache/paths'
import { CACHE_META_SCHEMA_VERSION } from './cache/types'
import type { NovelCacheMeta } from './cache/types'
import { useNovelCacheStore } from '@/stores/novel-cache'

// ─── 取正文 ───────────────────────────────────────────────

/**
 * 拉取完整章正文。
 * 直接复用 shared 的「分页探测 → 顺序拼页 → 回退整章」实现（MAX 500 页钳制），
 * 消除与导出流水线双份维护。
 */
export async function fetchNovelChapterText(
  site: string,
  bookId: string,
  chapter: NovelChapter,
): Promise<string> {
  const adapter = getNovelAdapter(site)
  if (!adapter) throw new Error(`书源 ${site} 不存在`)
  return fetchNovelChapterTextByAdapter(adapter, bookId, chapter)
}

// ─── 写盘 / 读盘 ──────────────────────────────────────────

function textBytes(text: string): number {
  return new TextEncoder().encode(text).length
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
 // 先写正文，meta 是“已完成”标记，最后写（避免半成品被 reconcile 扫成已缓存）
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

/** 按 site+bookId 定位书目录（title 未知时扫根目录匹配 hash 后缀）。 */
export async function findNovelBookDir(
  site: string,
  bookId: string,
  title?: string,
): Promise<string | null> {
  if (title) return novelBookDir(site, bookId, title)
  const tag = shortTag(`${site}:${bookId}`)
  try {
    const names = await listDir(NOVEL_CACHE_ROOT)
    const hit = names.find(n => n.endsWith(`(${tag})`))
    return hit ? `${NOVEL_CACHE_ROOT}/${hit}` : null
  }
  catch {
    return null
  }
}

async function findNovelChapterDir(
  site: string,
  bookId: string,
  chapterId: string,
): Promise<string | null> {
  const record = useNovelCacheStore().getChapter(site, bookId, chapterId)
  const bookDir = await findNovelBookDir(site, bookId, record?.bookTitle)
  if (!bookDir) return null
  try {
    const tag = shortTag(chapterId)
    const names = await listDir(bookDir)
    const hit = names.find(name => name.endsWith(`(${tag})`))
    return hit ? `${bookDir}/${hit}` : null
  }
  catch {
    return null
  }
}

/** 写书目录（详情 + 章节列表），缓存全书时调用。 */
export async function saveNovelBookCatalog(book: NovelBook): Promise<void> {
  try {
    const dir = novelBookDir(book.site, book.bookId, book.title)
    await ensureDir(dir)
    await writeTextFile(`${dir}/book.json`, JSON.stringify(book, null, 2))
  }
  catch (e) {
    console.warn('[novel-cache] saveNovelBookCatalog failed:', e)
  }
}

/** 读书目录（离线打开阅读器用）。未找到返回 null。 */
export async function readNovelBookCatalog(
  site: string,
  bookId: string,
  title?: string,
): Promise<NovelBook | null> {
  const dir = await findNovelBookDir(site, bookId, title)
  if (!dir) return null
  const text = await readTextFile(`${dir}/book.json`)
  if (!text) return null
  try {
    return JSON.parse(text) as NovelBook
  }
  catch {
    return null
  }
}

// ─── 单章缓存（阅读器“缓存本章”） ─────────────────────────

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

// ─── 批量缓存（详情页“缓存全书”） ─────────────────────────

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
  /** 连续多章失败触发熔断时置 true（此时 canceled 同为 true）；已缓存章节保留，重试可续传 */
  stoppedByFailures?: boolean
  failedChapters: Array<{ title: string, error: string }>
}

/** 连续失败熔断阈值：并发 2 下 5 连败 ≈ 10 次请求全挂，判定源已死；偶发单章失败不会连中 */
const MAX_CONSECUTIVE_FAILS = 5

/**
 * 批量缓存整本书。
 *
 * 每章一个独立队列 job（episodeKey = novel:<site>:<bookId>，支持整本取消），
 * 单章失败只计入 failed，不中断其他章节。
 */
export function downloadNovelBook(opts: DownloadBookOptions): Promise<DownloadBookResult> {
  const store = useNovelCacheStore()
  const { site, bookId, bookTitle, chapters } = opts
  const episodeKey = `novel:${site}:${bookId}`
  // 幂等防护：同书已在后台批量下载时拒绝重复入队（双击 / 跨页面重进详情页
  // 都会造成两批全章 job 并发跑：双倍抓取、进度互相覆盖、结束弹两份提示）
  if (store.activeBooks.some(b => b.site === site && b.bookId === bookId && b.status === 'downloading')) {
    return Promise.reject(new Error('该书籍正在缓存中'))
  }
  // 续下入口清除上次取消标记（与视频 useVideoCache 同约定，防取消后重下同书被 cancelledKeys 静默丢弃）
  downloadQueue.clearCancellation(episodeKey)
  const activeKey = store.startBookDownload({ site, bookId, title: bookTitle }, chapters.length)
  // 先写目录（异步），离线打开 book.json 不依赖下载完成
  if (opts.catalog) void saveNovelBookCatalog(opts.catalog)

  return new Promise<DownloadBookResult>((resolve) => {
    let downloaded = 0
    let skipped = 0
    let failed = 0
    let finished = 0
    let canceled = false
    let consecutiveFails = 0
    const failedChapters: Array<{ title: string, error: string }> = []
    const total = chapters.length

    const report = () => {
      // downloaded + skipped = 实际完成数，UI 进度条正确反映已缓存章节
      const done = downloaded + skipped
      opts.onProgress?.(done, total, failed)
      store.updateBookProgress(activeKey, done, failed)
    }

    const maybeFinish = () => {
      if (finished !== total || canceled) return
      store.finishBookDownload(activeKey, failed > 0 ? 'failed' : 'completed')
      resolve({ downloaded, skipped, failed, total, canceled: false, failedChapters })
    }

    for (const chapter of chapters) {
      if (store.isChapterCached(site, bookId, chapter.id)) {
        skipped++
        finished++
        // 已缓存章节也算进度，否则全 skipped 时 UI 进度条卡在 0/total 直到结束
        report()
        continue
      }
      downloadQueue.enqueue({
        episodeKey,
        url: chapter.url || '',
      destPath: novelChapterContentPath(site, bookId, bookTitle, chapter.title, chapter.id),
        // run 走 HTTP 抓正文（非主进程二进制下载），token 仅用于队列取消联动
        run: async () => {
          const content = await fetchNovelChapterText(site, bookId, chapter)
          // cancel guard 1: fetch 完成后立刻检查，cancel 后丢弃 content 不写盘
          // （cancel 期间 fetch 不能中断，但结果可以丢弃）
          if (canceled) return 0
          if (!content.trim()) throw new Error('章节正文为空')
          // saveNovelChapter 内部 await writeTextFile 期间 cancel 可能到达，
          // 再次检查避免「检查 → 写盘」之间 cancel 信号丢失留孤儿数据。
          // 注意：这里仍可能有极小窗口（检查通过 → 进入 saveNovelChapter），
          // 单章数据丢失影响有限，整体 cancel 后通常 removeNovelBook 清理目录。
          if (canceled) return 0
          await saveNovelChapter({
            site,
            bookId,
            bookTitle,
            author: opts.author,
            coverUrl: opts.coverUrl,
            chapter,
            content,
          })
          return textBytes(content)
        },
        onDone: () => {
          if (canceled) return
          consecutiveFails = 0
          downloaded++
          finished++
          report()
          maybeFinish()
        },
        onError: (err) => {
          if (canceled) return
          if (err.message === 'cancelled') {
            canceled = true
            store.finishBookDownload(activeKey, 'cancelled')
            resolve({ downloaded, skipped, failed, total, canceled: true, failedChapters })
            return
          }
          consecutiveFails++
          failed++
          failedChapters.push({ title: chapter.title, error: err.message })
          finished++
          // 死源熔断：连续多章全失败说明源已不可用，停掉排队章节并终止整本。
          // 已缓存章节保留（isChapterCached skip 天然支持断点续传）。
          if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
            canceled = true
            downloadQueue.cancel(episodeKey)
            store.finishBookDownload(activeKey, 'failed')
            resolve({
              downloaded, skipped, failed, total,
              canceled: true, stoppedByFailures: true, failedChapters,
            })
            return
          }
          report()
          maybeFinish()
        },
      })
    }

    // 全部章节已缓存/空目录时直接收尾
    maybeFinish()
  })
}

/** 取消整本书的批量缓存（正在运行的章节抓取会在返回后被丢弃）。 */
export function cancelNovelBookDownload(site: string, bookId: string): void {
  const store = useNovelCacheStore()
  downloadQueue.cancel(`novel:${site}:${bookId}`)
  store.finishBookDownload(store.makeBookKey(site, bookId), 'cancelled')
}

// ─── 删除 / 清理 ──────────────────────────────────────────

/** 删除整本书的本地缓存（目录 + store 索引）。 */
export async function removeNovelBook(site: string, bookId: string, title?: string): Promise<void> {
  cancelNovelBookDownload(site, bookId)
  const dir = await findNovelBookDir(site, bookId, title)
  if (dir) await removeDirRecursively(dir).catch(() => {})
  useNovelCacheStore().removeBook(site, bookId)
}

/** 删除单章本地缓存（目录 + store 索引），供 TTL / LRU 清理使用。 */
export async function removeNovelChapter(
  site: string,
  bookId: string,
  chapterId: string,
): Promise<number> {
  const store = useNovelCacheStore()
  const record = store.getChapter(site, bookId, chapterId)
  if (!record) return 0
  const dir = await findNovelChapterDir(site, bookId, chapterId)
  if (dir) {
    try {
      await removeDirRecursively(dir)
    }
    catch {
      // 删除失败时保留索引，避免磁盘仍有效但 UI 消失；下次清理/reconcile 再重试。
      return 0
    }
  }
  store.removeChapter(site, bookId, chapterId)
  return record.bytes
}

/** 清空全部小说缓存。 */
export async function clearNovelCache(): Promise<void> {
  const store = useNovelCacheStore()
  for (const dl of store.activeBooks) {
    downloadQueue.cancel(`novel:${dl.site}:${dl.bookId}`)
  }
  await removeDirRecursively(NOVEL_CACHE_ROOT).catch(() => {})
  store.clear()
}

/** 检查某章是否已缓存（供 UI 展示）。 */
export function isNovelChapterCached(site: string, bookId: string, chapterId: string): boolean {
  return useNovelCacheStore().isChapterCached(site, bookId, chapterId)
}

export { NOVEL_CACHE_ROOT }
