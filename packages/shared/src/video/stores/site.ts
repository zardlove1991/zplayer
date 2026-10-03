import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export interface Site {
  id: string
  name: string
  url: string
  type: 't0' | 't1' | 't3-alist' | 't3-appys-v2' | 't4-drpys' | 't4-drpyjs0' | 't4-catvod' | 'bilibili' | 'emby'
  enabled: boolean
  /** t3/t4 扩展参数；t4-drpys 本地脚本可传字符串 URL */
  ext?: string | Record<string, any>
  /** 最后修改时间（同步 LWW 用）。新增/编辑时自动写入。 */
  updatedAt?: number
}

export interface SiteImportResult {
  added: number
  updated: number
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

  function isSameSite(a: Site, b: Site): boolean {
    const { updatedAt: _aUpdatedAt, ...left } = a
    const { updatedAt: _bUpdatedAt, ...right } = b
    return JSON.stringify(left) === JSON.stringify(right)
  }

  function importSites(data: Site[], opts: { preserveDisabled?: boolean } = {}): SiteImportResult {
    // preserveDisabled（tvbox 重同步用）：已存在且被用户手动停用的源不复活——
    // incoming 的 enabled 强制保持 false。其余导入方（手动批量/聚合插件）默认 incoming-wins。
    const preserveDisabled = opts.preserveDisabled === true
    const result = { added: 0, updated: 0 }
    for (const site of data) {
      const index = sites.value.findIndex(s => s.id === site.id)
      if (index === -1) {
        sites.value.push({ ...site, updatedAt: site.updatedAt || Date.now() })
        result.added++
        continue
      }
      const incoming = preserveDisabled && sites.value[index].enabled === false
        ? { ...site, enabled: false }
        : site
      if (isSameSite(sites.value[index], incoming)) continue
      sites.value[index] = { ...incoming, updatedAt: incoming.updatedAt || Date.now() }
      result.updated++
    }
    if (!currentSiteId.value && sites.value.length > 0) {
      currentSiteId.value = sites.value[0].id
    }
    return result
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
    clearSites,
  }
}, {
  persist: true,
})
