<script setup lang="ts">
import type { BookLookupHint, NovelBook, NovelSearchResult } from '@zplayer/shared/novel'
import type {NovelTxtSaveResult} from '@/utils/novel-export';
/**
 * Novel Book Detail Page
 *
 * 显示书籍信息、简介、章节预览（前 10 章）、底部操作栏。
 *
 * 数据来源分层（"榜单发现 + 默认可读源 + 显式换源"）：
 *   - 元数据（封面/简介/分数/状态/标签）：优先用榜单透传的 RankEntry，
 *     保证从榜单点进来的视觉连续；无透传时回退到当前源的 NovelBook。
 *   - 章节列表 / 正文：来自当前选中的可读源。
 *   - 换源：通过底部 action-sheet 在所有候选源间切换，切换后重新拉章节；
 *     封面/简介保持不变（仍用榜单数据）。
 *
 * 从榜单/分类/搜索/作者页进入：来源页把整本书对象（元数据 + 跨源候选 sources）
 * 写入 shared 的 keyed book-handoff，onLoad 按路由 title/author 的 novelMergeKey
 * 读出后消费并清除（takeBookHandoff）。
 * 从书架/历史/直链进入：无交接数据，sources 为空，回退为单源展示。
 */
import { exportNovelToEpub, exportNovelToHtml, exportNovelToTxt, getNovelAdapter, getNovelBookDetail, lookupBook, novelMergeKey, preloadNovelAllChapters, sanitizeFileName, takeBookHandoff } from '@zplayer/shared/novel'
import { useNovelBookshelfStore, useNovelExportStore, useNovelHistoryStore } from '@zplayer/shared/novel'
import { proxyResourceUrl } from '@/api/http'
import { useNovelCacheStore } from '@/stores/novel-cache'
import { cancelNovelBookDownload, downloadNovelBook } from '@/utils/novel-cache'
import {  saveNovelEpub, saveNovelHtml, saveNovelTxt } from '@/utils/novel-export'
import { safeDecodeNovelId } from '@/utils/novel-url'
import { scheduleDataSync } from '@/utils/webdav'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const bookshelfStore = useNovelBookshelfStore()
const novelCacheStore = useNovelCacheStore()
const historyStore = useNovelHistoryStore()
const exportStore = useNovelExportStore()

const book = ref<NovelBook | null>(null)
const loading = ref(true)
const expanded = ref(false)
const exporting = ref(false)
/** 导出格式选择 sheet */
const showExportSheet = ref(false)
/** 导出选项（TXT 支持 UTF-8 / GBK，GBK 兼容旧设备阅读器，参考 so-novel #231） */
const exportActions: Array<{ name: string; format: 'txt' | 'epub' | 'html'; encoding?: 'utf-8' | 'gbk' }> = [
  { name: 'TXT 纯文本', format: 'txt', encoding: 'utf-8' },
  { name: 'TXT(GBK)', format: 'txt', encoding: 'gbk' },
  { name: 'EPUB 电子书', format: 'epub' },
  { name: 'HTML 网页', format: 'html' },
]
/** 导出进行中的 AbortController；页面卸载时中止，避免离开后仍在后台抓正文 */
let exportAbort: AbortController | null = null
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// ─── 路由 / 透传状态 ─────────────────────────────────────────

const site = ref('')
const bookId = ref('')

/** 原路由参数快照（store 比对用，换源后 site/bookId ref 会变但 store key 不变） */
const routeOptsSite = ref('')
const routeOptsBookId = ref('')

/** 榜单透传的元数据；从别处进入时为 null */
const rankEntry = ref<{
  title?: string
  author?: string
  coverUrl?: string
  description?: string
  category?: string
  status?: string
  score?: string
  tags?: string[]
} | null>(null)

/** 所有命中的可读源候选（来自榜单聚合解析）；从别处进入时为空 */
const sources = ref<NovelSearchResult[]>([])

/** 换源 sheet 显示状态 */
const showSourceSheet = ref(false)

const isBookmarked = computed(() =>
  bookshelfStore.isBookmarked(routeOptsSite.value, routeOptsBookId.value),
)

const lastReadInfo = computed(() => {
  if (!routeOptsSite.value || !routeOptsBookId.value) return null
  return historyStore.getLastChapter(routeOptsSite.value, routeOptsBookId.value)
})

const continueText = computed(() => {
  return lastReadInfo.value ? '继续阅读' : '开始阅读'
})

/** 主 CTA 副标题：读过的显示读到哪章，没读过的显示全书章节数 */
const continueSub = computed(() => {
  if (lastReadInfo.value) {
    return `第${(lastReadInfo.value.chapterIndex ?? 0) + 1}章 · ${lastReadInfo.value.chapterTitle || ''}`
  }
  const n = book.value?.chapters.length || 0
  return n ? `共 ${n} 章` : ''
})

/**
 * 展示用书籍：封面/标题/作者/简介/标签优先用榜单元数据，
 * 章节列表仍来自当前源。保证视觉连续 —— 点进去不会"变样"。
 */
// 后台加载中 (有 rankEntry 透传但 book 还在加载) 标记 → 章节区显示 loading
const chaptersLoading = computed(() => !loading.value && !book.value && !!rankEntry.value)

