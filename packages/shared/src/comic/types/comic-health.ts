/** 漫画源健康状态（对齐视频 site-health / 小说 novel-source-health 语义）。 */
export type ComicHealthStatus = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'

export type ComicCapabilityStatus = 'ok' | 'fail'

/**
 * 单个漫画源的健康检测结果。
 *
 * capabilities 按能力分项：
 *   - home: 首页（getHome 真联网，覆盖漫画库主功能）
 *   - search: 搜索功能（仅声明了 search 的源才测）
 */
export interface ComicSourceHealth {
  /** 适配器 key（如 copymanga） */
  siteId: string
  /** 展示名 */
  siteName: string
  status: ComicHealthStatus
  latencyMs?: number
  /** 搜索返回的结果数（仅 search 能力） */
  searchResultCount?: number
  error?: string
  checkedAt: number
  capabilities?: {
    home?: ComicCapabilityStatus
    search?: ComicCapabilityStatus
  }
}