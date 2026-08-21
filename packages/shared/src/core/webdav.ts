// WebDAV 配置类型（跨端共享）。mobile（H5/APP）和 desktop 各自实现 WebDAV 客户端，
// 统一使用此类型，保证配置在 setting store 里持久化格式一致。

export interface WebDAVConfig {
  /** WebDAV 服务地址，如 http://192.168.x.x:5212（无尾 /） */
  url: string
  username: string
  password: string
  /** 远程目录，如 /zplayer-sync。坚果云填 /zplayer-sync，极空间填 /dav/zplayer-sync。 */
  remotePath: string
  /** 同步快照的端到端加密口令。填了之后远程只存 AES-GCM 密文；留空保持旧版明文。 */
  syncPassword?: string
}

export const DEFAULT_WEBDAV_CONFIG: WebDAVConfig = {
  url: 'https://dav.jianguoyun.com/dav',
  username: '',
  password: '',
  remotePath: '/zplayer-sync',
  syncPassword: '',
}

/**
 * 默认坚果云地址只是首次进入的占位值；填入账号和密码后才视为已配置。
 * 自定义地址保持旧行为，允许匿名 WebDAV。
 */
export function isWebDAVConfigured(config: Pick<WebDAVConfig, 'url' | 'username' | 'password'>): boolean {
  const url = config.url?.trim().replace(/\/+$/, '')
  if (!url) return false
  if (url === DEFAULT_WEBDAV_CONFIG.url) {
    return !!(config.username || '').trim() && !!(config.password || '').trim()
  }
  return true
}
