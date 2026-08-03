/**
 * 桌面阅读器 composable。
 * 整章渲染 + 滚动（非分页），进度 = { progress, scrollTop }。
 */
import { ref, nextTick } from 'vue'
import {
  getNovelChapterContent, useNovelHistoryStore, useNovelSettingStore,
  type NovelBook, type NovelChapter,
} from '@zplayer/shared/novel'
import { loadBook } from './novel-book-cache'

export function useNovelReader(site: string, bookId: string) {
  const historyStore = useNovelHistoryStore()
  const settingStore = useNovelSettingStore()

  const book = ref<NovelBook | null>(null)
  const chapter = ref<NovelChapter | null>(null)
  const content = ref('')
  const loading = ref(false)
  const error = ref('')

  const container = ref<HTMLElement | null>(null)

  /** 章节正文 → 段落数组（按空行分段） */
  function splitParagraphs(text: string): string[] {
    return text.split(/\r?\n+/).map(s => s.trim()).filter(Boolean)
  }

  async function openChapter(chapterId: string, scrollTop = 0) {
    loading.value = true
    error.value = ''
    try {
      if (!book.value) {
        book.value = await loadBook(site, bookId)
      }
      const idx = book.value.chapters.findIndex(c => c.id === chapterId)
      if (idx === -1) throw new Error('章节不存在')
      chapter.value = book.value.chapters[idx]
      // 在 upsert 之前读 savedScrollTop（避免被重置覆盖）
      const savedScrollTop = scrollTop || historyStore.getChapterScrollTop(site, bookId, chapterId)
      content.value = await getNovelChapterContent(site, bookId, chapterId, chapter.value.url)
      historyStore.upsert({
        site,
        bookId,
        title: book.value.title,
        author: book.value.author,
        coverUrl: book.value.coverUrl,
        latestChapter: book.value.latestChapter,
        sourceUrl: book.value.sourceUrl,
        chapterId,
        chapterTitle: chapter.value.title,
        chapterIndex: idx,
        totalChapters: book.value.chapters.length,
      })
      await nextTick()
      if (container.value) {
        container.value.scrollTop = savedScrollTop
      }
    }
    catch (e: any) {
      error.value = e?.message || '加载失败'
    }
    finally {
      loading.value = false
    }
  }

  /** 滚动时保存进度（debounce 500ms） */
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  function onScroll() {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      const el = container.value
      if (!el || !chapter.value) return
      const maxScroll = el.scrollHeight - el.clientHeight
      const progress = maxScroll > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 0
      historyStore.saveChapterProgress(site, bookId, chapter.value.id, progress, el.scrollTop)
    }, 500)
  }

  async function prevChapter() {
    if (!book.value || !chapter.value) return
    const idx = book.value.chapters.findIndex(c => c.id === chapter.value!.id)
    if (idx > 0) await openChapter(book.value.chapters[idx - 1].id)
  }

  async function nextChapter() {
    if (!book.value || !chapter.value) return
    const idx = book.value.chapters.findIndex(c => c.id === chapter.value!.id)
    if (idx < book.value.chapters.length - 1) await openChapter(book.value.chapters[idx + 1].id)
  }

  return {
    book, chapter, content, loading, error, container,
    splitParagraphs, openChapter, onScroll, prevChapter, nextChapter, settingStore,
  }
}
