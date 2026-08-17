/** 小说书源健康状态 */
export type NovelHealthStatus = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'

export type NovelCapabilityStatus = 'ok' | 'fail'

/**
 * 单个小说书源的健康检测结果。
 *
 * capabilities 按能力分项：
 *   - connect: 站点基本可达性（fetch origin）
 *   - search: 搜索功能是否正常（仅声明了 search 的源才测）
 */
export interface NovelSourceHealth {
  /** 适配器 key（如 sourceA、sourceB） */
  siteId: string
  /** 展示名 */
  siteName: string
  status: NovelHealthStatus
  latencyMs?: number
  /** 搜索返回的结果数（仅 search 能力） */
  searchResultCount?: number
  error?: string
  checkedAt: number
  capabilities?: {
    connect?: NovelCapabilityStatus
    search?: NovelCapabilityStatus
  }
}
