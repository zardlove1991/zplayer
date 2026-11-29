<script setup lang="ts">
// 小说详情页 v2（2026-11-22 按 OpenDesign novel-detail.html 设计稿重写）：
// hero（书封 3D 书形+模糊氛围背景 / 衬线大标题+金色 rule / 书源 eyebrow / 标签 chips /
// ghost 操作行：书架·换源·缓存·导出·分享 / 玻璃阅读卡：conic 进度环+上次读到+已读待读+CTA）+
// 双列 body（左栏：内容简介 clamp 展开收起 + 书籍信息 dl+复制；右栏：目录工具行
// 搜索/正倒序/只看未读 + 双列章节索引（正序=前 100，倒序=后 100 反转；搜索/未读=全本过滤截前 100）
// + 查看全部开右侧抽屉）+ 同作者作品横向书架（probeAuthorWorks 渐进订阅）。
// 设计稿里分卷 vtabs/同作者 meta 年份/字数/首发/推荐等真实数据没有的字段一律不做（诚实数据红线）。
// 设计稿目录「第N章（一）（二）」分组合并是演示数据形态，真实章节标题不保证该模式，不做分组。
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NDropdown, NEmpty, NIcon, useMessage } from 'naive-ui'
import { MorphIcon } from 'morphicons/vue'
import {
  BookOutline, CheckmarkOutline, ChevronDownOutline, ChevronBackOutline, ChevronForwardOutline,
  CopyOutline, DownloadOutline, SaveOutline, SearchOutline, ShareSocialOutline, StopOutline,
  SwapHorizontalOutline,
} from '@vicons/ionicons5'
import {
  getNovelAdapter, novelMergeKey, peekBookHandoff, probeBookSources, probeAuthorWorks, lookupBook, getNovelBookDetail,
  getNovelChapterContent,
  preloadNovelAllChapters, exportNovelToTxt, exportNovelToEpub, exportNovelToHtml, sanitizeFileName,
  useNovelBookshelfStore, useNovelHistoryStore, useNovelExportStore,
  normalizeNovelStatus,
  type NovelBook, type NovelChapter, type BookLookupHint, type NovelExportRecord, type NovelStreamFormat,
} from '@zplayer/shared/novel'
import type { MergedSearchResult } from '@zplayer/shared/novel'
import { scheduleDataSync } from '@/utils/webdav'
import { downloadNovelBook, cancelNovelBookDownload, type DownloadBookResult } from '@/utils/novel-cache'
import { useNovelCacheStore } from '@/stores/novel-cache'
import { canStreamNovelExport, streamExportNovelBook } from '@/utils/novel-export-stream'
import { useSharePoster } from '@/composables/useSharePoster'
import { resolveImageSrc } from '@/composables/useFetchImage'
import { getDesktopPlatform } from '@/platform/current'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const bookshelfStore = useNovelBookshelfStore()
const historyStore = useNovelHistoryStore()
const exportStore = useNovelExportStore()
const cacheStore = useNovelCacheStore()
const { openShare } = useSharePoster()

const routeSite = String(route.query.site || '')
const routeBookId = String(route.query.bookId || '')
const routeTitle = String(route.query.title || '')
const routeAuthor = String(route.query.author || '')

const currentSite = ref(routeSite)
const currentBookId = ref(routeBookId)

const book = ref<NovelBook | null>(null)
const loading = ref(true)
const sourceOptions = ref<Array<{ label: string, key: string, bookId?: string }>>([])
const fallbackTitle = ref(routeTitle)
const descExpanded = ref(false)
const exporting = ref(false)
const preparingBook = ref(false)
// 书架按钮 morphicons A↔B：已加书 = 书（2 subpath：轮廓 + 中线），未加书 = +（2 subpath：横 + 竖）
// 两端同 subpath 数——morphicons 形变时两条 subpath 一一对应，2D Procrustes 自动对齐。
// 必须用 24 网格坐标：MorphIcon 硬编码 viewBox="0 0 24 24"，ionicons 的 512 坐标系
// path 会整条画在视口外（图标不可见）。
const BOOKSHELF_BOOK_D = 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M4 19.5A2.5 2.5 0 0 0 6.5 22H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15z'
const BOOKSHELF_ADD_D = 'M12 5v14M5 12h14'
const exportFormatOptions = [
  { label: 'TXT 纯文本', key: 'txt' },
  { label: 'TXT(GBK)', key: 'txt-gbk' },
  { label: 'EPUB 电子书', key: 'epub' },
  { label: 'HTML 网页', key: 'html' },
]
/** 导出进行中的 AbortController；组件卸载时中止，避免离开后仍在后台抓正文 */
let exportAbort: AbortController | null = null

/** 作者页入口：详情页作者名可点（作者来自已加载详情或路由透传，加载中也有兜底） */
const heroAuthor = computed(() => book.value?.author || routeAuthor || '')

/** hover 预热作者作品集聚合搜索：点进作者页直接吃到已积累的快照（probeAuthorWorks 会话 memo） */
function prefetchAuthorWorks() {
  if (heroAuthor.value) void probeAuthorWorks(heroAuthor.value)
}

function openAuthorPage() {
  if (!heroAuthor.value) return
  router.push({ path: '/novel/author', query: { name: heroAuthor.value } })
}

/**
 * 手机点播按 epIndex 取章节正文（分享桥 resolve-reply 契约：novel 回 { content } 纯文本）。
 * chapters/site/bookId 是分享那一刻的快照闭包——之后换源或重载列表不影响已生成海报的解析
 * （海报里的章节列表就是这份快照，epIndex 只对它有意义）。
 */
async function resolveShareChapter(chapters: NovelChapter[], site: string, bookId: string, epIndex: number): Promise<{ content: string }> {
  const chapter = chapters[epIndex]
  if (!chapter) throw new Error(`第 ${epIndex + 1} 章不存在`)
  let content: string
  try {
    content = await getNovelChapterContent(site, bookId, chapter.id, chapter.url)
  }
  catch (e: any) {
    throw new Error(`第 ${epIndex + 1} 章正文获取失败：${e?.message || e}`)
  }
  if (!content) throw new Error(`第 ${epIndex + 1} 章正文为空`)
  return { content }
}

// ─── 进度模型（阅读卡 + 目录已读态共用）──────────────────────
/** 换源后进度按当前展示源键控——chapterId 跨源不通用，旧源进度 id 对不上新源章节 */
const lastRead = computed(() => historyStore.getLastChapter(currentSite.value, currentBookId.value))
const totalCount = computed(() => book.value?.totalChapters || book.value?.chapters.length || 0)
/** 已读章数 = 当前章索引 + 1（当前章计为已读，与书架页 pct 口径一致） */
const readCount = computed(() => lastRead.value ? lastRead.value.chapterIndex + 1 : 0)
const progressPct = computed(() => {
  if (!lastRead.value || !totalCount.value) return 0
  return Math.min(100, Math.max(1, Math.round((readCount.value / totalCount.value) * 100)))
})

// ─── 目录工具行状态 ──────────────────────────────────────
/**
 * 页内目录 = 全量章节直接渲染（限高内滚面板，自动滚到当前章）。
 * DOM 护栏：>2000 章按前 2000 渲染 + 如实标注（与抽屉同一上限，抽屉搜索仍可查全本）。
 */
const DRAWER_CAP = 2000
const chQuery = ref('')
const descOrder = ref(false)
const unreadOnly = ref(false)
const drawerOpen = ref(false)
const drawerQuery = ref('')

interface IndexItem { ch: NovelChapter, index: number }
const indexView = computed<{ items: IndexItem[], matched: number, truncated: boolean }>(() => {
  const all = book.value?.chapters ?? []
  const cap = (rows: IndexItem[], matched: number) => ({
    items: rows.slice(0, DRAWER_CAP),
    matched,
    truncated: matched > DRAWER_CAP,
  })
  const q = chQuery.value.trim()
  if (q) {
    const hits: IndexItem[] = []
    for (let i = 0; i < all.length; i++) {
      if (all[i].title.includes(q)) hits.push({ ch: all[i], index: i })
    }
    return cap(hits, hits.length)
  }
  if (unreadOnly.value) {
    const rows: IndexItem[] = []
    for (let i = readCount.value; i < all.length; i++) rows.push({ ch: all[i], index: i })
    return cap(rows, rows.length)
  }
  const rows = all.map((ch, index) => ({ ch, index }))
  if (descOrder.value) rows.reverse()
  return cap(rows, rows.length)
})

// ─── 同作者作品（probeAuthorWorks 渐进订阅；hover 预热共享 memo）──
// 代际守卫：换书/换源后旧作者的在途 probe 仍可能推送，晚到的快照不得污染新作者的列表
const authorWorks = shallowRef<MergedSearchResult[]>([])
let authorGen = 0
let selfMergeKey = ''
const authorKey = (name: string) => name.trim().toLowerCase()

watch(heroAuthor, (name) => {
  const gen = ++authorGen
  selfMergeKey = novelMergeKey(book.value?.title || routeTitle, name)
  if (!name) { authorWorks.value = []; return }
  const probe = probeAuthorWorks(name)
  probe.subscribe((snapshot) => {
    if (gen !== authorGen) return
    const seen = new Set<string>()
    authorWorks.value = snapshot.results
      .filter(r => authorKey(r.author) === authorKey(name)
        && novelMergeKey(r.title, r.author) !== selfMergeKey)
      .filter(r => { const k = novelMergeKey(r.title, r.author); if (seen.has(k)) return false; seen.add(k); return true })
      .slice(0, 12)
  })
}, { immediate: true })

