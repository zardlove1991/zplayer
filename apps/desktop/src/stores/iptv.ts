import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { IptvSource } from '@zplayer/shared/live'
import { DEFAULT_IPTV_SOURCES } from '@/data/default-iptv-sources'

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
   * 导入内置默认直播源。
   * - 空壳模式（默认）：内置源关闭，返回 0，直播源由用户手动添加。
   * - 非 force（启动自动）：仅当用户一个源都没有时导入，尊重用户主动清空/删除。
   * - force（源管理弹窗「恢复默认源」）：按 id 去重，把缺失的内置源补回。
   * 返回实际新增数量。首个源导入时自动设为当前源。
   */
  function loadDefaultSources(force = false): number {
    if (!__INCLUDE_DEFAULT_SOURCES__) return 0
    if (!force && sources.value.length > 0) return 0
    const existingIds = new Set(sources.value.map(s => s.id))
    let added = 0
    for (const src of DEFAULT_IPTV_SOURCES) {
      if (existingIds.has(src.id)) continue
      sources.value.push({ ...src })
      added++
      if (sources.value.length === 1) {
        currentSourceId.value = src.id
      }
    }
    return added
  }

  /**
   * 聚合插件导入直播源：按 id 去重，返回实际新增数量。
   * 空壳模式（__INCLUDE_DEFAULT_SOURCES__ = false）下直播源由聚合插件 sources.live 提供。
   */
  function importSources(list: IptvSource[]): number {
    const existingIds = new Set(sources.value.map(s => s.id))
    let added = 0
    for (const src of list) {
      if (!src?.id) continue
      if (existingIds.has(src.id)) continue
      sources.value.push({ ...src })
      existingIds.add(src.id)
      added++
      if (sources.value.length === 1) {
        currentSourceId.value = src.id
      }
    }
    return added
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
    loadDefaultSources,
    importSources,
    addSource,
    removeSource,
    updateSource,
  }
}, {
  persist: true,
})
