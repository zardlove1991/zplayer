// 数据同步传输层接口。各端实现后注入 useSync：
//   mobile → apps/mobile/src/utils/webdav.ts（uni.request + proxyUrl）
//   desktop → apps/desktop/src/utils/webdav.ts（fetch 直连）
// shared 层不依赖具体 HTTP 实现，只定义契约。

import type { WebDAVConfig } from '../core/webdav'

export interface SyncTransport {
  /** 测试 WebDAV 连接。成功 true，失败抛 Error。 */
  testConnection(config: WebDAVConfig): Promise<boolean>
  /** 上传文本内容到远程文件。 */
  upload(config: WebDAVConfig, filename: string, content: string): Promise<void>
  /**
   * 下载远程文件文本。文件不存在（或条件请求命中 304 = 远端未变）返回 null。
   * opts.fresh = true 时跳过条件请求强制全量下载（「仅下载」恢复场景必须拿到完整快照）。
   */
  download(config: WebDAVConfig, filename: string, opts?: { fresh?: boolean }): Promise<string | null>
  /** 确保远程目录存在（幂等）。 */
  ensureDir(config: WebDAVConfig): Promise<void>
}

/** 同步快照文件名（固定，放 remotePath 目录下）。 */
export const SYNC_FILENAME = 'zplayer-sync.json'

/**
 * WebDAV 上传遇到「远端存储配额已满」时，transport 层抛带此标记的 Error，
 * useSync 据此设置 quotaExceeded 标志并停用自动同步。
 *
 * 用 .name = 'StorageQuotaExceededError' 标识，不靠 message 字符串匹配（避免多语言/被包装后丢失）。
 */
export class StorageQuotaExceededError extends Error {
  constructor(message = '远端存储配额已满') {
    super(message)
    this.name = 'StorageQuotaExceededError'
  }
}

/** 检测某个 Error 是否是配额已满。供 useSync 在 catch 里判断。 */
export function isStorageQuotaExceededError(err: unknown): boolean {
  if (!err) return false
  if (err instanceof StorageQuotaExceededError) return true
  // 兼容：transport 跨包 boundary 重新 throw 后 instanceof 丢失，再按 name 兜底。
  const name = (err as { name?: string })?.name
  return name === 'StorageQuotaExceededError'
}
