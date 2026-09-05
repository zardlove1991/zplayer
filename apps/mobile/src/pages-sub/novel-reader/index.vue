<script setup lang="ts">
/**
 * Novel Reader Page
 *
 * Full-screen immersive reading experience with:
 *   - Canvas-based text pagination (via renderjs bridge)
 *   - Three page-turn animations (cover / transition / none)
 *   - Touch gesture navigation (swipe + tap zones)
 *   - Four reader themes (light / sepia / dark / green)
 *   - Font size / line height adjustment
 *   - Page-level bookmarks
 *   - Auto-load next chapter
 *   - Progress tracking
 */
import {
  paginate, setCharWidths, type Page, type Bookmark,
  getNovelBookDetail, lookupBook, getNovelChapterContent, getNovelChapterPage, type MergedSearchResult,
  resolveBookSources,
  normalizeNovelKey, novelMergeKey,
  type NovelBook, type NovelSearchResult, type BookLookupHint,
  useNovelHistoryStore, useNovelBookshelfStore,
  useNovelSettingStore, useNovelTts, convertChinese, CHAR_SET_OPTIONS,
  type ReaderTheme, type TurnPageType, type NovelTtsEngineName,
} from '@zplayer/shared/novel'
import { uniResolveCache } from '@/utils/novel-resolve-cache'
import { scheduleDataSync } from '@/utils/webdav'
import { readNovelChapterContent, saveNovelChapter, cacheNovelChapter } from '@/utils/novel-cache'
import { useNovelCacheStore } from '@/stores/novel-cache'
import { safeDecodeNovelId } from '@/utils/novel-url'
import { getShellLeft, getShellWidth } from '@/utils/tablet'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const historyStore = useNovelHistoryStore()
const bookshelfStore = useNovelBookshelfStore()
const settingStore = useNovelSettingStore()
const novelCacheStore = useNovelCacheStore()

// ─── System info ────────────────────────────────────────────

const sysInfo = uni.getSystemInfoSync()
const statusBarHeight = sysInfo.statusBarHeight || 0
// 阅读器是限宽壳布局（.reader-page.app-shell-fixed，平板上居中 480px），
// 分页宽度/手势阈值/点击分区都按壳宽与壳偏移算，不能用全屏 windowWidth
const screenWidth = getShellWidth()
const shellLeftX = getShellLeft()
const screenHeight = sysInfo.windowHeight || sysInfo.screenHeight || 667

// ─── Route params ───────────────────────────────────────────

const site = ref('')
const bookId = ref('')
/** 原路由参数快照（store 比对/写入用，换源后 site/bookId ref 会变但 store key 不变） */
const routeOptsSite = ref('')
const routeOptsBookId = ref('')
const startChapterIndex = ref(0)
const startPageIndex = ref(0)
/** hint 用于 lookupBook fallback */
const routeHint = ref<BookLookupHint | undefined>(undefined)

// ─── Book data ──────────────────────────────────────────────

const book = ref<NovelBook | null>(null)
const loading = ref(true)
const loadingChapter = ref(false)

// ─── Chapter state ──────────────────────────────────────────

const currentChapterIndex = ref(0)
const chapterContent = ref('')
const chapterPages = ref<Page[]>([])
const currentPageIndex = ref(0)

// ─── 章内分页（移植桌面端 useNovelReader）────────────────────
// 分页源（规则配了 subPageUrl，长章拆 c123.html / c123_2.html）先渲染第 1 页，
// 翻到末页再懒加载下一页追加。rawChapterContent 存未做简繁转换的原文，写穿缓存用。
const chapterTotalPages = ref(1)
const loadedPages = ref(1)
const loadingMore = ref(false)
const rawChapterContent = ref('')

// ─── Preload cache ──────────────────────────────────────────

/** raw/totalPages/loadedPages 仅 loadChapter 网络路径写入；preload 邻章不含（递归整章视为完整） */
const chapterCache = new Map<number, { content: string; pages: Page[]; raw?: string; totalPages?: number; loadedPages?: number }>()
const MAX_PERSIST_CHAPTERS = 20
const PRELOAD_RANGE = 2

// ─── UI state ───────────────────────────────────────────────

const showMenu = ref(false)
const showSettings = ref(false)
const showSourceSwitch = ref(false)

// ─── TTS (听书) ─────────────────────────────────────────────

const ttsMode = ref(false)
const TTS_RATES = [0.75, 1, 1.25, 1.5, 2]
const tts = useNovelTts({
  content: chapterContent,
  getProgressKey: () => (book.value
    ? {
        site: routeOptsSite.value,
        bookId: routeOptsBookId.value,
        chapterId: book.value.chapters[currentChapterIndex.value]?.id || '',
      }
    : null),
  onChapterEnd: handleChapterEnd,
  onError: (msg) => uni.showToast({ title: '听书失败：' + msg, icon: 'none' }),
})
const {
  isPlaying: ttsPlaying,
  isPaused: ttsPaused,
  currentParagraph: ttsParagraph,
  totalParagraphs: ttsTotal,
  rate: ttsRate,
  engineName: ttsEngineName,
} = tts

function toggleTts() {
  if (ttsMode.value) {
    tts.stop()
    ttsMode.value = false
  }
  else {
    ttsMode.value = true
    tts.play()
  }
}

function cycleRate() {
  const idx = TTS_RATES.indexOf(ttsRate.value)
  tts.setRate(TTS_RATES[(idx + 1) % TTS_RATES.length])
}

function toggleEngine() {
  const next: NovelTtsEngineName = ttsEngineName.value === 'edge' ? 'web-speech' : 'edge'
  tts.switchEngine(next)
  uni.showToast({ title: next === 'edge' ? '已切换为在线语音' : '已切换为本地语音', icon: 'none' })
}

async function handleChapterEnd() {
  if (!book.value || currentChapterIndex.value >= book.value.chapters.length - 1) {
    uni.showToast({ title: '已是最后一章', icon: 'none' })
    ttsMode.value = false
    return
  }
  const ok = await loadChapter(currentChapterIndex.value + 1, 0)
  if (!ok) {
    uni.showToast({ title: '自动翻章失败，请手动翻章', icon: 'none' })
    ttsMode.value = false
    return
  }
  tts.play()
}

async function navigateChapter(fn: () => Promise<boolean>) {
  const wasListening = ttsPlaying.value || ttsPaused.value
  tts.stop()
  try {
    const ok = await fn()
    // 翻章成功才续播：mobile loadChapter 失败时 currentChapterIndex 已前移，
    // 若仍 play() 会用新章 key 读旧正文，进度会记错章节。
    if (wasListening && ok) tts.play()
  }
  catch {
    // loadChapter / switchSource 内部已吞错提示，这里防止未捕获 rejection
  }
}

function playFromCurrentPage() {
  if (!ttsMode.value) return
  const page = chapterPages.value[currentPageIndex.value]
  if (!page || !page.length) return
  tts.playFrom(page[0].pIndex)
}

// ─── Source switching ──────────────────────────────────────

const sourceResults = ref<MergedSearchResult | null>(null)
const sourceSearching = ref(false)

// 字符串归一化已迁移到 @zplayer/shared/novel 的 normalizeNovelKey

async function loadSources() {
  if (sourceResults.value) return
  sourceSearching.value = true
  try {
    const title = book.value?.title || ''
    const author = book.value?.author || ''
    // 复用排行榜的跨源解析：每个源先按"书名+作者"整串搜，落空再降级为纯书名搜
    // （同质规则站站点按 "书名 作者" 整串搜基本返回空，旧实现只搜整串所以几乎拿不到结果）。
    // 结果带 7 天 localStorage 缓存 + 打分排序。
    const sources = await resolveBookSources(title, author, uniResolveCache())
    sourceResults.value = sources.length
      ? {
          key: novelMergeKey(title, author),
          title,
          author,
          preferredSite: sources[0].site,
          primary: sources[0],
          sources,
          sourceCount: sources.length,
        }
      : null
  }
  catch {
    sourceResults.value = null
  }
  finally {
    sourceSearching.value = false
  }
}