const displayBook = computed(() => {
  const b = book.value
  const e = rankEntry.value
  // 渐进展示: 有 rankEntry 时立即展示元数据 (封面/标题/简介), 章节后台加载
  if (!b && !e) return null
  const base: Partial<NovelBook> = b ? { ...b } : { site: site.value, bookId: bookId.value, chapters: [] }
  return {
    ...base,
    title: e?.title || base.title || '',
    author: e?.author || base.author || routeAuthorHint.value || '',
    coverUrl: e?.coverUrl || base.coverUrl || '',
    description: e?.description || base.description || '',
    tags: e?.tags?.length ? e.tags : (base.tags || []),
    // 状态相反：详情实时数据优先（跨源换源后 book 才是当前源的真实状态），榜单快照兜底
    status: base.status || e?.status || '',
  }
})

/** 当前源的展示名（用于"来源" pill） */
const currentSourceName = computed(() => getNovelAdapter(site.value)?.name || site.value || '')

/** 换源 sheet 的 actions（当前源高亮，用 routeOpts 比对） */
const sourceActions = computed(() =>
  sources.value.map(s => ({
    name: getNovelAdapter(s.site)?.name || s.site,
    color: s.site === routeOptsSite.value && s.bookId === routeOptsBookId.value
      ? 'var(--zy-accent)'
      : 'var(--zy-text)',
  })),
)

const previewChapters = computed(() => book.value?.chapters.slice(0, 10) || [])

// ─── Data loading ───────────────────────────────────────────

/**
 * 读取榜单/分类/搜索跳转前写入的 keyed handoff（整本书对象：元数据 + sources；
 * take 读后即清，等价旧 storage 通道的消费语义，且不会误带上一次未消费的榜单数据）。
 * 键必须与写入侧一致：novelMergeKey(路由透传 title, author)。
 */
function loadRankEntry(): void {
  try {
    const pages = getCurrentPages()
    const currentPage = pages[pages.length - 1] as any
    const opts = currentPage?.options || currentPage?.$page?.options
    const t = opts?.title ? decodeURIComponent(String(opts.title)) : ''
    const a = opts?.author ? decodeURIComponent(String(opts.author)) : ''
    const entry = takeBookHandoff(novelMergeKey(t, a))
    if (!entry) return
    rankEntry.value = entry
    sources.value = entry.sources
  }
  catch {
    // 键计算失败：回退到无 handoff 的单源展示（与旧 storage 解析失败同语义）
  }
}

/** 全失败兜底：书名用于跳搜索 */
const fallbackTitle = ref('')

/** 作者主页入口：作者名可点（作者来自已加载详情或 URL query 透传兜底） */
function goAuthorPage() {
  const name = displayBook.value?.author || routeAuthorHint.value
  if (!name) {
    uni.showToast({ title: '暂无作者信息', icon: 'none' })
    return
  }
  uni.navigateTo({ url: `/pages-sub/novel-author/index?name=${encodeURIComponent(name)}` })
}

/** URL query 透传的作者（源站解析失败时兜底展示，避免详情作者变「未知作者」） */
const routeAuthorHint = ref('')

/** 全失败状态：无 book + 无 rankEntry + 不再 loading */
const showFallback = computed(() => !loading.value && !book.value && !rankEntry.value && !!fallbackTitle.value)

function goToFallbackSearch() {
  const q = fallbackTitle.value
  uni.navigateTo({ url: `/pages-sub/novel-search/index?keyword=${encodeURIComponent(q)}` })
}

function loadDetail() {
  const pages = getCurrentPages()
  const currentPage = pages[pages.length - 1] as any
  const opts = currentPage?.options || currentPage?.$page?.options
  // 首次进入从 URL 读；换源时 site/bookId 已被 switchSource 设置，保留
  if (!site.value) site.value = opts?.site || ''
  if (!bookId.value) bookId.value = safeDecodeNovelId(opts?.bookId)
  // 快照原路由参数（换源后 site/bookId ref 会变，但 store 比对必须用原值）
  if (!routeOptsSite.value) routeOptsSite.value = site.value
  if (!routeOptsBookId.value) routeOptsBookId.value = bookId.value

  if (!site.value || !bookId.value) {
    loading.value = false
    return
  }

  // hint：URL query 里 title/author，没有则 fallback 链路开不了
  const hintTitle = opts?.title ? decodeURIComponent(String(opts.title)) : ''
  const hintAuthor = opts?.author ? decodeURIComponent(String(opts.author)) : ''
  if (hintAuthor && !routeAuthorHint.value) routeAuthorHint.value = hintAuthor
  const hint: BookLookupHint | undefined = hintTitle
    ? { title: hintTitle, author: hintAuthor }
    : undefined
  if (hintTitle && !fallbackTitle.value) fallbackTitle.value = hintTitle

  // 渐进展示 (配合首页 rankEntry 透传): 有透传元数据时立即展示 (封面/标题/简介),
  // 后台加载章节列表; 无透传 (书架/历史/搜索进入) 保持 loading 到详情加载完
  if (rankEntry.value) {
    loading.value = false
  }
  else {
    loading.value = true
  }

  lookupBook(site.value, bookId.value, hint)
    .then(({ book: data, switched, resolvedSite }) => {
      book.value = data
      loading.value = false
      if (switched) {
        uni.showToast({ title: `原源不可用，已从 ${getNovelAdapter(resolvedSite)?.name || resolvedSite} 打开`, icon: 'none' })
        site.value = data.site
        bookId.value = data.bookId
      }
      // 服务端硬编码分页的源 (sourceB/sourceC) 首页只给 ~100 章;
      // 后台并发预加载全部分页后, 写一次完整 storage,
      // 下次进入 catalog 直接看到完整目录
      if ((data.totalPages || 1) > 1) {
        preloadNovelAllChapters(site.value, bookId.value)
          .then((allChapters) => {
            if (allChapters.length > (book.value?.chapters.length || 0)) {
              const updated: NovelBook = {
                ...book.value!,
                chapters: allChapters,
                totalPages: 1,
              }
              book.value = updated
              // 同步更新 storage, 让 catalog 第二次进入时拿到完整版
              uni.setStorageSync('__novel_catalog_book__', JSON.stringify(updated))
            }
          })
          .catch(() => { /* prefetch 失败回退按需加载 */ })
      }
    })
    .catch((e: any) => {
      uni.showToast({ title: e?.message || '加载失败', icon: 'none' })
      // 全失败兜底：标记 fallbackTitle 用于显示搜索按钮
      if (hintTitle && !fallbackTitle.value) fallbackTitle.value = hintTitle
    })
    .finally(() => {
      loading.value = false
    })
}

