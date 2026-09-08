import type { SiteHealth } from '@/types/site-health'
import { defineStore } from 'pinia'
import { ref } from 'vue'

export type { HealthStatus, SiteHealth } from '@/types/site-health'

export const useSiteHealthStore = defineStore('site-health', () => {
  const results = ref<Record<string, SiteHealth>>({})
  // in-flight 标记，不持久化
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

  function clearAll(): void {
    results.value = {}
  }

  return {
    results,
    isChecking,
    setResult,
    setChecking,
    isSiteChecking,
    clearAll,
  }
}, {
  persist: {
    paths: ['results'],   // 只持久化 results；isChecking 启动时清空
  },
})
