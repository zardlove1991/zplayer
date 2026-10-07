/**
 * 音乐下载 —— mobile 端（参照 desktop utils/music-download.ts）。
 *
 * 磁盘结构（每首歌一个目录 + _meta.json）：
 *
 *   _doc/zplayer/下载/music/<歌手>/<歌名> (<6位hash>)/
 *       ├── song.<ext>
 *       └── _meta.json          ← MusicCacheMeta，mediaType: 'music'
 *
 * 下载走 cache-video/enqueue.ts 的通用队列（与视频共用并发槽位）；
 * mobile queue 不支持 token，无细粒度进度事件（用 active.status 表示 downloading 即可）。
 *
 * 跟 desktop 差异：
 * - 跳过跨源兜底（mobile 没有 music-download-fallback）
 * - 跳过 migrateMusicLayout（mobile 之前没音乐下载，无旧布局需迁移）
 * - 进度只有 active.status，无 receivedBytes / totalBytes
 */

import type { MusicQuality, MusicSong } from '@zplayer/shared/music'
import type { MusicCacheMeta } from './cache/types'
import { getMusicAdapter } from '@zplayer/shared/music'
import { useMusicDownloadStore } from '@/stores/music-download'
import { enqueueEpisode, ensureDir, readTextFile, removeDirRecursively, writeTextFile } from '@zplayer/shared/video-cache'
// getFileSize/toFileUrl 是移动端专属（file:// 转换 / plus.io 元数据），不进 shared 缝
import { getFileSize, toFileUrl } from './cache-video/fs-adapter'
import {
  musicSongDir,
  musicSongFilePath,
  musicSongMetaPath,
} from './cache/paths'
import { CACHE_META_SCHEMA_VERSION } from './cache/types'

/** 从流 URL 猜测文件扩展名 */
function guessExtension(url: string, source: string): string {
  const lower = url.toLowerCase()
  if (lower.includes('.flac')) return 'flac'
  if (lower.includes('.wav')) return 'wav'
  if (lower.includes('.m4a')) return 'm4a'
  if (lower.includes('.ogg')) return 'ogg'
  if (lower.includes('.mp3')) return 'mp3'
  // 大多数平台默认 mp3；bilibili 可能是 m4a/flac
  if (source === 'bilibili') return 'm4a'
  return 'mp3'
}

/** 构建单曲 _meta.json 内容（磁盘 source of truth）。 */
function buildMusicMeta(params: {
  song: MusicSong
  quality: MusicQuality
  filePath: string
  bytes: number
  streamSource: string
}): MusicCacheMeta {
  const { song, quality, filePath, bytes, streamSource } = params
  const now = Date.now()
  return {
    mediaType: 'music',
    schemaVersion: CACHE_META_SCHEMA_VERSION,
    status: 'completed',
    title: song.title || '未知歌曲',
    subtitle: song.artist,
    coverUrl: song.cover,
    bytes,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    source: song.source,
    songId: song.id,
    artist: song.artist,
    album: song.album,
    duration: song.duration,
    quality,
    filePath,
    streamSource,
  }
}

/**
 * 下载一首歌曲到本地。
 * 流程：adapter.getStreamUrl → enqueueEpisode（通用队列）→ 写 _meta.json → 更新 store
 */
export async function downloadSong(
  song: MusicSong,
  quality: MusicQuality = 'standard',
): Promise<void> {
  if (song.isCollection) {
    uni.showToast({ title: '合集不支持下载', icon: 'warning' })
    return
  }

  const store = useMusicDownloadStore()

  if (store.isDownloaded(song)) {
    uni.showToast({ title: '已下载', icon: 'none' })
    return
  }
  if (store.getActive(song)) {
    uni.showToast({ title: '正在下载中', icon: 'none' })
    return
  }

  const entry = store.startDownload(song)
  const key = entry.key

  try {
    // 1. 取流地址
    let streamUrl = ''
    const adapter = getMusicAdapter(song.source)
    if (adapter) {
      try {
        const url = await adapter.getStreamUrl(song.id, quality)
        if (url) streamUrl = url
      }
      catch { /* 原源失败 */ }
    }

    if (!streamUrl) {
      store.failDownload(key, '无法获取播放地址')
      uni.showToast({ title: '无法获取播放地址', icon: 'none' })
      return
    }

    // 2. 计算路径 + 确保目录存在
    const ext = guessExtension(streamUrl, song.source)
    const localPath = musicSongFilePath(song, ext)
    await ensureDir(musicSongDir(song))

    // 3. 入队下载（与视频共用并发槽位）
    // mobile enqueueEpisode 不支持 token，无法做精确进度；单曲只有 1 个 item，onProgress 无意义
    await enqueueEpisode({
      episodeKey: `music:${key}`,
      items: [{ url: streamUrl, destPath: localPath }],
    })

    // 4. 写 _meta.json
    // 取音频文件实际字节数（plus.io file.size），失败兜底 0
    const bytes = await getFileSize(localPath)
    const meta = buildMusicMeta({
      song,
      quality,
      filePath: localPath,
      bytes,
      streamSource: song.source,
    })
    await writeTextFile(musicSongMetaPath(song), JSON.stringify(meta, null, 2)).catch(() => {})

    // 5. 更新 store
    store.completeDownload(song, localPath, bytes, quality)
    uni.showToast({ title: '下载完成', icon: 'success' })
  }
  catch (e: any) {
    // 失败清理残留目录（幂等）
    await removeDirRecursively(musicSongDir(song))
    store.failDownload(key, e?.message || '下载失败')
    uni.showToast({ title: `下载失败: ${e?.message || '未知错误'}`, icon: 'none' })
  }
}

/** 删除已下载的歌曲目录（含音频 + _meta.json） */
export async function removeDownloadedSong(song: MusicSong): Promise<void> {
  const store = useMusicDownloadStore()
  const entry = store.getDownloaded(song)
  // 不管 store 是否有记录，都尝试清目录（防止孤儿数据）
  await removeDirRecursively(musicSongDir(song))
  if (entry) store.removeDownload(song)
}

/** 获取已下载歌曲的本地播放 URL */
export function getLocalPlayUrl(song: MusicSong): string | null {
  const store = useMusicDownloadStore()
  const entry = store.getDownloaded(song)
  if (!entry) return null
  return toFileUrl(entry.localPath)
}

/**
 * 检查本地文件是否仍然存在。
 * mobile 没有 fileExists API，改用 readTextFile(metaPath) 判断（meta 在音频旁）。
 * 精确完整性由下次启动 reconcile 时主进程扫盘兜底。
 */
export async function isLocalFileIntact(song: MusicSong): Promise<boolean> {
  const store = useMusicDownloadStore()
  const entry = store.getDownloaded(song)
  if (!entry) return false
  try {
    // meta 存在即认为音频还在（meta 跟音频同目录同时写入）
    const metaContent = await readTextFile(musicSongMetaPath(song))
    return metaContent != null
  }
  catch {
    return false
  }
}

export { musicCacheRoot } from './cache/paths'
export { QUALITY_LABEL } from '@zplayer/shared/music'
export type { MusicQuality } from '@zplayer/shared/music'