// ─── Actions ────────────────────────────────────────────────

function goBack() {
  uni.navigateBack()
}

function toggleBookmark() {
  const b = book.value
  const d = displayBook.value
  if (!b || !d) return
  // 使用原路由 key（routeOpts）写 store，保证换源后书架 key 一致
  bookshelfStore.toggleBookmark({
    site: routeOptsSite.value || b.site,
    bookId: routeOptsBookId.value || b.bookId,
    title: d.title,
    author: d.author,
    description: d.description,
    coverUrl: d.coverUrl,
    latestChapter: b.chapters?.[b.chapters.length - 1]?.title,
    sourceUrl: b.sourceUrl,
  })
  scheduleDataSync()
}

// ─── 缓存全书 ────────────────────────────────────────────────

/** 当前书的缓存 key（用路由参数，跟 reader 写穿 key 一致）。 */
const cacheKey = computed(() =>
  novelCacheStore.makeBookKey(routeOptsSite.value || book.value?.site || '', routeOptsBookId.value || book.value?.bookId || ''),
)
/** 进行中的批量下载 entry（不持久化，刷新页面会丢，但 reconcile 不影响磁盘数据）。 */
const bookDownloadActive = computed(() =>
  novelCacheStore.activeBooks.find(a => a.key === cacheKey.value) || null,
)
/** 已缓存的章节数（从 cachedBooks 聚合，O(1)）。 */
const cachedChapterCount = computed(() => {
  const b = novelCacheStore.cachedBooks.find(b => b.key === cacheKey.value)
  return b?.chapterCount || 0
})

const downloadButtonText = computed(() => {
  const active = bookDownloadActive.value
  if (active) {
    if (active.status === 'downloading') return `${active.done}/${active.total}`
    if (active.status === 'completed') return '完成'
    if (active.status === 'failed') return '失败'
    if (active.status === 'cancelled') return '已取消'
  }
  const total = book.value?.chapters.length || 0
  const cached = cachedChapterCount.value
  if (total > 0 && cached >= total) return '已缓存'
  if (cached > 0) return `缓存 ${cached}/${total}`
  return '缓存全书'
})

async function onDownloadBook() {
  // 用 local 变量缓存 book.value，避免异步过程中 ref 变化（用户 navigateBack）导致 null 访问
  const b = book.value
  if (!b || !b.chapters.length) {
    uni.showToast({ title: '本书无章节', icon: 'none' })
    return
  }
  const active = bookDownloadActive.value
  if (active && active.status === 'downloading') {
    // 正在下载：点击弹确认取消
    uni.showModal({
      title: '取消缓存',
      content: `已缓存 ${active.done}/${active.total}，确定取消？`,
      success: (res) => {
        if (res.confirm) {
          cancelNovelBookDownload(routeOptsSite.value || b.site, routeOptsBookId.value || b.bookId)
        }
      },
    })
    return
  }
  uni.showToast({ title: `开始缓存 ${b.chapters.length} 章`, icon: 'none' })
  const result = await downloadNovelBook({
    site: routeOptsSite.value || b.site,
    bookId: routeOptsBookId.value || b.bookId,
    bookTitle: b.title,
    author: b.author,
    coverUrl: b.coverUrl,
    chapters: b.chapters,
    catalog: b,
  })
  if (result.canceled) {
    uni.showToast({ title: '已取消', icon: 'none' })
  }
  else if (result.failed > 0) {
    uni.showModal({
      title: '缓存完成',
      content: `成功 ${result.downloaded + result.skipped}/${result.total} 章，失败 ${result.failed} 章`,
      showCancel: false,
    })
  }
  else {
    uni.showToast({
      title: `已缓存 ${result.downloaded + result.skipped}/${result.total} 章`,
      icon: 'success',
    })
  }
}

