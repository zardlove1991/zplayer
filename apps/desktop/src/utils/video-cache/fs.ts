/**
 * 桌面端文件 IO —— 全部委托主进程 IPC。
 *
 * 渲染进程是普通 Chromium 页面（dev 为 http://localhost，生产为 file://），
 * 没有 Node fs 权限，因此 mkdir / 写文件 / 下载统一走 preload 暴露的
 * `electronAPI.invoke('zplayer-cache:*')`，主进程用 Node fs 执行。
 *
 * path 一律是相对于 userData/zplayer-cache 的逻辑路径（paths.ts 生成），
 * 主进程负责拼绝对路径并做目录穿越校验。
 */

/** _meta.json 内容。记录一条缓存的全部身份 + 续下信息。 */
export interface EpisodeMeta {
  schemaVersion: number
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  playFlag: string
  playUrl: string
  pic?: string
  type: 'm3u8' | 'html'
  status: 'downloading' | 'completed' | 'partial' | 'corrupted' | 'failed'
  segmentCount?: number
  downloadedSegments?: number
  totalBytes?: number
  segmentUris?: string[]
  startedAt: number
  completedAt?: number
  updatedAt: number
  interruptReason?: 'user' | 'network' | null
  error?: string
}

const CACHE_CHANNELS = {
  ensureDir: 'zplayer-cache:ensure-dir',
  writeText: 'zplayer-cache:write-text',
  readText: 'zplayer-cache:read-text',
  exists: 'zplayer-cache:exists',
  listDir: 'zplayer-cache:list-dir',
  removeDir: 'zplayer-cache:remove-dir',
  move: 'zplayer-cache:move',
  download: 'zplayer-cache:download',
  cancelDownload: 'zplayer-cache:cancel-download',
  diskInfo: 'zplayer-cache:disk-info',
  scanMetas: 'zplayer-cache:scan-metas',
  openPath: 'zplayer-cache:open-path',
} as const

function invoke<T = any>(channel: string, data?: any): Promise<T> {
  const api = (window as any).electronAPI
  if (!api?.invoke) return Promise.reject(new Error('当前环境不支持视频缓存（缺少 electronAPI）'))
  return api.invoke(channel, data) as Promise<T>
}

export function ensureDir(path: string): Promise<void> {
  return invoke(CACHE_CHANNELS.ensureDir, { path })
}

export function writeTextFile(path: string, content: string): Promise<void> {
  return invoke(CACHE_CHANNELS.writeText, { path, content })
}

export async function readTextFile(path: string): Promise<string | null> {
  return invoke<string | null>(CACHE_CHANNELS.readText, { path })
}

export function fileExists(path: string): Promise<boolean> {
  return invoke<boolean>(CACHE_CHANNELS.exists, { path })
}

/** 列出目录下条目名（文件和目录都返回，不递归）。目录不存在返回 []。 */
export function listDir(path: string): Promise<string[]> {
  return invoke<string[]>(CACHE_CHANNELS.listDir, { path })
}

/** 递归删除目录（幂等：不存在也 resolve）。 */
export function removeDirRecursively(path: string): Promise<void> {
  return invoke(CACHE_CHANNELS.removeDir, { path })
}

/** Move a file/dir from one cache path to another (main process tries rename, falls back to copy+rm). */
export function moveFile(fromPath: string, toPath: string): Promise<void> {
  return invoke(CACHE_CHANNELS.move, { from: fromPath, to: toPath })
}

/**
 * 下载远程 URL 到指定路径（二进制），主进程 fetch 流式写盘。
 * 返回下载字节数。失败 reject（含 HTTP 非 2xx / 超时 / 取消）。
 */
export function downloadBinary(
  url: string,
  destPath: string,
  timeoutMs = 30000,
  token = '',
): Promise<number> {
  return invoke<number>(CACHE_CHANNELS.download, { url, path: destPath, timeout: timeoutMs, token })
}

/** 取消一次进行中的下载（按 token 匹配，无则忽略）。 */
export function cancelDownload(token: string): Promise<void> {
  return invoke(CACHE_CHANNELS.cancelDownload, { token })
}

export function readDiskInfoIpc(): Promise<{ total: number; free: number }> {
  return invoke<{ total: number; free: number }>(CACHE_CHANNELS.diskInfo)
}

/** 打开缓存目录到系统文件管理器。返回错误字符串（成功时为空）。 */
export function openCachePath(logicalPath: string): Promise<string> {
  return invoke<string>(CACHE_CHANNELS.openPath, { path: logicalPath })
}

/** 逻辑路径 → 播放器可用的 zplayer-cache:// URL（主进程 protocol.handle 读文件）。 */
export function toFileUrl(logicalPath: string): string {
  const encoded = logicalPath
    .split('/')
    .filter(Boolean)
    .map(seg => encodeURIComponent(seg))
    .join('/')
  return `zplayer-cache://local/${encoded}`
}

export async function readEpisodeMeta(metaPath: string): Promise<EpisodeMeta | null> {
  const content = await readTextFile(metaPath)
  if (!content) return null
  try {
    return JSON.parse(content) as EpisodeMeta
  }
  catch (e) {
    console.warn(`[cache-meta] readEpisodeMeta JSON 解析失败: ${(e as Error).message}`)
    return null
  }
}

export async function writeEpisodeMeta(metaPath: string, meta: EpisodeMeta): Promise<void> {
  meta.updatedAt = Date.now()
  await writeTextFile(metaPath, JSON.stringify(meta)).catch((e) => {
    console.warn(`[cache-meta] writeEpisodeMeta 失败: ${(e as Error).message}`)
  })
}

/**
 * 扫盘：递归找 cacheRoot 下所有 _meta.json。
 * 主进程已经实现递归遍历（见 main.js），这里只透传。
 *
 * excludeDirs：顶层目录名黑名单。video reconcile 扫整个 cacheRoot 时传
 * ['music','novel','comic'] 避免扫全局缓存的其他类型子树（性能优化）。
 */
export async function scanAllEpisodeMetas(
  cacheRootPath: string,
  excludeDirs?: string[],
): Promise<EpisodeMeta[]> {
  return invoke<EpisodeMeta[]>(CACHE_CHANNELS.scanMetas, {
    path: cacheRootPath,
    excludeDirs,
  })
}
