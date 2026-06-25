/**
 * Content source store — manages user-added sources for comic / picture / article kinds.
 *
 * Mirrors stores/site.ts pattern: per-kind current source id + add/remove/update actions.
 * Persisted so user sources survive app restarts.
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { ContentKind, ContentSource } from '@/content/types'

export const useContentSourceStore = defineStore('content-source', () => {
  const sources = ref<ContentSource[]>([])
  const currentSourceIds = ref<Record<ContentKind, string>>({
    comic: '',
    picture: '',
    article: '',
  })

  const sourcesByKind = computed(() => (kind: ContentKind) =>
    sources.value.filter(s => s.kind === kind && s.enabled),
  )

  function addSource(s: ContentSource) {
    if (sources.value.find(x => x.id === s.id)) return
    sources.value.push(s)
    if (!currentSourceIds.value[s.kind]) {
      currentSourceIds.value[s.kind] = s.id
    }
  }

  function removeSource(id: string) {
    const idx = sources.value.findIndex(s => s.id === id)
    if (idx === -1) return
    const removed = sources.value[idx]
    sources.value.splice(idx, 1)
    if (currentSourceIds.value[removed.kind] === id) {
      const next = sources.value.find(s => s.kind === removed.kind && s.enabled)
      currentSourceIds.value[removed.kind] = next?.id ?? ''
    }
  }

  function updateSource(id: string, data: Partial<ContentSource>) {
    const s = sources.value.find(x => x.id === id)
    if (s) Object.assign(s, data)
  }

  function setCurrentSource(kind: ContentKind, id: string) {
    currentSourceIds.value[kind] = id
  }

  return {
    sources,
    currentSourceIds,
    sourcesByKind,
    addSource,
    removeSource,
    updateSource,
    setCurrentSource,
  }
}, {
  persist: true,
})