function startReading(chapterIndex?: number, pageIndex?: number) {
  if (!book.value) return
  const idx = chapterIndex ?? lastReadInfo.value?.chapterIndex ?? 0
  // page 未显式传时不带 page 参数 → reader 端恢复该章上次读到的页码（「继续阅读」用）；
  // 显式传了（预览选章 startReading(i, 0)）从指定页开。
  // 旧写法 `pageIndex ?? ... ? 0 : 0` 因运算符优先级恒为 0，把页码恢复门槛挡死了
  const pageParam = pageIndex !== undefined ? `&page=${pageIndex}` : ''
  const b = book.value
  const d = displayBook.value

  uni.setStorageSync('__novel_catalog_book__', JSON.stringify(book.value))

  // 用原路由 key 传参（reader 侧也用原 key 查历史进度），同时带 hint 给 reader fallback
  const siteParam = routeOptsSite.value || b.site
  const bookIdParam = routeOptsBookId.value || b.bookId
  uni.navigateTo({
    url: `/pages-sub/novel-reader/index?site=${siteParam}&bookId=${encodeURIComponent(bookIdParam)}&chapter=${idx}${pageParam}&title=${encodeURIComponent(d?.title || '')}&author=${encodeURIComponent(d?.author || '')}`,
  })
}

async function exportNovel() {
  // 真机诊断：APP 端点击无反应时按此日志定位死在哪个分支
  console.log('[novel-export] 详情页导出点击', JSON.stringify({ exporting: exporting.value, hasBook: !!book.value, site: site.value }))
  if (exporting.value || !book.value) {
    console.warn('[novel-export] 点击被静默拦截', JSON.stringify({ exporting: exporting.value, hasBook: !!book.value }))
    return
  }
  if (!getNovelAdapter(site.value)?.getChapterContent) {
    uni.showToast({ title: '当前源不支持导出正文', icon: 'none' })
    return
  }
  console.log('[novel-export] 打开格式选择 sheet')
  showExportSheet.value = true
}

function onExportSelect({ index }: { index: number }) {
  console.log('[novel-export] 选中导出格式', index)
  showExportSheet.value = false
  const act = exportActions[index]
  if (act) {
    // exportNovelAs 是 async：try 之前的同步异常（如运行时缺 API）会变成静默 rejection，
    // 显式接住让真机上可见
    exportNovelAs(act.format, act.encoding).catch((e) => {
      console.error('[novel-export] exportNovelAs 未捕获异常', e)
      uni.showToast({ title: `导出异常：${e?.message || e}`, icon: 'none' })
    })
  }
}