async function switchSource(newSite: string, newBookId: string) {
  showSourceSwitch.value = false
  showMenu.value = false

  await navigateChapter(async () => {
    // 先保存当前阅读进度
    saveProgress()

    try {
      uni.showLoading({ title: '切换中...' })
      // 用户主动换源不走 fallback
      const newBook = await getNovelBookDetail(newSite, newBookId)
      if (!newBook.chapters.length) {
        uni.showToast({ title: '该源无章节', icon: 'none' })
        return false
      }

      // 迁移 history 记录：旧 key → 新 key
      historyStore.migrateRecord(
        routeOptsSite.value, routeOptsBookId.value,
        newSite, newBookId,
        { title: newBook.title, author: newBook.author },
      )
      // 更新 routeOpts 同步到新源（此后 store 写新 key）
      routeOptsSite.value = newSite
      routeOptsBookId.value = newBookId

      // 按标题匹配当前章节
      const currentTitle = book.value?.chapters[currentChapterIndex.value]?.title || ''
      let targetIdx = newBook.chapters.findIndex(
        c => normalizeNovelKey(c.title) === normalizeNovelKey(currentTitle),
      )
      if (targetIdx === -1) {
        targetIdx = newBook.chapters.findIndex(
          c => normalizeNovelKey(c.title).includes(normalizeNovelKey(currentTitle))
            || normalizeNovelKey(currentTitle).includes(normalizeNovelKey(c.title)),
        )
      }
      if (targetIdx === -1) targetIdx = 0

      site.value = newSite
      bookId.value = newBookId
      book.value = newBook
      chapterCache.clear()
      return await loadChapter(targetIdx, 0)
    }
    catch (e: any) {
      uni.showToast({ title: e?.message || '切换失败', icon: 'none' })
      return false
    }
    finally {
      uni.hideLoading()
    }
  })
}

watch(showSourceSwitch, (show) => {
  if (show) loadSources()
})

// ─── Touch state ────────────────────────────────────────────

let touchStartX = 0
let touchStartY = 0
let touchDeltaX = 0
let isSwiping = false

// ─── Page animation ─────────────────────────────────────────

const pageTransforms = ref([
  { transform: '-100%', transition: '', zIndex: 1 }, // prev
  { transform: '0', transition: '', zIndex: 2 }, // current
  { transform: '100%', transition: '', zIndex: 3 }, // next
])

// ─── Bookmarks ──────────────────────────────────────────────

const bookmarks = ref<Bookmark[]>([])

function loadBookmarks() {
  try {
    const raw = uni.getStorageSync(getBookmarkKey())
    if (raw) bookmarks.value = JSON.parse(raw)
  }
  catch {}
}

function saveBookmarks() {
  uni.setStorageSync(getBookmarkKey(), JSON.stringify(bookmarks.value))
}

function toggleBookmark() {
  if (!book.value) return
  const idx = bookmarks.value.findIndex(
    b => b.chapterIndex === currentChapterIndex.value && b.pageIndex === currentPageIndex.value,
  )
  if (idx > -1) {
    bookmarks.value.splice(idx, 1)
  }
  else {
    bookmarks.value.push({
      chapterIndex: currentChapterIndex.value,
      pageIndex: currentPageIndex.value,
      title: book.value.chapters[currentChapterIndex.value]?.title || '',
      time: new Date().toLocaleString(),
    })
  }
  saveBookmarks()
}

const isBookmarked = computed(() =>
  bookmarks.value.some(
    b => b.chapterIndex === currentChapterIndex.value && b.pageIndex === currentPageIndex.value,
  ),
)

function getBookmarkKey(): string {
  return `__novel_marks_${routeOptsSite.value}_${routeOptsBookId.value}`
}

// ─── Reader themes ──────────────────────────────────────────

const THEMES: Record<ReaderTheme, { bg: string; text: string; menuBg: string; menuText: string; name: string; skel: string }> = {
  light: { bg: '#FFFFFF', text: '#333333', menuBg: '#F8F8F8', menuText: '#333333', name: '默认', skel: 'rgba(0,0,0,0.08)' },
  sepia: { bg: '#F5EDDF', text: '#5B4636', menuBg: '#EDE5D5', menuText: '#5B4636', name: '纸张', skel: 'rgba(91,70,54,0.1)' },
  dark: { bg: '#1A1A2E', text: '#B0B0B0', menuBg: '#16213E', menuText: '#B0B0B0', name: '夜间', skel: 'rgba(255,255,255,0.08)' },
  green: { bg: '#CCE8CF', text: '#2B4C2B', menuBg: '#B5D6B8', menuText: '#2B4C2B', name: '护眼', skel: 'rgba(43,76,43,0.1)' },
}

const currentTheme = computed(() => THEMES[settingStore.readerTheme])

// ─── Book option for renderjs ───────────────────────────────

const bookOption = computed(() => ({
  fontSize: settingStore.fontSize,
  lineHeight: settingStore.lineHeight,
  titleSize: Math.round(settingStore.fontSize * 1.3),
  lrPadding: 24,
  topPadding: 12,
  bottomPadding: 32,
  infoHeight: 30,
  pGap: settingStore.fontSize * 0.75,
  fontFamily: 'PingFang SC, sans-serif',
  indent: 2,
}))

// ─── Payload for renderjs (DEPRECATED: Plan C 不再用 renderjs) ──
// Plan C：paginate 在父组件同步执行，不走 renderjs

// 实测文字排版区高度：取 .info-bar 顶部位置，文字区 = info 栏顶部 − (状态栏 + 顶部留白)。
// 用实测高度驱动分页，避免静态几何 / box-sizing 估算偏差导致每页底部留白过多。
const measuredTextHeight = ref(0)

// 实测各类字符的实际渲染宽度，替换 canvas.measureText（APP 端 webview canvas 中文测宽 100ms+/call）。
// 通过 uni.createSelectorQuery 测隐藏 text 元素的实际渲染宽度，按字符类别查表求和。
// 完全走 native text layout，不依赖 webview canvas。参考 yingbing-ReadPage/computed.vue。
async function measureCharWidths(): Promise<void> {
  const probeFontSize = 20 // probe 元素固定用 20pt，方便归一化到 @10pt
  const queries = [
    { sel: '.reader-char-probe-chinese', cat: 'chinese' },
    { sel: '.reader-char-probe-lower', cat: 'lower' },
    { sel: '.reader-char-probe-upper', cat: 'upper' },
    { sel: '.reader-char-probe-number', cat: 'number' },
    { sel: '.reader-char-probe-space', cat: 'space' },
    { sel: '.reader-char-probe-special', cat: 'special' },
  ]
  const results = await Promise.all(queries.map(q => new Promise<number>(resolve => {
    uni.createSelectorQuery()
      .select(q.sel)
      .boundingClientRect((data: any) => resolve(data?.width ?? 0))
      .exec()
  })))
  // 只更新测到有效宽度的类别，没测到的保持 DEFAULT（不能全设 0，否则 measureText 返 0 死循环）
  const widths: Record<string, number> = {}
  queries.forEach((q, i) => {
    if (results[i] > 0) widths[q.cat] = results[i] * 10 / probeFontSize
  })
  if (Object.keys(widths).length > 0) setCharWidths(widths)
}

function measureTextHeight(): Promise<void> {
  return new Promise((resolve) => {
    uni.createSelectorQuery()
      .select('.info-bar')
      .boundingClientRect()
      .exec((res: any) => {
        const info = res?.[0]
        if (info && info.top > 0) {
          const h = info.top - statusBarHeight - bookOption.value.topPadding
          if (h > 0)
            measuredTextHeight.value = h
        }
        resolve()
      })
  })
}

