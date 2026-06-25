import { useContentSourceStore } from '@/stores/content-source'
import { createContentAdapter } from '@/adapters/content/factory'
import type { ContentKind, ContentSource, IContentAdapter } from '@/content/types'
import { computed } from 'vue'

export function useContentSource() {
  const store = useContentSourceStore()

  function getAdapter(kind: ContentKind, sourceId?: string): IContentAdapter | null {
    const source: ContentSource | undefined = sourceId
      ? store.sources.find(s => s.id === sourceId)
      : store.sources.find(s => s.id === store.currentSourceIds[kind])
    if (!source) return null
    try {
      return createContentAdapter(source)
    } catch {
      return null
    }
  }

  function currentAdapter(kind: ContentKind) {
    return computed<IContentAdapter | null>(() => getAdapter(kind))
  }

  return {
    sources: computed(() => store.sources.filter(s => s.enabled)),
    allSources: computed(() => store.sources),
    currentSourceIds: computed(() => store.currentSourceIds),
    getAdapter,
    currentAdapter,
  }
}