import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { NovelSourceHealth } from '../types/novel-health'

export type { NovelHealthStatus, NovelSourceHealth, NovelCapabilityStatus } from '../types/novel-health'

/**
 * 小说书源健康检测 Store。
 *
 * 与视频源 site-health store 结构对齐：
 *   - results: 持久化的检测结果
 *   - isChecking: in-flight 标记，不持久化
 */
export const useNovelSourceHealthStore = defineStore('novel-source-health', () => {
  const results = ref<Record<string, NovelSourceHealth>>({})
  const isChecking = ref<Record<string, boolean>>({})

  function setResult(record: NovelSourceHealth): void {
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
    paths: ['results'],
  },
})