// ─── 抽屉视图模型：搜索过滤全本（截前 2000 渲染）─────────────
const drawerItems = computed<{ items: IndexItem[], matched: number, truncated: boolean }>(() => {
  const all = book.value?.chapters ?? []
  const q = drawerQuery.value.trim()
  const rows: IndexItem[] = []
  let matched = 0
  if (q) {
    for (let i = 0; i < all.length; i++) {
      if (all[i].title.includes(q)) {
        matched++
        if (rows.length < DRAWER_CAP) rows.push({ ch: all[i], index: i })
      }
    }
    return { items: rows, matched, truncated: matched > DRAWER_CAP }
  }
  for (let i = 0; i < all.length; i++) {
    matched++
    if (rows.length < DRAWER_CAP) rows.push({ ch: all[i], index: i })
  }
  return { items: rows, matched, truncated: matched > DRAWER_CAP }
})

/** 抽屉打开后自动滚到当前章（设计稿 offsetTop-140 同语义） */
const drawerBodyRef = ref<HTMLElement | null>(null)
async function scrollDrawerToCurrent() {
  await nextTick()
  const now = drawerBodyRef.value?.querySelector('.dw-row.is-now')
  now?.scrollIntoView({ block: 'center' })
}
function openDrawer() {
  drawerOpen.value = true
  drawerQuery.value = ''
  void scrollDrawerToCurrent()
}
function closeDrawer() {
  drawerOpen.value = false
}

/** 抽屉 Esc 关闭 + Tab 焦点圈定（设计稿同语义） */
function onDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && drawerOpen.value) { e.stopPropagation(); closeDrawer() }
}
function onDrawerKeydown(e: KeyboardEvent) {
  if (e.key !== 'Tab') return
  const root = e.currentTarget as HTMLElement
  const focusables = root.querySelectorAll<HTMLElement>('button, input')
  if (!focusables.length) return
  const first = focusables[0], last = focusables[focusables.length - 1]
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
}

// ─── 同作者书架横向滚动（设计稿 shelf-btn 边缘自动隐藏）────────
const worksRef = ref<HTMLElement | null>(null)
const worksPrevVisible = ref(false)
const worksNextVisible = ref(false)
function syncWorksShelf() {
  const el = worksRef.value
  if (!el) return
  const max = el.scrollWidth - el.clientWidth - 1
  worksPrevVisible.value = el.scrollLeft > 4
  worksNextVisible.value = el.scrollLeft < max
}
function scrollWorks(dir: 1 | -1) {
  const el = worksRef.value
  if (!el) return
  el.scrollBy({ left: Math.round(el.clientWidth * 0.85) * dir, behavior: 'smooth' })
}

// ─── 目录视图派生（模板用）────────────────────────────────
const sourceName = computed(() => getNovelAdapter(currentSite.value)?.name || currentSite.value)
const currentIndex = computed(() => lastRead.value?.chapterIndex ?? -1)
const unreadCount = computed(() => Math.max(0, totalCount.value - readCount.value))
const dirCountText = computed(() => {
  const v = indexView.value
  const suffix = v.truncated ? ` · 显示前 ${DRAWER_CAP}` : ''
  if (chQuery.value.trim()) return `找到 ${v.matched} 章${suffix}`
  if (unreadOnly.value) return `未读 ${v.matched} 章${suffix}`
  return `共 ${v.matched} 章 · 已读 ${readCount.value}${suffix}`
})
const indexEmptyText = computed(() => {
  if (chQuery.value.trim()) return '没有找到匹配的章节'
  if (unreadOnly.value) return '这一本已经全部读完了'
  return '暂无章节'
})

// ─── 页内目录限高内滚：进页自动滚到当前章；切换工具行重置回顶 ──
const indexRef = ref<HTMLElement | null>(null)
async function scrollIndexToCurrent() {
  await nextTick()
  const el = indexRef.value
  if (!el) return
  const now = el.querySelector('.ch.is-now') as HTMLElement | null
  if (!now) return
  // offsetParent 需是滚动容器本身（.index position:relative），否则 offsetTop 是页面坐标
  el.scrollTo?.({ top: Math.max(0, now.offsetTop - el.clientHeight / 2) })
}
/** 书加载完成或当前章出现/变化（历史晚于挂载写入也算）后，把当前章滚进可视区 */
watch([book, currentIndex], ([b]) => { if (b) void scrollIndexToCurrent() })
/** 搜索词/排序/未读过滤变化 = 目录内容重排，滚回顶部（当前章可能不在新视图里） */
watch([chQuery, descOrder, unreadOnly], () => {
  indexRef.value?.scrollTo?.({ top: 0 })
})

// ─── hero 派生 ─────────────────────────────────────────
/** chips = 源给的真实 tags（最多 6 个）+ 状态（tags 未含时补在末位） */
const heroChips = computed(() => {
  const tags = book.value?.tags ?? []
  const chips = [...tags].filter(Boolean).slice(0, 6)
  const status = book.value?.status
  if (status && !tags.includes(status)) chips.push(status)
  return chips
})
/** 分享入口仅在 Electron 壳（legacyServices）显示；纯浏览器 dev 无 share-server */
const hasElectronApi = getDesktopPlatform().capabilities.legacyServices

// ─── 数据加载 / 换源（业务链路与旧版一致）────────────────────
async function load() {
  loading.value = true
  try {
    const hint: BookLookupHint | undefined = routeTitle ? { title: routeTitle, author: routeAuthor } : undefined
    const { book: data, switched, resolvedSite } = await lookupBook(currentSite.value, currentBookId.value, hint)
    book.value = data
    if (switched) {
      message.info(`原源不可用，已从 ${getNovelAdapter(resolvedSite)?.name || resolvedSite} 打开`)
      currentSite.value = data.site
      currentBookId.value = data.bookId
    }
  }
  catch (e: any) {
    message.error(`加载详情失败：${e?.message || e}`)
    if (routeTitle && !fallbackTitle.value) fallbackTitle.value = routeTitle
  }
  finally {
    // v2 重写回归修复：缺 finally 导致 loading 永不复位（页面永远停在骨架，showFallback 恒 false）
    loading.value = false
  }
  syncPageNav()
}

/** 页头分享入口：整本书章节全量推给局域网选集页（服务端按自身上限截断），海报生成走全局弹窗 */
async function openNovelShare() {
  const b = book.value
  if (!b || !b.chapters.length) return
  const site = b.site
  const bookId = b.bookId
  // 分页源详情只给首页 ~100 章：分享/缓存/导出前必须补齐完整目录（超 2000 章由服务端截断）
  const chapters = await prepareFullChapters(b)
  if (!chapters.length) return
  const total = b.totalChapters && b.totalChapters > chapters.length ? b.totalChapters : chapters.length
  // 阅读进度按章节 id 对齐到本次分享的章节快照（换源后旧源进度 id 对不上 → 不标当前章）
  const lastChapterId = lastRead.value?.chapterId
  const readIndex = lastChapterId ? chapters.findIndex(c => c.id === lastChapterId) : -1
  void openShare({
    kind: 'novel',
    title: b.title || fallbackTitle.value || 'zplayer',
    sourceName: getNovelAdapter(site)?.name || site,
    coverUrl: b.coverUrl || '',
    currentIndex: readIndex >= 0 ? readIndex : undefined,
    episodeLabel: readIndex >= 0 ? `第 ${readIndex + 1} 章 / 共 ${total} 章` : `共 ${total} 章`,
    items: chapters.map(c => ({ name: c.title, url: c.url || c.id })),
    resolver: epIndex => resolveShareChapter(chapters, site, bookId, epIndex),
  })
}

async function refreshSources() {
  if (!book.value) return
  const toOption = (s: { site: string, bookId?: string }) => ({
    label: getNovelAdapter(s.site)?.name || s.site,
    key: s.site,
    // 候选来自该源自己的搜索结果，bookId 跨源不通用，换源必须带上它自己的 id
    bookId: s.bookId || currentBookId.value,
  })

  // 搜索页交接的跨源候选先零延迟上屏（含各源自己的 bookId），当前源缺失时补上
  // （keyed handoff：键 = novelMergeKey(title, author)，peek 不清除，详情页可反复进）
  const handoffSources = peekBookHandoff(novelMergeKey(routeTitle, routeAuthor))?.sources ?? []
  if (handoffSources.length) {
    const seeded = new Map<string, { site: string, bookId?: string }>()
    for (const s of handoffSources) if (!seeded.has(s.site)) seeded.set(s.site, s)
    if (!seeded.has(currentSite.value)) seeded.set(currentSite.value, { site: currentSite.value })
    sourceOptions.value = [...seeded.values()].map(toOption)
  }

  // 后台跨源增强：probeBookSources 是共享的 Promise 级 memo（列表页 hover 预热与
  // 这里消费同一份在途探测），命中即秒出全量候选；未预热也就一次聚合搜索（≤8s）
  try {
    const srcs = await probeBookSources(routeTitle || book.value.title, routeAuthor || book.value.author || '')
    const merged = new Map<string, { label: string, key: string, bookId?: string }>()
    for (const o of sourceOptions.value) merged.set(o.key, o)
    for (const s of srcs) if (!merged.has(s.site)) merged.set(s.site, toOption(s))
    if (!merged.has(currentSite.value)) merged.set(currentSite.value, toOption({ site: currentSite.value }))
    sourceOptions.value = [...merged.values()]
  }
  catch { /* 增强失败保留已上屏候选 */ }
}

