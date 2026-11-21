// packages/desktop-ui/src/utils/poster-snapshot.ts
// 收藏/历史海报本地字节快照桥 —— AppPlatformConfig.poster 的 desktop 实现（2026-11-21）。
// 背景：收藏/历史 store 存的是收藏/播放时刻的 pic URL 快照，非凡系图床整域轮换
// （pic-host-fix 只救域名级轮换）或图床清文件后必然碎图；自愈链（shared poster-heal）
// 换新 URL 后把字节落本地，之后展示与图床死活解耦，旧快照永不再过期。
//
// 路径形态：zplayer-cache/posters/<hash16>/poster.jpg
// - dir-per-key：forget 走现成 removeDirRecursively（16 通道无单文件删除）
// - 固定文件名 poster.jpg：resolve 无需索引文件/逐目录 listDir；MIME 声明 image/jpeg
//   对 png/webp 字节无害（Chromium <img> 按魔数解码）
// - hash = 双轮 fnv1a-32 拼 16 hex —— 海报键只要碰撞可忽略，不要加密强度
//
// 全部经 getVideoCachePlatform().fsIo（16 通道复用，零新增 IPC/零主进程代码），
// capabilities.videoCache 门控（未注入/关闭 → 整桥 no-op）。
import { fixVodPicHost } from '@zplayer/shared/core'
import { getVideoCachePlatform } from '@zplayer/shared/video-cache'
import type { AppPosterBridge } from '@zplayer/app-core/platform/context'
import { toFileUrl } from '@/utils/video-cache/fs-adapter'

const POSTERS_DIR = 'zplayer-cache/posters'
const POSTER_FILE_NAME = 'poster.jpg'
const SAVE_TIMEOUT_MS = 20_000
/** save 失败负缓存：会话内 10min 不重试同 key（省 IPC 与流量） */
const FAILED_TTL_MS = 10 * 60 * 1000

/** 双轮 fnv1a-32 拼 64bit hash（16 hex）。 */
function hash64(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (c + i), 0x01000193) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

/** 会话内状态（工厂闭包内） */
export function createPosterSnapshotBridge(): AppPosterBridge {
  const known = new Map<string, string>()
  const inflight = new Map<string, Promise<void>>()
  const failedAt = new Map<string, number>()
  const keyOf = (siteId: string, vodId: string) => `${siteId}:${vodId}`
  const relPathOf = (siteId: string, vodId: string) =>
    `${POSTERS_DIR}/${hash64(keyOf(siteId, vodId))}/${POSTER_FILE_NAME}`

  function fsIo() {
    return getVideoCachePlatform().fsIo
  }

  /** save/resolve 失败负缓存（TTL 过期自动清除，允许下次再试）。 */
  function isNegative(key: string): boolean {
    const t = failedAt.get(key)
    if (t === undefined) return false
    if (Date.now() - t >= FAILED_TTL_MS) {
      failedAt.delete(key)
      return false
    }
    return true
  }

  async function resolveSnapshot(siteId: string, vodId: string): Promise<string | undefined> {
    const key = keyOf(siteId, vodId)
    const knownPath = known.get(key)
    if (knownPath) return toFileUrl(knownPath)
    const relPath = relPathOf(siteId, vodId)
    try {
      if (await fsIo().fileExists(relPath)) {
        known.set(key, relPath)
        return toFileUrl(relPath)
      }
    }
    catch {
      // fs 通道异常按未命中处理（自愈链会补）；不写负缓存——save 落盘后同 key 要能命中
    }
    return undefined
  }

  async function save(siteId: string, vodId: string, url: string): Promise<void> {
    if (!url || !/^https?:\/\//i.test(url)) return
    const key = keyOf(siteId, vodId)
    if (known.has(key)) return
    const pending = inflight.get(key)
    if (pending) return pending
    if (isNegative(key)) return
    const task = (async () => {
      try {
        const io = fsIo()
        const dest = relPathOf(siteId, vodId)
        await io.ensureDir(`${POSTERS_DIR}/${hash64(keyOf(siteId, vodId))}`)
        // 非凡系旧域 URL 先归一化到当前图床域（pic-host-fix），headers 由 downloadBinary
        // 注入 host-policy UA/Referer，SSRF 防护主进程内建。
        await io.downloadBinary(fixVodPicHost(url), dest, SAVE_TIMEOUT_MS, `poster-${hash64(key)}`)
        known.set(key, dest)
      }
      catch {
        failedAt.set(key, Date.now())
      }
      finally {
        inflight.delete(key)
      }
    })()
    inflight.set(key, task)
    return task
  }

  function forget(siteId: string, vodId: string): void {
    const key = keyOf(siteId, vodId)
    known.delete(key)
    failedAt.delete(key)
    // 幂等：目录不存在也 resolve；fire-and-forget 不阻塞移除操作
    void fsIo().removeDirRecursively(`${POSTERS_DIR}/${hash64(key)}`).catch(() => {})
  }

  return { resolveSnapshot, save, forget }
}