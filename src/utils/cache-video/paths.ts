/**
 * 视频缓存路径生成 + episodeKey 推导 + plus.io 沙盒根。
 *
 * 目录结构（用户友好优先，少嵌套；type 不分目录，m3u8 / html 文件名天然不冲突）：
 *
 *   _doc/zplayer/下载/
 *   └── <剧名> (<6位hash>)/
 *       └── EP<两位>-<集名>/
 *           ├── manifest.m3u8       (HLS 类型)
 *           ├── segments/00000.ts   (HLS 切片)
 *           ├── index.html          (iframe HTML 类型)
 *           └── _assets/<hash>      (HTML 内联资源)
 *
 * 同名剧冲突：剧名后用 videoId 的 6 位 hash 区分（用户能看到剧名，hash 仅防冲突）。
 * 删除单集：删 `<剧目录>/EP<两位>-<集名>/` 整目录。
 *
 * 所有路径都是相对于 plus.io 沙盒的逻辑路径（不包含 `file://` 前缀）。
 * 真实 IO 时调用方自行用 `plus.io.convertLocalFileSystemURL` 转成 file URL。
 */

import md5 from 'md5'

/**
 * 沙盒根目录。
 * - APP：公共第一层 `/storage/emulated/0/zplayer/下载`，文件管理器可见。
 *   需传统存储模式（manifest targetSdk≤29 默认开启）+ 运行时存储权限（download 前申请）。
 * - H5/小程序：仍返回 `_doc/...`，但 fs.ts 里 IO 全部 noop，不落盘。
 */
export function cacheRoot(): string {
  // #ifdef APP-PLUS
  return '/storage/emulated/0/zplayer/下载'
  // #endif
  // #ifndef APP-PLUS
  return '_doc/zplayer/下载'
  // #endif
}

/**
 * 文件名清理：去文件系统非法字符 + 截长 80 字符 + 空名兜底。
 * 用于剧名 / 集名直接作为目录片段时的安全化。
 */
export function sanitizeFilename(name: string): string {
  const trimmed = (name || '').trim()
  if (!trimmed) return '未命名'
  // Android/iOS/Windows 通用禁用字符 + 控制字符
  return trimmed.replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_').slice(0, 80)
}

/** 6 位 hash 后缀，防同名剧冲突（剧"天龙八部"在多站都存在）。 */
function shortTag(videoId: string): string {
  if (!videoId) return '______'
  return md5(videoId).slice(0, 6)
}

/** 剧目录：`<cacheRoot>/<剧名> (<6位hash>)` */
export function showDir(videoName: string, videoId: string): string {
  return `${cacheRoot()}/${sanitizeFilename(videoName)} (${shortTag(videoId)})`
}

export type DeriveInput = {
  episodeId?: string
  playFlag?: string
  epIndex: number
}

/** 推导 episodeKey（用于 store key），不影响目录名。 */
export function deriveEpisodeKey(input: DeriveInput): string {
  if (input.episodeId && input.episodeId.length > 0) return input.episodeId
  if (input.playFlag && input.playFlag.length > 0) return input.playFlag
  return String(input.epIndex)
}

/** 单集目录：`<剧目录>/EP<两位>-<集名>` */
export function episodeDir(
  videoName: string,
  videoId: string,
  epIndex: number,
  epName: string,
): string {
  const epTag = `EP${String(epIndex + 1).padStart(2, '0')}-${sanitizeFilename(epName)}`
  return `${showDir(videoName, videoId)}/${epTag}`
}

/** m3u8 改写后的本地清单路径。 */
export function m3u8LocalManifestPath(
  videoName: string,
  videoId: string,
  epIndex: number,
  epName: string,
): string {
  return `${episodeDir(videoName, videoId, epIndex, epName)}/manifest.m3u8`
}

/** m3u8 分片路径（5 位零填充）。 */
export function m3u8SegmentPath(
  videoName: string,
  videoId: string,
  epIndex: number,
  epName: string,
  index: number,
): string {
  return `${episodeDir(videoName, videoId, epIndex, epName)}/segments/${String(index).padStart(5, '0')}.ts`
}

/** iframe HTML 改写后的入口路径。 */
export function htmlLocalIndexPath(
  videoName: string,
  videoId: string,
  epIndex: number,
  epName: string,
): string {
  return `${episodeDir(videoName, videoId, epIndex, epName)}/index.html`
}

/** iframe HTML 单个资源本地路径（无扩展名）。 */
export function htmlAssetPath(
  videoName: string,
  videoId: string,
  epIndex: number,
  epName: string,
  hash: string,
): string {
  return `${episodeDir(videoName, videoId, epIndex, epName)}/_assets/${hash}`
}

/** URL → 8 字符 hash。稳定映射，相同 URL 必然相同 hash。 */
export function assetHashForUrl(url: string): string {
  return md5(url).slice(0, 8)
}

/** HTML 内改写时使用的相对路径（相对 index.html 而言）。 */
export function resolveAssetRelativePath(hash: string): string {
  return `./_assets/${hash}`
}