function onSwitchSource(key: string | number) {
  const target = sourceOptions.value.find(o => o.key === String(key))
  currentSite.value = String(key)
  currentBookId.value = target?.bookId || currentBookId.value
  loading.value = true
  getNovelBookDetail(currentSite.value, currentBookId.value)
    .then((data) => {
      book.value = data
      loading.value = false
    })
    .catch((e: any) => {
      message.error(`换源失败：${e?.message || e}`)
      loading.value = false
    })
}

const isShelf = computed(() => bookshelfStore.isBookmarked(currentSite.value, currentBookId.value))

// ─── 缓存 / 导出按钮状态 ──────────────────────────────────
const canExport = computed(() => !!getNovelAdapter(currentSite.value)?.getChapterContent)
const canCache = computed(() => {
  const adapter = getNovelAdapter(currentSite.value)
  return !!(adapter?.getChapterContent || adapter?.getChapterPage)
})
/** 本书已缓存的章节数（磁盘索引为准，含分页源目录尚未加载到的部分） */
const cachedChapterCount = computed(() => {
  let n = 0
  for (const c of Object.values(cacheStore.chapters)) {
    if (c.site === currentSite.value && c.bookId === currentBookId.value && c.status === 'completed') n++
  }
  return n
})
/** 后台进行中的本书下载（离开详情页再回来时从这里恢复进度展示） */
const activeDownload = computed(() =>
  cacheStore.activeBooks.find(b => b.site === currentSite.value && b.bookId === currentBookId.value && b.status === 'downloading'),
)
const bookBusy = computed(() => preparingBook.value || !!activeDownload.value)
const cacheButtonText = computed(() => {
  if (preparingBook.value) return '准备目录…'
  // 下载进度以 store 为准（按 site+bookId 键控，换源后不会把旧书进度挂到新书按钮上）
  if (activeDownload.value) return `缓存中 ${activeDownload.value.done}/${activeDownload.value.total}`
  const total = book.value?.totalChapters || book.value?.chapters.length || 0
  if (cachedChapterCount.value > 0) {
    return cachedChapterCount.value >= total
      ? `已缓存 ${cachedChapterCount.value} 章`
      : `已缓存 ${cachedChapterCount.value}/${total} 章`
  }
  return '缓存全书'
})

function toggleShelf() {
  if (!book.value) return
  bookshelfStore.toggleBookmark({
    site: currentSite.value,
    bookId: currentBookId.value,
    title: book.value.title,
    author: book.value.author || routeAuthor,
    description: book.value.description,
    coverUrl: book.value.coverUrl,
    latestChapter: book.value.latestChapter,
    sourceUrl: book.value.sourceUrl,
  })
  scheduleDataSync()
}

function startRead(chapterId = '') {
  const target = chapterId || lastRead.value?.chapterId || book.value?.chapters[0]?.id || ''
  const b = book.value
  router.push({ path: '/novel/reader', query: { site: currentSite.value, bookId: currentBookId.value, chapterId: target, title: b?.title || '', author: b?.author || routeAuthor } })
}

/** 取消整本缓存：已抓完的章节保留（与漫画详情页同语义） */
function cancelCache() {
  cancelNovelBookDownload(currentSite.value, currentBookId.value)
  message.info('已取消缓存，已完成的章节会保留')
}

/** 分页源详情页只给首页 ~100 章，缓存/导出前先补齐完整目录（失败回退现有目录） */
async function prepareFullChapters(b: NovelBook): Promise<NovelChapter[]> {
  if ((b.totalPages || 1) <= 1) return b.chapters
  const msg = message.loading('正在准备目录…', { duration: 0 })
  try {
    const all = await preloadNovelAllChapters(currentSite.value, currentBookId.value)
    return all.length > b.chapters.length ? all : b.chapters
  }
  catch { return b.chapters }
  finally { msg.destroy() }
}

async function downloadBook() {
  if (bookBusy.value || !book.value) return
  if (!canCache.value) {
    message.warning('当前源不支持缓存正文')
    return
  }
  const b = book.value
  // 防重入标志必须在预加载前就置位，否则分页源准备目录的几秒内可双击并发两次整本下载
  preparingBook.value = true
  try {
    const chapters = await prepareFullChapters(b)
    if (!chapters.length) {
      message.warning('该书暂无章节可缓存')
      return
    }
    // 进度展示走 store 的 activeDownload（downloadNovelBook 内部逐章 updateBookProgress），
    // 渲染层不再维护本地进度副本
    const result: DownloadBookResult = await downloadNovelBook({
      site: currentSite.value,
      bookId: currentBookId.value,
      bookTitle: b.title || '未知书名',
      author: b.author,
      coverUrl: b.coverUrl,
      chapters,
      catalog: { ...b, chapters },
    })
    if (result.stoppedByFailures) {
      message.error(`连续 ${result.failed} 章抓取失败，已停止缓存；已缓存章节保留，稍后可重试续传`)
      return
    }
    if (result.canceled) return
    if (result.failed > 0) {
      message.warning(`缓存完成：${result.downloaded} 章成功 / ${result.failed} 章失败`)
    }
    else if (result.downloaded === 0) {
      // 全部命中本地缓存：给 info 脳非 success，避免“早已缓存还弹成功”的误导
      message.info(`全部 ${result.skipped} 章已在本地缓存中`)
    }
    else {
      message.success(`缓存完成：新下载 ${result.downloaded} 章，共 ${result.downloaded + result.skipped} 章`)
    }
  }
  catch (e: any) {
    if (e?.message === '该书籍正在缓存中') message.info('该书正在缓存中，请稍候')
    else message.error(`缓存失败：${e?.message || e}`)
  }
  finally {
    preparingBook.value = false
  }
}

async function exportNovelAs(format: NovelStreamFormat) {
  if (exporting.value || !book.value) return
  const adapter = getNovelAdapter(currentSite.value)
  if (!adapter?.getChapterContent) {
    message.warning('当前源不支持导出正文')
    return
  }
  const b = book.value
  const controller = new AbortController()
  exportAbort = controller
  exporting.value = true
  let loadingMsg: ReturnType<typeof message.loading> | null = null
  let lastProgressAt = 0
  try {
    const chapters = await prepareFullChapters(b)
    if (controller.signal.aborted) return
    if (!chapters.length) {
      message.warning('该书暂无章节可导出')
      return
    }
    const title = b.title || '未知书名'
    // 导出格式：txt / txt-gbk 都算 TXT，只是编码不同；epub / html 为二进制单文件
    const encoding: 'utf-8' | 'gbk' = format === 'txt-gbk' ? 'gbk' : 'utf-8'
    const recordFormat: 'txt' | 'epub' | 'html' = format === 'html' ? 'html' : format === 'epub' ? 'epub' : 'txt'
    const sourceName = adapter.name || currentSite.value
    const onProgress = (done: number, total: number) => {
      const now = Date.now()
      // 节流：500ms 内最多刷新一次；最后一章强制刷新，保证进度到位
      if (now - lastProgressAt < 500 && done < total) return
      lastProgressAt = now
      // 原地更新文本：naive-ui 每次调 message.loading 都会新建一条消息条，
      // 销毁重建会让顶部提示反复弹入弹出
      if (loadingMsg) loadingMsg.content = '正在导出 ' + done + '/' + total
      else loadingMsg = message.loading('正在导出 ' + done + '/' + total, { duration: 0 })
    }

    const recordBase: Omit<NovelExportRecord, 'id' | 'createdAt' | 'savedPath' | 'note'> = {
      site: currentSite.value,
      sourceName,
      bookId: currentBookId.value,
      title,
      author: b.author || '',
      kind: 'desktop',
      format: recordFormat,
      encoding: recordFormat === 'txt' ? encoding : undefined,
      fileName: exportFileName(format, title),
      bytes: 0,
      chars: 0,
      chapterTotal: chapters.length,
      chapterExported: 0,
      chapterFailed: 0,
    }

    // ── Electron：流式导出。先另存为拿路径（取消 = 零浪费），边抓边写，取消/失败保留半截文件 ──
    if (canStreamNovelExport()) {
      const result = await streamExportNovelBook({
        format,
        adapter,
        book: { ...b, chapters },
        sourceName,
        signal: controller.signal,
        onProgress,
      })
      if (result.status === 'canceled-dialog') return
      const record: Omit<NovelExportRecord, 'id' | 'createdAt'> = {
        ...recordBase,
        bytes: result.bytes,
        chars: result.chars,
        chapterExported: result.exported,
        chapterFailed: result.failed,
        savedPath: result.filePath,
      }
      if (result.status === 'saved') {
        message.success((result.failed ? '导出完成（' + result.failed + ' 章失败）：' : '导出完成：') + result.filePath)
        exportStore.addRecord(record)
        return
      }
      if (result.status === 'aborted') {
        message.warning(`已取消导出，已写入 ${result.exported}/${chapters.length} 章（半截文件保留）`)
        exportStore.addRecord({ ...record, note: '已取消导出，保留已写入的半截文件' })
        return
      }
      message.error('导出失败：' + (result.error || '未知错误'))
      if (result.bytes > 0) {
        exportStore.addRecord({ ...record, note: '导出失败：' + (result.error || '未知错误') })
      }
      return
    }

    // ── 非 Electron（纯浏览器 dev）：整本内存抓取 + Blob 下载 ──
    loadingMsg = message.loading('正在导出 0/' + chapters.length, { duration: 0 })
    const fetchOptions = { concurrency: 3, signal: controller.signal, onProgress }
    let fileName = recordBase.fileName
    let bytes = 0
    let chars = 0
    let exported = 0
    let failed = 0
    let blob: Blob
    if (format === 'epub') {
      const result = await exportNovelToEpub(adapter, { ...b, chapters }, fetchOptions)
      fileName = result.fileName
      bytes = result.bytes.length
      chars = result.chars
      exported = result.exported
      failed = result.failed
      blob = new Blob([result.bytes], { type: 'application/epub+zip' })
    }
    else if (format === 'html') {
      const result = await exportNovelToHtml(adapter, { ...b, chapters }, fetchOptions)
      fileName = result.fileName
      bytes = result.bytes.length
      chars = result.chars
      exported = result.exported
      failed = result.failed
      blob = new Blob([result.bytes], { type: 'text/html;charset=utf-8' })
    }
    else {
      const result = await exportNovelToTxt(adapter, { ...b, chapters }, { ...fetchOptions, encoding })
      bytes = result.bytes.length
      chars = result.text.length
      exported = result.exported
      failed = result.failed
      blob = encoding === 'gbk'
        ? new Blob([result.bytes], { type: 'text/plain;charset=gbk' })
        : new Blob(['\ufeff' + result.text], { type: 'text/plain;charset=utf-8' })
    }
    triggerBrowserDownload(blob, fileName)
    message.success((failed ? '导出完成（' + failed + ' 章失败）：' : '导出完成：') + '已触发浏览器下载')
    exportStore.addRecord({
      ...recordBase,
      kind: 'h5',
      fileName,
      bytes,
      chars,
      chapterExported: exported,
      chapterFailed: failed,
      note: '已触发浏览器下载，文件在浏览器默认下载目录',
    })
  }
  catch (e: any) {
    if (controller.signal.aborted) return
    message.error('导出失败：' + (e?.message || e))
  }
  finally {
    loadingMsg?.destroy()
    exporting.value = false
    if (exportAbort === controller) exportAbort = null
  }
}

