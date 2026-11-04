<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NDropdown, NEmpty, NIcon, useMessage } from 'naive-ui'
import { MorphIcon } from 'morphicons/vue'
import {
  ArrowBackOutline, GridOutline,
  SwapHorizontalOutline, PlayCircleOutline, DownloadOutline, SaveOutline, StopOutline, ShareSocialOutline,
} from '@vicons/ionicons5'
import {
  getNovelAdapter, novelMergeKey, peekBookHandoff, probeBookSources, probeAuthorWorks, lookupBook, getNovelBookDetail,
  getNovelChapterContent,
  preloadNovelAllChapters, exportNovelToTxt, exportNovelToEpub, exportNovelToHtml, sanitizeFileName,
  useNovelBookshelfStore, useNovelHistoryStore, useNovelExportStore,
  normalizeNovelStatus,
  type NovelBook, type NovelChapter, type BookLookupHint, type NovelExportRecord, type NovelStreamFormat,
} from '@zplayer/shared/novel'
import { scheduleDataSync } from '@/utils/webdav'
import { downloadNovelBook, cancelNovelBookDownload, type DownloadBookResult } from '@/utils/novel-cache'
import { useNovelCacheStore } from '@/stores/novel-cache'
import { canStreamNovelExport, streamExportNovelBook } from '@/utils/novel-export-stream'
import { useSharePoster } from '@/composables/useSharePoster'
import { getDesktopPlatform } from '@/platform/current'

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
    // 分页源 (sourceA/sourceB) 详情页只展示第一页章节，完整目录由目录页分页拉取，
    // 避免一次性全量返回造成页面卡顿
  }
  catch (e: any) {
    message.error(`加载详情失败：${e?.message || e}`)
    if (routeTitle && !fallbackTitle.value) fallbackTitle.value = routeTitle
  }
  finally {
    loading.value = false
  }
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

  // 后台跨源增强：用聚合搜索（全源并行、单源 8s 超时、总耗时 ≤8s）而非
  // resolveBookSources —— 后者逐源两次查询 + 并发 2 + 无超时，几十个规则源要
  // 跑几十秒，换源列表等不起（榜单/分类进来时交接候选也可能只有当前源）。
  // 取书名精确匹配的合并组（作者变体分组时兜底取同书名最大组），并集增强。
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

const isShelf = computed(() => bookshelfStore.isBookmarked(routeSite, routeBookId))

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
    site: routeSite,
    bookId: routeBookId,
    title: book.value.title,
    author: book.value.author || routeAuthor,
    description: book.value.description,
    coverUrl: book.value.coverUrl,
    latestChapter: book.value.latestChapter,
    sourceUrl: book.value.sourceUrl,
  })
  scheduleDataSync()
}

function openCatalog() {
  router.push({ path: '/novel/catalog', query: { site: currentSite.value, bookId: currentBookId.value } })
}

function startRead(chapterId = '') {
  const target = chapterId || historyStore.getLastChapter(routeSite, routeBookId)?.chapterId || book.value?.chapters[0]?.id || ''
  const b = book.value
  router.push({ path: '/novel/reader', query: { site: routeSite, bookId: routeBookId, chapterId: target, title: b?.title || '', author: b?.author || routeAuthor } })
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
      // 全部命中本地缓存：给 info 而非 success，避免"早已缓存还弹成功"的误导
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

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push('/novel')
}

function goToFallbackSearch() {
  router.push({ path: '/novel/search', query: { q: fallbackTitle.value } })
}

const showFallback = computed(() => !loading.value && !book.value && !!fallbackTitle.value)
const lastReadChapter = computed(() => historyStore.getLastChapter(routeSite, routeBookId))

// ─── 局域网分享（手机扫码选章阅读）──────────────────────────
/** 仅 Electron 壳有分享 IPC，纯浏览器 dev 下隐藏入口 */
const hasElectronApi = getDesktopPlatform().capabilities.legacyServices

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