// ─── Pagination (Plan C: parent sync, no renderjs) ─────────

const isH5 = typeof window !== 'undefined' && typeof document !== 'undefined'

/** 按阅读字符集设置转换正文（简体/繁体） */
function toDisplayContent(raw: string): string {
  return convertChinese(raw, settingStore.charSet)
}

function runPaginateDirect(content: string, title: string) {
  // Plan C：父组件同步 paginate，不走 renderjs。Plan A/B 三个方案都失败，
  // 渲染层回调链（renderjs -> $ownerInstance.callMethod -> emit -> parent）
  // 在某些真机上不通。直接父组件同步调用最稳。
  const opts = bookOption.value
  const width = screenWidth - opts.lrPadding * 2
  const height = measuredTextHeight.value || (screenHeight - statusBarHeight - opts.topPadding - opts.bottomPadding - opts.infoHeight)

  try {
    const pages = paginate(content, {
      width,
      height,
      fontSize: opts.fontSize,
      lineHeight: opts.lineHeight,
      title,
      titleSize: opts.titleSize,
      titleLineHeight: opts.lineHeight * 1.1,
      titleWeight: '500',
      pGap: opts.pGap,
      titleGap: opts.pGap,
      fontFamily: opts.fontFamily || 'PingFang SC, sans-serif',
      indent: opts.indent || 2,
    })
    chapterPages.value = pages
    loadingChapter.value = false
    chapterCache.set(currentChapterIndex.value, { content, pages })
    preloadAdjacentChapters()
  }
  catch (e: any) {
    uni.showToast({ title: '排版失败', icon: 'none' })
    loadingChapter.value = false
  }
}

// ─── Chapter loading ────────────────────────────────────────

async function loadBook() {
  const pages = getCurrentPages()
  const current = pages[pages.length - 1] as any
  const opts = current?.options || current?.$page?.options

  site.value = opts?.site || ''
  bookId.value = safeDecodeNovelId(opts?.bookId)
  // 快照原路由参数（换源后 site/bookId ref 会变，store 比对/写入必须用原值）
  routeOptsSite.value = site.value
  routeOptsBookId.value = bookId.value
  startChapterIndex.value = Number(opts?.chapter || '0')
  startPageIndex.value = Number(opts?.page || '0')

  const hintTitle = opts?.title ? decodeURIComponent(String(opts.title)) : ''
  const hintAuthor = opts?.author ? decodeURIComponent(String(opts.author)) : ''
  routeHint.value = hintTitle ? { title: hintTitle, author: hintAuthor } : undefined

  if (!site.value || !bookId.value) {
    uni.showToast({ title: '参数错误', icon: 'none' })
    return
  }

  loading.value = true
  try {
    const { book: data, switched } = await lookupBook(site.value, bookId.value, routeHint.value)
    book.value = data
    if (switched) {
      uni.showToast({ title: '原源不可用，已自动换源', icon: 'none' })
      site.value = data.site
      bookId.value = data.bookId
    }
    loadBookmarks()
    await measureTextHeight()
    // 章节进度：优先用 store（routeOpts key），换源后可能越界 → 兜底最后一章
    const last = historyStore.getLastChapter(routeOptsSite.value, routeOptsBookId.value)
    let targetChapter = startChapterIndex.value
    if (last) {
      targetChapter = last.chapterIndex >= data.chapters.length
        ? Math.max(0, data.chapters.length - 1)
        : last.chapterIndex
    }
    await loadChapter(targetChapter, startPageIndex.value)
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '加载失败', icon: 'none' })
  }
  finally {
    loading.value = false
  }
}

async function loadChapter(chapterIndex: number, pageIndex = 0): Promise<boolean> {
  if (!book.value) return false
  const chapter = book.value.chapters[chapterIndex]
  if (!chapter) return false

  currentChapterIndex.value = chapterIndex
  loadingChapter.value = true

  // Check cache.
  // APP 预加载分支只塞了 { content, pages: [] }，命中后页面会空白且
  // currentPageIndex = -1（Math.min(pageIndex, -1)）。所以只有"内容+已排版页"
  // 才算完整命中，pages=[] 视为半命中：复用 content，但仍要触发排版。
  const cached = chapterCache.get(chapterIndex)
  if (cached && cached.pages.length > 0) {
    chapterContent.value = cached.content
    chapterPages.value = cached.pages
    currentPageIndex.value = Math.min(pageIndex, cached.pages.length - 1)
    // 恢复章内分页状态：分页章缓存命中后翻到末页仍要能继续懒加载
    chapterTotalPages.value = cached.totalPages ?? 1
    loadedPages.value = cached.loadedPages ?? cached.totalPages ?? 1
    rawChapterContent.value = cached.raw ?? ''
    loadingChapter.value = false
    resetPageTransforms()
    saveProgress()
    return true
  }
  // 预取过内容但还没排版（APP preload 分支），复用 content 跳过网络请求
  const preloadedContent = cached?.content ?? null

  try {
    // 章内分页探测优先（移植桌面端 useNovelReader）：第 1 页请求兼做内容获取——
    //   totalPages>1 → 懒加载模式，只渲染第 1 页，翻到末页再拉下一页
    //   totalPages<=1 → 探测结果即整章（subPageUrl 源单页 = 全章；其余源 = 递归拼接整章）
    //   探测失败（离线/源挂）→ 回退 内存 preload > 磁盘读穿 > 整章接口
    // preload 内容来自整章递归，视为完整，不探测。
    // 短超时 + 1 次重试快失败：离线时不至于等满 15s×3 才回退缓存。
    let raw = ''
    let probed = false
    let fromDisk = false
    if (!preloadedContent) {
      const probe = chapter.url
        ? await getNovelChapterPage(site.value, bookId.value, chapter.url, 1, { timeout: 8000, retries: 1 }).catch(() => null)
        : null
      if (probe?.content) {
        probed = true
        raw = probe.content
        chapterTotalPages.value = probe.totalPages || 1
        loadedPages.value = 1
      }
    }
    if (!probed) {
      chapterTotalPages.value = 1
      loadedPages.value = 1
      raw = preloadedContent ?? ''
      if (!raw && book.value) {
        // 读穿：先看磁盘缓存（失败静默，不阻塞阅读）
        const disk = await readNovelChapterContent(
          routeOptsSite.value,
          routeOptsBookId.value,
          book.value.title,
          chapter,
        ).catch(() => null)
        if (disk) {
          raw = disk
          fromDisk = true
        }
      }
      if (!raw) {
        raw = await getNovelChapterContent(site.value, bookId.value, chapter.id, chapter.url)
      }
    }
    rawChapterContent.value = raw
    const content = toDisplayContent(raw)
    chapterContent.value = content
    currentPageIndex.value = pageIndex

    // Plan C：所有平台都同步 paginate，不再走 renderjs（renderjs 回调链在真机 APP 上不通）
    runPaginateDirect(content, book.value?.chapters[chapterIndex]?.title || '')

    // 缓存条目补分页状态/原文（runPaginateDirect 只存了 content+pages）：
    // 分页章翻页追加后再次进入本章要能恢复懒加载上下文
    chapterCache.set(chapterIndex, {
      content,
      pages: chapterPages.value,
      raw,
      totalPages: chapterTotalPages.value,
      loadedPages: loadedPages.value,
    })

    // 写穿：仅整章内容才落盘；分页章等 loadNextChapterPage 拉完所有页再写，
    // 避免半章被 reconcile/读穿当成完整缓存（对齐桌面端 dcbb02b7c）
    if (!fromDisk && !preloadedContent && book.value && raw && chapterTotalPages.value <= 1) {
      saveNovelChapter({
        site: routeOptsSite.value,
        bookId: routeOptsBookId.value,
        bookTitle: book.value.title,
        author: book.value.author,
        coverUrl: book.value.coverUrl,
        chapter,
        content: raw,
      }).catch(e => console.warn('[novel-cache] write-through failed:', e))
    }
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '加载章节失败', icon: 'none' })
    loadingChapter.value = false
    return false
  }
  return true
}