function exportFileName(format: NovelStreamFormat, title: string): string {
  const base = sanitizeFileName(title)
  return format === 'epub' ? base + '.epub' : format === 'html' ? base + '.html' : base + '.txt'
}

/** 导出进行中点击按钮 = 取消导出（半截文件保留） */
function onExportButtonClick() {
  if (exporting.value) exportAbort?.abort()
}

/** 非 Electron 环境降级：Blob + <a download> 浏览器下载 */
function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
function onExportSelect(key: string | number) {
  exportNovelAs(String(key) as NovelStreamFormat)
}

function goToFallbackSearch() {
  router.push({ path: '/novel/search', query: { q: fallbackTitle.value } })
}

const showFallback = computed(() => !loading.value && !book.value && !!fallbackTitle.value)

// ─── 书籍信息复制（设计稿 copy-btn：成功态绿 + shake/check 动画）──
const copyDone = ref(false)
async function copyBookMeta() {
  const b = book.value
  if (!b) return
  const rows: string[] = []
  if (totalCount.value) rows.push(`章节：${totalCount.value} 章`)
  if (b.status) rows.push(`状态：${b.status}`)
  if (b.lastUpdateTime) rows.push(`更新：${b.lastUpdateTime}`)
  rows.push(`书源：${getNovelAdapter(currentSite.value)?.name || currentSite.value}`)
  if (cachedChapterCount.value) rows.push(`缓存：${cachedChapterCount.value}/${totalCount.value} 章`)
  const text = `《${b.title}》${b.author ? ` ${b.author} 著` : ''}\n${rows.join('\n')}`
  try {
    await copyText(text)
    copyDone.value = true
    message.success('已复制书目信息')
    setTimeout(() => { copyDone.value = false }, 1600)
  }
  catch {
    message.error('当前环境无法写入剪贴板')
  }
}
/** clipboard API + execCommand 双兜底（Electron http 域 isSecureContext 可能为 false） */
function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text)
  return new Promise((resolve, reject) => {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;top:-999px;opacity:0'
    document.body.appendChild(ta)
    ta.select()
    let ok = false
    try { ok = document.execCommand('copy') }
    catch { ok = false }
    document.body.removeChild(ta)
    ok ? resolve() : reject(new Error('copy failed'))
  })
}

/** 连载状态归类：连载中=强调色徽标，已完结/未知=中性灰 */
const statusKind = computed(() => normalizeNovelStatus(book.value?.status))

// ─── 封面双兜底（NovelCard 同款：受限域走 IPC data URL，死链回退占位）──
const coverFailed = ref(false)
const coverSrc = computed(() => {
  const url = book.value?.coverUrl
  if (!url || coverFailed.value) return ''
  return resolveImageSrc(url)
})
watch(() => book.value?.coverUrl, () => { coverFailed.value = false })
function onCoverError() {
  if (coverSrc.value) coverFailed.value = true
}

// ─── 顶栏面包屑（topBarNavigation 缝）：返回 + 小说 / 书名 ──
// 非常驻页（无 keepAlive）：进页写入，卸载清除
function syncPageNav() {
  setPageNav({
    title: book.value?.title || fallbackTitle.value || '小说详情',
    midTitle: '小说',
    midTarget: '/novel',
  })
}

onMounted(async () => {
  document.addEventListener('keydown', onDocKeydown)
  // 跨源探测与详情加载并行起跑（与列表页 hover 预热共享 memo，命中即秒出）
  if (routeTitle) void probeBookSources(routeTitle, routeAuthor).catch(() => {})
  syncPageNav()
  await load()
  if (book.value) refreshSources()
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onDocKeydown)
  exportAbort?.abort()
  exportAbort = null
  clearPageNav()
})
</script>

