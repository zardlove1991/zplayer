/**
 * 全局缓存统一类型 —— 存储层协议（磁盘 source of truth）。
 *
 * 所有类型的缓存单元 = 一个目录 + 一个 `_meta.json`：
 * - mediaType 区分视频 / 音乐 / 小说 / 漫画
 * - 主进程 scan-metas 已能递归读取全部 `_meta.json`，零改动即可全局重建索引
 *
 * 视频沿用 `@zplayer/shared/video-cache` 的 EpisodeMeta（缺省 mediaType 视为 'video'），
 * 不强制改造成本类型，保持向后兼容。
 */

import type { MusicQuality } from '@zplayer/shared/music'

export type CacheMediaType = 'video' | 'music' | 'novel' | 'comic'

export type CacheMetaStatus = 'downloading' | 'completed' | 'failed' | 'partial'

/** 统一 _meta.json 基字段。 */
export interface CacheMetaBase {
  mediaType: CacheMediaType
  schemaVersion: number
  status: CacheMetaStatus
  /** 主标题：剧名 / 歌名 / 书名 */
  title: string
  /** 副标题：歌手 / 作者 / 章节名 */
  subtitle?: string
  coverUrl?: string
  bytes?: number
  startedAt: number
  completedAt?: number
  updatedAt: number
  lastAccessedAt?: number
  error?: string
}

/** 音乐缓存元数据。 */
export interface MusicCacheMeta extends CacheMetaBase {
  mediaType: 'music'
  source: string
  songId: string
  artist?: string
  album?: string
  duration?: number
  quality: MusicQuality
  /** 音频文件相对 zplayer-cache 的逻辑路径。 */
  filePath: string
  /** 实际下载来源（跨源换源后可能与 source 不同）。 */
  streamSource?: string
}

/** 小说缓存元数据（Phase 2 落地）。 */
export interface NovelCacheMeta extends CacheMetaBase {
  mediaType: 'novel'
  site: string
  bookId: string
  /** 章节 ID（每个缓存单元 = 一章）。 */
  chapterId: string
  author?: string
  /** 已缓存章节数。 */
  chapterCount?: number
}

/** 漫画缓存元数据（Phase 3 落地）。 */
export interface ComicCacheMeta extends CacheMetaBase {
  mediaType: 'comic'
  site: string
  comicId: string
  /** 章节 ID（每个缓存单元 = 一章）。 */
  chapterId: string
  author?: string
  /** 章节页数。 */
  pageCount?: number
}

export type CacheMeta = MusicCacheMeta | NovelCacheMeta | ComicCacheMeta

/** 统一 _meta.json schema 版本。 */
export const CACHE_META_SCHEMA_VERSION = 1

export function isMusicCacheMeta(meta: unknown): meta is MusicCacheMeta {
  return !!meta && typeof meta === 'object' && (meta as { mediaType?: unknown }).mediaType === 'music'
}

function hasCacheIdentity(
  meta: unknown,
  keys: Array<'site' | 'bookId' | 'comicId' | 'chapterId'>,
): boolean {
  if (!meta || typeof meta !== 'object') return false
  const record = meta as Record<string, unknown>
  return keys.every(key => typeof record[key] === 'string' && record[key].length > 0)
}

/** 小说缓存元数据守卫（scan-metas 过滤用）。 */
export function isNovelCacheMeta(meta: unknown): meta is NovelCacheMeta {
  return !!meta
    && typeof meta === 'object'
    && (meta as { mediaType?: unknown }).mediaType === 'novel'
    && hasCacheIdentity(meta, ['site', 'bookId', 'chapterId'])
    && typeof (meta as { updatedAt?: unknown }).updatedAt === 'number'
}

/** 漫画缓存元数据守卫（scan-metas 过滤用）。 */
export function isComicCacheMeta(meta: unknown): meta is ComicCacheMeta {
  return !!meta
    && typeof meta === 'object'
    && (meta as { mediaType?: unknown }).mediaType === 'comic'
    && hasCacheIdentity(meta, ['site', 'comicId', 'chapterId'])
    && typeof (meta as { updatedAt?: unknown }).updatedAt === 'number'
}
