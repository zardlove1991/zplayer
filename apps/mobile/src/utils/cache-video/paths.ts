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
 * 沙盒根目录。统一走应用专属沙盒 `_doc/zplayer/下载`（无需任何存储权限）。
 *
 * - APP-PLUS：`_doc/` 是 dcloud 5+ runtime 别名，运行时映射到
 *   `/storage/emulated/0/Android/data/<package>/files/...`。Android 10+
 *   (targetSdk≥29) Scoped Storage 后，应用只能写自己的沙盒或申请
 *   `MANAGE_EXTERNAL_STORAGE`；选沙盒 = 零权限、卸载自动清理、上架无障碍。
 *   取舍：Android 11+ 用户用系统文件管理器访问 `/Android/data/<pkg>/` 受限，
 *   但 zplayer 缓存是 HLS 分片（.ts + manifest.m3u8），用户拿到也打不开，
 *   真正入口是 app 内的缓存列表页。
 * - H5/小程序：fs.ts 里 IO 全部 noop，不落盘，路径仅作占位。
 *
 * 历史：曾尝试 `/storage/emulated/0/zplayer/下载`（根公共存储自定义子目录），
 * 在 Android 10+ 上被 5+ runtime 拒绝（报 `mkdir zplayer failed: targetSdkVersion
 * 设置>=29 后在 Android 10+ 系统设备不支持当前路径`），降级回沙盒方案。
 */
export function cacheRoot(): string {
  return '_doc/zplayer/下载'
}

/**
 * 文件名清理：去文件系统非法字符 + 截长 80 字符 + 空名兜底。
 * 用于剧名 / 集名直接作为目录片段时的安全化。
 */
export function sanitizeFilename(name: string): string {
  const trimmed = (name || '').trim()
  if (!trimmed) return '未命名'
  // Android/iOS/Windows 通用禁用字符 + 控制字符(剥离控制字符是有意为之)
  // eslint-disable-next-line no-control-regex
  return trimmed.replace(/[/\\:*?"<>|\x00-\x1F]/g, '_').slice(0, 80)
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

export interface DeriveInput {
  episodeId?: string
  playFlag?: string
  epIndex: number
}

/** 推导 episodeKey（用于 store key），不影响目录名。
 *  必须包含 epIndex —— 不同集数 cache 必须落到不同 entry。
 *  旧实现 '优先用 playFlag 当 key' 是致命 bug:同一线路所有集数共享 epKey,
 *  导致缓存第 92 集会覆盖缓存第 1 集,lookup 时永远拿到 EP92 的本地文件。
 *  episodeId 来自 CMS 源站唯一标识,优先用它;没有就拼 `${playFlag}#${epIndex}`。 */
export function deriveEpisodeKey(input: DeriveInput): string {
  if (input.episodeId && input.episodeId.length > 0) return input.episodeId
  return `${input.playFlag || ''}#${input.epIndex}`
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

/** 整剧封面本地路径（`<showDir>/_cover.jpg`）。
 *  download 时一并下载到剧级目录,一剧一张,所有集共用 —— 同一剧不同集
 *  用同一个 pic URL,不该每集各下一遍。失败兜底走 entry.pic 在线拉。 */
export function showCoverPath(videoName: string, videoId: string): string {
  return `${showDir(videoName, videoId)}/_cover.jpg`
}

/** 单集封面本地路径(已弃用)。
 *  历史:早期下载时把封面落到 EP##/_cover.jpg,导致一剧下 N 集下 N 次同一张图。
 *  现有调用方已迁移到 showCoverPath;保留导出仅为极少数旧调用位/迁移期回退。
 *  后续版本可整体删除。 */
export function episodeCoverPath(
  videoName: string,
  videoId: string,
  epIndex: number,
  epName: string,
): string {
  return `${episodeDir(videoName, videoId, epIndex, epName)}/_cover.jpg`
}

/** 单集元信息本地路径（`_meta.json`）—— 磁盘 source of truth。
 *  记录身份字段(siteId/videoId/epIndex/playFlag)+ 续下字段(segmentUris/status)
 *  + schemaVersion。启动时扫盘读 _meta.json 重建 store.entries,不依赖 store 持久化。
 *  写入时机:download 开始(status=downloading)+ 完成(status=completed)。 */
export function episodeMetaPath(
  videoName: string,
  videoId: string,
  epIndex: number,
  epName: string,
): string {
  return `${episodeDir(videoName, videoId, epIndex, epName)}/_meta.json`
}

/** _meta.json 文件名常量(扫盘时按此名匹配)。 */
export const EPISODE_META_FILENAME = '_meta.json'

/** 当前 _meta.json schema 版本。版本升级时启动扫盘会触发重建。 */
export const EPISODE_META_SCHEMA_VERSION = 1

/** URL → 8 字符 hash。稳定映射，相同 URL 必然相同 hash。 */
export function assetHashForUrl(url: string): string {
  return md5(url).slice(0, 8)
}

/** HTML 内改写时使用的相对路径（相对 index.html 而言）。 */
export function resolveAssetRelativePath(hash: string): string {
  return `./_assets/${hash}`
}