<template>
  <div class="detail-page">
    <template v-if="loading">
      <!-- Skeleton：与真实布局同构（hero 三列 + 简介段/元信息条 + 全宽目录面板） -->
      <div class="hero hero--skeleton">
        <div class="hero-in">
          <div class="nv-skel book3d skel-book" />
          <div class="hmain">
            <div class="nv-skel nv-skel-text" style="width: 96px; height: 13px" />
            <div class="nv-skel nv-skel-title" style="width: 42%; margin-top: 16px" />
            <div class="nv-skel nv-skel-text" style="width: 30%; height: 14px; margin-top: 20px" />
            <div style="display: flex; gap: 9px; margin-top: 22px">
              <div class="nv-skel nv-skel-text" style="width: 88px; height: 34px; border-radius: 9px" />
              <div class="nv-skel nv-skel-text" style="width: 72px; height: 34px; border-radius: 9px" />
              <div class="nv-skel nv-skel-text" style="width: 92px; height: 34px; border-radius: 9px" />
              <div class="nv-skel nv-skel-text" style="width: 64px; height: 34px; border-radius: 9px" />
            </div>
          </div>
          <div class="rcard nv-skel skel-rcard" />
        </div>
      </div>
      <div class="wrap">
        <div class="body-top">
          <section class="syn-blk">
            <div class="nv-skel nv-skel-text" style="width: 84px; height: 13px" />
            <div class="nv-skel nv-skel-text" style="width: 62%; margin-top: 16px" />
            <div class="nv-skel nv-skel-text" style="width: 48%; margin-top: 8px" />
          </section>
          <div class="nv-skel" style="height: 44px; margin-top: 26px" />
        </div>
        <section class="dir">
          <div class="dir-hd">
            <div class="nv-skel nv-skel-title" style="width: 64px" />
            <div class="tools"><div class="nv-skel" style="width: 300px; height: 32px; border-radius: 8px" /></div>
          </div>
          <div class="index" style="border-top: 0">
            <!-- auto-fill 网格自动分行排列，与真实目录同构 -->
            <div v-for="i in 21" :key="i" class="nv-skel nv-skel-text" style="height: 30px; margin: 6px 0" />
          </div>
          <div style="display: flex; justify-content: center; margin-top: 16px">
            <div class="nv-skel" style="width: 150px; height: 38px; border-radius: 9px" />
          </div>
        </section>
      </div>
    </template>

    <template v-else>
      <div v-if="showFallback" class="error-state">
        <n-empty :description="`《${fallbackTitle}》暂时无法加载`" />
        <n-button type="primary" size="small" @click="goToFallbackSearch">在其他源搜索</n-button>
      </div>
      <n-empty v-else-if="!book" class="error-state" description="加载失败" />

      <div v-else-if="book" class="detail">
        <!-- ══ Hero：氛围封面 + 3D 书形 + 衬线标题 + 玻璃阅读卡 ══ -->
        <header class="hero">
          <div v-if="coverSrc" class="hero-art" :style="{ backgroundImage: `url(${coverSrc})` }" aria-hidden="true" />
          <div class="hero-veil" aria-hidden="true" />

          <div class="hero-in">
            <figure class="book3d">
              <span class="pages" aria-hidden="true" />
              <div class="cover">
                <img v-if="coverSrc" :src="coverSrc" :alt="`《${book.title}》封面`" @error="onCoverError">
                <div v-else class="cover-ph" aria-hidden="true"><span>{{ book.title?.[0] || '书' }}</span></div>
                <span class="spine" aria-hidden="true" />
              </div>
            </figure>

            <div class="hmain">
              <span class="eyebrow"><span class="dot" aria-hidden="true" />{{ sourceName }}</span>
              <h1 class="nd-title">{{ book.title }}</h1>
              <div class="rule" aria-hidden="true" />
              <p class="hmeta">
                <button
                  v-if="heroAuthor"
                  class="nm author-link"
                  :title="`查看「${heroAuthor}」的作品`"
                  @mouseenter="prefetchAuthorWorks"
                  @click="openAuthorPage"
                >{{ heroAuthor }}</button>
                <span v-if="heroAuthor">著</span>
                <span v-if="heroAuthor" class="sep">·</span>
                <span class="num">{{ totalCount }} 章</span>
                <template v-if="book.status">
                  <span class="sep">·</span>
                  <span :class="{ 'st-ongoing': statusKind === 'ongoing' }">{{ book.status }}</span>
                </template>
              </p>
              <div v-if="heroChips.length" class="htags">
                <span v-for="(tag, i) in heroChips" :key="`${i}-${tag}`" class="tag" :class="{ 'is-first': i === 0 }">{{ tag }}</span>
              </div>
              <div class="hacts">
                <button class="ghost" :class="{ 'is-on': isShelf }" @click="toggleShelf">
                  <MorphIcon :icon="isShelf ? BOOKSHELF_BOOK_D : BOOKSHELF_ADD_D" :size="14" :stroke-width="2" spring="snappy" reduced-motion="user" />
                  <span>{{ isShelf ? '已在书架' : '加入书架' }}</span>
                </button>
                <n-dropdown :options="sourceOptions" trigger="click" @select="onSwitchSource">
                  <button class="ghost"><n-icon :component="SwapHorizontalOutline" :size="14" /><span>换源</span></button>
                </n-dropdown>
                <button
                  v-if="activeDownload"
                  class="ghost ghost--cancel"
                  title="停止缓存，已完成的章节保留"
                  @click="cancelCache"
                >
                  <n-icon :component="StopOutline" :size="14" /><span>取消缓存 {{ activeDownload.done }}/{{ activeDownload.total }}</span>
                </button>
                <button
                  v-else
                  class="ghost"
                  :disabled="bookBusy || !canCache"
                  :title="canCache ? undefined : '当前源不支持缓存正文'"
                  @click="downloadBook"
                >
                  <n-icon :component="SaveOutline" :size="14" /><span>{{ cacheButtonText }}</span>
                </button>
                <n-dropdown :options="exportFormatOptions" trigger="click" :disabled="exporting" @select="onExportSelect">
                  <button
                    class="ghost"
                    :class="{ 'ghost--cancel': exporting }"
                    :disabled="!canExport"
                    :title="canExport ? undefined : '当前源不支持导出正文'"
                    @click="onExportButtonClick"
                  >
                    <n-icon :component="exporting ? StopOutline : DownloadOutline" :size="14" /><span>{{ exporting ? '取消导出' : '导出' }}</span>
                  </button>
                </n-dropdown>
                <button
                  v-if="hasElectronApi"
                  class="ghost"
                  title="生成分享海报，手机扫码选章阅读（需同一局域网）"
                  :disabled="!book.chapters.length"
                  @click="openNovelShare"
                >
                  <n-icon :component="ShareSocialOutline" :size="14" /><span>分享</span>
                </button>
              </div>
            </div>

            <aside class="rcard">
              <div class="rc-row">
                <div class="dial" :style="{ '--p': progressPct }"><b class="num">{{ progressPct }}%</b></div>
                <div class="rc-txt">
                  <span>阅读进度</span>
                  <b class="num">{{ readCount }} / {{ totalCount }} 章</b>
                </div>
              </div>
              <div class="rc-ch">
                <span>上次读到</span>
                <b>{{ lastRead?.chapterTitle || '尚未开始' }}</b>
              </div>
              <div class="rc-stats">
                <span><b class="num">{{ readCount }}</b>已读</span>
                <span><b class="num">{{ unreadCount }}</b>待读</span>
              </div>
              <button class="cta" @click="startRead()">
                <n-icon :component="BookOutline" :size="15" />
                <span>{{ lastRead ? '继续阅读' : '开始阅读' }}</span>
              </button>
            </aside>
          </div>
        </header>

        <!-- ══ Body：简介段落 + 一行元信息条 → 目录全宽（限高内滚）→ 同作者作品全宽。
             真实数据简介常只有 1-3 行、元信息 4-5 项，竖卡/侧栏/双列都会失衡，编辑部式横排最稳 ══ -->
        <div class="wrap">
          <div class="body-top">
              <section v-if="book.description" class="syn-blk">
                <h2 class="blk-t">内容简介</h2>
                <p class="syn" :class="{ clamp: !descExpanded }">{{ book.description }}</p>
                <button
                  v-if="book.description.length > 120"
                  class="syn-btn"
                  :class="{ 'is-open': descExpanded }"
                  :aria-expanded="descExpanded"
                  @click="descExpanded = !descExpanded"
                >
                  {{ descExpanded ? '收起' : '展开全文' }}
                  <n-icon :component="ChevronDownOutline" :size="13" />
                </button>
              </section>

              <div class="meta-strip">
                <span class="ms"><span class="ms-l">章节</span><span class="ms-v num">{{ totalCount }} 章</span></span>
                <span class="ms"><span class="ms-l">状态</span><span class="ms-v">{{ book.status || '—' }}</span></span>
                <span class="ms"><span class="ms-l">更新</span><span class="ms-v">{{ book.lastUpdateTime || '—' }}</span></span>
                <span class="ms"><span class="ms-l">书源</span><span class="ms-v">{{ sourceName }}</span></span>
                <span v-if="cachedChapterCount > 0 || activeDownload" class="ms"><span class="ms-l">缓存</span><span class="ms-v num">{{ cacheButtonText }}</span></span>
                <button class="copy-btn" :class="{ 'is-done': copyDone }" aria-label="复制书目信息" @click="copyBookMeta">
                  <n-icon :component="copyDone ? CheckmarkOutline : CopyOutline" :size="12" />
                  <span>{{ copyDone ? '已复制' : '复制' }}</span>
                </button>
              </div>
          </div>

          <section class="dir">
              <div class="dir-hd">
                <h2>目录</h2>
                <span class="cnt num">{{ dirCountText }}</span>
                <div class="tools">
                  <div class="fld">
                    <n-icon :component="SearchOutline" :size="14" />
                    <input v-model="chQuery" type="search" placeholder="搜索全本章节" aria-label="搜索全本章节" autocomplete="off">
                  </div>
                  <div class="seg" role="group" aria-label="章节排序">
                    <button :class="{ on: !descOrder }" @click="descOrder = false">正序</button>
                    <button :class="{ on: descOrder }" @click="descOrder = true">倒序</button>
                  </div>
                  <button class="tog" :class="{ on: unreadOnly }" :aria-pressed="unreadOnly" @click="unreadOnly = !unreadOnly">
                    <span class="dot" aria-hidden="true" />只看未读
                  </button>
                </div>
              </div>

              <div ref="indexRef" class="index">
                <div v-if="!indexView.items.length" class="empty">{{ indexEmptyText }}</div>
                <!-- 行优先流式（1,2 一行 / 3,4 一行…）：限高滚动容器里列序必须跟阅读序一致，
                     设计稿的「对半分列」只适用于不滚动的定高卷视图 -->
                <button
                  v-for="it in indexView.items"
                  :key="it.index"
                  class="ch"
                  :class="{ 'is-read': it.index < readCount, 'is-now': it.index === currentIndex }"
                  :title="it.ch.title"
                  @click="startRead(it.ch.id)"
                >
                  <span class="n num">{{ it.index + 1 }}</span>
                  <span v-if="it.index === currentIndex" class="tag-now">当前</span>
                  <span class="t">{{ it.ch.title }}</span>
                </button>
              </div>

              <div class="dir-foot">
                <span v-if="indexView.truncated" class="foot-hint">超长目录仅内联渲染前 {{ DRAWER_CAP }} 章</span>
                <button class="more" aria-haspopup="dialog" @click="openDrawer">
                  查看全部 {{ totalCount }} 章
                  <n-icon :component="ChevronForwardOutline" :size="13" />
                </button>
              </div>
            </section>

            <section v-if="authorWorks.length" class="also">
                <div class="also-hd">
                  <h2>同作者作品</h2>
                  <span class="also-sub">{{ heroAuthor }}</span>
                  <button class="more" @click="openAuthorPage">
                    全部作品
                    <n-icon :component="ChevronForwardOutline" :size="12" />
                  </button>
                </div>
                <div class="shelf">
                  <div ref="worksRef" class="works" @vue:mounted="syncWorksShelf" @scroll.passive="syncWorksShelf">
                    <button
                      v-for="w in authorWorks"
                      :key="w.key"
                      class="work"
                      :title="`打开《${w.title}》`"
                      @click="router.push({ path: '/novel/detail', query: { site: w.preferredSite, bookId: w.primary.bookId, title: w.title, author: w.author } })"
                    >
                      <span class="cv">
                        <img v-if="w.coverUrl" :src="resolveImageSrc(w.coverUrl)" :alt="`《${w.title}》封面`" loading="lazy">
                        <span v-else class="cv-ph" aria-hidden="true">{{ w.title?.[0] || '书' }}</span>
                      </span>
                      <span class="wt">
                        <b>{{ w.title }}</b>
                        <span>{{ w.status || '小说' }}</span>
                      </span>
                    </button>
                  </div>
                  <button v-show="worksPrevVisible" class="shelf-btn prev" aria-label="向左翻一屏" @click="scrollWorks(-1)">
                    <n-icon :component="ChevronBackOutline" :size="16" />
                  </button>
                  <button v-show="worksNextVisible" class="shelf-btn next" aria-label="向右翻一屏" @click="scrollWorks(1)">
                    <n-icon :component="ChevronForwardOutline" :size="16" />
                  </button>
                </div>
            </section>
        </div>
      </div>
    </template>

    <!-- ══ 全本目录抽屉（Teleport 到 body，z 120 盖过 app 壳；v-if 落在单根 wrapper 上，
         避免 Teleport 多锚 Fragment 在宿主 DOM 被清后 unmount 崩溃）══ -->
    <Teleport to="body">
      <div v-if="book" class="dw-root">
        <div class="dw-mask" :class="{ 'is-on': drawerOpen }" @click="closeDrawer" />
        <aside
          class="drawer"
          :class="{ 'is-on': drawerOpen }"
          role="dialog"
          aria-modal="true"
          aria-label="全本目录"
          :aria-hidden="drawerOpen ? 'false' : 'true'"
          @keydown="onDrawerKeydown"
        >
          <header class="dw-hd">
            <div class="dw-title">
              <h2>全本目录</h2>
              <span>共 {{ totalCount }} 章 · 已读 {{ readCount }} 章</span>
            </div>
            <button class="dw-x" aria-label="关闭目录" @click="closeDrawer"><span aria-hidden="true">✕</span></button>
          </header>
          <div class="dw-fld">
            <n-icon :component="SearchOutline" :size="14" />
            <input v-model="drawerQuery" type="search" :placeholder="`搜索全本 ${totalCount} 章`" aria-label="搜索全本章节" autocomplete="off">
          </div>
          <div ref="drawerBodyRef" class="dw-body">
            <div v-if="!drawerItems.items.length" class="dw-empty">
              {{ drawerQuery.trim() ? '没有找到匹配的章节' : '暂无章节' }}
            </div>
            <template v-else>
              <button
                v-for="it in drawerItems.items"
                :key="it.index"
                class="dw-row"
                :class="{ 'is-read': it.index < readCount, 'is-now': it.index === currentIndex }"
                @click="startRead(it.ch.id)"
              >
                <span v-if="it.index === currentIndex" class="dot" aria-hidden="true" />
                <span>{{ it.ch.title }}</span>
              </button>
              <div v-if="drawerItems.truncated" class="dw-empty">
                目录超长，仅展示前 {{ DRAWER_CAP }} 章，可在上方搜索定位章节
              </div>
            </template>
          </div>
        </aside>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ═══ 小说详情 v2 · 设计稿 novel-detail.html → 主题变量映射 ═══
   card→bg-elevated / field→白 4% / fg→text-primary / text-2→text-secondary /
   text-3/4→text-muted / border-strong→border-hover / 金 accent 本页局部 --nd-gold /
   蓝 accent→--accent 系（跟随主题）。深底遮罩层用 --bg-base 同源 RGB。 */

