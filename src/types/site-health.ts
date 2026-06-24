export type HealthStatus = 'unknown' | 'healthy' | 'unhealthy'

export interface SiteHealth {
  siteId: string
  status: HealthStatus
  latencyMs?: number
  categoryCount?: number
  error?: string
  checkedAt: number
}
