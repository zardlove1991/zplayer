/**
 * 整剧封面下载 + 并发去重 —— 桌面端实现。
 *
 * 与移动端同构：一剧共用 <showDir>/_cover.jpg，同 (siteId, videoId) 并发只发一次
 * HTTP。桌面端 IO 走主进程 IPC（fs.ts），文件系统没有 plus.io quirk，
 * downloadBinary 直接可用。
 */

import { downloadBinary, ensureDir, fileExists } from './fs'
import { showCoverPath } from '@zplayer/shared/video-cache'

/** in-flight Promise 缓存。key = `${siteId}::${videoId}`（剧级）。 */
const coverDownloadInFlight = new Map<string, Promise<void>>()

/**
 * 下载整剧封面到 `<showDir>/_cover.jpg`，并发去重。
 * @returns 永远 resolve（错误吞掉）。picUrl 为空时立即 resolve。
 */
export async function downloadShowCover(
  siteId: string,
  videoId: string,
  videoName: string,
  picUrl: string | undefined,
): Promise<void> {
  if (!picUrl) return
  const key = `${siteId}::${videoId}`
  const existing = coverDownloadInFlight.get(key)
  if (existing) return existing

  const destPath = showCoverPath(videoName, videoId)
  const destParent = destPath.replace(/\/[^/]+$/, '')
  const p = (async () => {
    try {
      await ensureDir(destParent)
      await downloadBinary(picUrl, destPath, 30000, `cover-${key}`)
      console.log(`[cache-cover] ${key} 封面下载成功 → ${destPath}`)
    }
    catch (e) {
      console.warn(`[cache-cover] ${key} 封面下载失败(不影响整集): ${(e as Error).message}`)
    }
  })().finally(() => {
    coverDownloadInFlight.delete(key)
  })
  coverDownloadInFlight.set(key, p)
  return p
}

/**
 * 检查剧级封面是否存在。桌面端直接委托主进程 stat。
 */
export async function checkShowCoverExists(destPath: string): Promise<boolean> {
  try {
    return await fileExists(destPath)
  }
  catch {
    return false
  }
}

/**
 * 确保剧级封面存在 —— 存在跳过，不存在触发下载。
 * @returns 永远 resolve。picUrl 为空时立即 resolve。
 */
export async function ensureShowCover(
  siteId: string,
  videoId: string,
  videoName: string,
  picUrl: string | undefined,
): Promise<void> {
  if (!picUrl) return
  const destPath = showCoverPath(videoName, videoId)
  const exists = await checkShowCoverExists(destPath)
  if (exists) return
  await downloadShowCover(siteId, videoId, videoName, picUrl)
}