async function preloadAdjacentChapters() {
  if (!book.value) return
  const indices = []
  for (let i = 1; i <= PRELOAD_RANGE; i++) {
    if (currentChapterIndex.value + i < book.value.chapters.length) indices.push(currentChapterIndex.value + i)
    if (currentChapterIndex.value - i >= 0) indices.push(currentChapterIndex.value - i)
  }

  for (const idx of indices) {
    if (chapterCache.has(idx)) continue
    const chapter = book.value.chapters[idx]
    if (!chapter) continue

    try {
      const content = toDisplayContent(await getNovelChapterContent(site.value, bookId.value, chapter.id, chapter.url))
      // On H5, paginate directly for preload too
      if (isH5) {
        const opts = bookOption.value
        const width = screenWidth - opts.lrPadding * 2
        const height = measuredTextHeight.value || (screenHeight - statusBarHeight - opts.topPadding - opts.bottomPadding - opts.infoHeight)
        const pages = paginate(content, {
          width, height,
          fontSize: opts.fontSize,
          lineHeight: opts.lineHeight,
          title: chapter.title || '',
          titleSize: opts.titleSize,
          titleLineHeight: opts.lineHeight * 1.1,
          titleWeight: '500',
          pGap: opts.pGap,
          titleGap: opts.pGap,
          fontFamily: opts.fontFamily || 'PingFang SC, sans-serif',
          indent: opts.indent || 2,
        })
        chapterCache.set(idx, { content, pages })
      }
      else {
        // APP: renderjs will paginate when the chapter is actually loaded
        chapterCache.set(idx, { content, pages: [] })
      }
    }
    catch {
      // Silent fail for preload
    }
  }
}

// ─── Page navigation ────────────────────────────────────────

/** 章内分页懒加载：抓下一页正文追加并重排版（移植桌面端 loadNextChapterPage） */
async function loadNextChapterPage(): Promise<boolean> {
  if (!book.value || loadingMore.value) return false
  if (loadedPages.value >= chapterTotalPages.value) return false
  const chapter = book.value.chapters[currentChapterIndex.value]
  if (!chapter?.url) return false
  loadingMore.value = true
  try {
    const next = loadedPages.value + 1
    const page = await getNovelChapterPage(site.value, bookId.value, chapter.url, next).catch(() => null)
    if (!page?.content) return false
    rawChapterContent.value = rawChapterContent.value ? `${rawChapterContent.value}\n${page.content}` : page.content
    const keepIndex = currentPageIndex.value
    const content = toDisplayContent(rawChapterContent.value)
    chapterContent.value = content
    // 重排版：已有内容是纯前缀追加 → 既有页布局稳定，页码原地不动，下一翻进入新内容
    runPaginateDirect(content, chapter.title || '')
    currentPageIndex.value = Math.min(keepIndex, chapterPages.value.length - 1)
    loadedPages.value = next
    // 全部页拉完才写穿，避免半章被读穿/同步当成完整缓存（对齐桌面端）
    if (loadedPages.value >= chapterTotalPages.value) {
      saveNovelChapter({
        site: routeOptsSite.value,
        bookId: routeOptsBookId.value,
        bookTitle: book.value.title,
        author: book.value.author,
        coverUrl: book.value.coverUrl,
        chapter,
        content: rawChapterContent.value,
      }).catch(e => console.warn('[novel-cache] write-through failed:', e))
    }
    return true
  }
  finally {
    loadingMore.value = false
  }
}

async function goNextPage() {
  if (loadingChapter.value || loadingMore.value) return

  if (currentPageIndex.value < chapterPages.value.length - 1) {
    animateFlip('next')
    currentPageIndex.value++
    resetPageTransformsAfterDelay()
    saveProgress()
    return
  }
  // 章内分页：末页且服务端还有未加载页 → 拉下一页追加后原地续翻
  if (loadedPages.value < chapterTotalPages.value) {
    const appended = await loadNextChapterPage()
    if (appended) {
      animateFlip('next')
      currentPageIndex.value++
      resetPageTransformsAfterDelay()
      saveProgress()
      return
    }
    // 追加失败（网络抖动）→ 落到下一章兜底
  }
  if (settingStore.autoLoadNext && book.value && currentChapterIndex.value < book.value.chapters.length - 1) {
    // Last page of chapter → load next chapter
    loadChapter(currentChapterIndex.value + 1, 0)
  }
}

function goPrevPage() {
  if (loadingChapter.value || loadingMore.value) return

  if (currentPageIndex.value > 0) {
    animateFlip('prev')
    currentPageIndex.value--
    resetPageTransformsAfterDelay()
    saveProgress()
  }
  else if (book.value && currentChapterIndex.value > 0) {
    // First page of chapter → load prev chapter (last page)
    loadChapter(currentChapterIndex.value - 1)
  }
}

function goNextChapter() {
  if (!book.value || currentChapterIndex.value >= book.value.chapters.length - 1) return
  navigateChapter(() => loadChapter(currentChapterIndex.value + 1, 0))
}

function goPrevChapter() {
  if (!book.value || currentChapterIndex.value <= 0) return
  navigateChapter(() => loadChapter(currentChapterIndex.value - 1))
}

// ─── 离线缓存本章 ──────────────────────────────────────────

const currentChapter = computed(() => book.value?.chapters[currentChapterIndex.value])
const isCurrentChapterCached = computed(() => {
  if (!currentChapter.value || !book.value) return false
  return novelCacheStore.isChapterCached(routeOptsSite.value, routeOptsBookId.value, currentChapter.value.id)
})

async function onCacheCurrentChapter() {
  if (!currentChapter.value || !book.value) {
    uni.showToast({ title: '章节未加载', icon: 'none' })
    return
  }
  if (isCurrentChapterCached.value) {
    uni.showToast({ title: '本章已缓存', icon: 'none' })
    return
  }
  uni.showLoading({ title: '缓存中...', mask: true })
  try {
    const result = await cacheNovelChapter({
      site: routeOptsSite.value,
      bookId: routeOptsBookId.value,
      bookTitle: book.value.title,
      author: book.value.author,
      coverUrl: book.value.coverUrl,
      chapter: currentChapter.value,
      catalog: book.value,
    })
    if (result.status === 'downloaded') {
      uni.showToast({ title: '已缓存本章', icon: 'success' })
    }
    else if (result.status === 'cached') {
      uni.showToast({ title: '本章已缓存', icon: 'none' })
    }
    else {
      uni.showToast({ title: `缓存失败：${result.error}`, icon: 'none' })
    }
  }
  finally {
    uni.hideLoading()
  }
}

// ─── Page flip animation ────────────────────────────────────

const turnType = computed<TurnPageType>(() => settingStore.turnPageType)

function setTurnType(type: TurnPageType) {
  settingStore.turnPageType = type
}

