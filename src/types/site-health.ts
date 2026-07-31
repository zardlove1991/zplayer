export type HealthStatus = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'

export type CapabilityStatus = 'ok' | 'fail'

export interface SiteHealth {
  siteId: string
  status: HealthStatus
  latencyMs?: number
  categoryCount?: number
  error?: string
  checkedAt: number
  /** 能力分项。缺键 = 未探测（向后兼容老记录，见 docs/SITE-HEALTH-CAPABILITIES-SPEC.md） */
  capabilities?: {
    list?: CapabilityStatus
    search?: CapabilityStatus
  }
}
