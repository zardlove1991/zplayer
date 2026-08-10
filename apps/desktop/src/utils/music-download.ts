import md5 from 'md5'
import type { MusicSong, MusicQuality } from '@zplayer/shared/music'
import { getMusicAdapter } from '@zplayer/shared/music'
import {
  downloadBinary,
  ensureDir,
  removeDirRecursively,
  fileExists,
  toFileUrl,
  writeTextFile,
} from './video-cache/fs'
import { useMusicDownloadStore } from '@/stores/music-download'
import { showToast } from '@/uni-shim/ui'

const MUSIC_CACHE_ROOT = 'zplayer-cache/music'

function sanitize(name: string): string {
  const trimmed = (name || '').trim()
  if (!trimmed) return 'unknown'
  return trimmed.replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_').slice(0, 60)
}

/** 6 位 hash 后缀防同名冲突 */
function shortTag(id: string): string {
  if (!id) return '000000'
  return md5(id).slice(0, 6)
}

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

/** 生成歌曲本地逻辑路径：zplayer-cache/music/<artist>/<title> (<hash>).<ext> */
export function songLocalPath(song: MusicSong, ext = 'mp3'): string {
  const artist = sanitize(song.artist || '未知歌手')
  const title = sanitize(song.title || '未知歌曲')
  const tag = shortTag(song.id)
  return `${MUSIC_CACHE_ROOT}/${artist}/${title} (${tag}).${ext}`
}

/** 歌曲元数据本地路径 */
function songMetaPath(song: MusicSong): string {
  const artist = sanitize(song.artist || '未知歌手')
  const title = sanitize(song.title || '未知歌曲')
  const tag = shortTag(song.id)
  return `${MUSIC_CACHE_ROOT}/${artist}/${title} (${tag}).meta.json`
}

/**
 * 下载一首歌曲到本地。
 * 流程：adapter.getStreamUrl → downloadBinary → 保存 meta.json → 更新 store
 */
export async function downloadSong(
  song: MusicSong,
  quality: MusicQuality = 'standard',
): Promise<void> {
  if (song.isCollection) {
    showToast({ title: '合集不支持下载', icon: 'warning' })
    return
  }

  const store = useMusicDownloadStore()

  // 已下载 → 跳过
  if (store.isDownloaded(song)) {
    showToast({ title: '已下载', icon: 'info' })
    return
  }
  // 正在下载 → 跳过
  if (store.getActive(song)) {
    showToast({ title: '正在下载中', icon: 'info' })
    return
  }

  const entry = store.startDownload(song)
  const key = entry.key

 // P0: 下载进度 — 用唯一 token 关联主进程进度事件
 const dlToken = `music-${key}-${Date.now()}`
 const api = (window as any).electronAPI
  let offProgress: (() => void) | null = null
  const progressHandler = (payload: { token: string, received: number, total: number }) => {
    if (payload.token !== dlToken) return
    store.updateProgress(key, payload.received, payload.total)
  }
  if (api?.on) offProgress = api.on('zplayer-cache:download-progress', progressHandler)

  try {
    // 1. 取流地址（原源 → 跨源兜底）
    let streamUrl = ''
    const adapter = getMusicAdapter(song.source)
    if (adapter) {
      try {
        const url = await adapter.getStreamUrl(song.id, quality)
        if (url) streamUrl = url
      } catch { /* fall through to cross-source */ }
    }

    // 原源失败 → 跨源换源
    let effectiveSong = song
    if (!streamUrl) {
      const { tryCrossSourceForDownload } = await import('./music-download-fallback')
      const fallback = await tryCrossSourceForDownload(song, quality)
      if (fallback) {
        streamUrl = fallback.url
        effectiveSong = { ...fallback.song }
      }
    }

    if (!streamUrl) {
      store.failDownload(key, '无法获取播放地址')
      showToast({ title: '无法获取播放地址', icon: 'error' })
      return
    }

    // 2. 下载到本地
    const ext = guessExtension(streamUrl, effectiveSong.source)
    const localPath = songLocalPath(song, ext)

    // 确保目录存在
    const dir = localPath.substring(0, localPath.lastIndexOf('/'))
    await ensureDir(dir)

    // 用 effectiveSong 的 source + id 去下载，但元数据用原 song
    // （用户看到的是原 song 信息）
    const bytes = await downloadBinary(streamUrl, localPath, 60000, dlToken)

    if (bytes <= 0) {
      store.failDownload(key, '下载文件为空')
      await removeDirRecursively(localPath).catch(() => {})
      showToast({ title: '下载失败：文件为空', icon: 'error' })
      return
    }

    // 3. 写元数据 JSON
    const meta = {
      source: song.source,
      songId: song.id,
      title: song.title,
      artist: song.artist,
      album: song.album,
      cover: song.cover,
      duration: song.duration,
      quality,
      downloadedAt: Date.now(),
      fileSize: bytes,
      streamSource: effectiveSong.source,
    }
    await writeTextFile(songMetaPath(song), JSON.stringify(meta, null, 2)).catch(() => {})

    // 4. 更新 store
    store.completeDownload(song, localPath, bytes, quality)
    showToast({ title: '下载完成', icon: 'success' })
  } catch (e: any) {
    store.failDownload(key, e.message || '下载失败')
    showToast({ title: `下载失败: ${e.message || '未知错误'}`, icon: 'error' })
 } finally {
   // 清理进度事件监听
    offProgress?.()
 }
}

/** 删除已下载的歌曲文件 + 元数据 */
export async function removeDownloadedSong(song: MusicSong): Promise<void> {
  const store = useMusicDownloadStore()
  const entry = store.getDownloaded(song)
  if (!entry) return

  // 删音频文件
  await removeDirRecursively(entry.localPath).catch(() => {})
  // 删元数据
  await removeDirRecursively(songMetaPath(song)).catch(() => {})
  // 更新 store
  store.removeDownload(song)
}

/** 获取已下载歌曲的本地播放 URL */
export function getLocalPlayUrl(song: MusicSong): string | null {
  const store = useMusicDownloadStore()
  const entry = store.getDownloaded(song)
  if (!entry) return null
  return toFileUrl(entry.localPath)
}

/** 检查本地文件是否仍然存在 */
export async function isLocalFileIntact(song: MusicSong): Promise<boolean> {
  const store = useMusicDownloadStore()
  const entry = store.getDownloaded(song)
  if (!entry) return false
  try {
    return await fileExists(entry.localPath)
  } catch {
    return false
  }
}

export { MUSIC_CACHE_ROOT }
export { QUALITY_LABEL } from '@zplayer/shared/music'
export type { MusicQuality } from '@zplayer/shared/music'