function animateFlip(direction: 'next' | 'prev') {
  const duration = '0.3s'

  if (turnType.value === 'none') return

  if (direction === 'next') {
    if (turnType.value === 'cover') {
      // Next page slides in from right
      pageTransforms.value = [
        { transform: '-100%', transition: '', zIndex: 1 },
        { transform: '0', transition: `transform ${duration} ease`, zIndex: 1 },
        { transform: '0', transition: `transform ${duration} ease`, zIndex: 2 },
      ]
    }
    else {
      // transition: both pages slide
      pageTransforms.value = [
        { transform: '-100%', transition: '', zIndex: 1 },
        { transform: '-100%', transition: `transform ${duration} ease`, zIndex: 1 },
        { transform: '0', transition: `transform ${duration} ease`, zIndex: 2 },
      ]
    }
  }
  else {
    if (turnType.value === 'cover') {
      // Current slides right to reveal prev
      pageTransforms.value = [
        { transform: '0', transition: `transform ${duration} ease`, zIndex: 2 },
        { transform: '100%', transition: `transform ${duration} ease`, zIndex: 1 },
        { transform: '100%', transition: '', zIndex: 1 },
      ]
    }
    else {
      pageTransforms.value = [
        { transform: '0', transition: `transform ${duration} ease`, zIndex: 2 },
        { transform: '0', transition: `transform ${duration} ease`, zIndex: 1 },
        { transform: '100%', transition: '', zIndex: 1 },
      ]
    }
  }
}

function resetPageTransforms() {
  pageTransforms.value = [
    { transform: '-100%', transition: '', zIndex: 1 },
    { transform: '0', transition: '', zIndex: 2 },
    { transform: '100%', transition: '', zIndex: 3 },
  ]
}

function resetPageTransformsAfterDelay() {
  setTimeout(resetPageTransforms, 350)
}

// ─── Touch handling ─────────────────────────────────────────
// gestureStartedOnPanel 记录本次手势开始时是否已有面板（菜单/设置）打开。
// 若是，这次手势只负责关闭面板（不翻页、不切换菜单），从而避免"在 onTouchStart
// 里关闭、onTouchEnd 又用过期状态再次 toggle"的双重切换问题。
// 注意：.content-area 没有绑定 @tap，所以 touchend 之后合成的 click 在这里落空，
// 不会触发"幽灵点击"导致菜单刚打开就被关闭。

let gestureStartedOnPanel = false

function onTouchStart(e: TouchEvent) {
  gestureStartedOnPanel = showMenu.value || showSettings.value

  const touch = e.touches[0]
  touchStartX = touch.clientX
  touchStartY = touch.clientY
  touchDeltaX = 0
  isSwiping = false
}

function onTouchMove(e: TouchEvent) {
  // 面板打开时不做翻页拖拽反馈。
  if (gestureStartedOnPanel) return

  const touch = e.touches[0]
  touchDeltaX = touch.clientX - touchStartX

  if (Math.abs(touchDeltaX) > 10) {
    isSwiping = true
  }

  // Real-time drag feedback
  if (isSwiping && turnType.value !== 'none') {
    const percent = (touchDeltaX / screenWidth) * 100
    if (touchDeltaX < 0) {
      // Dragging left (next page)
      pageTransforms.value = [
        { transform: '-100%', transition: 'none', zIndex: 1 },
        { transform: '0', transition: 'none', zIndex: 1 },
        { transform: `${percent}%`, transition: 'none', zIndex: 2 },
      ]
    }
    else {
      // Dragging right (prev page)
      pageTransforms.value = [
        { transform: `${-100 + percent}%`, transition: 'none', zIndex: 2 },
        { transform: `${percent}%`, transition: 'none', zIndex: 1 },
        { transform: '100%', transition: 'none', zIndex: 1 },
      ]
    }
  }
}

function onTouchEnd() {
  // 手势开始时面板已打开，则本次手势只负责关闭面板。
  if (gestureStartedOnPanel) {
    gestureStartedOnPanel = false
    showMenu.value = false
    showSettings.value = false
    return
  }

  const threshold = screenWidth * 0.2

  if (isSwiping) {
    if (touchDeltaX < -threshold) {
      goNextPage()
    }
    else if (touchDeltaX > threshold) {
      goPrevPage()
    }
    else {
      // Snap back
      resetPageTransforms()
    }
  }
  else {
    // Tap — detect zone（壳居中布局下 touchStartX 是视口坐标，先减掉壳左偏移）
    const relX = (touchStartX - shellLeftX) / screenWidth
    if (relX > 0.3 && relX < 0.7) {
      // Center tap → toggle menu
      showMenu.value = !showMenu.value
      showSettings.value = false
    }
    else if (relX <= 0.3) {
      goPrevPage()
    }
    else {
      goNextPage()
    }
  }

  isSwiping = false
  touchDeltaX = 0
}

// ─── Progress saving ────────────────────────────────────────

function saveProgress() {
  if (!book.value) return
  // 使用原路由 key 写 store（自动 fallback 换源后 store key 不变）
  historyStore.upsert({
    site: routeOptsSite.value,
    bookId: routeOptsBookId.value,
    title: book.value.title,
    author: book.value.author || routeHint.value?.author || '',
    description: book.value.description,
    coverUrl: book.value.coverUrl,
    latestChapter: book.value.chapters[book.value.chapters.length - 1]?.title,
    sourceUrl: book.value.sourceUrl,
    chapterId: book.value.chapters[currentChapterIndex.value]?.id || '',
    chapterTitle: book.value.chapters[currentChapterIndex.value]?.title || '',
    chapterIndex: currentChapterIndex.value,
    totalChapters: book.value.chapters.length,
  })
}

// ─── Menu actions ───────────────────────────────────────────

function toggleMenu() {
  showMenu.value = !showMenu.value
  showSettings.value = false
}

function openSettings() {
  showSettings.value = !showSettings.value
}

function goBack() {
  saveProgress()
  uni.navigateBack()
}

function goToCatalog() {
  if (!book.value) return
  uni.setStorageSync('__novel_catalog_book__', JSON.stringify(book.value))
  const params = [
    `site=${site.value}`,
    `bookId=${encodeURIComponent(bookId.value)}`,
    `chapter=${currentChapterIndex.value}`,
    `page=${currentPageIndex.value}`,
    `title=${encodeURIComponent(book.value.title || '')}`,
    `author=${encodeURIComponent(book.value.author || '')}`,
  ].join('&')
  uni.navigateTo({ url: `/pages-sub/novel-catalog/index?${params}` })
}

function toggleShelf() {
  if (!book.value) return
  // 使用原路由 key 写 store
  bookshelfStore.toggleBookmark({
    site: routeOptsSite.value,
    bookId: routeOptsBookId.value,
    title: book.value.title,
    author: book.value.author || routeHint.value?.author || '',
    description: book.value.description,
    coverUrl: book.value.coverUrl,
    latestChapter: book.value.chapters[book.value.chapters.length - 1]?.title,
    sourceUrl: book.value.sourceUrl,
  })
  scheduleDataSync()
}

const isInShelf = computed(() =>
  bookshelfStore.isBookmarked(routeOptsSite.value, routeOptsBookId.value),
)

// ─── Display helpers ────────────────────────────────────────

const chapterTitle = computed(() =>
  book.value?.chapters[currentChapterIndex.value]?.title || '',
)

const pageInfo = computed(() => {
  const total = chapterPages.value.length
  if (!total) return ''
  // 章内分页懒加载中：提示还有后续服务端页在追加
  const suffix = loadingMore.value ? ' …' : ''
  return `${currentPageIndex.value + 1}/${total}${suffix}`
})

// ─── Font size control ──────────────────────────────────────

function increaseFontSize() {
  if (settingStore.fontSize < 32) {
    settingStore.fontSize += 2
    rePaginateCurrentChapter()
  }
}

function decreaseFontSize() {
  if (settingStore.fontSize > 14) {
    settingStore.fontSize -= 2
    rePaginateCurrentChapter()
  }
}

function increaseLineHeight() {
  const options = [1.5, 1.6, 1.8, 2.0, 2.2, 2.4]
  const idx = options.indexOf(settingStore.lineHeight)
  if (idx < options.length - 1) {
    settingStore.lineHeight = options[idx + 1]
    rePaginateCurrentChapter()
  }
}

function decreaseLineHeight() {
  const options = [1.5, 1.6, 1.8, 2.0, 2.2, 2.4]
  const idx = options.indexOf(settingStore.lineHeight)
  if (idx > 0) {
    settingStore.lineHeight = options[idx - 1]
    rePaginateCurrentChapter()
  }
}

