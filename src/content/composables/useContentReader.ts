import type { IContentAdapter, ContentDetail, ContentPage, ContentKind } from '@/content/types'
import { useContentHistoryStore } from '@/stores/content-history'
import { ref } from 'vue'

export function useContentReader(
  adapter: IContentAdapter | null,
  ctx: { kind: ContentKind, sourceId: string, resourceId: string },
) {
  const historyStore = useContentHistoryStore()
  const detail = ref<ContentDetail | null>(null)
  const pages = ref<ContentPage[]>([])
  const currentChapterId = ref('')
  const currentPage = ref(0)
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function loadDetail() {
    if (!adapter) return
    loading.value = true
    error.value = null
    try {
      detail.value = await adapter.getDetail(ctx.resourceId)
    } catch (e: any) {
      error.value = e?.message || '加载详情失败'
    } finally {
      loading.value = false
    }
  }

  async function loadChapter(chapterId: string) {
    if (!adapter) return
    loading.value = true
    error.value = null
    try {
      const res = await adapter.getChapter(ctx.resourceId, chapterId, 1)
      pages.value = res.pages
      currentChapterId.value = chapterId
      currentPage.value = 0
    } catch (e: any) {
      error.value = e?.message || '加载章节失败'
    } finally {
      loading.value = false
    }
  }

  function saveProgress(page: number, progress: number) {
    if (!currentChapterId.value) return
    historyStore.upsert({
      kind: ctx.kind,
      sourceId: ctx.sourceId,
      resourceId: ctx.resourceId,
      chapterId: currentChapterId.value,
      page,
      progress,
      updatedAt: Date.now(),
    })
  }

  function nextChapter() {
    if (!detail.value) return null
    const idx = detail.value.chapters.findIndex(c => c.id === currentChapterId.value)
    if (idx < 0 || idx >= detail.value.chapters.length - 1) return null
    return detail.value.chapters[idx + 1]
  }

  function prevChapter() {
    if (!detail.value) return null
    const idx = detail.value.chapters.findIndex(c => c.id === currentChapterId.value)
    if (idx <= 0) return null
    return detail.value.chapters[idx - 1]
  }

  return {
    detail,
    pages,
    currentChapterId,
    currentPage,
    loading,
    error,
    loadDetail,
    loadChapter,
    saveProgress,
    nextChapter,
    prevChapter,
  }
}