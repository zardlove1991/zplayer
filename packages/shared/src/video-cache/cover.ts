/**
 * 整剧封面下载 + 并发去重 —— C11 收编（desktop 版基座，IO 全走 fsIo）。
 *
 * 与移动端同构：一剧共用 <showDir>/_cover.jpg，同 (siteId, videoId) 并发只发一次
 * HTTP。mobile 旧的 writeCoverToShowDir 专用写盘链已删 —— 其「祖父 getDirectory
 * quirk-safe」防护下沉进 mobile adapter 的 fsIo.downloadBinary（吸收 queue.ts:39-107
 * 已真机验证模式），封面走同一条通用下载路径。
 *
 * mobile 的 fileExists（adapter）吸收 cover.ts:184-205 的 isFile + name 二次校验：
 * 某些 5+ runtime 对不存在路径不调 failure 而返回最近存在父目录 entry，仅看
 * success/fail 会误判「封面已存在 → 永远跳过」。
 */

import { getVideoCachePlatform } from './platform'
import { showCoverPath } from './paths'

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
  if (existing) {
    console.log(`[cache-cover] ${key} 并发复用 in-flight promise`)
    return existing
  }

  const destPath = showCoverPath(videoName, videoId)
  const destParent = destPath.replace(/\/[^/]+$/, '')
  const p = (async () => {
    try {
      await getVideoCachePlatform().fsIo.ensureDir(destParent)
      await getVideoCachePlatform().fsIo.downloadBinary(picUrl, destPath, 30000, `cover-${key}`)
      console.log(`[cache-cover] ${key} 封面下载成功 → ${destPath}`)
    }
    catch (e) {
      console.warn(`[cache-cover] ${key} 封面下载失败(不影响整集): ${(e as Error).message}`)
    }
  })().finally(() => {
    coverDownloadInFlight.delete(key)
  })
  // 占位 set 与上面的 get 检查同处一个同步段 —— 中间不能插 await，否则同剧并发
  // 首波全部穿过 get 检查，去重失效（2026-09 审计：占位曾放在 await ensureDir
  // 之后，5 集并发会下 5 次）。
  coverDownloadInFlight.set(key, p)
  return p
}

/**
 * 检查剧级封面是否存在。desktop 委托主进程 stat；mobile 的 quirk 防护在 adapter。
 */
export async function checkShowCoverExists(destPath: string): Promise<boolean> {
  try {
    return await getVideoCachePlatform().fsIo.fileExists(destPath)
  }
  catch {
    return false
  }
}

/**
 * 确保剧级封面存在 —— 存在跳过，不存在触发下载。
 * @returns 永远 resolve。picUrl 为空时立即 resolve。
 *
 * 用户诉求(2026-07-28):"一个电视剧至少下载一个,如果检查目录里面没有,你下载的时候要
 * 补齐啊" —— 即检查+补齐语义,不是每次都重下。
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
