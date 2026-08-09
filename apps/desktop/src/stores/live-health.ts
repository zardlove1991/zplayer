import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { LiveHealth } from '@/types/live-health'

export const useLiveHealthStore = defineStore('live-health', () => {
  const results = ref<Record<string, LiveHealth>>({})
  // in-flight 标记，不持久化
  const isChecking = ref<Record<string, boolean>>({})

  function setResult(record: LiveHealth): void {
    results.value[record.sourceId] = record
  }

  function setChecking(sourceId: string, value: boolean): void {
    if (value) isChecking.value[sourceId] = true
    else delete isChecking.value[sourceId]
  }

  function isSourceChecking(sourceId: string): boolean {
    return !!isChecking.value[sourceId]
  }

  function clearAll(): void {
    results.value = {}
  }

  return {
    results,
    isChecking,
    setResult,
    setChecking,
    isSourceChecking,
    clearAll,
  }
}, {
  persist: {
    // 只持久化 results；isChecking 启动时清空
    paths: ['results'],
  },
})