.detail-page {
  --nd-gold: #e8b04b;
}

.num {
  font-family: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

/* ─── 错误态（沿用旧页样式）─── */
.error-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  padding: 80px 0;
}

/* ─── hero ─── */
.hero {
  position: relative;
  height: auto;
  padding: 42px 0 46px;
  overflow: hidden;
  isolation: isolate;
}
.hero-art {
  position: absolute;
  inset: -10% -4%;
  z-index: 0;
  background-position: 50% 56%;
  background-size: cover;
  filter: blur(32px) saturate(1.3) brightness(1.02);
  transform: scale(1.14);
  opacity: 0.9;
}
.hero-veil {
  position: absolute;
  inset: 0;
  z-index: 1;
  background:
    radial-gradient(70% 120% at 84% 24%, rgba(232, 176, 75, 0.2), rgba(232, 176, 75, 0) 60%),
    linear-gradient(90deg, rgba(12, 14, 18, 0.95) 0%, rgba(12, 14, 18, 0.8) 26%, rgba(12, 14, 18, 0.4) 56%, rgba(12, 14, 18, 0.62) 100%),
    linear-gradient(180deg, rgba(12, 14, 18, 0.3) 0%, rgba(12, 14, 18, 0) 24%, rgba(12, 14, 18, 0.55) 76%, var(--bg-base) 100%);
}
.hero-in {
  position: relative;
  z-index: 2;
  max-width: 1120px;
  margin: 0 auto;
  padding: 0 28px;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) 300px;
  align-items: center;
  gap: 34px;
}

/* 封面 3D 书形 */
.book3d {
  position: relative;
  margin: 0;
  width: 224px;
}
.pages {
  position: absolute;
  z-index: 0;
  top: 7px;
  bottom: 7px;
  left: 14px;
  right: -7px;
  border-radius: 2px 8px 8px 2px;
  background: linear-gradient(90deg, #2c313c, #191d26 44%, #282d38 80%, #1b1f28);
  box-shadow: 0 20px 44px rgba(0, 0, 0, 0.55);
}
.cover {
  position: relative;
  z-index: 1;
  aspect-ratio: 3 / 4;
  border-radius: 2px 8px 8px 2px;
  overflow: hidden;
  background: var(--bg-surface);
  box-shadow: 0 26px 60px rgba(0, 0, 0, 0.66), inset 0 0 0 1px rgba(255, 255, 255, 0.08);
}
.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.cover-ph {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-family: 'Songti SC', 'Noto Serif SC', 'Source Han Serif SC', 'STSong', SimSun, serif;
  font-size: 56px;
  font-weight: 700;
  color: var(--text-muted);
  background: linear-gradient(160deg, var(--bg-elevated), var(--bg-surface));
}
.cover .spine {
  position: absolute;
  inset: 0 auto 0 0;
  width: 17px;
  background: linear-gradient(90deg, rgba(0, 0, 0, 0.68), rgba(255, 255, 255, 0.14) 52%, rgba(0, 0, 0, 0.32));
}

/* headline */
.hmain {
  min-width: 0;
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  letter-spacing: 0.16em;
  color: #cdb488;
}
.eyebrow .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--nd-gold);
  flex: none;
}
.nd-title {
  margin: 14px 0 0;
  font-family: 'Songti SC', 'Noto Serif SC', 'Source Han Serif SC', 'STSong', SimSun, serif;
  font-size: clamp(30px, 4vw, 44px);
  font-weight: 700;
  line-height: 1.12;
  letter-spacing: 0.015em;
  color: #f7f2e7;
}
.rule {
  width: 46px;
  height: 2px;
  background: var(--nd-gold);
  opacity: 0.85;
  margin: 18px 0 16px;
  border-radius: 2px;
}
.hmeta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  margin: 8px 0 2px;
  font-size: 13px;
  color: var(--text-secondary);
}
.hmeta .sep {
  color: var(--text-muted);
}
.hmeta .nm {
  color: #dfe4ee;
}
.author-link {
  padding: 0;
  border: 0;
  background: none;
  font-size: inherit;
  font-family: inherit;
  cursor: pointer;
  transition: color 0.15s;
}
.author-link:hover {
  color: #ffffff;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.hmeta .st-ongoing {
  color: var(--accent-text);
}
.hacts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  margin-top: 22px;
}
.ghost {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 38px;
  padding: 0 15px;
  border-radius: 9px;
  border: 1px solid var(--border-hover);
  background: rgba(255, 255, 255, 0.045);
  font-size: 12.5px;
  font-family: inherit;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.ghost:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.09);
  border-color: var(--border-active);
  color: var(--text-primary);
}
.ghost:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ghost > .n-icon {
  display: inline-flex;
  opacity: 0.85;
}
.ghost.is-on {
  color: color-mix(in oklab, var(--accent) 60%, white);
  border-color: color-mix(in oklab, var(--accent) 38%, transparent);
  background: var(--accent-bg);
}
.ghost.is-on > .n-icon {
  opacity: 1;
}
.ghost--cancel {
  color: color-mix(in oklab, var(--danger) 70%, white);
  border-color: color-mix(in oklab, var(--danger) 38%, transparent);
  background: color-mix(in oklab, var(--danger) 12%, transparent);
}
.ghost--cancel:hover:not(:disabled) {
  background: color-mix(in oklab, var(--danger) 20%, transparent);
  border-color: color-mix(in oklab, var(--danger) 52%, transparent);
  color: #ffffff;
}

