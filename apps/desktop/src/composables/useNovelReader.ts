/**
 * 桌面阅读器 composable。
 * 整章渲染 + 滚动（非分页），进度 = { progress, scrollTop }。
 *
 * 换源兜底：
 *   - auto fallback：首次 openChapter 调 lookupBook(site, bookId, hint)，切换后更新内部 ref
 *   - 用户主动换源：调 getNovelBookDetail（不走 fallback）+ historyStore.migrateRecord
 */
import { ref, nextTick } from 'vue'
import {
  getNovelChapterContent, lookupBook, getNovelBookDetail,
  useNovelHistoryStore, useNovelSettingStore,
  type NovelBook, type NovelChapter, type BookLookupHint,
} from '@zplayer/shared/novel'
import { loadBook } from './novel-book-cache'

export function useNovelReader(site: string, bookId: string, hint?: BookLookupHint) {
  const historyStore = useNovelHistoryStore()
  const settingStore = useNovelSettingStore()

  // 原路由参数（不变，store 比对/写入用）
  const originalSite = site
  const originalBookId = bookId

  // 当前源（换源后更新，章节抓取用）
  const currentSite = ref(site)
  const currentBookId = ref(bookId)
  let bookFirstLoaded = false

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
        if (!bookFirstLoaded) {
          // 首次加载：走 lookupBook（可能 fallback）
          const { book: data, switched } = await lookupBook(currentSite.value, currentBookId.value, hint)
          book.value = data
          if (switched) {
            currentSite.value = data.site
            currentBookId.value = data.bookId
          }
          bookFirstLoaded = true
        }
        else {
          // 后续换源加载：用 loadBook（缓存 + 无 fallback，用户已选源）
          book.value = await loadBook(currentSite.value, currentBookId.value)
        }
      }
      const idx = book.value.chapters.findIndex(c => c.id === chapterId)
      if (idx === -1) throw new Error('章节不存在')
      chapter.value = book.value.chapters[idx]
      // 在 upsert 之前读 savedScrollTop（避免被重置覆盖）
      const savedScrollTop = scrollTop || historyStore.getChapterScrollTop(originalSite, originalBookId, chapterId)
      content.value = await getNovelChapterContent(currentSite.value, currentBookId.value, chapterId, chapter.value.url)
      // 使用原路由 key 写 store
      historyStore.upsert({
        site: originalSite,
        bookId: originalBookId,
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
      historyStore.saveChapterProgress(originalSite, originalBookId, chapter.value.id, progress, el.scrollTop)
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

  /** 用户主动换源：用 getNovelBookDetail（不走 fallback）+ migrateRecord */
  async function switchSource(newSite: string, newBookId: string) {
    const newBook = await getNovelBookDetail(newSite, newBookId)
    if (!newBook.chapters?.length) throw new Error('该源无章节')
    // 迁移 history
    historyStore.migrateRecord(originalSite, originalBookId, newSite, newBookId, {
      title: newBook.title, author: newBook.author,
    })
    currentSite.value = newSite
    currentBookId.value = newBookId
    book.value = newBook
  }

  /** 调用方在换源后同步内部变量（如果需要直接改而不走 switchSource） */
  function updateSource(newSite: string, newBookId: string) {
    currentSite.value = newSite
    currentBookId.value = newBookId
  }

  return {
    book, chapter, content, loading, error, container,
    splitParagraphs, openChapter, onScroll, prevChapter, nextChapter, settingStore,
    originalSite, originalBookId, currentSite, currentBookId,
    switchSource, updateSource,
  }
}
