import { useSiteStore } from '@zplayer/shared/video'
import { createAdapter } from '@zplayer/shared/video'
import type { ICmsAdapter } from '@zplayer/shared/video'
import { computed } from 'vue'

export function useSource() {
  const siteStore = useSiteStore()

  const currentAdapter = computed<ICmsAdapter | null>(() => {
    if (!siteStore.currentSite) return null
    try {
      return createAdapter(siteStore.currentSite)
    } catch {
      return null
    }
  })

  function getAdapter(siteId?: string): ICmsAdapter | null {
    const site = siteId
      ? siteStore.sites.find(s => s.id === siteId)
      : siteStore.currentSite
    if (!site) return null
    try {
      return createAdapter(site)
    } catch {
      return null
    }
  }

  return {
    currentAdapter,
    getAdapter,
    currentSite: computed(() => siteStore.currentSite),
    sites: computed(() => siteStore.enabledSites),
  }
}
