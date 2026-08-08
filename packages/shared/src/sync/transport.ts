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
  /** 下载远程文件文本。文件不存在返回 null。 */
  download(config: WebDAVConfig, filename: string): Promise<string | null>
  /** 确保远程目录存在（幂等）。 */
  ensureDir(config: WebDAVConfig): Promise<void>
}

/** 同步快照文件名（固定，放 remotePath 目录下）。 */
export const SYNC_FILENAME = 'zplayer-sync.json'
