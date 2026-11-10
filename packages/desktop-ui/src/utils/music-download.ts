/**
 * 音乐下载 —— 基于全局缓存统一布局（utils/cache）。
 *
 * 磁盘结构（每首歌一个目录 + _meta.json）：
 *
 *   zplayer-cache/music/<歌手>/<歌名> (<6位hash>)/
 *       ├── song.<ext>
 *       └── _meta.json          ← MusicCacheMeta，mediaType: 'music'
 *
 * 下载走通用 downloadQueue（@zplayer/shared/video-cache），与视频共用并发槽位；
 * 通过显式 token 关联主进程进度事件（与视频模块同一套 IPC）。
 */

import type { MusicSong, MusicQuality } from '@zplayer/shared/music'
import { getMusicAdapter } from '@zplayer/shared/music'
import {
  ensureDir,
  enqueueEpisode,
  fileExists,
  listDir,
  readTextFile,
  removeDirRecursively,
  writeTextFile,
} from '@zplayer/shared/video-cache'
// moveFile/toFileUrl 是桌面专属（zplayer-cache:// 协议 / 主进程 rename），不进 shared 缝
import { moveFile, toFileUrl } from './video-cache/fs-adapter'
import {
  musicCacheRoot,
  musicSongDir,
  musicSongFilePath,
  musicSongMetaPath,
} from './cache/paths'
import { CACHE_META_SCHEMA_VERSION } from './cache/types'
import type { MusicCacheMeta } from './cache/types'
import { useMusicDownloadStore } from '@/stores/music-download'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { getDesktopPlatform } from '@/platform/current'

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
  let offProgress: (() => void) | null = null
  const progressHandler = (payload: { token: string, received: number, total: number }) => {
    if (payload.token !== dlToken) return
    store.updateProgress(key, payload.received, payload.total)
  }
  // P4：videoCache 桥双壳可用（Tauri legacy.on 对该事件真订阅）——进度条不再恒 0%
  if (getDesktopPlatform().capabilities.videoCache || getDesktopPlatform().capabilities.legacyServices) {
    offProgress = getDesktopPlatform().legacy.on('zplayer-cache:download-progress', progressHandler)
  }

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

    // 2. 计算路径 + 确保目录存在
    const ext = guessExtension(streamUrl, effectiveSong.source)
    const localPath = musicSongFilePath(song, ext)
    await ensureDir(musicSongDir(song))

    // 3. 入队下载（与视频共用并发槽位，显式 token 关联进度事件）
    const { cachedBytes } = await enqueueEpisode({
      episodeKey: `music:${key}`,
      items: [{ url: streamUrl, destPath: localPath }],
      token: dlToken,
      // 单曲可能几十 MB（flac），主进程超时是固定时长而非空闲超时，给足 120s
      timeoutMs: 120_000,
    })

    if (cachedBytes <= 0) {
      store.failDownload(key, '下载文件为空')
      await removeDirRecursively(musicSongDir(song)).catch(() => {})
      showToast({ title: '下载失败：文件为空', icon: 'error' })
      return
    }

    // 4. 写 _meta.json
    const meta = buildMusicMeta({
      song,
      quality,
      filePath: localPath,
      bytes: cachedBytes,
      streamSource: effectiveSong.source,
    })
    await writeTextFile(musicSongMetaPath(song), JSON.stringify(meta, null, 2)).catch(() => {})

    // 5. 更新 store
    store.completeDownload(song, localPath, cachedBytes, quality)
    showToast({ title: '下载完成', icon: 'success' })
  } catch (e: any) {
    // 失败清理残留目录（幂等）
    await removeDirRecursively(musicSongDir(song)).catch(() => {})
    store.failDownload(key, e.message || '下载失败')
    showToast({ title: `下载失败: ${e.message || '未知错误'}`, icon: 'error' })
  } finally {
    // 清理进度事件监听
    offProgress?.()
  }
}