/* 阅读卡 */
.rcard {
  position: relative;
  align-self: center;
  padding: 18px 18px 16px;
  border-radius: 18px;
  background: color-mix(in oklab, var(--bg-elevated) 62%, transparent);
  backdrop-filter: blur(20px) saturate(1.15);
  border: 1px solid var(--border-hover);
  box-shadow: 0 30px 70px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.07);
}
.rc-row {
  display: flex;
  align-items: center;
  gap: 14px;
}
.dial {
  --p: 0;
  width: 64px;
  height: 64px;
  flex: none;
  border-radius: 50%;
  display: grid;
  place-items: center;
  position: relative;
  background: conic-gradient(var(--nd-gold) calc(var(--p) * 3.6deg), rgba(255, 255, 255, 0.1) 0);
}
.dial::before {
  content: '';
  position: absolute;
  inset: 5px;
  border-radius: 50%;
  background: var(--bg-base);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.05);
}
.dial b {
  position: relative;
  font-size: 12.5px;
  font-weight: 600;
  color: #f2e5ca;
  letter-spacing: -0.02em;
}
.rc-txt {
  min-width: 0;
}
.rc-txt span {
  display: block;
  font-size: 11px;
  color: var(--text-secondary);
  letter-spacing: 0.04em;
}
.rc-txt b {
  display: block;
  margin-top: 3px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.rc-ch {
  margin-top: 14px;
  padding-top: 13px;
  border-top: 1px solid var(--border);
}
.rc-ch span {
  display: block;
  font-size: 10.5px;
  color: var(--text-muted);
  letter-spacing: 0.04em;
}
.rc-ch b {
  display: block;
  margin-top: 4px;
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rc-stats {
  display: flex;
  gap: 10px;
  margin-top: 13px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.rc-stats span {
  flex: 1;
  font-size: 10px;
  color: var(--text-muted);
  letter-spacing: 0.04em;
}
.rc-stats b {
  display: block;
  margin-bottom: 2px;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  letter-spacing: -0.02em;
}
.cta {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 42px;
  margin-top: 15px;
  border-radius: 10px;
  background: var(--accent);
  color: #ffffff;
  font-size: 13.5px;
  font-weight: 600;
  border: 0;
  cursor: pointer;
  transition: background 0.15s, transform 0.06s;
}
.cta:hover {
  background: var(--accent-hover);
}
.cta:active {
  transform: translateY(1px);
}

/* ─── body：左栏 + 目录 ─── */
.wrap {
  max-width: 1120px;
  margin: 0 auto;
  padding: 0 28px 56px;
}
/* 简介+书籍信息横排一行：真实数据下侧栏式双列左栏太短（留白大），改全宽流 */
.body-top {
  padding-top: 36px;
}
.syn-blk {
  min-width: 0;
}
.blk-t {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0;
  font-size: 11.5px;
  font-weight: 650;
  letter-spacing: 0.14em;
  color: var(--text-muted);
}
.blk-t::before {
  content: '';
  width: 14px;
  height: 1px;
  background: var(--nd-gold);
  opacity: 0.7;
  flex: none;
}
.copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 11px;
  font-family: inherit;
  color: var(--text-muted);
  border: 0;
  background: none;
  cursor: pointer;
  transition: background 0.13s, color 0.13s;
}
.copy-btn:hover {
  background: rgba(255, 255, 255, 0.045);
  color: var(--text-primary);
}
.copy-btn > .n-icon {
  display: inline-flex;
}
.copy-btn.is-done {
  color: #8fd6b4;
  background: rgba(63, 178, 127, 0.16);
  animation: shake 0.36s cubic-bezier(0.36, 0.07, 0.19, 0.97);
}
.copy-btn.is-done > .n-icon {
  color: #5fd39b;
  animation: chk 0.42s cubic-bezier(0.2, 0.9, 0.3, 1.25) both;
}
@keyframes shake {
  0%, 100% { transform: translateX(0); }
  20% { transform: translateX(-2px); }
  40% { transform: translateX(2px); }
  60% { transform: translateX(-1.5px); }
  80% { transform: translateX(1px); }
}
@keyframes chk {
  0% { transform: scale(0.35); opacity: 0; }
  55% { transform: scale(1.18); opacity: 1; }
  100% { transform: scale(1); opacity: 1; }
}
.syn {
  margin: 13px 0 0;
  max-width: 68ch;
  font-size: 13px;
  line-height: 1.95;
  color: var(--text-secondary);
}
.syn.clamp {
  display: -webkit-box;
  -webkit-line-clamp: 7;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.syn-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 10px;
  font-size: 12px;
  font-family: inherit;
  color: var(--text-secondary);
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}
.syn-btn:hover {
  color: var(--text-primary);
}
.syn-btn > .n-icon {
  display: inline-flex;
  transition: transform 0.18s;
}
.syn-btn.is-open > .n-icon {
  transform: rotate(180deg);
}
/* 元信息条：横向事实行（章节·状态·更新·书源·缓存·复制），竖卡在真实数据下过高失衡 */
.meta-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 26px;
  margin-top: 24px;
  padding: 14px 0 4px;
  border-top: 1px solid var(--border);
}
.ms {
  display: inline-flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}
.ms-l {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}
.ms-v {
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.meta-strip .copy-btn {
  margin-left: auto;
}
.htags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 18px;
}
.htags .tag {
  display: inline-flex;
  align-items: center;
  height: 25px;
  padding: 0 9px;
  border-radius: 5px;
  border: 1px solid var(--border-hover);
  background: rgba(255, 255, 255, 0.05);
  font-size: 11px;
  color: var(--text-secondary);
  transition: background 0.13s, border-color 0.13s, color 0.13s;
}
.htags .tag:hover {
  background: rgba(255, 255, 255, 0.1);
  border-color: var(--border-active);
  color: var(--text-primary);
}
.htags .tag.is-first {
  color: #e7cb96;
  border-color: rgba(232, 176, 75, 0.32);
  background: rgba(232, 176, 75, 0.1);
}
.htags .tag.is-first:hover {
  background: rgba(232, 176, 75, 0.16);
  border-color: rgba(232, 176, 75, 0.46);
  color: #f4dcae;
}

/* ─── 目录（全宽块）─── */
.dir {
  min-width: 0;
  margin-top: 36px;
}
.dir-hd {
  display: flex;
  align-items: baseline;
  gap: 11px;
  margin-bottom: 16px;
}
.dir-hd h2 {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.dir-hd .cnt {
  font-size: 11.5px;
  color: var(--text-muted);
}
.tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 7px;
  align-self: center;
}
.fld {
  position: relative;
}
.fld > .n-icon {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-muted);
  pointer-events: none;
}
.fld input {
  width: 172px;
  height: 32px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0 10px 0 29px;
  font-size: 12.5px;
  font-family: inherit;
  color: var(--text-primary);
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.fld input::placeholder {
  color: var(--text-muted);
}
.fld input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
}
.seg {
  display: flex;
  height: 32px;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}
.seg button {
  padding: 0 11px;
  font-size: 12px;
  font-family: inherit;
  color: var(--text-muted);
  background: none;
  border: 0;
  cursor: pointer;
  transition: background 0.13s, color 0.13s;
}
.seg button:hover {
  color: var(--text-primary);
}
.seg button.on {
  background: rgba(255, 255, 255, 0.045);
  color: var(--text-primary);
  font-weight: 550;
}
.tog {
  height: 32px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12px;
  font-family: inherit;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: none;
  cursor: pointer;
  transition: border-color 0.13s, color 0.13s, background 0.13s;
}
.tog:hover {
  color: var(--text-primary);
}
.tog.on {
  border-color: color-mix(in oklab, var(--accent) 32%, transparent);
  background: var(--accent-bg);
  color: var(--accent-text);
}
.tog .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.85;
}

