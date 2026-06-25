/**
 * Content bookmark store — user-saved positions inside a content resource.
 *
 * Keyed by (kind, sourceId, resourceId, chapterId) — a single resource may have many
 * bookmarked chapters/pages. Mirrors stores/favorite.ts toggle semantics.
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { ContentBookmarkItem } from '@/content/types'

export const useContentBookmarkStore = defineStore('content-bookmark', () => {
  const bookmarks = ref<ContentBookmarkItem[]>([])

  function keyOf(it: Pick<ContentBookmarkItem, 'kind' | 'sourceId' | 'resourceId' | 'chapterId'>) {
    return `${it.kind}::${it.sourceId}::${it.resourceId}::${it.chapterId}`
  }

  function has(it: Pick<ContentBookmarkItem, 'kind' | 'sourceId' | 'resourceId' | 'chapterId'>) {
    return bookmarks.value.some(b => keyOf(b) === keyOf(it))
  }

  function add(item: Omit<ContentBookmarkItem, 'createdAt'>) {
    const full: ContentBookmarkItem = { ...item, createdAt: Date.now() }
    if (has(full)) return
    bookmarks.value.unshift(full)
  }

  function remove(kind: string, sourceId: string, resourceId: string, chapterId: string) {
    const k = `${kind}::${sourceId}::${resourceId}::${chapterId}`
    const idx = bookmarks.value.findIndex(b => keyOf(b) === k)
    if (idx >= 0) bookmarks.value.splice(idx, 1)
  }

  function toggle(item: Omit<ContentBookmarkItem, 'createdAt'>) {
    if (has(item)) remove(item.kind, item.sourceId, item.resourceId, item.chapterId)
    else add(item)
  }

  return { bookmarks, has, add, remove, toggle }
}, {
  persist: true,
})