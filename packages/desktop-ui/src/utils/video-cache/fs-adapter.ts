// 桌面端 video-cache 平台 adapter —— C11 commit 2：内联原 fs/disk/network/probe 的
// IPC 实现原样（zplayer-cache:* 通道与主进程契约零改动红线），并保留桌面专属的
// openCachePath / toFileUrl / moveFile（mobile 无对应实现，不进 shared 缝）。
// cacheRoot 原值 'zplayer-cache'（数据兼容红线：主进程按此拼 userData 绝对路径，勿改）。
//
// 渲染进程是普通 Chromium 页面（dev 为 http://localhost，生产为 file://），
// 没有 Node fs 权限，因此 mkdir / 写文件 / 下载统一走 preload 暴露的
// `electronAPI.invoke('zplayer-cache:*')`，主进程用 Node fs 执行。
// path 一律是相对于 userData/zplayer-cache 的逻辑路径（shared paths.ts 生成），
// 主进程负责拼绝对路径并做目录穿越校验。
import type { EpisodeMeta, VideoCachePlatform } from '@zplayer/shared/video-cache'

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

// ==================== fsIo 缝（原 fs.ts / disk.ts 实现内联） ====================

async function readDiskInfo(): Promise<{ total: number, free: number }> {
  // 原 disk.ts：IPC 失败兜底 { 0, 0 }（不抛，store 回填 0 值即显示未知容量）
  try {
    return await invoke<{ total: number, free: number }>(CACHE_CHANNELS.diskInfo)
  }
  catch {
    return { total: 0, free: 0 }
  }
}

// ==================== 网络缝（原 network.ts：桌面不计费流量，恒 wifi） ====================

async function getCurrentNetworkType(): Promise<string> {
  return 'wifi'
}

// ==================== HEAD 探测（原 probe.ts：渲染层完整 Chromium fetch） ====================

async function headContentType(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      referrerPolicy: 'no-referrer',
    })
    return res.headers.get('content-type') || undefined
  }
  catch {
    return undefined
  }
}

export const videoCachePlatform: VideoCachePlatform = {
  fsIo: {
    cacheRoot: () => 'zplayer-cache',
    readDiskInfo,
    ensureDir: path => invoke(CACHE_CHANNELS.ensureDir, { path }),
    writeTextFile: (path, content) => invoke(CACHE_CHANNELS.writeText, { path, content }),
    readTextFile: path => invoke<string | null>(CACHE_CHANNELS.readText, { path }),
    fileExists: path => invoke<boolean>(CACHE_CHANNELS.exists, { path }),
    listDir: path => invoke<string[]>(CACHE_CHANNELS.listDir, { path }),
    // 主进程递归删除（幂等：不存在也 resolve）
    removeDirRecursively: path => invoke(CACHE_CHANNELS.removeDir, { path }),
    // 主进程 fetch 流式写盘。返回下载字节数，失败 reject（HTTP 非 2xx / 超时 / 取消）。
    // opts.keepPart：非取消失败保留 .part 供断点续传（视频 VOD 任务开，音乐签名流勿开）。
    downloadBinary: (url, destPath, timeoutMs = 30000, token = '', opts) =>
      invoke<number>(CACHE_CHANNELS.download, {
        url,
        path: destPath,
        timeout: timeoutMs,
        token,
        keepPart: opts?.keepPart === true,
      }),
    cancelDownload: token => invoke(CACHE_CHANNELS.cancelDownload, { token }),
    /**
     * 主进程递归找 _meta.json（scan-metas 通道零改动红线）。
     * excludeDirs：顶层目录名黑名单。video reconcile 扫整个 cacheRoot 时传
     * ['music','novel','comic'] 避免扫全局缓存的其他类型子树（性能优化）。
     */
    scanMetas: (rootPath, excludeDirs) =>
      invoke<EpisodeMeta[]>(CACHE_CHANNELS.scanMetas, { path: rootPath, excludeDirs }),
  },
  httpIo: {
    // 原 composable fetchPlayText / downloadHtml 的 zplayer:fetch IPC 直连（完整 Chromium 无 CORS）
    fetchText: (url, timeoutMs = 15000) =>
      invoke<{ statusCode: number, data: unknown }>('zplayer:fetch', { url, method: 'GET', timeout: timeoutMs }),
    headContentType,
  },
  networkIo: { getCurrentNetworkType },
  // scope A 流量保护确认：桌面不计费流量，恒允许（原 ensureWifiConfirmed 恒 true 语义不变）
  ui: { confirmMeteredDownload: async () => true },
  isSupported: () => !!(window as any).electronAPI?.invoke,
  // 桌面没有 v1 旧目录，恒 no-op（原 cleanupLegacyCache 空实现语义）
  legacyCacheDirs: () => [],
}

// ==================== 桌面专属（不进 shared 缝：mobile 无对应实现） ====================

/** Move a file/dir from one cache path to another (main process tries rename, falls back to copy+rm)。 */
export function moveFile(fromPath: string, toPath: string): Promise<void> {
  return invoke(CACHE_CHANNELS.move, { from: fromPath, to: toPath })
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