async function exportNovelAs(format: 'txt' | 'epub' | 'html', encoding: 'utf-8' | 'gbk' = 'utf-8') {
  console.log('[novel-export] exportNovelAs 开始', format, encoding)
  if (exporting.value || !book.value) return
  const adapter = getNovelAdapter(site.value)
  if (!adapter?.getChapterContent) {
    uni.showToast({ title: '当前源不支持导出正文', icon: 'none' })
    return
  }
  const b = book.value
  const controller = new AbortController()
  exportAbort = controller
  exporting.value = true
  // 分页源（sourceB/sourceC 等）详情页只给首页 ~100 章，先补齐完整目录再导出
  let chapters = b.chapters
  let lastProgressAt = 0
  console.log('[novel-export] 目录状态', JSON.stringify({ totalPages: b.totalPages || 1, firstPageChapters: b.chapters.length, hasPageApi: typeof adapter.getChapterPage === 'function' }))
  try {
    if ((b.totalPages || 1) > 1) {
      console.log('[novel-export] 开始目录预加载')
      uni.showLoading({ title: '正在准备目录…', mask: true })
      try {
        const all = await preloadNovelAllChapters(site.value, bookId.value)
        if (all.length > chapters.length) chapters = all
        console.log('[novel-export] 目录预加载完成', chapters.length)
      }
      catch { /* 预加载失败时用现有目录导出 */ }
      finally {
        uni.hideLoading()
      }
    }
    if (controller.signal.aborted) return
    if (!chapters.length) {
      uni.showToast({ title: '该书暂无章节可导出', icon: 'none' })
      return
    }
    const fetchOptions = {
      concurrency: 3,
      signal: controller.signal,
      onProgress: (done: number, total: number) => {
        const now = Date.now()
        // 节流：500ms 内最多刷新一次；最后一章强制刷新，保证进度到位
        if (now - lastProgressAt < 500 && done < total) return
        lastProgressAt = now
        uni.showLoading({ title: `正在导出 ${  done  }/${  total}`, mask: true })
      },
    }
    uni.showLoading({ title: `正在导出 0/${  chapters.length}`, mask: true })
    console.log('[novel-export] 开始抓取正文', chapters.length, '章')
    const title = displayBook.value?.title || b.title || '未知书名'
    const recordBase = {
      site: site.value,
      sourceName: getNovelAdapter(site.value)?.name || site.value,
      bookId: bookId.value,
      title,
      author: displayBook.value?.author || b.author || '',
      chapterTotal: chapters.length,
    }
    let fileName: string
    let saved: NovelTxtSaveResult
    let bytes: number
    let chars: number
    let exported: number
    let failed: number
    if (format === 'epub') {
      const result = await exportNovelToEpub(adapter, { ...b, chapters }, fetchOptions)
      fileName = result.fileName
      saved = await saveNovelEpub(result.bytes, fileName)
      bytes = result.bytes.length
      chars = result.chars
      exported = result.exported
      failed = result.failed
    }
    else if (format === 'html') {
      const result = await exportNovelToHtml(adapter, { ...b, chapters }, fetchOptions)
      fileName = result.fileName
      saved = await saveNovelHtml(result.bytes, fileName)
      bytes = result.bytes.length
      chars = result.chars
      exported = result.exported
      failed = result.failed
    }
    else {
      const result = await exportNovelToTxt(adapter, { ...b, chapters }, { ...fetchOptions, encoding })
      fileName = `${sanitizeFileName(title)  }.txt`
      saved = await saveNovelTxt(result.text, fileName, encoding)
      bytes = result.bytes.length
      chars = result.text.length
      exported = result.exported
      failed = result.failed
    }
    uni.hideLoading()
    // 写导出记录（参考视频缓存：用户可在「导出记录」页查看/复制路径/删除）
    exportStore.addRecord({
      ...recordBase,
      kind: saved.kind,
      format,
      encoding: format === 'txt' ? encoding : undefined,
      fileName,
      savedPath: saved.savedPath,
      bytes,
      chars,
      chapterExported: exported,
      chapterFailed: failed,
      note: saved.kind === 'h5' ? '已触发浏览器下载，文件在浏览器默认下载目录' : undefined,
    })
    if (saved.kind === 'app') {
      uni.showModal({
        title: '导出完成',
        content: `已保存到 App 文档目录 novels/${  fileName
           }${failed ? `\n（${  failed  } 章抓取失败）` : ''}`,
        showCancel: false,
      })
    }
    else {
      uni.showToast({
        title: failed ? `导出完成，${  failed  } 章失败` : '导出完成',
        icon: 'success',
      })
    }
  }
  catch (e: any) {
    console.error('[novel-export] 导出失败', e)
    if (controller.signal.aborted) return
    uni.hideLoading()
    uni.showToast({ title: e?.message || '导出失败', icon: 'none' })
  }
  finally {
    exporting.value = false
    if (exportAbort === controller) exportAbort = null
    uni.hideLoading()
  }
}
function openCatalog() {
  if (!book.value) return
  uni.setStorageSync('__novel_catalog_book__', JSON.stringify(book.value))

  const lastChapter = lastReadInfo.value?.chapterIndex ?? 0
  const b = book.value
  const d = displayBook.value
  uni.navigateTo({
    url: `/pages-sub/novel-catalog/index?site=${site.value}&bookId=${encodeURIComponent(bookId.value)}&chapter=${lastChapter}&title=${encodeURIComponent(d?.title || '')}&author=${encodeURIComponent(d?.author || '')}`,
  })
}

function toggleExpand() {
  expanded.value = !expanded.value
}

// ─── 换源 ────────────────────────────────────────────────────

function openSourceSheet() {
  if (sources.value.length <= 1) return
  showSourceSheet.value = true
}

function onSourceSelect({ index }: { index: number }) {
  const src = sources.value[index]
  if (src) switchSource(src)
}

/** 切换可读源：仅更新 site/bookId + 重拉章节，保留榜单元数据。routeOpts 不变。 */
function switchSource(src: NovelSearchResult) {
  showSourceSheet.value = false
  if (src.site === site.value && src.bookId === bookId.value) return
  site.value = src.site
  bookId.value = src.bookId
  book.value = null
  // 用户主动换源不走 fallback，直接用 getNovelBookDetail
  loadDetailDirect()
}

/** 用户主动换源时直接用 getNovelBookDetail，不走 lookupBook fallback */
function loadDetailDirect() {
  if (!site.value || !bookId.value) return
  loading.value = true

  getNovelBookDetail(site.value, bookId.value)
    .then((data) => {
      book.value = data
      loading.value = false
    })
    .catch((e: any) => {
      uni.showToast({ title: e?.message || '加载失败', icon: 'none' })
      loading.value = false
    })
}

onLoad(() => {
  loadRankEntry()
  loadDetail()
})

onUnload(() => {
  exportAbort?.abort()
  exportAbort = null
  uni.hideLoading()
})
</script>