/** 删除已下载的歌曲目录（含音频 + _meta.json） */
export async function removeDownloadedSong(song: MusicSong): Promise<void> {
  const store = useMusicDownloadStore()
  const entry = store.getDownloaded(song)
  if (!entry) return

  // 新布局：整目录删除（音频 + _meta.json）
  const newDir = musicSongDir(song)
  await removeDirRecursively(newDir).catch(() => {})

  // 兜底：store 记录的路径不在新目录内（旧平铺布局 / 迁移前残留），
  // 把旧音频文件 + sidecar 一并清掉，避免磁盘孤儿。
  const slash = entry.localPath.lastIndexOf('/')
  const parent = slash >= 0 ? entry.localPath.slice(0, slash) : ''
  if (parent !== newDir) {
    await removeDirRecursively(entry.localPath).catch(() => {})
    await removeDirRecursively(`${entry.localPath}.meta.json`).catch(() => {})
  }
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

/**
 * 迁移旧版音乐缓存布局（v0）到全局统一布局（v1）。
 *
 * 旧布局：zplayer-cache/music/<歌手>/<歌名> (<6位hash>).<ext>
 *         + 同名 .meta.json sidecar（无 mediaType）
 * 新布局：zplayer-cache/music/<歌手>/<歌名> (<6位hash>)/song.<ext> + _meta.json
 *
 * 幂等：目标 _meta.json 已存在则跳过；无匹配音频的 sidecar 跳过。
 * 全程 try/catch 兜底，失败不阻塞启动。
 */
export async function migrateMusicLayout(): Promise<void> {
  try {
    const artistDirs = await listDir(musicCacheRoot())
    for (const artistDir of artistDirs) {
      const artistPath = `${musicCacheRoot()}/${artistDir}`
      let names: string[]
      try {
        names = await listDir(artistPath)
      } catch {
        continue
      }
      const handledBases = new Set<string>()
      for (const name of names) {
        if (!name.endsWith('.meta.json')) continue
        const base = name.slice(0, -'.meta.json'.length)
        // 先标记再处理：单个文件失败只跳过它，不中断整批迁移
        if (handledBases.has(base)) continue
        handledBases.add(base)

        try {
          const oldMetaPath = `${artistPath}/${name}`
          let oldMeta: any
          try {
            oldMeta = JSON.parse((await readTextFile(oldMetaPath)) || 'null')
          } catch {
            oldMeta = null
          }
          if (!oldMeta || !oldMeta.songId) continue

          // 在旧目录里找同 base 的音频文件（.mp3/.flac/.m4a 等）
          const audioName = names.find(n => n.startsWith(`${base}.`) && !n.endsWith('.meta.json'))
          if (!audioName) continue

          const song = {
            id: oldMeta.songId,
            source: oldMeta.source || 'unknown',
            title: oldMeta.title || '未知歌曲',
            artist: oldMeta.artist || '未知歌手',
            album: oldMeta.album,
            cover: oldMeta.cover,
            duration: oldMeta.duration,
          } as MusicSong

          const newDir = musicSongDir(song)
          const newMetaPath = musicSongMetaPath(song)
          // 幂等：目标已迁移过则跳过
          if (await fileExists(newMetaPath)) continue

          const extMatch = /\.([a-z0-9]+)$/i.exec(audioName)
          const ext = extMatch ? extMatch[1].toLowerCase() : 'mp3'
          const newSongFile = musicSongFilePath(song, ext)

          await ensureDir(newDir)
          // 自愈：上次迁移可能已移动音频但 meta 写入失败（幂等重跑）
          if (!(await fileExists(newSongFile))) {
            await moveFile(`${artistPath}/${audioName}`, newSongFile)
          }

          const now = Date.now()
          const newMeta: MusicCacheMeta = {
            mediaType: 'music',
            schemaVersion: CACHE_META_SCHEMA_VERSION,
            status: 'completed',
            title: oldMeta.title || song.title,
            subtitle: oldMeta.artist,
            coverUrl: oldMeta.cover,
            bytes: oldMeta.fileSize ?? 0,
            startedAt: oldMeta.downloadedAt ?? now,
            completedAt: oldMeta.downloadedAt ?? now,
            updatedAt: now,
            source: oldMeta.source || song.source,
            songId: song.id,
            artist: oldMeta.artist,
            album: oldMeta.album,
            duration: oldMeta.duration,
            quality: oldMeta.quality || 'standard',
            filePath: newSongFile,
            streamSource: oldMeta.streamSource,
          }
          await writeTextFile(newMetaPath, JSON.stringify(newMeta, null, 2)).catch(() => {})
          // 删除旧 sidecar
          await removeDirRecursively(oldMetaPath).catch(() => {})
          console.log(`[music-cache] migrate ${oldMetaPath} -> ${newDir}`)
        } catch (e) {
          console.warn(`[music-cache] migrate ${name} failed: `, e)
        }
      }

      // 歌手目录已空则删除
      try {
        const rest = await listDir(artistPath)
        if (rest.length === 0) {
          await removeDirRecursively(artistPath).catch(() => {})
        }
      } catch { /* 目录可能已被并发删除 */ }
    }
  } catch (e) {
    console.warn('[music-cache] migrateMusicLayout failed:', e)
  }
}

export { musicCacheRoot }
export { QUALITY_LABEL } from '@zplayer/shared/music'
export type { MusicQuality } from '@zplayer/shared/music'
