import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { IptvSource } from '../types'

export interface IptvImportResult {
  added: number
  updated: number
}

export const useIptvStore = defineStore('iptv', () => {
  const sources = ref<IptvSource[]>([])
  const currentSourceId = ref<string>('')

  const currentSource = computed(() =>
    sources.value.find(s => s.id === currentSourceId.value),
  )

  const enabledSources = computed(() =>
    sources.value.filter(s => s.enabled),
  )

  function setCurrentSource(id: string) {
    currentSourceId.value = id
  }

  /**
   * 聚合插件导入直播源：按 id upsert，内容变化时更新既有配置。
   * 直播源清单由私有聚合插件或用户导入提供。
   */
  function isSameSource(a: IptvSource, b: IptvSource): boolean {
    const { lastSyncAt: _aLastSyncAt, ...left } = a
    const { lastSyncAt: _bLastSyncAt, ...right } = b
    return JSON.stringify(left) === JSON.stringify(right)
  }

  function importSources(list: IptvSource[], opts: { preserveDisabled?: boolean } = {}): IptvImportResult {
    // preserveDisabled（tvbox 重同步用）：已存在且被用户手动停用的源不复活。
    const preserveDisabled = opts.preserveDisabled === true
    const result = { added: 0, updated: 0 }
    for (const src of list) {
      if (!src?.id) continue
      const index = sources.value.findIndex(s => s.id === src.id)
      if (index === -1) {
        sources.value.push({ ...src })
        result.added++
        if (sources.value.length === 1) {
          currentSourceId.value = src.id
        }
        continue
      }
      const incoming = preserveDisabled && sources.value[index].enabled === false
        ? { ...src, enabled: false }
        : src
      if (isSameSource(sources.value[index], incoming)) continue
      sources.value[index] = {
        ...incoming,
        lastSyncAt: incoming.lastSyncAt ?? sources.value[index].lastSyncAt,
      }
      result.updated++
    }
    return result
  }
  function addSource(source: IptvSource) {
    sources.value.push(source)
    if (sources.value.length === 1) {
      currentSourceId.value = source.id
    }
  }

  function removeSource(id: string) {
    const idx = sources.value.findIndex(s => s.id === id)
    if (idx !== -1) {
      sources.value.splice(idx, 1)
      if (currentSourceId.value === id) {
        currentSourceId.value = sources.value[0]?.id ?? ''
      }
    }
  }

  function updateSource(id: string, data: Partial<IptvSource>) {
    const source = sources.value.find(s => s.id === id)
    if (source) Object.assign(source, data)
  }

  return {
    sources,
    currentSourceId,
    currentSource,
    enabledSources,
    setCurrentSource,
    importSources,
    addSource,
    removeSource,
    updateSource,
  }
}, {
  persist: true,
})
