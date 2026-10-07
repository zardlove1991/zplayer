/**
 * 漫画缓存 —— 章节级图片落盘 + 离线阅读。
 *
 * 每章一个目录：
 *   comic/<漫画名> (<hash>)/<章节名> (<hash>)/
 *     ├── content.json  // 章节元信息 + 本地图片页序
 *     ├── pages/00001.jpg
 *     └── _meta.json
 *
 * 批量下载以章节为队列 job（同一本书共用 episodeKey，可整本取消）；
 * 图片逐页下载并持续写 partial meta，重试/续下时已存在图片会跳过。
 */
import {
  getComicChapterContent,
  type ComicBook,
  type ComicChapter,
  type ComicChapterContent,
  type ComicPage,
} from '@zplayer/shared/comic'
import {
  downloadBinary,
  downloadQueue,
  ensureDir,
  fileExists,
  listDir,
  readTextFile,
  removeDirRecursively,
  writeTextFile,
} from '@zplayer/shared/video-cache'
// toFileUrl 是桌面专属（zplayer-cache:// 协议），不进 shared 缝
import { toFileUrl } from './video-cache/fs-adapter'
import {
  comicCacheRoot,
  comicBookDir,
  comicChapterContentPath,
  comicChapterDir,
  comicChapterMetaPath,
  comicPagePath,
  shortTag,
} from './cache/paths'
import { CACHE_META_SCHEMA_VERSION } from './cache/types'
import type { ComicCacheMeta } from './cache/types'
import { useComicCacheStore } from '@/stores/comic-cache'

export interface ComicCacheCatalog {
  book: ComicBook
  chapters: ComicChapter[]
}

export interface CacheComicChapterResult {
  status: 'cached' | 'downloaded' | 'error' | 'cancelled'
  error?: string
}

export interface DownloadComicBookOptions {
  site: string
  comicId: string
  comicTitle: string
  author?: string
  coverUrl?: string
  chapters: ComicChapter[]
  catalog?: ComicBook
  /** 写入离线 book.json 的完整目录。缺省用本次 chapters，续下场景必须传完整目录。 */
  catalogChapters?: ComicChapter[]
  onProgress?: (done: number, total: number, failed: number) => void
}

export interface DownloadComicBookResult {
  downloaded: number
  skipped: number
  failed: number
  total: number
  canceled: boolean
  failedChapters: Array<{ title: string, error: string }>
}

interface ChapterDownloadContext {
  site: string
  comicId: string
  comicTitle: string
  author?: string
  coverUrl?: string
  chapter: ComicChapter
  token: string
}