function setReaderTheme(theme: ReaderTheme) {
  settingStore.readerTheme = theme
}

function rePaginateCurrentChapter() {
  // Force re-pagination by clearing page cache and re-triggering renderjs
  if (chapterCache.has(currentChapterIndex.value)) {
    const cached = chapterCache.get(currentChapterIndex.value)!
    cached.pages = [] // Force re-pagination
  }
  // Re-trigger by toggling content
  const tmp = chapterContent.value
  chapterContent.value = ''
  nextTick(() => {
    chapterContent.value = tmp
  })
}

// ─── 简繁切换：清空排版缓存并重新加载当前章节 ─────────────────
watch(() => settingStore.charSet, () => {
  if (!book.value || loadingChapter.value) return
  chapterCache.clear()
  loadChapter(currentChapterIndex.value, 0)
})

// ─── Listen for catalog page events ─────────────────────────

onShow(() => {
  // Check if catalog page set a target chapter
  const targetChapter = uni.getStorageSync('__novel_catalog_target_chapter__')
  if (targetChapter !== '' && targetChapter !== undefined) {
    uni.removeStorageSync('__novel_catalog_target_chapter__')
    const targetPage = uni.getStorageSync('__novel_catalog_target_page__') || 0
    uni.removeStorageSync('__novel_catalog_target_page__')
    navigateChapter(() => loadChapter(Number(targetChapter), Number(targetPage)))
  }
})

// ─── Lifecycle ──────────────────────────────────────────────

onLoad(() => {
  loadBook()
})

onReady(() => {
  // 页面渲染完成后测量字符宽度（probe 元素已挂载）
  measureCharWidths()
})

onUnload(() => {
  tts.stop()
  ttsMode.value = false
  saveProgress()
  scheduleDataSync()
})
</script>

