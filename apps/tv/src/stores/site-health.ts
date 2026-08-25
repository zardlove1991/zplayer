import { defineStore } from 'pinia'
import { ref } from 'vue'

export type HealthStatus = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'
export type CapabilityStatus = 'ok' | 'fail'

export interface SiteHealth {
  siteId: string
  status: HealthStatus
  latencyMs?: number
  categoryCount?: number
  error?: string
  checkedAt: number
  capabilities?: {
    list?: CapabilityStatus
    search?: CapabilityStatus
  }
}

export const useSiteHealthStore = defineStore('tv-site-health', () => {
  const results = ref<Record<string, SiteHealth>>({})
  const isChecking = ref<Record<string, boolean>>({})

  function setResult(record: SiteHealth): void {
    results.value[record.siteId] = record
  }

  function setChecking(siteId: string, value: boolean): void {
    if (value) isChecking.value[siteId] = true
    else delete isChecking.value[siteId]
  }

  function isSiteChecking(siteId: string): boolean {
    return !!isChecking.value[siteId]
  }

  return {
    results,
    isChecking,
    setResult,
    setChecking,
    isSiteChecking,
  }
}, {
  persist: {
    paths: ['results'],
  },
})
