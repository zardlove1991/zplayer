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
  // persist 选项由 pinia-plugin-persistedstate 在运行时消费;desktop tsconfig 现已引入
  // module augmentation,类型合法,无需再压制(@ts-expect-error 会因"未使用"反而报错)。
  persist: {
    paths: ['ttlDays', 'maxBytes', 'autoClean', 'lastRunAt', 'lastResult'],
  },
})
