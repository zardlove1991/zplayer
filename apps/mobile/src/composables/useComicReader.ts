import type {ComicChapter, ComicPage} from '@zplayer/shared/comic';
import type {Ref} from 'vue';
import {
  
  
  getComicChapterContent,
  useComicHistoryStore,
  useComicSettingStore
} from '@zplayer/shared/comic'
/**
 * 移动端漫画阅读器 composable（scroll-view 竖排图片流）。
 *
 * 与桌面版差异：
 *   - 滚动容器是 scroll-view，@scroll 直接给 scrollTop/scrollHeight，进度计算更稳
 *   - 章节切换后 scroll-view 以 :key 重建，:scroll-top 初值即可恢复进度
 *   - prev/next 直接用章节响应里的 prevId/nextId，不需要先拉全本目录
 *   - site / bookId 支持 string 或 Ref<string>（uni-app 路由参数在 onLoad 才就绪，页面传 ref 即可）
 *
 * 进度 = { progress, scrollTop }，写入 shared comic-history store（跨端同 schema）。
 */
import { computed, isRef, nextTick, onScopeDispose, ref  } from 'vue'

export interface ComicReaderHint {
  title?: string
  authors?: string[]
  coverUrl?: string
  lastChapter?: string
}

function toValue(v: string | Ref<string>): string {
  return typeof v === 'string' ? v : v.value
}

function resolveHint(hint?: ComicReaderHint | Ref<ComicReaderHint | undefined> | (() => ComicReaderHint | undefined)): ComicReaderHint | undefined {
  if (!hint) return undefined
  if (typeof hint === 'function') return hint()
  if (isRef(hint)) return hint.value
  return hint
}

export function useComicReader(site: string | Ref<string>, bookId: string | Ref<string>, hint?: ComicReaderHint | Ref<ComicReaderHint | undefined> | (() => ComicReaderHint | undefined)) {
  const historyStore = useComicHistoryStore()
  const settingStore = useComicSettingStore()

  // 每次 openChapter 调用时取最新值：uni-app 路由参数在 onLoad 才赋值，setup 时可能为空
  const siteId = computed(() => toValue(site))
  const bookIdValue = computed(() => toValue(bookId))

  const chapter = ref<ComicChapter | null>(null)
  const pages = ref<ComicPage[]>([])
  const loading = ref(false)
  const error = ref('')
  /** 当前正在加载/最后尝试加载的章节 id（加载失败后重试用） */
  const requestedChapterId = ref('')
  /** scroll-view :scroll-top 绑定值（章节切换时先置 0 再设目标值，触发重建） */
  const scrollTop = ref(0)
  /** 当前章节滚动进度 0-1 */
  const progress = ref(0)
  /** scroll-view 视口高度（px），由页面传入，用于进度计算 */
  const viewportHeight = ref(0)

  const hasPrev = computed(() => !!chapter.value?.prevId)
  const hasNext = computed(() => !!chapter.value?.nextId)

  let loadSeq = 0
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  function cancelSaveTimer() {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
  }
  onScopeDispose(cancelSaveTimer)

  /** 视口高度测量结果回填（页面 onReady 时调用） */
  function setViewportHeight(h: number) {
    viewportHeight.value = h
  }

  async function openChapter(chapterId: string) {
    requestedChapterId.value = chapterId
    const sid = siteId.value
    const bid = bookIdValue.value
    const h = resolveHint(hint)
    if (!sid || !bid) {
      error.value = '缺少站点或漫画参数'
      loading.value = false
      return
    }
    const seq = ++loadSeq
    cancelSaveTimer()
    loading.value = true
    error.value = ''
    try {
      const data = await getComicChapterContent(sid, bid, chapterId)
      if (seq !== loadSeq) return
      chapter.value = data.chapter
      pages.value = data.pages
      // 先读 savedScrollTop 再 upsert，避免被重置覆盖
      const savedScrollTop = historyStore.getChapterScrollTop(sid, bid, chapterId)
      historyStore.upsert({
        site: sid,
        bookId: bid,
        title: h?.title || '',
        authors: h?.authors,
        coverUrl: h?.coverUrl,
        lastChapter: h?.lastChapter,
        chapterId,
        chapterTitle: data.chapter.title,
        chapterIndex: 0,
        totalChapters: 0,
      })
      // 关键：先重置再赋值，scroll-view 以 :key 重建后 :scroll-top 初值才生效
      scrollTop.value = 0
      loading.value = false
      await nextTick()
      scrollTop.value = savedScrollTop > 0 ? savedScrollTop : 0
      progress.value = 0
    }
    catch (e: any) {
      if (seq !== loadSeq) return
      error.value = e?.message || '加载失败'
      loading.value = false
    }
  }

  /**
   * scroll-view @scroll 回调。
   * e.detail: { scrollTop, scrollHeight }；滚动时同步 scrollTop + 更新进度条 + debounce 500ms 保存进度。
   * 注意：scroll-view 是单向绑定，用户滚动后 :scroll-top 不会自动回写 ref，必须在这里同步，
   * 否则 saveNow / onUnmounted 兜底保存的是章节初值。
   */
  function onScroll(e: any) {
    const scrollHeight = e?.detail?.scrollHeight || 0
    const top = e?.detail?.scrollTop || 0
    scrollTop.value = top
    const max = Math.max(0, scrollHeight - viewportHeight.value)
    progress.value = max > 0 ? Math.min(1, Math.max(0, top / max)) : 0

    if (saveTimer) clearTimeout(saveTimer)
    const chapterId = chapter.value?.id
    if (!chapterId) return
    // 快照全部保存参数，避免回调执行时读到已切换的 site/book/progress（跨章节串写历史）
    const sid = siteId.value
    const bid = bookIdValue.value
    const pid = progress.value
    saveTimer = setTimeout(() => {
      historyStore.saveChapterProgress(sid, bid, chapterId, pid, top)
    }, 500)
  }

  /** 手动保存当前进度（onUnmounted 兜底） */
  function saveNow() {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    const chapterId = chapter.value?.id
    if (!chapterId) return
    historyStore.saveChapterProgress(siteId.value, bookIdValue.value, chapterId, progress.value, scrollTop.value)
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
    chapter,
    pages,
    loading,
    error,
    scrollTop,
    progress,
    hasPrev,
    hasNext,
    openChapter,
    requestedChapterId,
    onScroll,
    saveNow,
    prevChapter,
    nextChapter,
    setViewportHeight,
    settingStore,
  }
}