import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export interface Site {
  id: string
  name: string
  url: string
  type: 't0' | 't1' | 't3-alist' | 't3-appys-v2' | 't4-drpys' | 't4-drpyjs0' | 't4-catvod' | 'bilibili'
  enabled: boolean
  ext?: Record<string, any>
}

export const useSiteStore = defineStore('site', () => {
  const sites = ref<Site[]>([])
  const currentSiteId = ref<string>('')

  const currentSite = computed(() =>
    sites.value.find(s => s.id === currentSiteId.value),
  )

  const enabledSites = computed(() =>
    sites.value.filter(s => s.enabled),
  )

  function setCurrentSite(id: string) {
    currentSiteId.value = id
  }

  function addSite(site: Site) {
    sites.value.push(site)
    if (sites.value.length === 1) {
      currentSiteId.value = site.id
    }
  }

  function removeSite(id: string) {
    const idx = sites.value.findIndex(s => s.id === id)
    if (idx !== -1) {
      sites.value.splice(idx, 1)
      if (currentSiteId.value === id) {
        currentSiteId.value = sites.value[0]?.id ?? ''
      }
    }
  }

  function updateSite(id: string, data: Partial<Site>) {
    const site = sites.value.find(s => s.id === id)
    if (site) {
      Object.assign(site, data)
    }
  }

  function importSites(data: Site[]) {
    for (const site of data) {
      if (!sites.value.find(s => s.id === site.id)) {
        sites.value.push(site)
      }
    }
    if (!currentSiteId.value && sites.value.length > 0) {
      currentSiteId.value = sites.value[0].id
    }
  }

  return {
    sites,
    currentSiteId,
    currentSite,
    enabledSites,
    setCurrentSite,
    addSite,
    removeSite,
    updateSite,
    importSites,
  }
}, {
  persist: true,
})