<template>
  <view class="detail-page">
    <!-- Nav -->
    <view class="nav" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
      </view>
      <view class="nav-spacer" />
      <view class="nav-btn" :class="{ 'is-fav': isBookmarked }" @tap="toggleBookmark">
        <wd-icon
          :name="isBookmarked ? 'star-filled' : 'star'"
          size="20px"
          :color="isBookmarked ? '#ffffff' : 'var(--zy-text)'"
        />
      </view>
    </view>

    <!-- Skeleton -->
    <template v-if="loading">
      <view class="hero">
        <view class="hero-body">
          <view class="nv-skel skel-poster" />
          <view class="hero-meta">
            <view class="nv-skel" style="width: 50%; height: 40rpx; margin-bottom: 16rpx;" />
            <view class="nv-skel" style="width: 30%; height: 28rpx; margin-bottom: 20rpx;" />
            <view style="display: flex; gap: 12rpx;">
              <view class="nv-skel" style="width: 80rpx; height: 36rpx; border-radius: 8rpx;" />
              <view class="nv-skel" style="width: 100rpx; height: 36rpx; border-radius: 8rpx;" />
            </view>
          </view>
        </view>
      </view>
      <view style="padding: 24rpx; display: flex; gap: 24rpx;">
        <view class="nv-skel" style="flex: 1; height: 80rpx; border-radius: 16rpx;" />
        <view class="nv-skel" style="flex: 1; height: 80rpx; border-radius: 16rpx;" />
      </view>
      <view style="padding: 0 24rpx;">
        <view class="nv-skel" style="width: 100%; height: 28rpx; margin-bottom: 16rpx;" />
        <view class="nv-skel" style="width: 90%; height: 28rpx; margin-bottom: 16rpx;" />
        <view class="nv-skel" style="width: 60%; height: 28rpx;" />
      </view>
      <view style="padding: 32rpx 24rpx 0;">
        <view class="nv-skel" style="width: 120rpx; height: 32rpx; margin-bottom: 24rpx;" />
        <view style="display: flex; flex-direction: column; gap: 20rpx;">
          <view v-for="i in 6" :key="`sk${ i}`" class="nv-skel" :style="{ width: `${50 + (i * 11) % 40 }%`, height: '32rpx' }" />
        </view>
      </view>
    </template>

    <template v-else-if="displayBook">
      <scroll-view
        scroll-y
        class="content-scroll"
        :style="{ height: `calc(100vh - ${statusBarHeight}px - 140rpx)` }"
      >
        <!-- Hero：扉页构图——淡墨《水印 + 书影落定 + 宋体书名 + 数据条 -->
        <view class="hero">
          <text class="hero-mark hero-mark-open">
            《
          </text>
          <text class="hero-mark hero-mark-close">
            》
          </text>
          <view class="hero-body">
            <view
              v-if="displayBook.coverUrl"
              class="poster"
              :style="{ backgroundImage: `url(${proxyResourceUrl(displayBook.coverUrl)})` }"
            />
            <view v-else class="poster poster-placeholder">
              <wd-icon name="read" size="40px" color="var(--zy-text-dim)" />
            </view>
            <view class="hero-meta">
              <text class="title">
                {{ displayBook.title }}
              </text>
              <view class="author-row" @tap="goAuthorPage">
                <text class="author">
                  {{ displayBook.author ? `${displayBook.author} 著` : '未知作者' }}
                </text>
                <wd-icon v-if="displayBook.author || routeAuthorHint" name="arrow-right" size="12px" color="var(--zy-text-secondary)" />
              </view>
              <view class="stat-strip">
                <view class="stat">
                  <text class="stat-value">
                    {{ displayBook.chapters?.length ?? 0 }}
                  </text>
                  <text class="stat-label">
                    章节
                  </text>
                </view>
                <view v-if="displayBook.status" class="stat">
                  <text class="stat-value stat-value-word">
                    {{ displayBook.status }}
                  </text>
                  <text class="stat-label">
                    状态
                  </text>
                </view>
                <view v-if="rankEntry?.score && rankEntry.score !== '0'" class="stat">
                  <text class="stat-value">
                    {{ rankEntry.score }}
                  </text>
                  <text class="stat-label">
                    评分
                  </text>
                </view>
                <view v-if="sources.length > 1" class="stat stat-source" @tap.stop="openSourceSheet">
                  <text class="stat-value stat-source-value">
                    {{ currentSourceName }} ›
                  </text>
                  <text class="stat-label">
                    切换来源
                  </text>
                </view>
              </view>
              <view v-if="displayBook.tags?.length" class="tag-row">
                <text v-for="t in displayBook.tags.slice(0, 3)" :key="t" class="pill">
                  {{ t }}
                </text>
              </view>
            </view>
          </view>
        </view>

        <!-- Description -->
        <view v-if="displayBook.description" class="desc-section">
          <text
            class="desc-text"
            :class="{ 'desc-collapsed': !expanded }"
          >
            {{ displayBook.description }}
          </text>
          <view v-if="displayBook.description.length > 100" class="expand-btn" @tap="toggleExpand">
            <text class="expand-text">
              {{ expanded ? '收起' : '展开' }}
            </text>
          </view>
        </view>

        <!-- Chapter preview -->
        <view class="chapters-section">
          <view class="chapters-header">
            <text class="chapters-title">
              目录
            </text>
            <view class="chapters-right" @tap="openCatalog">
              <text class="chapters-link">
                查看全部
              </text>
              <wd-icon name="arrow-right" size="14px" color="var(--zy-accent)" />
            </view>
          </view>
          <view class="chapters-list">
            <!-- 后台加载章节时显示骨架 -->
            <view v-if="chaptersLoading" style="display: flex; flex-direction: column; gap: 20rpx;">
              <view v-for="i in 6" :key="`sk${ i}`" class="chapter-item">
                <view class="nv-skel" :style="{ width: `${50 + (i * 11) % 40 }%`, height: '28rpx' }" />
              </view>
            </view>
            <template v-else>
              <view
                v-for="(ch, i) in previewChapters"
                :key="ch.id"
                class="chapter-item"
                @tap="startReading(i, 0)"
              >
                <text class="chapter-no">
                  {{ String(i + 1).padStart(2, '0') }}
                </text>
                <text class="chapter-name">
                  {{ ch.title }}
                </text>
              </view>
            </template>
          </view>
          <view v-if="!chaptersLoading" class="chapters-more" @tap="openCatalog">
            <text class="chapters-more-text">
              查看完整目录 ({{ displayBook.chapters?.length ?? 0 }} 章)
            </text>
          </view>
        </view>
      </scroll-view>

      <!-- Bottom action bar：左侧图标功能位 + 右侧主 CTA -->
      <view class="action-bar">
        <view class="action-cell" @tap="toggleBookmark">
          <wd-icon
            :name="isBookmarked ? 'star-filled' : 'star'"
            size="20px"
            :color="isBookmarked ? 'var(--zy-accent)' : 'var(--zy-text-dim)'"
          />
          <text class="action-cell-label" :class="{ 'action-fav-active': isBookmarked }">
            {{ isBookmarked ? '已收藏' : '收藏' }}
          </text>
        </view>
        <!-- #ifdef APP-PLUS -->
        <view class="action-cell" @tap="onDownloadBook">
          <wd-icon name="download" size="20px" color="var(--zy-text-dim)" />
          <text class="action-cell-label">{{ downloadButtonText }}</text>
        </view>
        <!-- #endif -->
        <view class="action-cell" @tap="exportNovel">
          <wd-icon name="share" size="20px" color="var(--zy-text-dim)" />
          <text class="action-cell-label">{{ exporting ? '导出中…' : '导出' }}</text>
        </view>
        <view class="action-cta" @tap="startReading()">
          <text class="action-cta-main">{{ continueText }}</text>
          <text v-if="continueSub" class="action-cta-sub">{{ continueSub }}</text>
        </view>
      </view>

      <!-- 换源 sheet -->
      <wd-action-sheet
        v-model="showSourceSheet"
        :actions="sourceActions"
        title="切换阅读来源"
        cancel-text="取消"
        @select="onSourceSelect"
      />

      <!-- 导出格式选择 -->
      <wd-action-sheet
        v-model="showExportSheet"
        :actions="exportActions.map(a => ({ name: a.name, color: 'var(--zy-text)' }))"
        title="选择导出格式"
        cancel-text="取消"
        @select="onExportSelect"
      />
    </template>

    <!-- 全失败兜底：来源挂了 + fallback 无命中 -->
    <view v-if="showFallback" class="fallback-section">
      <wd-icon name="info-circle" size="48px" color="var(--zy-text-dim)" />
      <text class="fallback-text">
        《{{ fallbackTitle }}》暂时无法加载
      </text>
      <text class="fallback-hint">
        当前源可能已失效，试试在其他源搜索
      </text>
      <view class="fallback-btn" @tap="goToFallbackSearch">
        <text class="fallback-btn-text">
          在其他源搜索
        </text>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.detail-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

