/**
 * 桌面漫画阅读器 composable。
 * 竖排图片流 + 滚动，进度 = { progress, scrollTop }。
 *
 * 与小说阅读器的差异：
 *   - 不需要先拉全书目录，prev/next 直接用章节响应里的 prevId/nextId
 *   - 不维护 chapterIndex / totalChapters（API 不提供），history 里记 0
 */
import { ref, computed, nextTick, onScopeDispose } from 'vue'
import {
  getComicChapterContent,
  useComicHistoryStore,
  useComicSettingStore,
  type ComicChapter, type ComicPage,
} from '@zplayer/shared/comic'

export interface ComicReaderHint {
  title?: string
  authors?: string[]
  coverUrl?: string
  lastChapter?: string
}

export function useComicReader(site: string, bookId: string, hint?: ComicReaderHint) {
  const historyStore = useComicHistoryStore()
  const settingStore = useComicSettingStore()

  const chapter = ref<ComicChapter | null>(null)
  const pages = ref<ComicPage[]>([])
  const loading = ref(false)
  const error = ref('')
  const container = ref<HTMLElement | null>(null)
  const scrollProgress = ref(0)

  const hasPrev = computed(() => !!chapter.value?.prevId)
  const hasNext = computed(() => !!chapter.value?.nextId)

  async function openChapter(chapterId: string, scrollTop?: number) {
    const seq = ++loadSeq
    cancelSaveTimer()
    loading.value = true
    error.value = ''
    try {
      const data = await getComicChapterContent(site, bookId, chapterId)
      if (seq !== loadSeq) return
      chapter.value = data.chapter
      pages.value = data.pages
      // 先读 savedScrollTop 再 upsert，避免被重置覆盖
      const savedScrollTop = scrollTop ?? historyStore.getChapterScrollTop(site, bookId, chapterId)
      historyStore.upsert({
        site,
        bookId,
        title: hint?.title || '',
        authors: hint?.authors,
        coverUrl: hint?.coverUrl,
        lastChapter: hint?.lastChapter,
        chapterId,
        chapterTitle: data.chapter.title,
        chapterIndex: 0,
        totalChapters: 0,
      })
      // 必须先关 loading（v-else 的 ref="container" 才会渲染），再 nextTick 恢复 scrollTop
      loading.value = false
      await nextTick()
      if (container.value) {
        container.value.scrollTop = savedScrollTop
        updateProgress()
      }
    }
    catch (e: any) {
      if (seq !== loadSeq) return
      error.value = e?.message || '加载失败'
      loading.value = false
    }
  }

  function updateProgress() {
    const el = container.value
    if (!el) return
    const maxScroll = el.scrollHeight - el.clientHeight
    scrollProgress.value = maxScroll > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 0
  }

  // 章节加载序号：快速连点 prev/next 时丢弃过期请求，避免旧章节覆盖新章节
  let loadSeq = 0
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  function cancelSaveTimer() {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
  }
  onScopeDispose(cancelSaveTimer)

  /** 滚动时更新进度条 + debounce 500ms 保存进度（闭包捕获章节 id，防跨章串写） */
  function onScroll() {
    updateProgress()
    if (saveTimer) clearTimeout(saveTimer)
    const chapterId = chapter.value?.id
    if (!chapterId) return
    saveTimer = setTimeout(() => {
      const el = container.value
      if (!el) return
      const maxScroll = el.scrollHeight - el.clientHeight
      const progress = maxScroll > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 0
      historyStore.saveChapterProgress(site, bookId, chapterId, progress, el.scrollTop)
    }, 500)
  }

  async function prevChapter() {
    if (!chapter.value?.prevId) return
    await openChapter(chapter.value.prevId)
  }

  async function nextChapter() {
    if (!chapter.value?.nextId) return
    await openChapter(chapter.value.nextId)
  }

  return {
    chapter, pages, loading, error, container, scrollProgress,
    hasPrev, hasNext,
    openChapter, onScroll, prevChapter, nextChapter,
    settingStore,
  }
}