function imageExt(url: string): string {
  const match = /\.([a-z0-9]{3,5})(?:[?#]|$)/i.exec(url.split('/').pop() || '')
  const ext = match?.[1]?.toLowerCase()
  return ext === 'png' || ext === 'webp' || ext === 'gif' || ext === 'jpeg' ? ext : 'jpg'
}

function buildMeta(
  ctx: Pick<ChapterDownloadContext, 'site' | 'comicId' | 'comicTitle' | 'author' | 'coverUrl' | 'chapter'>,
  chapter: ComicChapter,
  pageCount: number,
  bytes: number,
  status: ComicCacheMeta['status'],
): ComicCacheMeta {
  const now = Date.now()
  return {
    mediaType: 'comic',
    schemaVersion: CACHE_META_SCHEMA_VERSION,
    status,
    title: chapter.title || '未知章节',
    subtitle: ctx.comicTitle,
    coverUrl: ctx.coverUrl,
    bytes,
    startedAt: now,
    completedAt: status === 'completed' ? now : undefined,
    updatedAt: now,
    lastAccessedAt: now,
    site: ctx.site,
    comicId: ctx.comicId,
    chapterId: ctx.chapter.id,
    author: ctx.author,
    pageCount,
  }
}

async function findComicBookDir(site: string, comicId: string, title?: string): Promise<string | null> {
  if (title) return comicBookDir(site, comicId, title)
  try {
    const tag = shortTag(`${site}:${comicId}`)
    const names = await listDir(comicCacheRoot())
    const hit = names.find(name => name.endsWith(`(${tag})`))
    return hit ? `${comicCacheRoot()}/${hit}` : null
  }
  catch {
    return null
  }
}

async function findComicChapterDir(
  site: string,
  comicId: string,
  comicTitle: string | undefined,
  chapterId: string,
): Promise<string | null> {
  const bookDir = await findComicBookDir(site, comicId, comicTitle)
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

async function writePartialMeta(meta: ComicCacheMeta, metaPath: string): Promise<void> {
  await writeTextFile(metaPath, JSON.stringify(meta, null, 2)).catch(error => {
    console.warn('[comic-cache] write partial meta failed:', error)
  })
}

async function downloadChapter(ctx: ChapterDownloadContext): Promise<number> {
  const content = await getComicChapterContent(ctx.site, ctx.comicId, ctx.chapter.id)
  if (!content.pages.length) throw new Error('章节没有可缓存图片')

  const chapter = { ...content.chapter, id: ctx.chapter.id, title: content.chapter.title || ctx.chapter.title }
  const paths = {
    dir: comicChapterDir(ctx.site, ctx.comicId, ctx.comicTitle, chapter.title, chapter.id),
    meta: comicChapterMetaPath(ctx.site, ctx.comicId, ctx.comicTitle, chapter.title, chapter.id),
    content: comicChapterContentPath(ctx.site, ctx.comicId, ctx.comicTitle, chapter.title, chapter.id),
  }
  await ensureDir(`${paths.dir}/pages`)

  const oldMetaText = await readTextFile(paths.meta).catch(() => null)
  let bytes = 0
  if (oldMetaText) {
    try {
      bytes = (JSON.parse(oldMetaText) as ComicCacheMeta).bytes ?? 0
    }
    catch { /* 损坏 meta 时从新下载图片重新累计 */ }
  }

  const localPages: ComicPage[] = []
  for (const page of content.pages) {
    const ext = imageExt(page.url)
    const dest = comicPagePath(ctx.site, ctx.comicId, ctx.comicTitle, chapter.title, chapter.id, page.index, ext)
    if (!(await fileExists(dest))) {
      bytes += await downloadBinary(page.url, dest, 60000, ctx.token)
      await writePartialMeta(
        buildMeta(ctx, chapter, content.pages.length, bytes, 'partial'),
        paths.meta,
      )
    }
    localPages.push({ index: page.index, url: toFileUrl(dest) })
  }

  await writeTextFile(paths.content, JSON.stringify({ chapter, pages: localPages }, null, 2))
  const meta = buildMeta(ctx, chapter, localPages.length, bytes, 'completed')
  await writeTextFile(paths.meta, JSON.stringify(meta, null, 2))
  useComicCacheStore().upsertChapter(meta)
  return bytes
}

/** 写书目录，供离线打开时还原完整目录。 */
export async function saveComicBookCatalog(catalog: ComicCacheCatalog): Promise<void> {
  try {
    const dir = comicBookDir(catalog.book.site, catalog.book.bookId, catalog.book.title)
    await ensureDir(dir)
    await writeTextFile(`${dir}/book.json`, JSON.stringify(catalog, null, 2))
  }
  catch (error) {
    console.warn('[comic-cache] save catalog failed:', error)
  }
}

/** 读离线书目录（未缓存 / 损坏返回 null）。 */
export async function readComicBookCatalog(
  site: string,
  comicId: string,
  title?: string,
): Promise<ComicCacheCatalog | null> {
  const dir = await findComicBookDir(site, comicId, title)
  if (!dir) return null
  const text = await readTextFile(`${dir}/book.json`).catch(() => null)
  if (!text) return null
  try {
    return JSON.parse(text) as ComicCacheCatalog
  }
  catch {
    return null
  }
}

/** 读本地章节（未缓存返回 null）。命中时刷新访问时间。 */
export async function readCachedComicChapter(
  site: string,
  comicId: string,
  comicTitle: string | undefined,
  chapterId: string,
): Promise<ComicChapterContent | null> {
  const store = useComicCacheStore()
  const record = store.getChapter(site, comicId, chapterId)
  const dir = await findComicChapterDir(site, comicId, comicTitle || record?.comicTitle, chapterId)
  if (!dir) return null
  const text = await readTextFile(`${dir}/content.json`).catch(() => null)
  if (!text) return null
  try {
    const parsed = JSON.parse(text) as ComicChapterContent
    if (!parsed.chapter || !Array.isArray(parsed.pages)) return null
    store.touchChapter(site, comicId, chapterId)
    const metaPath = `${dir}/_meta.json`
    const metaText = await readTextFile(metaPath).catch(() => null)
    if (metaText) {
      try {
        const meta = JSON.parse(metaText) as ComicCacheMeta
        meta.lastAccessedAt = Date.now()
        meta.updatedAt = Date.now()
        await writeTextFile(metaPath, JSON.stringify(meta, null, 2)).catch(() => {})
      }
      catch { /* 忽略损坏 meta */ }
    }
    return parsed
  }
  catch {
    return null
  }
}

async function downloadChapters(opts: DownloadComicBookOptions): Promise<DownloadComicBookResult> {
  const store = useComicCacheStore()
  const { site, comicId, comicTitle, chapters } = opts
  const episodeKey = `comic:${site}:${comicId}`
  downloadQueue.clearCancellation(episodeKey)
  const activeKey = store.startBookDownload({ site, comicId, title: comicTitle }, chapters.length)
  if (opts.catalog) {
    void saveComicBookCatalog({ book: opts.catalog, chapters: opts.catalogChapters ?? chapters })
  }

  return await new Promise<DownloadComicBookResult>((resolve) => {
    let downloaded = 0
    let skipped = 0
    let failed = 0
    let finished = 0
    let canceled = false
    const failedChapters: Array<{ title: string, error: string }> = []
    const total = chapters.length

    const report = () => {
      store.updateBookProgress(activeKey, downloaded + skipped, failed)
      opts.onProgress?.(downloaded + skipped, total, failed)
    }

    const maybeFinish = () => {
      if (finished !== total || canceled) return
      store.finishBookDownload(activeKey, failed > 0 ? 'failed' : 'completed')
      resolve({ downloaded, skipped, failed, total, canceled: false, failedChapters })
    }

    for (const chapter of chapters) {
      if (store.isChapterCached(site, comicId, chapter.id)) {
        skipped++
        finished++
        report()
        continue
      }

      downloadQueue.enqueue({
        episodeKey,
        url: '',
        destPath: '',
        run: async ({ token }) => downloadChapter({
          site,
          comicId,
          comicTitle,
          author: opts.author,
          coverUrl: opts.coverUrl,
          chapter,
          token,
        }),
        onDone: () => {
          if (canceled) return
          downloaded++
          finished++
          report()
          maybeFinish()
        },
        onError: (error) => {
          if (canceled) return
          if (error.message === 'cancelled') {
            canceled = true
            store.finishBookDownload(activeKey, 'cancelled')
            resolve({ downloaded, skipped, failed, total, canceled: true, failedChapters })
            return
          }
          failed++
          failedChapters.push({ title: chapter.title, error: error.message })
          finished++
          report()
          maybeFinish()
        },
      })
    }

    maybeFinish()
  })
}

/** 批量缓存漫画目录（通常传当前分组完整章节）。 */
export function downloadComicBook(opts: DownloadComicBookOptions): Promise<DownloadComicBookResult> {
  return downloadChapters(opts)
}

/** 缓存单个章节（阅读器“缓存本章”）。 */
export async function cacheComicChapter(params: {
  site: string
  comicId: string
  comicTitle: string
  author?: string
  coverUrl?: string
  chapter: ComicChapter
  catalog?: ComicCacheCatalog
}): Promise<CacheComicChapterResult> {
  const store = useComicCacheStore()
  if (store.isChapterCached(params.site, params.comicId, params.chapter.id)) {
    return { status: 'cached' }
  }
  if (params.catalog) await saveComicBookCatalog(params.catalog)
  const result = await downloadChapters({
    site: params.site,
    comicId: params.comicId,
    comicTitle: params.comicTitle,
    author: params.author,
    coverUrl: params.coverUrl,
    chapters: [params.chapter],
  })
  if (result.canceled) return { status: 'cancelled' }
  if (result.failed) {
    return { status: 'error', error: result.failedChapters[0]?.error || '章节缓存失败' }
  }
  return { status: result.downloaded ? 'downloaded' : 'cached' }
}

export function cancelComicBookDownload(site: string, comicId: string): void {
  const store = useComicCacheStore()
  downloadQueue.cancel(`comic:${site}:${comicId}`)
  store.finishBookDownload(store.makeBookKey(site, comicId), 'cancelled')
}

export async function removeComicBook(site: string, comicId: string, title?: string): Promise<void> {
  cancelComicBookDownload(site, comicId)
  const dir = await findComicBookDir(site, comicId, title)
  if (dir) await removeDirRecursively(dir).catch(() => {})
  useComicCacheStore().removeBook(site, comicId)
}

/** 删除单章本地缓存（目录 + store 索引），供 TTL / LRU 清理使用。 */
export async function removeComicChapter(
  site: string,
  comicId: string,
  chapterId: string,
): Promise<number> {
  const store = useComicCacheStore()
  const record = store.getChapter(site, comicId, chapterId)
  if (!record) return 0
  const dir = await findComicChapterDir(site, comicId, record.comicTitle, chapterId)
  if (dir) {
    try {
      await removeDirRecursively(dir)
    }
    catch {
      // 删除失败时保留索引，避免磁盘仍有效但 UI 消失；下次清理/reconcile 再重试。
      return 0
    }
  }
  store.removeChapter(site, comicId, chapterId)
  return record.bytes
}

export async function clearComicCache(): Promise<void> {
  const store = useComicCacheStore()
  for (const download of store.activeBooks) {
    downloadQueue.cancel(`comic:${download.site}:${download.comicId}`)
  }
  await removeDirRecursively(comicCacheRoot()).catch(() => {})
  store.clear()
}

export function isComicChapterCached(site: string, comicId: string, chapterId: string): boolean {
  return useComicCacheStore().isChapterCached(site, comicId, chapterId)
}

export { comicCacheRoot }