.index {
  display: grid;
  /* 全宽目录：auto-fill 自适应列数（宽屏 3 列 / 中屏 2 列 / 窄屏 1 列），行优先流式 */
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  column-gap: 36px;
  border-top: 1px solid var(--border);
  margin-top: 10px;
  /* 限高内滚：目录不再把整页拉长（全量章节在此面板内滚动，进页自动定位当前章） */
  position: relative;
  max-height: min(560px, 62vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.ch {
  display: flex;
  align-items: center;
  gap: 11px;
  height: 42px;
  width: 100%;
  min-width: 0;
  text-align: left;
  padding: 0;
  border: 0;
  background: none;
  font-family: inherit;
  cursor: pointer;
  border-bottom: 1px solid var(--border);
  transition: background 0.12s;
}
.ch:hover {
  background: rgba(255, 255, 255, 0.028);
}
.ch .n {
  width: 21px;
  flex: none;
  text-align: right;
  font-size: 10.5px;
  font-weight: 500;
  color: rgba(232, 176, 75, 0.55);
}
.ch .t {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ch:hover .t {
  color: var(--text-primary);
}
.ch.is-read .t {
  color: var(--text-muted);
}
.ch.is-read .n {
  color: rgba(232, 176, 75, 0.26);
}
.ch.is-now .n {
  color: var(--nd-gold);
}
.ch.is-now .t {
  color: #f4e8d0;
  font-weight: 550;
}
.ch .tag-now {
  flex: none;
  font-size: 9.5px;
  color: var(--nd-gold);
  border: 1px solid rgba(232, 176, 75, 0.3);
  border-radius: 4px;
  padding: 1px 5px;
}
.empty {
  padding: 40px 0;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
  grid-column: 1 / -1;
}
.dir-foot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-top: 16px;
}
.foot-hint {
  font-size: 11px;
  color: var(--text-muted);
}
.more {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 38px;
  padding: 0 18px;
  border: 1px solid var(--border-hover);
  border-radius: 9px;
  font-size: 12.5px;
  font-family: inherit;
  color: var(--text-secondary);
  background: none;
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.more:hover {
  background: rgba(255, 255, 255, 0.045);
  color: var(--text-primary);
  border-color: var(--border-active);
}

/* ─── 同作者作品 ─── */
.also {
  margin-top: 40px;
  padding-top: 24px;
  border-top: 1px solid var(--border);
}
.also-hd {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 16px;
}
.also-hd h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.also-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.also-hd .more {
  margin-left: auto;
  flex: none;
}
.works {
  display: flex;
  gap: 14px;
  overflow-x: auto;
  padding: 2px 2px 10px;
  scroll-snap-type: x proximity;
  scrollbar-width: none;
}
.works::-webkit-scrollbar {
  display: none;
}
.work {
  flex: none;
  width: 132px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  text-align: left;
  scroll-snap-align: start;
  padding: 0;
  border: 0;
  background: none;
  font-family: inherit;
  cursor: pointer;
}
.work .cv {
  display: block;
  width: 132px;
  aspect-ratio: 3 / 4;
  border-radius: 7px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.04);
  box-shadow: 0 10px 22px rgba(0, 0, 0, 0.42);
  transition: border-color 0.15s, transform 0.16s;
}
.work:hover .cv {
  border-color: var(--border-hover);
  transform: translateY(-2px);
}
.work .cv img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 0.4s;
}
.work:hover .cv img {
  transform: scale(1.05);
}
.cv-ph {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  font-family: 'Songti SC', 'Noto Serif SC', 'Source Han Serif SC', 'STSong', SimSun, serif;
  font-size: 40px;
  font-weight: 700;
  color: var(--text-muted);
  background: linear-gradient(160deg, var(--bg-elevated), var(--bg-surface));
}
.work .wt {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.work .wt b {
  font-size: 12.5px;
  line-height: 1.35;
  height: 2.7em;
  font-weight: 600;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: normal;
}
.work .wt span {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.shelf {
  position: relative;
}
.shelf-btn {
  position: absolute;
  top: 72px;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  z-index: 3;
  background: rgba(12, 14, 18, 0.82);
  border: 1px solid var(--border-hover);
  color: var(--text-secondary);
  cursor: pointer;
  backdrop-filter: blur(8px);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.5);
  transition: background 0.15s, color 0.15s, opacity 0.2s;
}
.shelf-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
  border-color: var(--border-active);
}
.shelf-btn.prev {
  left: 6px;
}
.shelf-btn.next {
  right: 6px;
}

/* ─── 全本目录抽屉（Teleport 到 body，z 120 盖过 app 壳）─── */
.dw-mask {
  position: fixed;
  inset: 0;
  z-index: 110;
  background: rgba(4, 6, 10, 0.6);
  backdrop-filter: blur(2px);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.22s;
}
.dw-mask.is-on {
  opacity: 1;
  pointer-events: auto;
}
.drawer {
  --nd-gold: #e8b04b;
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 120;
  width: min(408px, 88vw);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border-left: 1px solid var(--border-hover);
  box-shadow: -40px 0 90px rgba(0, 0, 0, 0.6);
  transform: translateX(102%);
  visibility: hidden;
  transition: transform 0.28s cubic-bezier(0.3, 0.85, 0.3, 1), visibility 0s linear 0.28s;
}
.drawer.is-on {
  transform: none;
  visibility: visible;
  transition-delay: 0s;
}
.dw-hd {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 20px 16px;
  border-bottom: 1px solid var(--border);
}
.dw-title {
  min-width: 0;
}
.dw-title h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.dw-title span {
  display: block;
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-muted);
}
.dw-x {
  margin-left: auto;
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 8px;
  display: grid;
  place-items: center;
  font-size: 14px;
  line-height: 1;
  color: var(--text-muted);
  border: 0;
  background: none;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.dw-x:hover {
  background: rgba(255, 255, 255, 0.045);
  color: var(--text-primary);
}
.dw-fld {
  position: relative;
  padding: 14px 20px;
  border-bottom: 1px solid var(--border);
}
.dw-fld > .n-icon {
  position: absolute;
  left: 30px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-muted);
  pointer-events: none;
}
.dw-fld input {
  width: 100%;
  height: 36px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.04);
  padding: 0 12px 0 32px;
  font-size: 12.5px;
  font-family: inherit;
  color: var(--text-primary);
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.dw-fld input::placeholder {
  color: var(--text-muted);
}
.dw-fld input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
}
.dw-body {
  position: relative;
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.dw-row {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 38px;
  padding: 0 20px;
  text-align: left;
  font-size: 12.5px;
  font-family: inherit;
  color: var(--text-secondary);
  border: 0;
  background: none;
  cursor: pointer;
  border-bottom: 1px solid var(--border);
  transition: background 0.12s, color 0.12s;
}
.dw-row:hover {
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-primary);
}
.dw-row.is-read {
  color: var(--text-muted);
}
.dw-row.is-now {
  color: #f4e8d0;
  background: rgba(232, 176, 75, 0.07);
}
.dw-row .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--nd-gold);
  flex: none;
  margin-right: 9px;
}
.dw-row span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dw-empty {
  padding: 44px 20px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
}

/* ─── 骨架（全局 .nv-skel/.nv-skel-title/.nv-skel-text 已有样式，这里只撑高度）─── */
.hero--skeleton {
  min-height: 340px;
}
/* 书形骨架：.book3d 本体无高度（高度来自内层 .cover 的 aspect-ratio），空壳会塌成 0 */
.hero--skeleton .skel-book {
  aspect-ratio: 3 / 4;
  border-radius: 8px;
}
/* rcard 玻璃底（scoped 样式后加载）会盖住全局 nv-skel shimmer，骨架期强制 shimmer 底 */
.hero--skeleton .skel-rcard {
  height: 236px;
  border-radius: 18px;
  background: linear-gradient(90deg, var(--bg-hover) 25%, var(--bg-active) 50%, var(--bg-hover) 75%);
  background-size: 200% 100%;
  animation: nv-skel-shimmer 1.4s ease-in-out infinite;
  backdrop-filter: none;
  box-shadow: none;
}
@media (max-width: 1140px) {
  .hero--skeleton .skel-rcard {
    height: 120px;
  }
}

/* ─── 响应式（照设计稿断点简化）─── */
@media (max-width: 1360px) {
  /* 中间宽度收紧第三列+间距，让 hero 三列撑到 1140 才换行（阅读卡过早掉行会成孤卡） */
  .hero-in {
    grid-template-columns: auto minmax(0, 1fr) 280px;
    gap: 28px;
  }
}
@media (max-width: 1140px) {
  .hero-in {
    grid-template-columns: auto minmax(0, 1fr);
    row-gap: 22px;
  }
  /* 掉行后阅读卡改全宽横条（环+上次读到+已读/待读+CTA 一行），不再是孤立窄卡 */
  .rcard {
    grid-column: 1 / -1;
    max-width: none;
    align-self: stretch;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px 24px;
    padding: 14px 18px;
  }
  .rc-row {
    flex: none;
  }
  .rc-ch {
    flex: 1 1 200px;
    min-width: 0;
    margin-top: 0;
    padding-top: 0;
    border-top: 0;
    border-left: 1px solid var(--border);
    padding-left: 24px;
    align-self: center;
  }
  .rc-stats {
    margin-top: 0;
    padding-top: 0;
    border-top: 0;
    border-left: 1px solid var(--border);
    padding-left: 24px;
    gap: 18px;
    align-self: center;
  }
  .rc-stats span {
    flex: none;
  }
  .cta {
    flex: none;
    width: auto;
    margin-top: 0;
    padding: 0 26px;
    align-self: center;
  }
  .body-top {
    padding-top: 32px;
  }
}

@media (max-width: 900px) {
  .hero {
    padding: 30px 0 34px;
  }
  .hero-in {
    grid-template-columns: 1fr;
    justify-items: start;
    gap: 22px;
    padding: 0 16px;
  }
  .book3d {
    width: 186px;
  }
  .nd-title {
    font-size: 32px;
  }
  .rule {
    margin: 12px 0;
  }
  .hacts {
    margin-top: 18px;
  }
  .index {
    max-height: 420px;
  }
  .wrap {
    padding: 0 16px 36px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .detail-page *,
  .dw-mask,
  .drawer,
  .drawer * {
    animation: none !important;
    transition: none !important;
  }
}
</style>
