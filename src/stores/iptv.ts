import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { IptvSource } from '@/types/iptv'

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
    addSource,
    removeSource,
    updateSource,
  }
}, {
  persist: true,
})
