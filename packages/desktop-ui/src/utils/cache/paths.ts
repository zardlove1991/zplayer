/**
 * 全局缓存路径生成 —— 视频之外的音乐 / 小说 / 漫画统一入口。
 *
 * 目录结构（与视频一致：用户友好优先 + 6 位 hash 防冲突）：
 *
 *   <userData>/zplayer-cache/
 *   ├── music/
 *   │   └── <歌手>/
 *   │       └── <歌名> (<6位hash>)/
 *   │           ├── song.<ext>
 *   │           └── _meta.json
 *   ├── novel/      (Phase 2 落地)
*   │   └── <书名> (<6位hash>)/
*   │       └── <章节名> (<6位hash>)/
*   │           ├── content.txt
 *   │           └── _meta.json
 *   └── comic/      (Phase 3 落地)
 *       └── <漫画名> (<6位hash>)/
 *           └── <章节名>/
 *               ├── pages/00001.jpg
 *               └── _meta.json
 *
 * 所有路径都是相对于 userData/zplayer-cache 的逻辑路径（不包含绝对前缀），
 * 真实 IO 委托主进程 IPC（video-cache/fs.ts）。
 */

import md5 from 'md5'
import type { MusicSong } from '@zplayer/shared/music'
import { cacheRoot, comicCacheRoot, musicCacheRoot, novelCacheRoot, sanitizeFilename } from '@zplayer/shared/video-cache'

export { sanitizeFilename }
// 业务缓存子根改为惰性函数（C11 热修：模块级常量在 import 期调 cacheRoot，早于平台注册）
export { comicCacheRoot, musicCacheRoot, novelCacheRoot } from '@zplayer/shared/video-cache'

/** 6 位 hash 后缀，防同名冲突（跨站同名歌/书很常见）。 */
export function shortTag(id: string): string {
  if (!id) return '______'
  return md5(id).slice(0, 6)
}

// ========== 音乐 ==========

/** 单曲目录：`zplayer-cache/music/<歌手>/<歌名> (<6位hash>)` */
export function musicSongDir(song: Pick<MusicSong, 'id' | 'title' | 'artist'>): string {
  const artist = sanitizeFilename(song.artist || '未知歌手')
  const title = sanitizeFilename(song.title || '未知歌曲')
  return `${musicCacheRoot()}/${artist}/${title} (${shortTag(song.id)})`
}

/** 音频文件路径：`<单曲目录>/song.<ext>` */
export function musicSongFilePath(
  song: Pick<MusicSong, 'id' | 'title' | 'artist'>,
  ext = 'mp3',
): string {
  return `${musicSongDir(song)}/song.${ext}`
}

/** 音乐 _meta.json 路径。 */
export function musicSongMetaPath(song: Pick<MusicSong, 'id' | 'title' | 'artist'>): string {
  return `${musicSongDir(song)}/_meta.json`
}

// ========== 小说（Phase 2） ==========

/** 书目录：`zplayer-cache/novel/<书名> (<6位hash>)` */
export function novelBookDir(site: string, bookId: string, title: string): string {
  return `${novelCacheRoot()}/${sanitizeFilename(title)} (${shortTag(`${site}:${bookId}`)})`
}

/** 章节目录：`<书目录>/<章节名> (<6位hash>)` — hash 防同名章节互相覆盖 */
export function novelChapterDir(
  site: string,
  bookId: string,
  bookTitle: string,
  chapterTitle: string,
  chapterId: string,
): string {
  return `${novelBookDir(site, bookId, bookTitle)}/${sanitizeFilename(chapterTitle)} (${shortTag(chapterId)})`
}

/** 章节 _meta.json 路径。 */
export function novelChapterMetaPath(
  site: string,
  bookId: string,
  bookTitle: string,
  chapterTitle: string,
  chapterId: string,
): string {
  return `${novelChapterDir(site, bookId, bookTitle, chapterTitle, chapterId)}/_meta.json`
}

/** 章节正文本地路径。 */
export function novelChapterContentPath(
  site: string,
  bookId: string,
  bookTitle: string,
  chapterTitle: string,
  chapterId: string,
): string {
  return `${novelChapterDir(site, bookId, bookTitle, chapterTitle, chapterId)}/content.txt`
}

// ========== 漫画（Phase 3） ==========

/** 漫画书目录：`zplayer-cache/comic/<漫画名> (<6位hash>)` */
export function comicBookDir(site: string, comicId: string, title: string): string {
  return `${comicCacheRoot()}/${sanitizeFilename(title)} (${shortTag(`${site}:${comicId}`)})`
}

/** 章节目录：`<漫画目录>/<章节名> (<6位hash>)` */
export function comicChapterDir(
  site: string,
  comicId: string,
  comicTitle: string,
  chapterTitle: string,
  chapterId: string,
): string {
  return `${comicBookDir(site, comicId, comicTitle)}/${sanitizeFilename(chapterTitle)} (${shortTag(chapterId)})`
}

/** 章节 _meta.json 路径。 */
export function comicChapterMetaPath(
  site: string,
  comicId: string,
  comicTitle: string,
  chapterTitle: string,
  chapterId: string,
): string {
  return `${comicChapterDir(site, comicId, comicTitle, chapterTitle, chapterId)}/_meta.json`
}

/** 章节 content.json 路径（记录章节元信息 + 本地图片页序）。 */
export function comicChapterContentPath(
  site: string,
  comicId: string,
  comicTitle: string,
  chapterTitle: string,
  chapterId: string,
): string {
  return `${comicChapterDir(site, comicId, comicTitle, chapterTitle, chapterId)}/content.json`
}

/** 漫画单页路径（5 位零填充）。 */
export function comicPagePath(
  site: string,
  comicId: string,
  comicTitle: string,
  chapterTitle: string,
  chapterId: string,
  index: number,
  ext = 'jpg',
): string {
  return `${comicChapterDir(site, comicId, comicTitle, chapterTitle, chapterId)}/pages/${String(index).padStart(5, '0')}.${ext}`
}