/* Nav */
.nav {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24rpx 16rpx;
}

.nav-spacer { flex: 1; }

.nav-btn {
  width: 68rpx;
  height: 68rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 50%;

  &:active { transform: scale(0.92); }

  &.is-fav {
    background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
    border-color: transparent;

    /* 收藏点亮瞬间星星弹跳（与视频/漫画详情统一） */
    :deep(.wd-icon) {
      animation: fav-pop 0.35s cubic-bezier(0.34, 1.56, 0.64, 1);
    }
  }
}

@keyframes fav-pop {
  0% { transform: scale(0.4); }
  60% { transform: scale(1.25); }
  100% { transform: scale(1); }
}

/* Content scroll */
.content-scroll {
  overflow: hidden;
}

/* Hero：扉页构图。卡片面板 + 淡墨《》水印 + 书影 + 宋体书名 */
.hero {
  position: relative;
  margin: 16rpx 24rpx 0;
  padding: 32rpx 28rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;
  overflow: hidden;
}

.hero-mark {
  position: absolute;
  font-family: 'Songti SC', 'Noto Serif SC', 'SimSun', serif;
  line-height: 1;
  color: var(--zy-text);
  opacity: 0.05;
  pointer-events: none;
}

.hero-mark-open {
  top: -70rpx;
  left: -16rpx;
  font-size: 320rpx;
}

.hero-mark-close {
  right: -12rpx;
  bottom: -90rpx;
  font-size: 240rpx;
}

.hero-body {
  position: relative;
  display: flex;
  gap: 32rpx;
  padding: 0;
  align-items: flex-start;
}

.poster {
  width: 200rpx;
  height: 280rpx;
  border-radius: 16rpx;
  /* 封面图加载失败时退化为占位灰，而非黑洞 */
  background-color: var(--zy-border);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  box-shadow: 0 14rpx 36rpx rgba(0, 0, 0, 0.28);
  animation: poster-settle 0.6s ease-out both;
}