<template>
  <view class="reader-page app-shell-fixed" :style="{ backgroundColor: currentTheme.bg }">
    <!-- 字符宽度探针：uni.createSelectorQuery 测量这些隐藏 text 的实际渲染宽度 -->
    <view class="reader-char-probes" :style="{ fontSize: '20px', fontFamily: bookOption.fontFamily, position: 'absolute', top: '-9999px', left: 0, visibility: 'hidden', whiteSpace: 'nowrap' }">
      <text class="reader-char-probe-chinese">中</text>
      <text class="reader-char-probe-lower">a</text>
      <text class="reader-char-probe-upper">A</text>
      <text class="reader-char-probe-number">9</text>
      <text class="reader-char-probe-space">&nbsp;</text>
      <text class="reader-char-probe-special">.</text>
    </view>

    <!-- Skeleton overlay -->
    <view
      v-if="loading || loadingChapter"
      class="loading-overlay"
      :style="{
        backgroundColor: currentTheme.bg,
        paddingTop: statusBarHeight + 'px',
      }"
    >
      <view style="padding: 48rpx 32rpx;">
        <view class="nv-skel" :style="{ width: '50%', height: '40rpx', marginBottom: '48rpx', background: currentTheme.skel }" />
        <view
          v-for="i in 14"
          :key="'sk' + i"
          class="nv-skel"
          :style="{
            width: (85 + (i % 4) * 4) + '%',
            height: '32rpx',
            marginBottom: '24rpx',
            background: currentTheme.skel,
          }"
        />
      </view>
    </view>

    <!-- Content area -->
    <view
      class="content-area"
      :style="{
        paddingTop: statusBarHeight + 'px',
        color: currentTheme.text,
      }"
      @touchstart="onTouchStart"
      @touchmove.prevent="onTouchMove"
      @touchend="onTouchEnd"
    >
      <!-- Three-page layout for flip animation -->
      <view class="pages-container">
        <!-- Previous page -->
        <view
          v-if="currentPageIndex > 0"
          class="page-layer"
          :style="{
            transform: `translate3d(${pageTransforms[0].transform}, 0, 0)`,
            transition: pageTransforms[0].transition,
            zIndex: pageTransforms[0].zIndex,
            backgroundColor: currentTheme.bg,
          }"
        >
          <view class="page-inner">
            <template v-for="(line, li) in chapterPages[currentPageIndex - 1]" :key="li">
              <text
                :class="['line', line.isTitle ? 'line-title' : '', line.center ? 'line-justify' : '']"
                :style="{
                  fontSize: line.isTitle ? bookOption.titleSize + 'px' : bookOption.fontSize + 'px',
                  lineHeight: line.isTitle ? settingStore.lineHeight * 1.1 : settingStore.lineHeight,
                  textIndent: line.pFirst ? bookOption.indent + 'em' : '0',
                  fontWeight: line.isTitle ? '500' : 'normal',
                  marginTop: !line.isTitle && line.pFirst && li !== 0 ? bookOption.pGap + 'px' : '0',
                }"
              >{{ line.text }}</text>
            </template>
          </view>
        </view>

        <!-- Current page -->
        <view
          class="page-layer page-current"
          :style="{
            transform: `translate3d(${pageTransforms[1].transform}, 0, 0)`,
            transition: pageTransforms[1].transition,
            zIndex: pageTransforms[1].zIndex,
            backgroundColor: currentTheme.bg,
          }"
        >
          <view class="page-inner">
            <template v-for="(line, li) in chapterPages[currentPageIndex]" :key="li">
              <text
                :class="['line', line.isTitle ? 'line-title' : '', line.center ? 'line-justify' : '']"
                :style="{
                  fontSize: line.isTitle ? bookOption.titleSize + 'px' : bookOption.fontSize + 'px',
                  lineHeight: line.isTitle ? settingStore.lineHeight * 1.1 : settingStore.lineHeight,
                  textIndent: line.pFirst ? bookOption.indent + 'em' : '0',
                  fontWeight: line.isTitle ? '500' : 'normal',
                  marginTop: !line.isTitle && line.pFirst && li !== 0 ? bookOption.pGap + 'px' : '0',
                }"
              >{{ line.text }}</text>
            </template>
          </view>
        </view>

        <!-- Next page -->
        <view
          v-if="currentPageIndex < chapterPages.length - 1"
          class="page-layer"
          :style="{
            transform: `translate3d(${pageTransforms[2].transform}, 0, 0)`,
            transition: pageTransforms[2].transition,
            zIndex: pageTransforms[2].zIndex,
            backgroundColor: currentTheme.bg,
          }"
        >
          <view class="page-inner">
            <template v-for="(line, li) in chapterPages[currentPageIndex + 1]" :key="li">
              <text
                :class="['line', line.isTitle ? 'line-title' : '', line.center ? 'line-justify' : '']"
                :style="{
                  fontSize: line.isTitle ? bookOption.titleSize + 'px' : bookOption.fontSize + 'px',
                  lineHeight: line.isTitle ? settingStore.lineHeight * 1.1 : settingStore.lineHeight,
                  textIndent: line.pFirst ? bookOption.indent + 'em' : '0',
                  fontWeight: line.isTitle ? '500' : 'normal',
                  marginTop: !line.isTitle && line.pFirst && li !== 0 ? bookOption.pGap + 'px' : '0',
                }"
              >{{ line.text }}</text>
            </template>
          </view>
        </view>
      </view>

      <!-- Bottom info bar (hidden while listening) -->
      <view v-if="!ttsMode" class="info-bar" :style="{ color: currentTheme.text }">
        <text class="info-chapter">{{ chapterTitle }}</text>
        <text class="info-page">{{ pageInfo }}</text>
      </view>
    </view>

    <!-- ═══ Top menu bar ═══ -->
    <view
      v-show="showMenu"
      class="top-bar app-shell-fixed"
      :style="{
        paddingTop: statusBarHeight + 'px',
        backgroundColor: currentTheme.menuBg,
        color: currentTheme.menuText,
      }"
    >
      <view class="top-bar-inner">
        <view class="top-bar-left" @tap="goBack">
          <wd-icon name="arrow-left" size="22px" :color="currentTheme.menuText" />
        </view>
        <text class="top-bar-title">{{ chapterTitle }}</text>
        <view class="top-bar-right">
          <view class="top-btn" @tap="toggleBookmark">
            <wd-icon
              :name="isBookmarked ? 'star-filled' : 'star'"
              size="18px"
              :color="isBookmarked ? 'var(--zy-accent)' : currentTheme.menuText"
            />
          </view>
          <view class="top-btn" @tap="toggleShelf">
            <wd-icon
              :name="isInShelf ? 'star-filled' : 'add'"
              size="18px"
              :color="isInShelf ? 'var(--zy-accent)' : currentTheme.menuText"
            />
          </view>
          <view class="top-btn" @tap="showSourceSwitch = true">
            <text :style="{ color: currentTheme.menuText }">换源</text>
          </view>
          <view class="top-btn" @tap="toggleTts">
            <text :style="{ color: ttsMode ? '#e8a838' : currentTheme.menuText }">听书</text>
          </view>
        </view>
      </view>
    </view>

    <!-- ═══ Bottom menu bar ═══ -->
    <view
      v-show="showMenu"
      class="bottom-bar app-shell-fixed"
      :style="{ backgroundColor: currentTheme.menuBg }"
    >
      <view class="bottom-bar-inner">
        <view class="bottom-btn" @tap="goPrevChapter">
          <wd-icon name="arrow-left" size="18px" :color="currentTheme.menuText" />
          <text :style="{ color: currentTheme.menuText }">上一章</text>
        </view>
        <view class="bottom-btn" @tap="goToCatalog">
          <wd-icon name="list" size="18px" :color="currentTheme.menuText" />
          <text :style="{ color: currentTheme.menuText }">目录</text>
        </view>
        <!-- #ifdef APP-PLUS -->
        <view class="bottom-btn" @tap="onCacheCurrentChapter">
          <wd-icon
            :name="isCurrentChapterCached ? 'check' : 'download'"
            size="18px"
            :color="isCurrentChapterCached ? 'var(--zy-accent)' : currentTheme.menuText"
          />
          <text :style="{ color: isCurrentChapterCached ? 'var(--zy-accent)' : currentTheme.menuText }">
            {{ isCurrentChapterCached ? '已缓存' : '缓存' }}
          </text>
        </view>
        <!-- #endif -->
        <view class="bottom-btn" @tap="openSettings">
          <text class="settings-icon" :style="{ color: currentTheme.menuText }">Aa</text>
          <text :style="{ color: currentTheme.menuText }">设置</text>
        </view>
        <view class="bottom-btn" @tap="goNextChapter">
          <text :style="{ color: currentTheme.menuText }">下一章</text>
          <wd-icon name="arrow-right" size="18px" :color="currentTheme.menuText" />
        </view>
      </view>
    </view>

    <!-- ═══ TTS dock ═══ -->
    <view
      v-if="ttsMode && !showSettings"
      class="tts-dock"
      :style="{
        bottom: showMenu ? '150rpx' : '24rpx',
        backgroundColor: currentTheme.menuBg,
      }"
    >
      <view class="tts-dock-btn tts-dock-btn--primary" @tap="tts.toggle()">
        <text :style="{ color: currentTheme.menuText }">{{ ttsPlaying && !ttsPaused ? '暂停' : '播放' }}</text>
      </view>
      <view class="tts-dock-btn" @tap="tts.stop()">
        <text :style="{ color: currentTheme.menuText }">停止</text>
      </view>
      <view class="tts-dock-btn" @tap="cycleRate">
        <text :style="{ color: currentTheme.menuText }">{{ String(ttsRate).replace(/\.?0+$/, '') }}x</text>
      </view>
      <view class="tts-dock-btn" @tap="toggleEngine">
        <text :style="{ color: currentTheme.menuText }">{{ ttsEngineName === 'edge' ? '在线' : '本地' }}</text>
      </view>
      <view class="tts-dock-btn" @tap="playFromCurrentPage">
        <text :style="{ color: currentTheme.menuText }">本页</text>
      </view>
      <text class="tts-dock-progress" :style="{ color: currentTheme.menuText }">
        {{ ttsParagraph >= 0 ? ttsParagraph + 1 : 0 }} / {{ ttsTotal }}
      </text>
    </view>

    <!-- ═══ Settings panel ═══ -->
    <view
      v-show="showSettings"
      class="settings-panel"
      :style="{ backgroundColor: currentTheme.menuBg }"
    >
      <!-- Font size -->
      <view class="setting-row">
        <text class="setting-label" :style="{ color: currentTheme.menuText }">字号</text>
        <view class="setting-controls">
          <view class="setting-btn" @tap="decreaseFontSize">
            <text :style="{ color: currentTheme.menuText }">A-</text>
          </view>
          <text class="setting-value" :style="{ color: currentTheme.menuText }">{{ settingStore.fontSize }}</text>
          <view class="setting-btn" @tap="increaseFontSize">
            <text :style="{ color: currentTheme.menuText }">A+</text>
          </view>
        </view>
      </view>

      <!-- Line height -->
      <view class="setting-row">
        <text class="setting-label" :style="{ color: currentTheme.menuText }">行距</text>
        <view class="setting-controls">
          <view class="setting-btn" @tap="decreaseLineHeight">
            <text :style="{ color: currentTheme.menuText }">-</text>
          </view>
          <text class="setting-value" :style="{ color: currentTheme.menuText }">{{ settingStore.lineHeight.toFixed(1) }}</text>
          <view class="setting-btn" @tap="increaseLineHeight">
            <text :style="{ color: currentTheme.menuText }">+</text>
          </view>
        </view>
      </view>

      <!-- Theme -->
      <view class="setting-row">
        <text class="setting-label" :style="{ color: currentTheme.menuText }">主题</text>
        <view class="theme-swatches">
          <view
            v-for="(theme, key) in THEMES"
            :key="key"
            class="theme-swatch"
            :class="{ active: settingStore.readerTheme === key }"
            :style="{ backgroundColor: theme.bg }"
            @tap="setReaderTheme(key as ReaderTheme)"
          />
        </view>
      </view>

      <!-- Turn type -->
      <view class="setting-row">
        <text class="setting-label" :style="{ color: currentTheme.menuText }">翻页</text>
        <view class="turn-options">
          <text
            v-for="t in ([{ value: 'cover', label: '覆盖' }, { value: 'transition', label: '平移' }, { value: 'none', label: '无' }])"
            :key="t.value"
            class="turn-option"
            :class="{ active: turnType === t.value }"
            :style="{
              color: turnType === t.value ? currentTheme.bg : currentTheme.menuText,
              backgroundColor: turnType === t.value ? currentTheme.menuText : 'transparent',
            }"
            @tap="setTurnType(t.value as TurnPageType)"
          >{{ t.label }}</text>
        </view>
      </view>

      <!-- Character set -->
      <view class="setting-row">
        <text class="setting-label" :style="{ color: currentTheme.menuText }">简繁</text>
        <view class="turn-options">
          <text
            v-for="c in CHAR_SET_OPTIONS"
            :key="c.value"
            class="turn-option"
            :class="{ active: settingStore.charSet === c.value }"
            :style="{
              color: settingStore.charSet === c.value ? currentTheme.bg : currentTheme.menuText,
              backgroundColor: settingStore.charSet === c.value ? currentTheme.menuText : 'transparent',
            }"
            @tap="settingStore.charSet = c.value"
          >{{ c.label }}</text>
        </view>
      </view>
    </view>

    <!-- ═══ Source switch ═══ -->
    <wd-popup v-model="showSourceSwitch" position="center" :close-on-click-overlay="true" custom-style="border-radius: 24rpx; width: 80vw;">
      <view class="source-dialog" :style="{ backgroundColor: currentTheme.menuBg }">
        <text class="source-title" :style="{ color: currentTheme.menuText }">换源</text>

        <view v-if="sourceSearching" style="padding: 16rpx 0;">
          <view v-for="i in 3" :key="'sk' + i" style="display: flex; align-items: center; gap: 16rpx; padding: 20rpx 0;">
            <view class="nv-skel" :style="{ width: '48rpx', height: '48rpx', borderRadius: '50%', background: currentTheme.skel }" />
            <view class="nv-skel" :style="{ width: (40 + i * 15) + '%', height: '28rpx', background: currentTheme.skel }" />
          </view>
        </view>

        <view v-else-if="sourceResults" class="source-list">
          <view class="source-current">
            <text :style="{ color: currentTheme.menuText }">当前：{{ sourceResults.preferredSite }}</text>
          </view>
          <view
            v-for="src in sourceResults.sources"
            :key="src.site + src.bookId"
            class="source-item"
            :class="{ 'source-item-active': src.site === site }"
            @tap="src.site !== site && switchSource(src.site, src.bookId)"
          >
            <text :style="{ color: src.site === site ? '#e8a838' : currentTheme.menuText }">
              {{ src.site }}
            </text>
            <text v-if="src.site === site" class="source-check">✓</text>
          </view>
        </view>

        <view v-else class="source-empty">
          <text :style="{ color: currentTheme.text }">未找到其他书源</text>
        </view>

        <view class="source-footer">
          <view class="source-close-btn" @tap="showSourceSwitch = false">
            <text :style="{ color: currentTheme.menuText }">关闭</text>
          </view>
        </view>
      </view>
    </wd-popup>
  </view>
