import { ref } from 'vue'
import { defineStore } from 'pinia'

export const useCachePolicyStore = defineStore('cache-policy', () => {
  const ttlDays = ref(30)
  const maxBytes = ref(0)
  const autoClean = ref(true)
  const lastRunAt = ref(0)
  const lastResult = ref('')

  function recordRun(result: string) {
    lastRunAt.value = Date.now()
    lastResult.value = result
  }

  return {
    ttlDays,
    maxBytes,
    autoClean,
    lastRunAt,
    lastResult,
    recordRun,
  }
}, {
  // desktop 现有 tsconfig 未引入 persistedstate module augmentation；与其它 setup store 保持一致。
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-expect-error persist option is augmented at runtime by pinia-plugin-persistedstate.
  persist: {
    paths: ['ttlDays', 'maxBytes', 'autoClean', 'lastRunAt', 'lastResult'],
  },
})