/** 页头分享入口：整本书章节全量推给局域网选集页（服务端按自身上限截断），海报生成走全局弹窗 */
async function openNovelShare() {
  const b = book.value
  if (!b || !b.chapters.length) return
  const site = b.site
  const bookId = b.bookId
  // 分页源详情只给首页 ~100 章：分享前先补齐完整目录（同缓存/导出的 prepareFullChapters 口径）
  const chapters = await prepareFullChapters(b)
  if (!chapters.length) return
  const total = b.totalChapters && b.totalChapters > chapters.length ? b.totalChapters : chapters.length
  // 阅读进度按章节 id 对齐到本次分享的章节快照（换源后旧源进度 id 对不上 → 不标当前章）
  const lastChapterId = lastReadChapter.value?.chapterId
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

/** 连载状态归类：连载中=强调色徽标，已完结/未知=中性灰 */
const statusKind = computed(() => normalizeNovelStatus(book.value?.status))

onMounted(async () => {
  // 跨源探测与详情加载并行起跑（与列表页 hover 预热共享 memo，命中即秒出）
  if (routeTitle) void probeBookSources(routeTitle, routeAuthor).catch(() => {})
  await load()
  if (book.value) refreshSources()
})

onUnmounted(() => {
  exportAbort?.abort()
  exportAbort = null
})
</script>

<template>
  <div class="detail-page">
    <div class="nav-bar">
      <button class="nav-back" @click="goBack">
        <n-icon :component="ArrowBackOutline" size="20" />
      </button>
      <button
        v-if="hasElectronApi"
        class="nav-share"
        title="生成分享海报，手机扫码选章阅读（需同一局域网）"
        :disabled="!book || !book.chapters.length"
        @click="openNovelShare"
      >
        <n-icon :component="ShareSocialOutline" size="20" />
      </button>
    </div>

    <template v-if="loading">
      <!-- Skeleton Hero -->
      <div class="hero">
        <div class="hero-content">
          <div class="nv-skel hero-cover" style="border-radius: var(--radius-lg);" />
          <div class="hero-info">
            <div class="nv-skel nv-skel-title" style="width: 40%; margin-bottom: 12px;" />
            <div class="nv-skel nv-skel-text" style="width: 25%; margin-bottom: 20px;" />
            <div style="display: flex; gap: 8px; margin-bottom: 24px;">
              <div class="nv-skel nv-skel-text" style="width: 60px; border-radius: 999px;" />
              <div class="nv-skel nv-skel-text" style="width: 80px; border-radius: 999px;" />
            </div>
            <div style="display: flex; gap: 12px;">
              <div class="nv-skel" style="width: 120px; height: 34px; border-radius: var(--radius-md);" />
              <div class="nv-skel" style="width: 120px; height: 34px; border-radius: var(--radius-md);" />
            </div>
          </div>
        </div>
      </div>
      <!-- Skeleton Action bar -->
      <div class="action-bar">
        <div class="nv-skel nv-skel-text" style="width: 70px;" />
        <div class="nv-skel nv-skel-text" style="width: 90px;" />
      </div>
      <!-- Skeleton Description -->
      <div class="desc-section">
        <div class="nv-skel nv-skel-text" style="width: 100%; margin-bottom: 8px;" />
        <div class="nv-skel nv-skel-text" style="width: 95%; margin-bottom: 8px;" />
        <div class="nv-skel nv-skel-text" style="width: 70%;" />
      </div>
      <!-- Skeleton Chapters -->
      <div class="chapters-section">
        <div class="section-header">
          <div class="nv-skel nv-skel-title" style="width: 60px;" />
          <div class="nv-skel nv-skel-text" style="width: 50px;" />
        </div>
        <div class="chapter-grid">
          <div v-for="i in 12" :key="'sk' + i" class="nv-skel chapter-cell" style="height: 38px;" />
        </div>
      </div>
    </template>

    <template v-else>
      <div v-if="showFallback" class="error-state">
        <n-empty :description="`《${fallbackTitle}》暂时无法加载`" />
        <n-button type="primary" size="small" @click="goToFallbackSearch">在其他源搜索</n-button>
      </div>
      <n-empty v-else-if="!book" description="加载失败" />

      <div v-else-if="book" class="detail">
        <!-- 封面 Hero -->
        <div class="hero">
          <div class="hero-bg" :style="book.coverUrl ? { backgroundImage: `url(${book.coverUrl})` } : {}" />
          <div class="hero-overlay" />
          <div class="hero-content">
            <div class="hero-cover">
              <img v-if="book.coverUrl" :src="book.coverUrl" :alt="book.title" />
              <div v-else class="hero-cover-ph">
                <span>{{ book.title?.[0] || '书' }}</span>
              </div>
            </div>
            <div class="hero-info">
              <h1 class="hero-title">{{ book.title }}</h1>
              <div
                v-if="heroAuthor"
                class="hero-author hero-author--link"
                title="查看作者主页"
                @mouseenter="prefetchAuthorWorks"
                @click="openAuthorPage"
              >{{ heroAuthor }}</div>
              <div v-else class="hero-author">未知作者</div>
              <div class="hero-meta">
                <span v-if="book.tags?.length" class="meta-badge">{{ book.tags[0] }}</span>
                <span
                  v-if="book.status"
                  class="meta-badge"
                  :class="{ 'meta-badge--muted': statusKind !== 'ongoing' }"
                  :title="book.lastUpdateTime ? `最近更新：${book.lastUpdateTime}` : undefined"
                >{{ book.status }}</span>
                <span class="meta-chapter-count">{{ book.totalChapters || book.chapters.length }} 章</span>
              </div>
              <div class="hero-actions">
                <n-button type="primary" size="medium" @click="startRead()">
                  <template #icon><n-icon :component="PlayCircleOutline" /></template>
                  {{ lastReadChapter ? '继续阅读' : '开始阅读' }}
                </n-button>
                <n-button size="medium" :type="isShelf ? 'default' : 'primary'" :secondary="isShelf" @click="toggleShelf">
                  <template #icon>
                    <MorphIcon
                      :icon="isShelf ? BOOKSHELF_BOOK_D : BOOKSHELF_ADD_D"
                      :size="18"
                      :stroke-width="2"
                      spring="snappy"
                      reduced-motion="user"
                    />
                  </template>
                  {{ isShelf ? '已在书架' : '加入书架' }}
                </n-button>
              </div>
            </div>
          </div>
        </div>

        <!-- 操作栏 -->
        <div class="action-bar">
          <button class="action-btn" @click="openCatalog">
            <n-icon :component="GridOutline" size="18" />
            <span>目录</span>
          </button>
          <button
            v-if="activeDownload"
            class="action-btn action-btn--cancel"
            title="停止缓存，已完成的章节保留"
            @click="cancelCache"
          >
            <n-icon :component="StopOutline" size="18" />
            <span>取消缓存 {{ activeDownload.done }}/{{ activeDownload.total }}</span>
          </button>
          <button
            v-else
            class="action-btn"
            :disabled="bookBusy || !canCache"
            :title="canCache ? undefined : '当前源不支持缓存正文'"
            @click="downloadBook"
          >
            <n-icon :component="SaveOutline" size="18" />
            <span>{{ cacheButtonText }}</span>
          </button>
          <n-dropdown :options="exportFormatOptions" trigger="click" :disabled="exporting" @select="onExportSelect">
            <button
              class="action-btn"
              :class="{ 'action-btn--cancel': exporting }"
              :disabled="!canExport"
              :title="canExport ? undefined : '当前源不支持导出正文'"
              @click="onExportButtonClick"
            >
              <n-icon :component="exporting ? StopOutline : DownloadOutline" size="18" />
              <span>{{ exporting ? '取消导出' : '导出' }}</span>
            </button>
          </n-dropdown>
          <n-dropdown :options="sourceOptions" trigger="click" @select="onSwitchSource">
            <button class="action-btn">
              <n-icon :component="SwapHorizontalOutline" size="18" />
              <span>{{ getNovelAdapter(currentSite)?.name || currentSite }}</span>
            </button>
          </n-dropdown>
        </div>

        <!-- 简介 -->
        <div v-if="book.description" class="desc-section">
          <div class="desc-text" :class="{ 'desc-collapsed': !descExpanded }">
            {{ book.description }}
          </div>
          <button v-if="book.description.length > 120" class="desc-toggle" @click="descExpanded = !descExpanded">
            {{ descExpanded ? '收起' : '展开全部' }}
          </button>
        </div>

        <!-- 章节预览 -->
        <div class="chapters-section">
          <div class="section-header">
            <h2 class="section-title">章节</h2>
            <span class="section-count">{{ book.totalChapters || book.chapters.length }} 章</span>
          </div>
          <div class="chapter-grid">
            <button
              v-for="c in book.chapters.slice(0, 12)"
              :key="c.id"
              class="chapter-cell"
              :class="{ 'chapter-cell--current': c.id === lastReadChapter?.chapterId }"
              @click="startRead(c.id)"
            >
              <span class="chapter-cell-text">{{ c.title }}</span>
            </button>
          </div>
          <button v-if="book.chapters.length > 12" class="view-all" @click="openCatalog">
            查看全部 {{ book.totalChapters || book.chapters.length }} 章
          </button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.detail-page { position: relative; min-height: 100%; padding-bottom: 40px; }

.nav-bar { display: flex; align-items: center; justify-content: space-between; padding: 16px 24px 0; }
.nav-back, .nav-share {
  width: 36px; height: 36px; border-radius: var(--radius-md);
  display: flex; align-items: center; justify-content: center;
  background: var(--bg-elevated); border: 1px solid var(--border);
  color: var(--text-secondary); cursor: pointer; transition: all 0.15s;
}
.nav-back:hover, .nav-share:hover:not(:disabled) { color: var(--text-primary); border-color: var(--border-hover); }
.nav-share:disabled { opacity: 0.4; cursor: default; }

.hero {
  position: relative; overflow: hidden;
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);
  margin: 8px 24px 0;
}
.hero-bg {
  position: absolute; inset: 0;
  background-size: cover; background-position: center 30%;
  filter: blur(40px) brightness(0.4); transform: scale(1.3);
}
.hero-overlay {
  position: absolute; inset: 0;
  background: linear-gradient(to bottom,
    rgba(12,14,18,0.7) 0%, rgba(12,14,18,0.85) 60%, rgba(12,14,18,0.95) 100%);
}
.hero-content {
  position: relative; z-index: 1;
  display: flex; gap: 28px; padding: 48px 32px 32px;
}
.hero-cover {
  width: 130px; height: 182px; flex-shrink: 0;
  border-radius: var(--radius-lg); overflow: hidden; box-shadow: var(--shadow-lg);
}
.hero-cover img { width: 100%; height: 100%; object-fit: cover; }
.hero-cover-ph {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  font-size: var(--text-h1); font-weight: 800; color: var(--accent); font-family: var(--font-display); letter-spacing: var(--tracking-tighter);
}
.hero-info { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: flex-end; }
.hero-title {
  font-family: var(--font-display); font-size: 28px; font-weight: 800; line-height: 1.2;
  color: var(--text-primary); margin-bottom: 8px;
}
.hero-author { font-size: 14px; color: var(--text-secondary); margin-bottom: 12px; }
.hero-author--link { cursor: pointer; width: fit-content; }
.hero-author--link:hover { color: var(--accent); text-decoration: underline; }
.hero-meta { display: flex; align-items: center; gap: 8px; margin-bottom: 20px; flex-wrap: wrap; }
.meta-badge {
  font-size: 12px; padding: 3px 10px; border-radius: 999px;
  background: var(--accent-bg); color: var(--accent); font-weight: 500;
}
/* 已完结/未知状态：中性灰，与连载中的强调色形成视觉区分 */
.meta-badge--muted {
  background: rgba(255, 255, 255, 0.10);
  color: var(--text-secondary);
}
.meta-chapter-count { font-size: 13px; color: var(--text-muted); }
.hero-actions { display: flex; gap: 10px; }

