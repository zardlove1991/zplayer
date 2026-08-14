import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { LiveHealth } from '../types'

export const useLiveHealthStore = defineStore('live-health', () => {
  const results = ref<Record<string, LiveHealth>>({})
  const isChecking = ref<Record<string, boolean>>({})

  function setResult(record: LiveHealth) {
    results.value[record.sourceId] = record
  }

  function setChecking(sourceId: string, value: boolean) {
    if (value) {
      isChecking.value[sourceId] = true
    }
    else {
      delete isChecking.value[sourceId]
    }
  }

  function isSourceChecking(sourceId: string): boolean {
    return !!isChecking.value[sourceId]
  }

  function clear() {
    results.value = {}
    isChecking.value = {}
  }

  return {
    results,
    isChecking,
    setResult,
    setChecking,
    isSourceChecking,
    clear,
  }
}, {
  persist: {
    paths: ['results'],
  },
})