@keyframes poster-settle {
  from { opacity: 0; transform: translateY(16rpx) rotate(-3deg); }
  to { opacity: 1; transform: translateY(0) rotate(0deg); }
}

@media (prefers-reduced-motion: reduce) {
  .poster { animation: none; }
}

.poster-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-border);
  box-shadow: none;
}

.hero-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14rpx;
  padding-top: 8rpx;
}

.title {
  font-family: 'Songti SC', 'Noto Serif SC', 'SimSun', serif;
  font-size: 42rpx;
  font-weight: 700;
  color: var(--zy-text);
  line-height: 1.3;
  letter-spacing: 1rpx;
}

.author-row {
  display: flex;
  align-items: center;
  gap: 6rpx;
  align-self: flex-start;
}

.author {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

/* 数据条：数值 + 标签的统计块，替代原等权重 pill 揉团 */
.stat-strip {
  display: flex;
  align-items: flex-end;
  gap: 40rpx;
  margin-top: 4rpx;
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 2rpx;
}

.stat-value {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.stat-value-word {
  font-size: 26rpx;
}

.stat-label {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

.stat-source {
  margin-left: auto;
  padding-left: 32rpx;
  border-left: 1rpx solid var(--zy-border);

  &:active { opacity: 0.6; }
}

.stat-source-value {
  max-width: 180rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-accent);
}

.tag-row {
  display: flex;
  gap: 10rpx;
  flex-wrap: wrap;
}

.pill {
  padding: 6rpx 18rpx;
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--wot-color-theme-rgb), 0.08);
  border-radius: 8rpx;
  border: 1rpx solid rgba(var(--wot-color-theme-rgb), 0.12);
}

/* Description：与扉页卡片的内边距对齐（页边 24 + 卡内边 28） */
.desc-section {
  padding: 8rpx 52rpx 28rpx;
}

.desc-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  line-height: 1.8;

  &.desc-collapsed {
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
}

.expand-btn {
  padding-top: 12rpx;
}

.expand-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

/* Chapters */
.chapters-section {
  padding: 0 24rpx 32rpx;
}

.chapters-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12rpx 20rpx;
}

.chapters-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.chapters-right {
  display: flex;
  align-items: center;
  gap: 4rpx;
}

.chapters-link {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.chapters-list {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.chapters-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12rpx;
  padding: 40rpx 0;
  color: var(--zy-text-dim);
  font-size: 24rpx;
}

.chapter-item {
  display: flex;
  align-items: baseline;
  gap: 24rpx;
  padding: 22rpx 12rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child { border-bottom: none; }

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.06);

    .chapter-no { color: var(--zy-accent); }
  }
}

.chapter-no {
  min-width: 56rpx;
  font-family: 'Songti SC', 'Noto Serif SC', 'SimSun', serif;
  font-size: 26rpx;
  font-variant-numeric: tabular-nums;
  color: var(--zy-text-dim);
}

.chapter-name {
  flex: 1;
  font-size: 26rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chapters-more {
  margin-top: 16rpx;
  padding: 20rpx;
  text-align: center;
  background: var(--zy-bg-card);
  border-radius: 40rpx;
  border: 1rpx solid var(--zy-border);
}

.chapters-more-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

/* Bottom action bar：左侧图标功能位 + 右侧主 CTA */
.action-bar {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 16rpx 24rpx;
  padding-bottom: calc(16rpx + env(safe-area-inset-bottom));
  background: var(--zy-bg);
  border-top: 1rpx solid var(--zy-border);
}

/* 功能位：图标在上 + 小字在下，无框轻量可点区 */
.action-cell {
  flex: 0 0 auto;
  width: 128rpx;
  height: 104rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4rpx;
  border-radius: 16rpx;
  transition: background 0.15s;
}

.action-cell:active {
  background: var(--zy-bg-card);
}

.action-cell-label {
  max-width: 120rpx;
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.action-fav-active {
  color: var(--zy-accent);
}

/* 主 CTA：两行（主标题 + 章节副标题），渐变强调 */
.action-cta {
  flex: 1;
  min-width: 0;
  height: 104rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2rpx;
  border-radius: 52rpx;
  background: var(--zy-accent);
  box-shadow: 0 6rpx 20rpx rgba(0, 0, 0, 0.18);
}

.action-cta:active {
  opacity: 0.88;
}

.action-cta-main {
  max-width: 92%;
  font-size: 30rpx;
  font-weight: 600;
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.action-cta-sub {
  max-width: 92%;
  font-size: 20rpx;
  color: rgba(255, 255, 255, 0.78);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Skeleton */
.skel-poster {
  width: 200rpx;
  height: 280rpx;
  border-radius: 16rpx;
  flex-shrink: 0;
}


/* Fallback */
.fallback-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20rpx;
  padding: 120rpx 48rpx;
}

.fallback-text {
  font-size: 30rpx;
  color: var(--zy-text);
  font-weight: 600;
}

.fallback-hint {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  text-align: center;
}

.fallback-btn {
  margin-top: 20rpx;
  padding: 20rpx 60rpx;
  background: var(--zy-accent);
  border-radius: 40rpx;
}

.fallback-btn-text {
  font-size: 28rpx;
  color: #fff;
  font-weight: 500;
}
</style>
