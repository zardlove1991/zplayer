/**
 * 小说 / 漫画阅读缓存维护：TTL + LRU + 孤儿目录清理。
 *
 * 策略计算是纯函数（可单测）；执行器只做目录删除和 store 索引同步。
 * 视频与音乐是用户显式下载，不参与自动清理。
 */
import { listDir, readTextFile, removeDirRecursively } from '@zplayer/shared/video-cache'
import { comicCacheRoot, novelCacheRoot, shortTag } from './cache/paths'
import { isComicCacheMeta, isNovelCacheMeta } from './cache/types'
import { useNovelCacheStore } from '@/stores/novel-cache'
import { useComicCacheStore } from '@/stores/comic-cache'
import { removeComicChapter } from './comic-cache'
import { removeNovelChapter } from './novel-cache'

export interface CacheMaintenancePolicy {
  /** 超过 N 天未访问则清理；0 = 关闭 TTL。 */
  ttlDays: number
  /** 小说 + 漫画合计容量上限；0 = 不限制。 */
  maxBytes: number
}

export interface CacheMaintenanceItem {
  key: string
  mediaType: 'novel' | 'comic'
  site: string
  id: string
  chapterId: string
  bookKey: string
  bytes: number
  updatedAt: number
  lastAccessedAt?: number
}

export interface CacheMaintenanceResult {
  removedCount: number
  removedBytes: number
  removedOrphanDirs: number
}

const CHAPTER_DIR_PATTERN = /\([0-9a-f]{6}\)$/i

export function selectCacheEvictions(
  items: CacheMaintenanceItem[],
  policy: CacheMaintenancePolicy,
  activeBookKeys: Set<string> = new Set(),
  now = Date.now(),
): CacheMaintenanceItem[] {
  const eligible = items.filter(item =>
    item.bytes > 0
    && item.bookKey
    && !activeBookKeys.has(`${item.mediaType}:${item.bookKey}`),
  )
  const evictions = new Set<CacheMaintenanceItem>()
  const cutoff = now - policy.ttlDays * 24 * 60 * 60 * 1000

  if (policy.ttlDays > 0) {
    for (const item of eligible) {
      const accessedAt = item.lastAccessedAt || item.updatedAt
      if (accessedAt < cutoff) evictions.add(item)
    }
  }

  if (policy.maxBytes > 0) {
    let total = eligible.reduce((sum, item) => sum + item.bytes, 0)
    const byAge = eligible
      .slice()
      .sort((a, b) => (a.lastAccessedAt || a.updatedAt) - (b.lastAccessedAt || b.updatedAt))
    for (const item of byAge) {
      if (total <= policy.maxBytes) break
      total -= item.bytes
      evictions.add(item)
    }
  }

  return Array.from(evictions)
}

async function isValidChapterMeta(path: string, mediaType: 'novel' | 'comic'): Promise<boolean> {
  const text = await readTextFile(path).catch(() => null)
  if (!text) return false
  try {
    const meta = JSON.parse(text)
    return mediaType === 'novel' ? isNovelCacheMeta(meta) : isComicCacheMeta(meta)
  }
  catch {
    return false
  }
}

async function cleanRoot(
  root: string,
  mediaType: 'novel' | 'comic',
  activeTags: Set<string>,
): Promise<number> {
  let removed = 0
  const bookNames = await listDir(root).catch(() => [])
  for (const bookName of bookNames) {
    const bookDir = `${root}/${bookName}`
    const children = await listDir(bookDir).catch(() => [])
    const bookTag = bookName.match(CHAPTER_DIR_PATTERN)?.[1]
    const active = !!bookTag && activeTags.has(bookTag)
    if (active) continue

    const chapterNames = children.filter(name => CHAPTER_DIR_PATTERN.test(name))
    if (!children.length || (children.length === 1 && children[0] === 'book.json')) {
      await removeDirRecursively(bookDir).catch(() => {})
      removed++
      continue
    }
    if (!chapterNames.length) continue

    const valid: string[] = []
    const invalid: string[] = []
    for (const name of chapterNames) {
      const isValid = await isValidChapterMeta(`${bookDir}/${name}/_meta.json`, mediaType)
      if (isValid) valid.push(name)
      else invalid.push(name)
    }

    if (!valid.length) {
      await removeDirRecursively(bookDir).catch(() => {})
      removed++
      continue
    }
    for (const name of invalid) {
      await removeDirRecursively(`${bookDir}/${name}`).catch(() => {})
      removed++
    }
  }
  return removed
}

export async function cleanCacheOrphanDirs(): Promise<number> {
  const novelStore = useNovelCacheStore()
  const comicStore = useComicCacheStore()
  const activeTags = new Set<string>()
  for (const item of novelStore.activeBooks) {
    activeTags.add(shortTag(`${item.site}:${item.bookId}`))
  }
  for (const item of comicStore.activeBooks) {
    activeTags.add(shortTag(`${item.site}:${item.comicId}`))
  }
  return await cleanRoot(novelCacheRoot(), 'novel', activeTags)
    + await cleanRoot(comicCacheRoot(), 'comic', activeTags)
}

export async function maintainReadingCaches(policy: CacheMaintenancePolicy): Promise<CacheMaintenanceResult> {
  const novelStore = useNovelCacheStore()
  const comicStore = useComicCacheStore()
  const novelItems: CacheMaintenanceItem[] = Object.values(novelStore.chapters).map(item => ({
    key: `novel:${item.site}:${item.bookId}:${item.chapterId}`,
    mediaType: 'novel',
    site: item.site,
    id: item.bookId,
    chapterId: item.chapterId,
    bookKey: novelStore.makeBookKey(item.site, item.bookId),
    bytes: item.bytes,
    updatedAt: item.updatedAt,
    lastAccessedAt: item.lastAccessedAt,
  }))
  const comicItems: CacheMaintenanceItem[] = Object.values(comicStore.chapters).map(item => ({
    key: `comic:${item.site}:${item.comicId}:${item.chapterId}`,
    mediaType: 'comic',
    site: item.site,
    id: item.comicId,
    chapterId: item.chapterId,
    bookKey: comicStore.makeBookKey(item.site, item.comicId),
    bytes: item.bytes,
    updatedAt: item.updatedAt,
    lastAccessedAt: item.lastAccessedAt,
  }))
  const activeBookKeys = new Set<string>([
    ...novelStore.activeBooks.map(item => `novel:${novelStore.makeBookKey(item.site, item.bookId)}`),
    ...comicStore.activeBooks.map(item => `comic:${comicStore.makeBookKey(item.site, item.comicId)}`),
  ])
  const selected = selectCacheEvictions([...novelItems, ...comicItems], policy, activeBookKeys)

  let removedCount = 0
  let removedBytes = 0
  for (const item of selected) {
    const bytes = item.mediaType === 'novel'
      ? await removeNovelChapter(item.site, item.id, item.chapterId)
      : await removeComicChapter(item.site, item.id, item.chapterId)
    if (bytes > 0) {
      removedCount++
      removedBytes += bytes
    }
  }

  const removedOrphanDirs = await cleanCacheOrphanDirs()
  return { removedCount, removedBytes, removedOrphanDirs }
}
