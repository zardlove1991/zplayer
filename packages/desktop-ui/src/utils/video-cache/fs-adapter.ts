// 桌面端 video-cache 平台 adapter —— C11 commit 2：内联原 fs/disk/network/probe 的
// IPC 实现原样（zplayer-cache:* 通道与主进程契约零改动红线），并保留桌面专属的
// openCachePath / toFileUrl / moveFile（mobile 无对应实现，不进 shared 缝）。
// cacheRoot 原值 'zplayer-cache'（数据兼容红线：主进程按此拼 userData 绝对路径，勿改）。
//
// P1 Task 6：改为工厂 createVideoCachePlatform(bridge, network, capabilities)——
// 由 Electron 适配器装配，本文件不再读取 window.electronAPI。
import type { EpisodeMeta, VideoCachePlatform } from '@zplayer/shared/video-cache'
import type { DesktopCapabilities, DesktopInvokeChannel, DesktopLegacyBridge, DesktopNetworkBridge } from '@/platform/types'
import { getDesktopPlatform } from '@/platform/current'

export function createVideoCachePlatform(
  bridge: DesktopLegacyBridge,
  network: DesktopNetworkBridge,
  capabilities: DesktopCapabilities,
): VideoCachePlatform {
  const invoke = <T>(channel: DesktopInvokeChannel, data?: unknown): Promise<T> => bridge.invoke<T>(channel, data)
  return {
    fsIo: {
      cacheRoot: () => 'zplayer-cache',
      readDiskInfo: () => invoke<{ total: number, free: number }>('zplayer-cache:disk-info')
        .catch(() => ({ total: 0, free: 0 })),
      ensureDir: path => invoke<void>('zplayer-cache:ensure-dir', { path }),
      writeTextFile: (path, content) => invoke<void>('zplayer-cache:write-text', { path, content }),
      readTextFile: path => invoke<string | null>('zplayer-cache:read-text', { path }),
      fileExists: path => invoke<boolean>('zplayer-cache:exists', { path }),
      listDir: path => invoke<string[]>('zplayer-cache:list-dir', { path }),
      // 主进程递归删除（幂等：不存在也 resolve）
      removeDirRecursively: path => invoke<void>('zplayer-cache:remove-dir', { path }),
      // 主进程 fetch 流式写盘。返回下载字节数，失败 reject（HTTP 非 2xx / 超时 / 取消）。
      // opts.keepPart：非取消失败保留 .part 供断点续传（视频 VOD 任务开，音乐签名流勿开）。
      downloadBinary: (url, destPath, timeoutMs = 30000, token = '', opts) =>
        invoke<number>('zplayer-cache:download', {
          url,
          path: destPath,
          timeout: timeoutMs,
          token,
          keepPart: opts?.keepPart === true,
        }),
      cancelDownload: token => invoke<void>('zplayer-cache:cancel-download', { token }),
      /**
       * 主进程递归找 _meta.json（scan-metas 通道零改动红线）。
       * excludeDirs：顶层目录名黑名单。video reconcile 扫整个 cacheRoot 时传
       * ['music','novel','comic'] 避免扫全局缓存的其他类型子树（性能优化）。
       */
      scanMetas: (rootPath, excludeDirs) =>
        invoke<EpisodeMeta[]>('zplayer-cache:scan-metas', { path: rootPath, excludeDirs }),
    },
    httpIo: {
      fetchText: (url, timeoutMs = 15000) =>
        network.request({ url, method: 'GET', timeout: timeoutMs }) as unknown as Promise<{ statusCode: number, data: unknown }>,
      headContentType,
    },
    networkIo: { getCurrentNetworkType: async () => 'wifi' },
    // scope A 流量保护确认：桌面不计费流量，恒允许（原 ensureWifiConfirmed 恒 true 语义不变）
    ui: { confirmMeteredDownload: async () => true },
    isSupported: () => capabilities.videoCache,
    // 桌面没有 v1 旧目录，恒 no-op（原 cleanupLegacyCache 空实现语义）
    legacyCacheDirs: () => [],
  }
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

// ==================== 桌面专属（不进 shared 缝：mobile 无对应实现） ====================

/** Move a file/dir from one cache path to another (main process tries rename, falls back to copy+rm)。 */
export function moveFile(fromPath: string, toPath: string): Promise<void> {
  return getDesktopPlatform().legacy.invoke<void>('zplayer-cache:move', { from: fromPath, to: toPath })
}

/** 打开缓存目录到系统文件管理器。返回错误字符串（成功时为空）。 */
export function openCachePath(logicalPath: string): Promise<string> {
  return getDesktopPlatform().legacy.invoke('zplayer-cache:open-path', { path: logicalPath })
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
