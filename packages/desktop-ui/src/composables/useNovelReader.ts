/**
 * 桌面阅读器 composable。
 * 整章渲染 + 滚动（非分页），进度 = { progress, scrollTop }。
 *
 * 换源兜底：
 *   - auto fallback：首次 openChapter 调 lookupBook(site, bookId, hint)，切换后更新内部 ref
 *   - 用户主动换源：调 getNovelBookDetail（不走 fallback）+ historyStore.migrateRecord
 */
import { ref, nextTick, watch } from 'vue'
import {
  getNovelChapterContent, getNovelChapterPage, lookupBook, getNovelBookDetail, preloadNovelAllChapters, splitParagraphs, convertChinese,
  useNovelHistoryStore, useNovelSettingStore,
  type NovelBook, type NovelChapter, type BookLookupHint,
} from '@zplayer/shared/novel'
import { loadBook } from './novel-book-cache'
import { readNovelChapterContent, saveNovelChapter } from '@/utils/novel-cache'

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
  // 原始正文（未做简繁转换），用于写穿缓存
  const rawContent = ref('')
  const loading = ref(false)
  const error = ref('')
  // 章内分页（章内分页源用，如 sourceA 长章拆成多页）
  const chapterTotalPages = ref(1)
  const loadedPages = ref(1)
  const loadingMore = ref(false)

  const container = ref<HTMLElement | null>(null)

  /** 按阅读字符集设置转换正文（简体/繁体） */
  function toDisplayContent(raw: string): string {
    return convertChinese(raw, settingStore.charSet)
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
          // 分页源 (sourceA/sourceB) 首页只有 ~100 章，预加载全部分页，
          // 否则旧章节 findIndex 失败、prev/next 到 100 章就断
          if ((data.totalPages || 1) > 1) {
            const all = await preloadNovelAllChapters(data.site, data.bookId).catch(() => [])
            if (all.length > book.value!.chapters.length) {
              book.value = { ...book.value!, chapters: all }
            }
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
      // 显式翻章/重开当前章：连续滚动的衔接章作废（新章从顶部读起）
      clearAppendedSections()
      // 在 upsert 之前读 savedScrollTop（避免被重置覆盖）
      const savedScrollTop = scrollTop || historyStore.getChapterScrollTop(originalSite, originalBookId, chapterId)
      // 章内分页：优先取第 1 页（懒加载后续页），不支持时分页的源一次性拿整章
      loadedPages.value = 1
      chapterTotalPages.value = 1
      const chapterUrl = chapter.value.url
      // 读穿：本地已缓存则直接离线渲染
      const cached = await readNovelChapterContent(originalSite, originalBookId, book.value.title, chapter.value)
      if (cached) {
        // 分页源（sourceA 长章拆多页）即使有缓存也以网络第 1 页为准：
        // 旧缓存可能是旧规则整章抓取/半章写穿的陈旧内容，直接渲染会丢失懒加载分页。
        // 网络不可用（离线）时 getNovelChapterPage 抛错回退到缓存整章渲染。
        const firstPage = chapterUrl
          ? await getNovelChapterPage(currentSite.value, chapterUrl, 1).catch(() => null)
          : null
        if (firstPage && (firstPage.totalPages || 1) > 1) {
          rawContent.value = firstPage.content || ''
          content.value = toDisplayContent(rawContent.value)
          chapterTotalPages.value = firstPage.totalPages || 1
          loadedPages.value = 1
          // 多页章节不在此写穿：等 loadNextChapterPage 拉完所有页再写（下方 else 分支同）
        }
        else {
          rawContent.value = cached
          content.value = toDisplayContent(cached)
          chapterTotalPages.value = 1
          loadedPages.value = 1
        }
      }
      else {
        const firstPage = chapterUrl ? await getNovelChapterPage(currentSite.value, chapterUrl, 1) : null
        if (firstPage) {
          rawContent.value = firstPage.content || ''
          content.value = toDisplayContent(rawContent.value)
          chapterTotalPages.value = firstPage.totalPages || 1
          // 单页章节可直接写穿；多页章节等 loadNextChapterPage 拉完再写
        if ((firstPage.totalPages || 1) <= 1 && rawContent.value) {
          saveNovelChapter({
            site: originalSite,
            bookId: originalBookId,
            bookTitle: book.value.title,
            author: book.value.author,
            coverUrl: book.value.coverUrl,
            chapter: chapter.value,
            content: rawContent.value,
          }).catch(e => console.warn('[novel-cache] write-through failed:', e))
        }
        }
        else {
          rawContent.value = await getNovelChapterContent(currentSite.value, currentBookId.value, chapterId, chapterUrl)
          content.value = toDisplayContent(rawContent.value)
        if (rawContent.value) {
          saveNovelChapter({
            site: originalSite,
            bookId: originalBookId,
            bookTitle: book.value.title,
            author: book.value.author,
            coverUrl: book.value.coverUrl,
            chapter: chapter.value,
            content: rawContent.value,
          }).catch(e => console.warn('[novel-cache] write-through failed:', e))
        }
        }
      }
      // 使用原路由 key 写 store
      historyStore.upsert({
        site: originalSite,
        bookId: originalBookId,
        title: book.value.title,
        author: book.value.author || hint?.author || '',
        coverUrl: book.value.coverUrl,
        latestChapter: book.value.latestChapter,
        sourceUrl: book.value.sourceUrl,
        chapterId,
        chapterTitle: chapter.value.title,
        chapterIndex: idx,
        totalChapters: book.value.chapters.length,
      })
      // 必须先关闭 loading，v-else 的 ref="container" 才会渲染，
      // 否则 container.value 为 null，scrollTop 恢复静默失败
      loading.value = false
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

    // 章内分页：接近底部时懒加载下一页
    const el = container.value
    if (el && !loadingMore.value && loadedPages.value < chapterTotalPages.value
      && el.scrollTop + el.clientHeight >= el.scrollHeight - 150) {
      loadNextChapterPage()
    }

    // 连续滚动衔接（autoLoadNext 开启）：锚点章分页已拉全 && 距底 600px 内 → 衔接下一章。
    // 分页未拉全时让位给上面的章内懒加载（避免衔接章插在半章中间）。
    if (el && settingStore.autoLoadNext && !loading.value && loadedPages.value >= chapterTotalPages.value
      && el.scrollTop + el.clientHeight >= el.scrollHeight - 600) {
      void appendNextChapter()
    }
    if (el) updateActiveAppended(el)
  }

  /** 章内分页懒加载：抓取下一页正文追加到 content */
  async function loadNextChapterPage() {
    if (!chapter.value?.url || loadingMore.value || loadedPages.value >= chapterTotalPages.value) return
    loadingMore.value = true
    try {
      const next = loadedPages.value + 1
      const page = await getNovelChapterPage(currentSite.value, chapter.value.url, next)
      if (page?.content) {
        rawContent.value = rawContent.value ? `${rawContent.value}\n${page.content}` : page.content
        content.value = toDisplayContent(rawContent.value)
        loadedPages.value = next
        // 全部页拉完才写穿，避免半章被 reconcile 扫成已完成
        if (book.value && chapter.value && loadedPages.value >= chapterTotalPages.value) {
          saveNovelChapter({
            site: originalSite,
            bookId: originalBookId,
            bookTitle: book.value.title,
            author: book.value.author,
            coverUrl: book.value.coverUrl,
            chapter: chapter.value,
            content: rawContent.value,
          }).catch(e => console.warn('[novel-cache] write-through failed:', e))
        }
      }
    }
    catch { /* 静默：单页失败不影响已加载内容 */ }
    finally {
      loadingMore.value = false
    }
  }

  async function prevChapter() {
    if (!book.value || !chapter.value) return
    const idx = book.value.chapters.findIndex(c => c.id === chapter.value!.id)
    if (idx > 0) await openChapter(book.value.chapters[idx - 1].id)
  }

  // ── 连续滚动（autoLoadNext 开启时）：滚近底部自动衔接下一章正文 ──
  // 衔接章作为独立 section 追加在锚点章之后；视口跨过衔接章标题时当前章跟随切换
  // （历史进度/TTS/上一章下一章链路都跟着走），openChapter/换源/简繁切换时清空重置。
  interface NovelAppendedSection { chapter: NovelChapter, content: string }
  const appendedSections = ref<NovelAppendedSection[]>([])
  const appendingNext = ref(false)
  const activeAppendedId = ref<string | null>(null)

  function clearAppendedSections() {
    appendedSections.value = []
    activeAppendedId.value = null
    appendingNext.value = false
  }

  /** 抓整章正文：网络优先（多页章拼全并写穿缓存），失败回退本地缓存 */
  async function fetchWholeChapter(next: NovelChapter): Promise<string> {
    try {
      const firstPage = next.url ? await getNovelChapterPage(currentSite.value, next.url, 1) : null
      let text = firstPage?.content || ''
      const total = firstPage?.totalPages || 1
      for (let p = 2; p <= Math.min(total, 20); p++) {
        const page = await getNovelChapterPage(currentSite.value, next.url!, p).catch(() => null)
        if (!page?.content) break
        text += `\n${page.content}`
      }
      if (text) {
        saveNovelChapter({
          site: originalSite,
          bookId: originalBookId,
          bookTitle: book.value!.title,
          author: book.value!.author,
          coverUrl: book.value!.coverUrl,
          chapter: next,
          content: text,
        }).catch(e => console.warn('[novel-cache] write-through failed:', e))
        return text
      }
    }
    catch { /* 网络失败回退缓存（离线连续阅读） */ }
    return await readNovelChapterContent(originalSite, originalBookId, book.value!.title, next).catch(() => '') || ''
  }

  async function appendNextChapter() {
    if (!book.value || !chapter.value || appendingNext.value) return
    const last = appendedSections.value
    const lastId = last.length ? last[last.length - 1]!.chapter.id : chapter.value.id
    const idx = book.value.chapters.findIndex(c => c.id === lastId)
    if (idx === -1 || idx >= book.value.chapters.length - 1) return
    appendingNext.value = true
    try {
      const next = book.value.chapters[idx + 1]!
      const raw = await fetchWholeChapter(next)
      if (raw) appendedSections.value.push({ chapter: next, content: toDisplayContent(raw) })
    }
    finally {
      appendingNext.value = false
    }
  }

  /** 视口跨过某衔接章标题 → 当前章跟随切换并写阅读历史（进度/TTS/翻章链路跟随视口） */
  function updateActiveAppended(el: HTMLElement) {
    if (!appendedSections.value.length) return
    const containerTop = el.getBoundingClientRect().top
    const probe = el.scrollTop + el.clientHeight * 0.3
    let activeId: string | null = null
    for (const node of Array.from(el.querySelectorAll('[data-append-head]'))) {
      const top = (node as HTMLElement).getBoundingClientRect().top - containerTop + el.scrollTop
      if (top <= probe) activeId = node.getAttribute('data-append-head')
      else break
    }
    if (activeId === activeAppendedId.value) return
    activeAppendedId.value = activeId
    const sec = appendedSections.value.find(s => s.chapter.id === activeId)
    if (!sec || !book.value) return
    chapter.value = sec.chapter
    const idx = book.value.chapters.findIndex(c => c.id === sec.chapter.id)
    historyStore.upsert({
      site: originalSite,
      bookId: originalBookId,
      title: book.value.title,
      author: book.value.author || hint?.author || '',
      coverUrl: book.value.coverUrl,
      latestChapter: book.value.latestChapter,
      sourceUrl: book.value.sourceUrl,
      chapterId: sec.chapter.id,
      chapterTitle: sec.chapter.title,
      chapterIndex: idx,
      totalChapters: book.value.chapters.length,
    })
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
    // 分页源首页只有 ~100 章，换源后同样预加载全部分页
    let chapters = newBook.chapters
    if ((newBook.totalPages || 1) > 1) {
      const all = await preloadNovelAllChapters(newSite, newBookId).catch(() => [])
      if (all.length > newBook.chapters.length) chapters = all
    }
    // 迁移 history
    historyStore.migrateRecord(originalSite, originalBookId, newSite, newBookId, {
      title: newBook.title, author: newBook.author,
    })
    currentSite.value = newSite
    currentBookId.value = newBookId
    book.value = { ...newBook, chapters }
    clearAppendedSections()
  }

  // 简繁切换：重新加载当前章节（openChapter 会从 history 恢复滚动位置）
  watch(() => settingStore.charSet, () => {
    if (book.value && chapter.value && !loading.value) {
      openChapter(chapter.value.id)
    }
  })

  /** 调用方在换源后同步内部变量（如果需要直接改而不走 switchSource） */
  function updateSource(newSite: string, newBookId: string) {
    currentSite.value = newSite
    currentBookId.value = newBookId
  }

  return {
    book, chapter, content, loading, error, container,
    splitParagraphs, openChapter, onScroll, loadNextChapterPage, prevChapter, nextChapter, settingStore,
    chapterTotalPages, loadedPages, loadingMore,
    appendedSections, appendingNext,
    originalSite, originalBookId, currentSite, currentBookId,
    switchSource, updateSource,
  }
}