</template>

<style lang="scss" scoped>
.reader-page {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  overflow: hidden;
}

/* Loading */
.loading-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20rpx;
  z-index: 999;
}


/* Content area */
.content-area {
  position: relative;
  width: 100%;
  height: 100vh;
  overflow: hidden;
}

/* Pages */
.pages-container {
  position: relative;
  width: 100%;
  height: 100%;
}

.page-layer {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  will-change: transform;
}

.page-current {
  z-index: 2;
}

.page-inner {
  padding: 12px 24px 32px;
  overflow: hidden;
}

.line {
  display: block;
  font-family: 'PingFang SC', sans-serif;
  word-break: break-all;
}

.line-title {
  margin-bottom: 12px;
}

.line-justify {
  text-align: justify;
}

/* Bottom info bar */
.info-bar {
  position: absolute;
  bottom: 32px;
  left: 24px;
  right: 24px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 20rpx;
  opacity: 0.5;
  pointer-events: none;
  z-index: 1;
}

.info-chapter {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-right: 16rpx;
}

.info-page {
  flex-shrink: 0;
}

/* Top menu bar */
.top-bar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 100;
  transition: transform 0.3s ease;
}

.top-bar-inner {
  display: flex;
  align-items: center;
  padding: 12rpx 24rpx;
  height: 88rpx;
}

.top-bar-left {
  padding: 10rpx;
}

.top-bar-title {
  flex: 1;
  font-size: 28rpx;
  font-weight: 500;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 16rpx;
}

.top-bar-right {
  display: flex;
  gap: 16rpx;
}

.top-btn {
  padding: 10rpx 12rpx;
  font-size: 26rpx;
}

/* Bottom menu bar */
.bottom-bar {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  z-index: 100;
  padding-bottom: env(safe-area-inset-bottom);
}

.bottom-bar-inner {
  display: flex;
  align-items: center;
  justify-content: space-around;
  padding: 20rpx 16rpx 28rpx;
}

.bottom-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 20rpx;
  font-size: 22rpx;
}

.settings-icon {
  font-size: 28rpx;
  font-weight: 600;
}

/* Settings panel */
.settings-panel {
  position: fixed;
  bottom: 160rpx;
  left: 0;
  right: 0;
  z-index: 101;
  padding: 32rpx 40rpx 40rpx;
  padding-bottom: calc(40rpx + env(safe-area-inset-bottom));
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 0;
}

.setting-label {
  font-size: 28rpx;
  width: 80rpx;
}

.setting-controls {
  display: flex;
  align-items: center;
  gap: 24rpx;
}

.setting-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1rpx solid rgba(128, 128, 128, 0.3);
  border-radius: 50%;
  font-size: 28rpx;
}

.setting-value {
  font-size: 28rpx;
  min-width: 60rpx;
  text-align: center;
}

.theme-swatches {
  display: flex;
  gap: 20rpx;
}

.theme-swatch {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  border: 2rpx solid rgba(128, 128, 128, 0.3);

  &.active {
    border-color: #e8a838;
    border-width: 4rpx;
  }
}

.turn-options {
  display: flex;
  gap: 16rpx;
}

.turn-option {
  padding: 10rpx 24rpx;
  border-radius: 24rpx;
  font-size: 24rpx;
  border: 1rpx solid rgba(128, 128, 128, 0.3);
}

/* TTS dock */
.tts-dock {
  position: fixed;
  left: 24rpx;
  right: 24rpx;
  z-index: 102;
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 16rpx 20rpx;
  border-radius: 999rpx;
  box-shadow: 0 4rpx 20rpx rgba(0, 0, 0, 0.25);
}

.tts-dock-btn {
  padding: 10rpx 20rpx;
  border-radius: 999rpx;
  font-size: 24rpx;
  border: 1rpx solid rgba(128, 128, 128, 0.3);
  white-space: nowrap;
}

.tts-dock-btn--primary {
  border-color: #e8a838;
}

.tts-dock-progress {
  flex: 1;
  text-align: right;
  font-size: 22rpx;
  opacity: 0.7;
  white-space: nowrap;
}

/* Source dialog */
.source-dialog {
  padding: 40rpx 32rpx;
  border-radius: 24rpx;
}

.source-title {
  font-size: 32rpx;
  font-weight: 600;
  text-align: center;
  margin-bottom: 32rpx;
}

.source-empty {
  text-align: center;
  padding: 40rpx 0;
  font-size: 28rpx;
  display: flex;
  flex-direction: column;
  gap: 12rpx;
}

.source-hint {
  font-size: 24rpx;
  opacity: 0.6;
}

.source-footer {
  padding-top: 24rpx;
  text-align: center;
}

.source-close-btn {
  padding: 16rpx 60rpx;
  border: 1rpx solid rgba(128, 128, 128, 0.3);
  border-radius: 40rpx;
  display: inline-block;
  font-size: 28rpx;
}
/* Source switch dialog */
.source-dialog {
  padding: 32rpx;
  max-height: 70vh;
  display: flex;
  flex-direction: column;
}

.source-title {
  font-size: 32rpx;
  font-weight: 600;
  margin-bottom: 24rpx;
}


.source-list {
  flex: 1;
  overflow-y: auto;
}

.source-current {
  padding: 12rpx 0;
  margin-bottom: 12rpx;
  border-bottom: 1rpx solid rgba(128, 128, 128, 0.2);
  font-size: 24rpx;
}

.source-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 16rpx;
  border-bottom: 1rpx solid rgba(128, 128, 128, 0.1);
  font-size: 28rpx;

  &:active { opacity: 0.7; }
}

.source-item-active {
  opacity: 0.7;
}

.source-check {
  color: #e8a838;
  font-size: 28rpx;
}

.source-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40rpx 0;
  font-size: 26rpx;
}

.source-footer {
  margin-top: 24rpx;
  display: flex;
  justify-content: center;
}

.source-close-btn {
  padding: 16rpx 48rpx;
  border: 1rpx solid rgba(128, 128, 128, 0.3);
  border-radius: 24rpx;
}
</style>
