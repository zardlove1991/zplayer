// GitHub Gist 同步配置类型（跨端共享）。
// 数据存用户自己的 GitHub Secret Gist，与 WebDAV（坚果云等）并列的第二种同步后端。
// 认证 token 可以是 PAT（classic 勾 gist scope）或 OAuth Device Flow 拿到的 token，两者同形。

/** GitHub REST API 唯一基址。gist transport 每次请求前断言，防止配置漂移到其他 host。 */
export const GITHUB_API_BASE = 'https://api.github.com'

export interface GitHubConfig {
  /** 访问令牌。只进 Authorization 头，绝不进 URL / 日志。 */
  token: string
  /** 同步快照所在 Gist id；空 = 首次 push 自动创建并回填。 */
  gistId: string
  /**
   * 端到端加密口令（复用 syncPassword 语义，AES-256-GCM，见 sync/crypto.ts）。
   * Gist 后端必须非空：secret gist 是「未列出」而非私有，拿到 id 就能读，快照必须密文。
   */
  syncPassword: string
}

export const DEFAULT_GITHUB_CONFIG: GitHubConfig = {
  token: '',
  gistId: '',
  syncPassword: '',
}

/**
 * gist 后端启用条件：token + syncPassword 都非空。
 * gistId 允许为空（首次 push 自动创建）；syncPassword 强制（明文观影历史不落 gist）。
 */
export function isGitHubConfigured(config: Pick<GitHubConfig, 'token' | 'syncPassword'>): boolean {
  return !!config.token.trim() && !!config.syncPassword.trim()
}

/** 同步后端标识。定义在 core（而非 sync），保持 core ← sync 的依赖方向。 */
export type SyncBackendId = 'webdav' | 'gist'

/**
 * gist id 防御性校验。GitHub gist id 是 URL 路径段，只放行安全字符，
 * 杜绝 `../` 路径逃逸、`?` query 注入、`/` 分隔符混入；拼 URL 前必须过这里。
 */
export function assertValidGistId(id: string): void {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) {
    throw new Error('Gist ID 格式无效')
  }
}
