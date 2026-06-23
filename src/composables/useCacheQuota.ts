import { useVideoCacheStore } from '@/stores/video-cache'
import { formatBytes } from '@/utils/cache'

export function useCacheQuota() {
  const store = useVideoCacheStore()

  const totalLabel = computed(() => formatBytes(store.totalBytes))
  const softLimitLabel = computed(() => formatBytes(store.softLimitBytes))

  function setSoftLimit(bytes: number): void {
    store.setSoftLimit(bytes)
    store.updateQuotaWarning()
  }

  return {
    totalLabel,
    softLimitLabel,
    showLimitWarning: computed(() => store.showLimitWarning),
    setSoftLimit,
  }
}