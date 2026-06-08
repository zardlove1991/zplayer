import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export interface Site {
  id: string
  name: string
  url: string
  type: 't0' | 't1' | 't3-alist' | 't3-appys-v2' | 't4-drpys' | 't4-drpyjs0' | 't4-catvod'
  enabled: boolean
  ext?: Record<string, any>
}

const DEFAULT_SITES: Site[] = [
  { id: 'cee28b66-5bc6-4523-873b-a5f680ced375', name: '非凡资源', url: 'http://www.ffzy.tv/api.php/provide/vod/', type: 't1', enabled: true },
  { id: 'dab5d7cc-cb2a-4aef-8a49-366ab77920ba', name: '快车资源', url: 'https://caiji.kuaichezy.org/api.php/provide/vod/?ac=list', type: 't1', enabled: true },
  { id: 'bade40b9-4f77-4d5e-ae16-f60029d564c4', name: '无尽资源', url: 'https://api.wujinapi.me/api.php/provide/vod/', type: 't1', enabled: true },
  { id: '24ee923c-99b9-4a3d-97d4-0ce3ddeedc19', name: '天空影院', url: 'https://subocj.com/api.php/provide/vod/at/json', type: 't1', enabled: true },
  { id: '5054fd48-f76b-455b-b1e8-89d60945ee50', name: '金蝉官方', url: 'https://zy.jinchancaiji.com/api.php/provide/vod/?ac=list', type: 't1', enabled: true },
  { id: '12d6f47b-7d21-444e-b1d7-993f2ffef370', name: '天堂资源', url: 'https://jszyapi.com/api.php/provide/vod', type: 't1', enabled: true },
  { id: '06d24598-e474-465d-a0f8-25d145a6455f', name: '樱花资源', url: 'https://m3u8.apiyhzy.com/api.php/provide/vod/', type: 't1', enabled: true },
  { id: '0ba08d11-e472-4e7a-b551-9dec922d94ee', name: '闪电资源', url: 'http://sdzyapi.com/api.php/provide/vod/', type: 't1', enabled: true },
  { id: 'faf06271-1603-4510-b3f2-60ab03fb3555', name: '红牛资源', url: 'https://www.hongniuzy2.com/api.php/provide/vod/', type: 't1', enabled: true },
  { id: '0a55961b-6c11-40a0-ad37-12072809e810', name: '魔都资源', url: 'https://www.mdzyapi.com/api.php/provide/vod/?ac=list', type: 't1', enabled: true },
  { id: 'cb84641e-b78b-49eb-9ebb-d38eee2dc68f', name: '金鹰云资源', url: 'https://jyzyapi.com/provide/vod/from/jinyingyun/at/json', type: 't1', enabled: true },
  { id: '05bba592-a631-426f-9c71-fddb106c0b0c', name: '豆瓣资源', url: 'https://caiji.dbzy5.com/api.php/provide/vod/at/josn/', type: 't1', enabled: true },
  { id: '74cc0972-5f85-4814-a3a0-d09935604688', name: '猫眼资源', url: 'https://api.maoyanapi.top/api.php/provide/vod', type: 't1', enabled: true },
  { id: '16a7a023-11fb-4b28-8071-15c190513528', name: '豆瓣资源2', url: 'https://caiji.dbzy5.com/api.php/provide/vod/at/josn/', type: 't1', enabled: true },
  { id: '58db0d36-84c4-4009-ba74-1126808bc4e1', name: '如意资源', url: 'https://cj.rycjapi.com/api.php/provide/vod/?ac=list', type: 't1', enabled: true },
  { id: '1746369f-f6dc-4983-b8ab-bf685393b901', name: '爱奇艺资源', url: 'https://iqiyizyapi.com/api.php/provide/vod', type: 't1', enabled: true },
  { id: '52a50aaa-9aef-467c-9c8f-afd752f51c40', name: '香蕉资源', url: 'https://www.xiangjiaozyw.com/api.php/provide/vod/?ac=list', type: 't1', enabled: true },
  { id: 'a2467ab6-cc9f-4496-9c59-ea898addac31', name: '卧龙资源', url: 'https://collect.wolongzy.cc/api.php/provide/vod/?ac=list', type: 't1', enabled: true },
  { id: '7faaf55f-f705-46f0-956b-7b9f4f14e3ea', name: '量子资源', url: 'http://cj.lziapi.com/api.php/provide/vod/', type: 't1', enabled: true },
]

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

  function initDefaults() {
    if (sites.value.length === 0) {
      sites.value = DEFAULT_SITES.map(s => ({ ...s }))
      currentSiteId.value = DEFAULT_SITES[0].id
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
    initDefaults,
  }
}, {
  persist: true,
})
