import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import defaultSitesData from './default-sites.json'

export interface Site {
  id: string
  name: string
  url: string
  type: 't0' | 't1' | 't3-alist' | 't3-appys-v2' | 't4-drpys' | 't4-drpyjs0' | 't4-catvod' | 'bilibili'
  enabled: boolean
  /** t3/t4 扩展参数；t4-drpys 本地脚本可传字符串 URL */
  ext?: string | Record<string, any>
  /** 最后修改时间（同步 LWW 用）。新增/编辑时自动写入。 */
  updatedAt?: number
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
    sites.value.push({ ...site, updatedAt: site.updatedAt || Date.now() })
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
      site.updatedAt = Date.now()
    }
  }

  function importSites(data: Site[]) {
    for (const site of data) {
      if (!sites.value.find(s => s.id === site.id)) {
        sites.value.push({ ...site, updatedAt: site.updatedAt || Date.now() })
      }
    }
    if (!currentSiteId.value && sites.value.length > 0) {
      currentSiteId.value = sites.value[0].id
    }
  }

  /**
   * 从 default-sites.json 导入内置默认视频源，按 id 去重。
   * 不覆盖已存在的同 id 站点；返回新增与已存在数量供调用方提示。
   */
  function loadDefaultSites(): { added: number, skipped: number } {
    // 默认空壳：VITE_DEFAULT_SOURCES=true 时内置默认源（见 vite.config.ts 的 define）。
    // 否则 __INCLUDE_DEFAULT_SOURCES__ 为 false，default-sites.json 也会被 tree-shake 掉。
    if (!__INCLUDE_DEFAULT_SOURCES__) return { added: 0, skipped: 0 }
    const defaults = defaultSitesData as Site[]
    let added = 0
    let skipped = 0
    for (const site of defaults) {
      if (sites.value.find(s => s.id === site.id)) {
        skipped++
      }
      else {
        sites.value.push({ ...site, updatedAt: site.updatedAt || Date.now() })
        added++
      }
    }
    if (!currentSiteId.value && sites.value.length > 0) {
      currentSiteId.value = sites.value[0].id
    }
    return { added, skipped }
  }

  function clearSites() {
    sites.value.splice(0)
    currentSiteId.value = ''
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
    loadDefaultSites,
    clearSites,
  }
}, {
  persist: true,
})
