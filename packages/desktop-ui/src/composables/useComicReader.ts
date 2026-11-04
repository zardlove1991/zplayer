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
import { cacheComicChapter, readCachedComicChapter } from '@/utils/comic-cache'
import { useComicCacheStore } from '@/stores/comic-cache'

export interface ComicReaderHint {
  title?: string
  authors?: string[]
  coverUrl?: string
  lastChapter?: string
}

export function useComicReader(site: string, bookId: string, hint?: ComicReaderHint) {
  const historyStore = useComicHistoryStore()
  const settingStore = useComicSettingStore()
  const cacheStore = useComicCacheStore()

  const chapter = ref<ComicChapter | null>(null)
  const pages = ref<ComicPage[]>([])
  const loading = ref(false)
  const error = ref('')
  const container = ref<HTMLElement | null>(null)
  const scrollProgress = ref(0)
  const cachingChapter = ref(false)

  const isHorizontalReading = computed(() => settingStore.readingMode === 'horizontal')

  const hasPrev = computed(() => !!chapter.value?.prevId)
  const hasNext = computed(() => !!chapter.value?.nextId)

  async function openChapter(chapterId: string) {
    const seq = ++loadSeq
    cancelSaveTimer()
    loading.value = true
    error.value = ''
    try {
      const cached = await readCachedComicChapter(site, bookId, hint?.title, chapterId).catch(() => null)
      const data = cached || await getComicChapterContent(site, bookId, chapterId)
      if (seq !== loadSeq) return
      chapter.value = data.chapter
      pages.value = data.pages
      // 先读归一化进度再 upsert，避免被重置覆盖。像素值会随窗口尺寸与阅读模式变化。
      const savedProgress = historyStore.getChapterProgress(site, bookId, chapterId)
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
        const target = scrollOffsetForProgress(container.value, savedProgress)
        if (isHorizontalReading.value) {
          container.value.scrollLeft = target
          container.value.scrollTop = 0
        }
        else {
          container.value.scrollTop = target
          container.value.scrollLeft = 0
        }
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
    const horizontal = isHorizontalReading.value
    const maxScroll = horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight
    const offset = horizontal ? el.scrollLeft : el.scrollTop
    scrollProgress.value = maxScroll > 0 ? Math.min(1, Math.max(0, offset / maxScroll)) : 0
  }

  function scrollOffsetForProgress(el: HTMLElement, progress: number) {
    const ratio = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0
    const maxScroll = isHorizontalReading.value
      ? el.scrollWidth - el.clientWidth
      : el.scrollHeight - el.clientHeight
    return ratio * Math.max(0, maxScroll)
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
      const progress = scrollProgress.value
      historyStore.saveChapterProgress(
        site,
        bookId,
        chapterId,
        progress,
        isHorizontalReading.value ? undefined : el.scrollTop,
        isHorizontalReading.value ? el.scrollLeft : undefined,
      )
    }, 500)
  }

  function restoreProgressAfterModeChange() {
    const el = container.value
    if (!el) return
    const target = scrollOffsetForProgress(el, scrollProgress.value)
    if (isHorizontalReading.value) {
      el.scrollLeft = target
      el.scrollTop = 0
    }
    else {
      el.scrollTop = target
      el.scrollLeft = 0
    }
    updateProgress()
  }

  async function prevChapter() {
    if (!chapter.value?.prevId) return
    await openChapter(chapter.value.prevId)
  }

  async function nextChapter() {
    if (!chapter.value?.nextId) return
    await openChapter(chapter.value.nextId)
  }

  const isChapterCached = computed(() => {
    const id = chapter.value?.id
    return !!id && cacheStore.isChapterCached(site, bookId, id)
  })

  async function cacheCurrentChapter() {
    const current = chapter.value
    if (!current || cachingChapter.value) return
    cachingChapter.value = true
    try {
      const result = await cacheComicChapter({
        site,
        comicId: bookId,
        comicTitle: hint?.title || '未知漫画',
        author: hint?.authors?.join(' / '),
        coverUrl: hint?.coverUrl,
        chapter: current,
      })
      if (result.status === 'downloaded' && current.id) {
        const local = await readCachedComicChapter(site, bookId, hint?.title, current.id).catch(() => null)
        if (local && chapter.value?.id === current.id) pages.value = local.pages
      }
      return result
    }
    finally {
      cachingChapter.value = false
    }
  }

  return {
    chapter, pages, loading, error, container, scrollProgress,
    hasPrev, hasNext,
    isHorizontalReading,
    openChapter, onScroll, prevChapter, nextChapter,
    restoreProgressAfterModeChange,
    isChapterCached, cachingChapter, cacheCurrentChapter,
    settingStore,
  }
}
