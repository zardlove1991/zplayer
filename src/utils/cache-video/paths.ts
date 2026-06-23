/**
 * 视频缓存路径生成 + episodeKey 推导 + plus.io 沙盒根。
 *
 * 所有路径都是相对于 `plus.io` 沙盒的逻辑路径（不包含 `file://` 前缀）。
 * 真实 IO 时调用方自行用 `plus.io.convertLocalFileSystemURL` 转成 file URL。
 */

// 仅依赖项目已有的纯 JS md5 包，跨 H5/APP-VUE 通用，避免 node:crypto 在非 Node 环境缺失。
import md5 from 'md5'

/** 沙盒根目录。 */
export function cacheRoot(): string {
  return '_doc/zplayer-cache-video'
}

export type DeriveInput = {
  episodeId?: string
  playFlag?: string
  epIndex: number
}

/** 推导 episodeKey（目录名），按优先级 episodeId → playFlag → epIndex。 */
export function deriveEpisodeKey(input: DeriveInput): string {
  if (input.episodeId && input.episodeId.length > 0) return input.episodeId
  if (input.playFlag && input.playFlag.length > 0) return input.playFlag
  return String(input.epIndex)
}

/** 单集目录路径。 */
export function episodeDir(siteId: string, videoId: string, epKey: string, type: 'm3u8' | 'html'): string {
  return `${cacheRoot()}/${type}/${siteId}/${videoId}/${epKey}`
}

/** m3u8 改写后的本地清单路径。 */
export function m3u8LocalManifestPath(siteId: string, videoId: string, epKey: string): string {
  return `${episodeDir(siteId, videoId, epKey, 'm3u8')}/manifest.m3u8`
}

/** m3u8 分片路径（5 位零填充）。 */
export function m3u8SegmentPath(siteId: string, videoId: string, epKey: string, index: number): string {
  return `${episodeDir(siteId, videoId, epKey, 'm3u8')}/segments/${String(index).padStart(5, '0')}.ts`
}

/** iframe HTML 改写后的入口路径。 */
export function htmlLocalIndexPath(siteId: string, videoId: string, epKey: string): string {
  return `${episodeDir(siteId, videoId, epKey, 'html')}/index.html`
}

/** iframe HTML 单个资源本地路径（无扩展名，由调用方按需追加）。 */
export function htmlAssetPath(siteId: string, videoId: string, epKey: string, hash: string): string {
  return `${episodeDir(siteId, videoId, epKey, 'html')}/_assets/${hash}`
}

/** URL → 8 字符 hash。稳定映射，相同 URL 必然相同 hash。使用纯 JS md5 而非 node:crypto。 */
export function assetHashForUrl(url: string): string {
  return md5(url).slice(0, 8)
}

/** HTML 内改写时使用的相对路径（相对 index.html 而言）。 */
export function resolveAssetRelativePath(hash: string): string {
  return `./_assets/${hash}`
}