.action-bar { display: flex; align-items: center; gap: 12px; padding: 20px 56px 0; }
.action-btn {
  display: flex; align-items: center; gap: 6px;
  padding: 8px 14px; border-radius: var(--radius-md);
  background: var(--bg-elevated); border: 1px solid var(--border);
  color: var(--text-secondary); font-size: 13px; cursor: pointer; transition: all 0.15s;
}
.action-btn:hover { color: var(--text-primary); border-color: var(--border-hover); background: var(--bg-hover); }
.action-btn--cancel { color: var(--warning, #f5a623); border-color: color-mix(in srgb, var(--warning, #f5a623) 40%, transparent); }
.action-btn--cancel:hover { color: var(--warning, #f5a623); border-color: var(--warning, #f5a623); background: var(--bg-hover); }

.desc-section { padding: 20px 56px 0; }
.desc-text { font-size: 14px; line-height: 1.75; color: var(--text-secondary); white-space: pre-line; }
.desc-collapsed { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.desc-toggle {
  margin-top: 6px; font-size: 13px; color: var(--accent);
  background: none; border: none; cursor: pointer; padding: 0;
}
.desc-toggle:hover { text-decoration: underline; }

.chapters-section { padding: 28px 56px 0; }
.section-header { display: flex; align-items: baseline; gap: 8px; margin-bottom: 14px; }
.section-title { font-family: var(--font-display); font-size: 16px; font-weight: 700; color: var(--text-primary); }
.section-count { font-size: 13px; color: var(--text-muted); }
.chapter-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 6px; }
.chapter-cell {
  padding: 10px 14px; text-align: left; font-size: 13px;
  color: var(--text-secondary); background: transparent;
  border: 1px solid transparent; border-radius: var(--radius-sm);
  cursor: pointer; transition: all 0.12s;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.chapter-cell:hover { background: var(--bg-elevated); color: var(--text-primary); }
.chapter-cell--current { background: var(--accent-bg); color: var(--accent); border-color: rgba(255,255,255,0.06); }
.chapter-cell-text { pointer-events: none; }
.view-all {
  margin-top: 16px; font-size: 13px; color: var(--accent);
  background: none; border: none; cursor: pointer;
}
.view-all:hover { text-decoration: underline; }

.error-state { display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 80px 0; }
</style>
