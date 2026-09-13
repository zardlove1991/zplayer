<script setup lang="ts">
import type {BookshelfItem, CategoryBook, Gender, NovelBook, NovelSourceHealth, RankBook, RankKey} from '@zplayer/shared/novel';
import type {NovelTxtSaveResult} from '@/utils/novel-export';

import {
   
  exportNovelToEpub,
  exportNovelToHtml,
  exportNovelToTxt,
  fetchRankingEntries,
  
  getAllNovelAdapters,
  getNovelAdapter,
  getNovelBookDetail, getNovelCategories,
  
  loadCategoryBooks,
  novelDotClassFor,
  normalizeNovelStatus,
  
  
  novelFormatRelativeTime,
  preloadNovelAllChapters,
  RANK_TABS,
  resolveRankingProgressive,
  sanitizeFileName,
  summarizeNovelHealth,
  useNovelBookshelfStore,
  useNovelExportStore,
  useNovelHistoryStore,
  useNovelSourceHealth,
  useNovelSourceHealthStore,
  useNovelSourceStore,
  importLocalNovelFromPicker,
  deleteLocalNovelBook
 } from '@zplayer/shared/novel'
 /**
 * 小说首页
 *
 * 三 Tab 布局：发现 / 书架 / 历史
 *
 * 发现：男女频 × 4 榜单（热搜 / 好评 / 新书 / 完结），数据源 sourceA（规则站）
 *       每条 item 异步关联到可读源搜索结果，命中的可点击进入详情页
 * 书架：保存的书籍网格，支持长按删除
 * 历史：阅读历史
 *
 * sourceA 是当前唯一书源（榜单→详情→阅读一条龙同源）。
 */
import { proxyResourceUrl } from '@/api/http'
import {  saveNovelEpub, saveNovelHtml, saveNovelTxt } from '@/utils/novel-export'
import { uniResolveCache } from '@/utils/novel-resolve-cache'

 import { scheduleDataSync } from '@/utils/webdav'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const bookshelfStore = useNovelBookshelfStore()
const historyStore = useNovelHistoryStore()
const novelSourceStore = useNovelSourceStore()
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// ─── Tab state ──────────────────────────────────────────────

const currentTab = ref<'discover' | 'category' | 'shelf' | 'history'>('discover')

// ─── Search shortcut ────────────────────────────────────────

function goToSearch() {
  uni.navigateTo({ url: '/pages-sub/novel-search/index' })
}

function goToSourceMgr() {
  uni.navigateTo({ url: '/pages-sub/novel-source/index' })
}

function goToExportRecords() {
  uni.navigateTo({ url: '/pages-sub/novel-export/index' })
}

function goBack() {
  uni.navigateBack()
}

// ═══════════════════════════════════════════════════════════
// DISCOVER TAB
// ═══════════════════════════════════════════════════════════

const gender = ref<Gender>('male')
const currentRankKey = ref<RankKey>('hot')
const rankingsLoading = ref(false)
// 空壳模式：是否因「无源」跳过过上一次榜单加载（用于 onShow 判断是否需要在用户拉取聚合插件后重载）
let skippedEmpty = false

/**
 * 榜单数据缓存：gender -> rank -> RankBook[]
 * 按 (gender, rank) 维度拉取一次后即缓存，切换 Tab 不重新请求。
 */
const rankingData = ref<Record<Gender, Record<RankKey, RankBook[]>>>({
  male: { hot: [], new: [], finish: [], good: [] },
  female: { hot: [], new: [], finish: [], good: [] },
})

/**
 * 加载指定 (gender, rank) 榜单
 *
 * 优化：
 *   - 已缓存的跳过
 *   - 并发拉取榜单 + 解析可读源
 *   - 解析过程中渐进式展示（rankedBooks 计算属性自动反映）
 */
async function loadOneRank(g: Gender, r: RankKey, force = false): Promise<void> {
  if (!force && rankingData.value[g][r].length) return
  if (!getAllNovelAdapters().length) {
    // 只首次提示，避免每次 onShow 都 toast
    if (!skippedEmpty) {
      uni.showToast({ title: '暂无书源，请先通过「聚合插件」导入', icon: 'none' })
      skippedEmpty = true
    }
    return
  }
  skippedEmpty = false
  rankingsLoading.value = true
  try {
    // 1. 拉榜单 (不解析), 立即展示未解析列表 → 用户 1-2s 看到内容
    const rawBooks = await fetchRankingEntries(g, r, { topN: 30, rankAdapterKey: novelSourceStore.currentSourceKey || undefined })
    rankingData.value[g][r] = rawBooks
    rankingsLoading.value = false  // 拉完立刻去掉 loading, 展示榜单

    // 2. 后台渐进解析, Vue 响应式自动逐条更新 resolvedSources (不阻塞 UI)
    await resolveRankingProgressive(rawBooks, { resolveConcurrency: 6, cache: uniResolveCache() })
  }
  catch (e: any) {
    // 单个榜单失败不影响其他榜单，只提示一次
    uni.showToast({ title: e?.message || '榜单加载失败', icon: 'none' })
  }
  finally {
    rankingsLoading.value = false
  }
}

/** 切换 Tab / 性别时按需加载 */
async function refreshCurrentRank(): Promise<void> {
  await loadOneRank(gender.value, currentRankKey.value)
}

/** 当前展示的榜单（响应式） */
const currentRankingBooks = computed<RankBook[]>(
  () => rankingData.value[gender.value]?.[currentRankKey.value] || [],
)

/**
 * 切到发现 Tab 时首次加载
 */
watch(currentTab, (tab) => {
  if (tab === 'discover') refreshCurrentRank()
})

/** 切换男女频 / 榜单时按需加载 */
watch([gender, currentRankKey], () => refreshCurrentRank())

/** 榜单 → 详情 透传用的临时 storage key（与 novel-detail 读取对齐） */
const RANK_ENTRY_STORAGE_KEY = '__novel_rank_entry__'

/**
* 点击榜单 item：
 *   - 有可读源候选：把榜单元数据 + 所有候选源写入临时 storage，
 *   - 有可读源候选：把榜单元数据 + 所有候选源写入临时 storage，
 *     跳详情页用默认（最优）源进入；详情页可"换源"
 *   - 无候选：跳搜索页用书名搜
 */
function onRankItemClick(book: RankBook): void {
  if (book.resolved && book.resolvedSources.length) {
    uni.setStorageSync(RANK_ENTRY_STORAGE_KEY, JSON.stringify({
      title: book.title,
      author: book.author,
      coverUrl: book.coverUrl,
      description: book.description,
      category: book.category,
      status: book.status,
      score: book.score,
      tags: book.tags,
      sources: book.resolvedSources,
    }))
    const def = book.resolved // 默认 = resolvedSources[0]
    uni.navigateTo({
      url: `/pages-sub/novel-detail/index?site=${def.site}&bookId=${encodeURIComponent(def.bookId)}&title=${encodeURIComponent(book.title || '')}&author=${encodeURIComponent(book.author || '')}`,
    })
  }
  else {
    // 未收录，跳搜索页用书名搜
    const q = book.author ? `${book.title} ${book.author}` : book.title
    uni.navigateTo({ url: `/pages-sub/novel-search/index?keyword=${encodeURIComponent(q)}` })
  }
}

// ═══════════════════════════════════════════════════════════
// SHELF TAB
// ═══════════════════════════════════════════════════════════

const shelfList = computed(() => {
  return [...bookshelfStore.books].sort((a, b) => {
    // Pinned first, then by addedAt desc
    return b.addedAt - a.addedAt
  })
})

function goToBookDetail(item: BookshelfItem) {
  uni.navigateTo({
    url: `/pages-sub/novel-detail/index?site=${item.site}&bookId=${encodeURIComponent(item.bookId)}&title=${encodeURIComponent(item.title || '')}&author=${encodeURIComponent(item.author || '')}`,
  })
}

function removeBook(item: BookshelfItem) {
  uni.showModal({
    title: '提示',
    content: `确定将《${item.title}》从书架移除？`,
    success: (res) => {
      if (res.confirm) {
        // 本地导入书连带删文本 + 索引（非 local 站点是无副作用的 no-op）
        deleteLocalNovelBook(item.site, item.bookId)
        bookshelfStore.removeBook(item.site, item.bookId)
        scheduleDataSync()
      }
    },
  })
}

/** 导入本地 TXT：选文件 → 切分章节 → 存全文 → 上书架（site=local 伪书源） */
const importingLocal = ref(false)
async function importLocalTxt() {
  if (importingLocal.value) return
  importingLocal.value = true
  try {
    const res = await importLocalNovelFromPicker()
    if (res.status === 'canceled') {
      if (res.error) uni.showToast({ title: res.error, icon: 'none' })
      return
    }
    if (res.status === 'duplicate') {
      uni.showToast({ title: `《${res.meta!.title}》已在书架`, icon: 'none' })
      return
    }
    uni.showToast({ title: `已导入《${res.meta!.title}》${res.meta!.chapters.length} 章`, icon: 'success' })
    scheduleDataSync()
  }
  finally {
    importingLocal.value = false
  }
}

function importBookshelf() {
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async (e: any) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      const data = JSON.parse(text)
      if (Array.isArray(data)) {
        data.forEach((item: any) => {
          if (item.site && item.bookId && item.title) {
            bookshelfStore.addBook({
              site: item.site,
              bookId: item.bookId,
              title: item.title,
              author: item.author || '',
              description: item.description,
              coverUrl: item.coverUrl,
              latestChapter: item.latestChapter,
              sourceUrl: item.sourceUrl,
            })
          }
        })
        uni.showToast({ title: `导入 ${data.length} 本书`, icon: 'success' })
        scheduleDataSync()
      }
    }
    catch {
      uni.showToast({ title: '导入失败', icon: 'none' })
    }
  }
  input.click()
  // #endif

  // #ifdef APP-PLUS
  uni.chooseFile({
    count: 1,
    extension: ['.json'],
    success: () => {
      // APP 端文件读取受限，展示占位
      uni.showToast({ title: 'APP端导入开发中', icon: 'none' })
    },
  })
  // #endif
}

function exportBookshelf() {
  const data = JSON.stringify(bookshelfStore.books, null, 2)
  // #ifdef H5
  const blob = new Blob([data], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `novel-bookshelf-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
  // #endif

  // #ifdef APP-PLUS
  uni.setClipboardData({
    data,
    success: () => uni.showToast({ title: '已复制到剪贴板', icon: 'success' }),
  })
  // #endif
}

// ═══════════════════════════════════════════════════════════
// ─── Shelf batch export ─────────────────────────────────────

const exportStore = useNovelExportStore()
/** 批量导出：是否处于多选模式 */
const shelfSelecting = ref(false)
/** 多选模式选中的书架 item id（id = `${site}:${bookId}`） */
const shelfSelected = ref<string[]>([])
const shelfExporting = ref(false)
const shelfExportDone = ref(0)
/** 批量导出 AbortController；页面卸载时中止，避免离开后仍在后台抓正文 */
let shelfExportAbort: AbortController | null = null

const shelfSelectedItems = computed<BookshelfItem[]>(() => {
  const set = new Set(shelfSelected.value)
  return shelfList.value.filter(b => set.has(b.id))
})

function isShelfSelected(item: BookshelfItem): boolean {
  return shelfSelected.value.includes(item.id)
}

function toggleShelfSelect(item: BookshelfItem): void {
  const idx = shelfSelected.value.indexOf(item.id)
  if (idx >= 0) shelfSelected.value.splice(idx, 1)
  else shelfSelected.value.push(item.id)
}

function enterShelfSelect(): void {
  console.log('[novel-export] 书架进入多选模式', JSON.stringify({ shelf: shelfList.value.length }))
  shelfSelecting.value = true
}

function exitShelfSelect(): void {
  shelfSelecting.value = false
  shelfSelected.value = []
}

function selectAllShelf(): void {
  shelfSelected.value = shelfList.value.map(b => b.id)
}

function removeSelectedBooks(): void {
  if (!shelfSelected.value.length) return
  const n = shelfSelected.value.length
  uni.showModal({
    title: '批量删除',
    content: `确定将选中的 ${n} 本书从书架移除？`,
    success: (res) => {
      if (!res.confirm) return
      for (const item of shelfSelectedItems.value) {
        // 本地导入书连带删文本 + 索引（非 local 站点是无副作用的 no-op）
        deleteLocalNovelBook(item.site, item.bookId)
        bookshelfStore.removeBook(item.site, item.bookId)
      }
      scheduleDataSync()
      exitShelfSelect()
      uni.showToast({ title: `已移除 ${n} 本书`, icon: 'success' })
    },
  })
}

function startBatchExport(): void {
  console.log('[novel-export] 批量导出点击', JSON.stringify({ exporting: shelfExporting.value, selected: shelfSelectedItems.value.length }))
  if (shelfExporting.value) return
  const items = shelfSelectedItems.value
  if (!items.length) {
    uni.showToast({ title: '请先选择书籍', icon: 'none' })
    return
  }
  uni.showActionSheet({
    itemList: ['TXT 纯文本', 'TXT(GBK)', 'EPUB 电子书', 'HTML 网页'],
    success: (res) => {
      const act = [
        { format: 'txt', encoding: 'utf-8' },
        { format: 'txt', encoding: 'gbk' },
        { format: 'epub' },
        { format: 'html' },
      ][res.tapIndex] as { format: 'txt' | 'epub' | 'html'; encoding?: 'utf-8' | 'gbk' }
      if (act) {
        batchExport(items, act.format, act.encoding).catch((e) => {
          console.error('[novel-export] batchExport 未捕获异常', e)
          uni.hideLoading()
          uni.showToast({ title: `批量导出异常：${e?.message || e}`, icon: 'none' })
        })
      }
    },
  })
}

/**
 * 单本导出（书架批量用）：先拉完整目录（分页源 preload），再抓正文落盘，
 * 成功写一条导出记录；返回失败原因（不中断整批）。
 */
async function exportShelfBook(
  item: BookshelfItem,
  format: 'txt' | 'epub' | 'html',
  controller: AbortController,
  encoding: 'utf-8' | 'gbk' = 'utf-8',
): Promise<{ ok: boolean; error?: string }> {
  const adapter = getNovelAdapter(item.site)
  if (!adapter?.getChapterContent) {
    return { ok: false, error: '书源不支持导出正文' }
  }
  let book: NovelBook
  try {
    book = await getNovelBookDetail(item.site, item.bookId)
  }
  catch (e: any) {
    return { ok: false, error: `获取目录失败：${  e?.message || e}` }
  }
  // 分页源详情页只给首页 ~100 章，先补齐完整目录再导出
  let chapters = book.chapters
  if ((book.totalPages || 1) > 1) {
    try {
      const all = await preloadNovelAllChapters(item.site, item.bookId)
      if (all.length > chapters.length) chapters = all
    }
    catch { /* 预加载失败时用现有目录导出 */ }
  }
  if (controller.signal.aborted) return { ok: false, error: '已取消' }
  if (!chapters.length) return { ok: false, error: '暂无章节可导出' }
  const fetchOptions = {
    concurrency: 3,
    signal: controller.signal,
  }
  const title = book.title || item.title || '未知书名'
  let saved: NovelTxtSaveResult
  let fileName: string
  let bytes: number
  let chars: number
  let exported: number
  let failed: number
  if (format === 'epub') {
    const result = await exportNovelToEpub(adapter, { ...book, chapters }, fetchOptions)
    fileName = result.fileName
    saved = await saveNovelEpub(result.bytes, fileName)
    bytes = result.bytes.length
    chars = result.chars
    exported = result.exported
    failed = result.failed
  }
  else if (format === 'html') {
    const result = await exportNovelToHtml(adapter, { ...book, chapters }, fetchOptions)
    fileName = result.fileName
    saved = await saveNovelHtml(result.bytes, fileName)
    bytes = result.bytes.length
    chars = result.chars
    exported = result.exported
    failed = result.failed
  }
  else {
    const result = await exportNovelToTxt(adapter, { ...book, chapters }, { ...fetchOptions, encoding })
    fileName = `${sanitizeFileName(title)  }.txt`
    saved = await saveNovelTxt(result.text, fileName, encoding)
    bytes = result.bytes.length
    chars = result.text.length
    exported = result.exported
    failed = result.failed
  }
  exportStore.addRecord({
    site: item.site,
    sourceName: adapter.name,
    bookId: item.bookId,
    title,
    author: book.author || item.author || '',
    kind: saved.kind,
    format,
    encoding: format === 'txt' ? encoding : undefined,
    fileName,
    savedPath: saved.savedPath,
    bytes,
    chars,
    chapterTotal: chapters.length,
    chapterExported: exported,
    chapterFailed: failed,
    note: saved.kind === 'h5' ? '已触发浏览器下载，文件在浏览器默认下载目录' : undefined,
  })
  return { ok: true }
}

/** 逐本批量导出（TXT / EPUB），每本一条导出记录，失败不中断整批。 */
async function batchExport(items: BookshelfItem[], format: 'txt' | 'epub' | 'html', encoding: 'utf-8' | 'gbk' = 'utf-8'): Promise<void> {
  if (shelfExporting.value) return
  const controller = new AbortController()
  shelfExportAbort = controller
  shelfExporting.value = true
  shelfExportDone.value = 0
  const failedBooks: Array<{ title: string; error: string }> = []
  try {
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!
      if (controller.signal.aborted) break
      uni.showLoading({ title: `正在导出 ${i + 1}/${items.length}：${item.title}`, mask: true })
      const r = await exportShelfBook(item, format, controller, encoding)
      if (controller.signal.aborted) break
      if (!r.ok) failedBooks.push({ title: item.title, error: r.error || '导出失败' })
      shelfExportDone.value = i + 1
    }
    uni.hideLoading()
    const okCount = shelfExportDone.value - failedBooks.length
    if (controller.signal.aborted) {
      uni.showToast({ title: '已取消', icon: 'none' })
    }
    else if (failedBooks.length) {
      const first = failedBooks[0]!
      uni.showModal({
        title: '批量导出完成',
        content: `成功 ${okCount} 本，失败 ${failedBooks.length} 本` + `\n如：《${first.title}》${first.error}`,
        showCancel: false,
      })
    }
    else {
      uni.showToast({ title: `已导出 ${okCount} 本`, icon: 'success' })
    }
    exitShelfSelect()
  }
  catch (e: any) {
    if (controller.signal.aborted) return
    uni.hideLoading()
    uni.showToast({ title: e?.message || '批量导出失败', icon: 'none' })
  }
  finally {
    shelfExporting.value = false
    if (shelfExportAbort === controller) shelfExportAbort = null
    uni.hideLoading()
  }
}

// HISTORY TAB
// ═══════════════════════════════════════════════════════════

function continueReading(item: any) {
  uni.navigateTo({
    url: `/pages-sub/novel-reader/index?site=${item.site}&bookId=${encodeURIComponent(item.bookId)}&chapter=${item.chapterIndex}&title=${encodeURIComponent(item.title || '')}&author=${encodeURIComponent(item.author || '')}`,
  })
}

function deleteHistory(index: number) {
  const item = historyStore.history[index]
  if (item) {
    historyStore.removeHistory(item.site, item.bookId)
    scheduleDataSync()
  }
}

function clearAllHistory() {
  uni.showModal({
    title: '提示',
    content: '确定清空所有阅读历史？',
    success: (res) => {
      if (res.confirm) {
        historyStore.clearHistory()
        scheduleDataSync()
      }
    },
  })
}

// ═══════════════════════════════════════════════════════════
// CATEGORY TAB
// ═══════════════════════════════════════════════════════════

/** 动态分类：优先取第一个具备 category 能力的 adapter；空壳无源时为 [] */
const categories = computed(() => getNovelCategories(novelSourceStore.currentSourceKey || undefined))
const currentCategoryId = ref(categories.value[0]?.id ?? '')

// 导入聚合插件后分类列表变化时自动选中第一个分类
watch(categories, (list) => {
  if (!currentCategoryId.value && list.length) {
    currentCategoryId.value = list[0].id
  }
})
// 源管理手动切换书源后：分类列表随新源变化，重置到新源第一个分类；分类 tab 已加载则自动刷新
watch(() => novelSourceStore.currentSourceKey, () => {
  currentCategoryId.value = categories.value[0]?.id ?? ''
  if (currentTab.value === 'category' && categoryBooks.value.length) {
    categoryPage.value = 1
    loadCategory()
  }
})
const categoryPage = ref(1)
const categoryBooks = ref<CategoryBook[]>([])
const categoryTotalPages = ref(1)
const categoryLoading = ref(false)

/**
 * 加载分类书籍（指定分类 + 页码）。
 * 切换分类时重置到第 1 页；翻页时追加到列表。
 */
async function loadCategory(append = false): Promise<void> {
  categoryLoading.value = true
  try {
    if (!categories.value.length) {
      if (!append) categoryBooks.value = []
      return
    }
    if (!currentCategoryId.value) currentCategoryId.value = categories.value[0].id
    const { books, totalPages } = await loadCategoryBooks(
      currentCategoryId.value,
      categoryPage.value,
      { resolveConcurrency: 6, cache: uniResolveCache(), categoryAdapterKey: novelSourceStore.currentSourceKey || undefined },
    )
    if (append) {
      categoryBooks.value.push(...books)
    }
    else {
      categoryBooks.value = books
    }
    categoryTotalPages.value = totalPages
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '分类加载失败', icon: 'none' })
  }
  finally {
    categoryLoading.value = false
  }
}

/** 切换分类 */
function onCategoryTap(catId: string): void {
  if (catId === currentCategoryId.value) return
  currentCategoryId.value = catId
  categoryPage.value = 1
  loadCategory()
}

/** 加载下一页 */
function loadMoreCategory(): void {
  if (categoryPage.value >= categoryTotalPages.value || categoryLoading.value) return
  categoryPage.value++
  loadCategory(true)
}

/** 点击分类书籍 → 进入详情（同榜单逻辑） */
function onCategoryBookClick(book: CategoryBook): void {
  if (book.resolved && book.resolvedSources.length) {
    uni.setStorageSync(RANK_ENTRY_STORAGE_KEY, JSON.stringify({
      title: book.title,
      author: book.author,
      coverUrl: book.coverUrl,
      description: book.description,
      category: book.category,
      status: book.status,
      score: book.score,
      tags: book.tags,
      sources: book.resolvedSources,
    }))
    const def = book.resolved
    uni.navigateTo({
      url: `/pages-sub/novel-detail/index?site=${def.site}&bookId=${encodeURIComponent(def.bookId)}&title=${encodeURIComponent(book.title || '')}&author=${encodeURIComponent(book.author || '')}`,
    })
  }
  else {
    const q = book.author ? `${book.title} ${book.author}` : book.title
    uni.navigateTo({ url: `/pages-sub/novel-search/index?keyword=${encodeURIComponent(q)}` })
  }
}

// ─── Lifecycle ──────────────────────────────────────────────

onLoad(() => {
  // 默认加载男频热搜榜（其他榜单按需懒加载）
  refreshCurrentRank()
  // 预加载分类首页
  loadCategory()
})

// 用户从聚合插件页 navigateBack 回来时 onShow 触发：之前因无源跳过、现在有源了 → 重新加载
onShow(() => {
  if (skippedEmpty && getAllNovelAdapters().length) {
    refreshCurrentRank()
    loadCategory()
  }
})

onUnmounted(() => {
  shelfExportAbort?.abort()
})

// ─── 书源健康检测 ──────────────────────────────────────────

const healthStore = useNovelSourceHealthStore()
const { checkOne } = useNovelSourceHealth()
const allAdapters = getAllNovelAdapters()

const healthSheetVisible = ref(false)
const healthSheetSiteId = ref('')

const healthSheetTitle = computed(() => {
  const adapter = allAdapters.find(a => a.key === healthSheetSiteId.value)
  return adapter ? `${adapter.name} 健康状态` : '书源健康状态'
})

const healthSheetContent = computed<NovelSourceHealth | null>(() => {
  if (!healthSheetSiteId.value) return null
  return healthStore.results[healthSheetSiteId.value] || null
})

function onHealthDotTap(siteId: string) {
  healthSheetSiteId.value = siteId
  healthSheetVisible.value = true
}

async function onRefreshHealth() {
  if (!healthSheetSiteId.value) return
  await checkOne(healthSheetSiteId.value)
}
</script>

<template>
  <view class="home-page">
    <!-- Header -->
    <view class="home-header" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
        <view class="search-trigger" @tap="goToSearch">
          <wd-icon name="search" size="16px" color="var(--zy-text-dim)" />
          <text class="search-placeholder">
            搜索小说...
          </text>
        </view>
        <view class="source-mgr-btn" @tap="goToSourceMgr">
          <wd-icon name="setting" size="20px" color="var(--zy-text-dim)" />
        </view>
      </view>

      <!-- Tab bar -->
      <view class="home-tabs">
        <view
          v-for="tab in ([
            { key: 'discover', label: '发现' },
            { key: 'category', label: '分类' },
            { key: 'shelf', label: '书架' },
            { key: 'history', label: '历史' },
          ] as const)"
          :key="tab.key"
          class="home-tab"
          :class="{ active: currentTab === tab.key }"
          @tap="currentTab = tab.key"
        >
          <text>{{ tab.label }}</text>
          <text v-if="tab.key === 'shelf' && bookshelfStore.bookCount" class="tab-badge">
            {{ bookshelfStore.bookCount }}
          </text>
        </view>
      </view>
    </view>

    <!-- ═══ DISCOVER TAB ═══ -->
    <scroll-view v-show="currentTab === 'discover'" scroll-y class="tab-content">
      <!-- Gender switch -->
      <view class="gender-bar">
        <view
          class="gender-btn"
          :class="{ active: gender === 'male' }"
          @tap="gender = 'male'"
        >
          男生
        </view>
        <view
          class="gender-btn"
          :class="{ active: gender === 'female' }"
          @tap="gender = 'female'"
        >
          女生
        </view>
      </view>

      <!-- Ranking tabs -->
      <view class="ranking-tabs">
        <view
          v-for="rt in RANK_TABS"
          :key="rt.key"
          class="ranking-tab"
          :class="{ active: currentRankKey === rt.key }"
          @tap="currentRankKey = rt.key"
        >
          {{ rt.name }}
        </view>
      </view>

      <!-- 书源健康状态 -->
      <view class="source-health-bar">
        <view
          v-for="adapter in allAdapters"
          :key="adapter.key"
          class="source-health-pill"
          @tap="onHealthDotTap(adapter.key)"
        >
          <view class="health-dot" :class="novelDotClassFor(adapter.key, healthStore.results)" />
          <text class="source-health-name">
            {{ adapter.name }}
          </text>
        </view>
      </view>

      <!-- Skeleton -->
      <view v-if="rankingsLoading" class="ranking-books">
        <view v-for="i in 8" :key="`sk${ i}`" class="ranking-item" style="opacity: 0.8;">
          <view class="nv-skel rank-cover" />
          <view class="rank-info">
            <view class="nv-skel" style="width: 55%; height: 32rpx; margin-bottom: 12rpx;" />
            <view class="nv-skel" style="width: 35%; height: 24rpx; margin-bottom: 16rpx;" />
            <view class="nv-skel" style="width: 90%; height: 24rpx; margin-bottom: 8rpx;" />
            <view class="nv-skel" style="width: 70%; height: 24rpx;" />
          </view>
        </view>
      </view>

      <!-- Ranking books -->
      <view v-else class="ranking-books">
        <view
          v-for="(book, bi) in currentRankingBooks"
          :key="book.title + book.author"
          class="ranking-item"
          :class="{ 'ranking-item-unresolved': !book.resolved }"
          @tap="onRankItemClick(book)"
        >
          <view
            v-if="book.coverUrl"
            class="rank-cover"
            :style="{ backgroundImage: `url(${proxyResourceUrl(book.coverUrl)})` }"
          />
          <view v-else class="rank-cover rank-cover-empty">
            <text class="rank-index">
              {{ book.rankIndex || bi + 1 }}
            </text>
          </view>
          <view class="rank-info">
            <view class="rank-title-row">
              <text class="rank-title">
                {{ book.title }}
              </text>
              <text v-if="book.status" class="rank-status" :class="{ 'rank-status--ongoing': normalizeNovelStatus(book.status) === 'ongoing' }">
                {{ book.status }}
              </text>
              <text v-if="book.score && book.score !== '0'" class="rank-score">
                {{ book.score }}分
              </text>
            </view>
            <text class="rank-author">
              {{ book.author }} · {{ book.category }}
            </text>
            <text v-if="book.description" class="rank-desc">
              {{ book.description }}
            </text>
            <text v-if="!book.resolved" class="rank-unresolved-hint">
              暂无在线源 · 点击搜索
            </text>
          </view>
        </view>
        <view v-if="!currentRankingBooks.length && !rankingsLoading" class="empty-area">
          <text class="empty-text">
            暂无排行榜数据
          </text>
        </view>
      </view>
    </scroll-view>

    <!-- ═══ CATEGORY TAB ═══ -->
    <scroll-view v-show="currentTab === 'category'" scroll-y class="tab-content" @scrolltolower="loadMoreCategory">
      <!-- Category selector -->
      <scroll-view scroll-x class="category-bar" :show-scrollbar="false">
        <view
          v-for="cat in categories"
          :key="cat.id"
          class="category-btn"
          :class="{ active: currentCategoryId === cat.id }"
          @tap="onCategoryTap(cat.id)"
        >
          {{ cat.name }}
        </view>
      </scroll-view>

      <!-- Category books -->
      <view class="ranking-books">
        <view
          v-for="book in categoryBooks"
          :key="book.title + book.author"
          class="ranking-item"
          :class="{ 'ranking-item-unresolved': !book.resolved }"
          @tap="onCategoryBookClick(book)"
        >
          <view
            v-if="book.coverUrl"
            class="rank-cover"
            :style="{ backgroundImage: `url(${proxyResourceUrl(book.coverUrl)})` }"
          />
          <view v-else class="rank-cover rank-cover-empty">
            <wd-icon name="read" size="20px" color="var(--zy-text-dim)" />
          </view>
          <view class="rank-info">
            <view class="rank-title-row">
              <text class="rank-title">
                {{ book.title }}
              </text>
              <text v-if="book.status" class="rank-status" :class="{ 'rank-status--ongoing': normalizeNovelStatus(book.status) === 'ongoing' }">
                {{ book.status }}
              </text>
            </view>
            <text class="rank-author">
              {{ book.author }}
            </text>
            <text v-if="book.latestChapter" class="rank-desc">
              {{ book.latestChapter }}
            </text>
          </view>
        </view>
      </view>

      <!-- Loading skeleton -->
      <view v-if="categoryLoading" class="ranking-books">
        <view v-for="i in 6" :key="`csk${ i}`" class="ranking-item" style="opacity: 0.8;">
          <view class="nv-skel rank-cover" />
          <view class="rank-info">
            <view class="nv-skel" style="width: 55%; height: 32rpx; margin-bottom: 12rpx;" />
            <view class="nv-skel" style="width: 35%; height: 24rpx; margin-bottom: 16rpx;" />
            <view class="nv-skel" style="width: 90%; height: 24rpx;" />
          </view>
        </view>
      </view>

      <!-- 滚动到底自动加载（scroll-view @scrolltolower），无需点击按钮 -->

      <view v-if="categoryBooks.length && categoryPage >= categoryTotalPages" class="load-more">
        <text class="load-more-text no-more">
          没有更多了
        </text>
      </view>

      <!-- Empty -->
      <view v-if="!categories.length && !categoryLoading" class="empty-area">
        <text class="empty-text">
          暂无分类书源，请先通过「聚合插件」导入
        </text>
      </view>
      <view v-else-if="!categoryBooks.length && !categoryLoading" class="empty-area">
        <text class="empty-text">
          该分类暂无书籍
        </text>
      </view>
    </scroll-view>

    <!-- ═══ SHELF TAB ═══ -->
    <scroll-view v-show="currentTab === 'shelf'" scroll-y class="tab-content">
      <!-- Shelf actions -->
      <view v-if="shelfSelecting" class="shelf-select-bar">
        <view class="shelf-select-info">
          <text class="shelf-select-count">
            已选 {{ shelfSelected.length }} 本
          </text>
          <text class="shelf-select-cancel" @tap="exitShelfSelect">
            取消
          </text>
        </view>
        <view class="shelf-select-actions">
          <view class="shelf-select-btn" @tap="selectAllShelf">
            全选
          </view>
          <view class="shelf-select-btn" @tap="removeSelectedBooks">
            删除
          </view>
          <view class="shelf-select-btn shelf-select-btn-primary" @tap="startBatchExport">
            导出
          </view>
        </view>
      </view>
      <view v-else class="shelf-actions">
        <view class="shelf-action-btn" @tap="importBookshelf">
          <wd-icon name="upload" size="16px" color="var(--zy-accent)" />
          <text class="shelf-action-text">
            导入
          </text>
        </view>
        <!-- APP 平台无系统文件选择能力（classic uni-app 限制），导入 TXT 入口仅 H5 -->
        <!-- #ifdef H5 -->
        <view class="shelf-action-btn" @tap="importLocalTxt">
          <wd-icon name="add" size="16px" color="var(--zy-accent)" />
          <text class="shelf-action-text">
            导入TXT
          </text>
        </view>
        <!-- #endif -->
        <view class="shelf-action-btn" @tap="exportBookshelf">
          <wd-icon name="download" size="16px" color="var(--zy-accent)" />
          <text class="shelf-action-text">
            导出书架
          </text>
        </view>
        <view v-if="shelfList.length" class="shelf-action-btn" @tap="enterShelfSelect">
          <wd-icon name="download" size="16px" color="var(--zy-accent)" />
          <text class="shelf-action-text">
            批量导出
          </text>
        </view>
        <view class="shelf-action-btn" @tap="goToExportRecords">
          <wd-icon name="list" size="16px" color="var(--zy-accent)" />
          <text class="shelf-action-text">
            导出记录
          </text>
        </view>
      </view>

      <!-- Book grid -->
      <view v-if="shelfList.length" class="shelf-grid">
        <view
          v-for="item in shelfList"
          :key="item.id"
          class="shelf-item"
          :class="{ 'shelf-item-selected': shelfSelecting && isShelfSelected(item) }"
          @tap="shelfSelecting ? toggleShelfSelect(item) : goToBookDetail(item)"
          @longpress="removeBook(item)"
        >
          <view
            v-if="item.coverUrl"
            class="shelf-cover"
            :style="{ backgroundImage: `url(${proxyResourceUrl(item.coverUrl)})` }"
          />
          <view v-else class="shelf-cover shelf-cover-empty">
            <wd-icon name="read" size="32px" color="var(--zy-text-dim)" />
          </view>
          <view v-if="shelfSelecting" class="shelf-check" :class="{ checked: isShelfSelected(item) }">
            <wd-icon v-if="isShelfSelected(item)" name="check" size="12px" color="#ffffff" />
          </view>
          <text class="shelf-title">
            {{ item.title }}
          </text>
          <text class="shelf-author">
            {{ item.author || '未知作者' }}
          </text>
          <text v-if="item.latestChapter" class="shelf-latest">
            {{ item.latestChapter }}
          </text>
        </view>
      </view>

      <!-- Empty -->
      <view v-else class="empty-area" style="padding-top: 120rpx;">
        <wd-icon name="star" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">
          书架空空如也
        </text>
        <text class="empty-hint">
          去发现页添加喜欢的小说吧
        </text>
      </view>
    </scroll-view>

    <!-- ═══ HISTORY TAB ═══ -->
    <scroll-view v-show="currentTab === 'history'" scroll-y class="tab-content">
      <!-- Clear all -->
      <view v-if="historyStore.history.length" class="history-header">
        <text class="history-count">
          {{ historyStore.historyCount }} 条记录
        </text>
        <view class="clear-btn" @tap="clearAllHistory">
          <text class="clear-text">
            清空
          </text>
        </view>
      </view>

      <view v-if="historyStore.history.length" class="history-list">
        <wd-swipe-action v-for="(item, i) in historyStore.history" :key="item.id">
          <view class="history-item" @tap="continueReading(item)">
            <view
              v-if="item.coverUrl"
              class="history-cover"
              :style="{ backgroundImage: `url(${proxyResourceUrl(item.coverUrl)})` }"
            />
            <view v-else class="history-cover history-cover-empty">
              <wd-icon name="read" size="24px" color="var(--zy-text-dim)" />
            </view>
            <view class="history-info">
              <text class="history-title">
                {{ item.title }}
              </text>
              <text class="history-author">
                {{ item.author || '未知作者' }}
              </text>
              <text class="history-chapter">
                读到：{{ item.chapterTitle }}
              </text>
              <text class="history-time">
                {{ new Date(item.updatedAt).toLocaleDateString() }}
              </text>
            </view>
          </view>
          <template #right>
            <view class="swipe-del" @tap="deleteHistory(i)">
              <text class="swipe-del-text">
                删除
              </text>
            </view>
          </template>
        </wd-swipe-action>
      </view>

      <!-- Empty -->
      <view v-else class="empty-area" style="padding-top: 120rpx;">
        <wd-icon name="time" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">
          暂无阅读历史
        </text>
      </view>
    </scroll-view>

    <!-- 书源健康详情 -->
    <wd-action-sheet v-model="healthSheetVisible" :title="healthSheetTitle">
      <view v-if="healthSheetContent" class="health-detail">
        <view v-if="healthSheetContent.status === 'healthy'" class="health-row health-ok">
          <text class="health-status">
            健康
          </text>
          <text class="health-metric">
            {{ summarizeNovelHealth(healthSheetContent) }}
          </text>
        </view>
        <view v-else-if="healthSheetContent.status === 'degraded'" class="health-row health-warn">
          <text class="health-status">
            部分能力异常
          </text>
          <view v-if="healthSheetContent.capabilities" class="health-caps">
            <text class="cap-item" :class="healthSheetContent.capabilities.connect === 'fail' ? 'cap-fail' : 'cap-ok'">
              连通 {{ healthSheetContent.capabilities.connect === 'fail' ? '✗' : '✓' }}
            </text>
            <text v-if="healthSheetContent.capabilities.search" class="cap-item" :class="healthSheetContent.capabilities.search === 'fail' ? 'cap-fail' : 'cap-ok'">
              搜索 {{ healthSheetContent.capabilities.search === 'fail' ? '✗' : '✓' }}
            </text>
          </view>
          <text v-if="healthSheetContent.error" class="health-error">
            {{ healthSheetContent.error }}
          </text>
        </view>
        <view v-else-if="healthSheetContent.status === 'unhealthy'" class="health-row health-bad">
          <text class="health-status">
            检测失败
          </text>
          <text class="health-error">
            {{ healthSheetContent.error }}
          </text>
        </view>
        <view class="health-time">
          检测于 {{ novelFormatRelativeTime(healthSheetContent.checkedAt) }}
        </view>
        <view class="health-actions" @tap="onRefreshHealth">
          <wd-button size="small" plain :loading="healthStore.isSiteChecking(healthSheetSiteId)">
            重新检测
          </wd-button>
        </view>
      </view>
      <view v-else class="health-empty">
        <text>未检测</text>
      </view>
    </wd-action-sheet>
  </view>
</template>

<style lang="scss" scoped>
.home-page {
  height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* Header */
.home-header {
  flex-shrink: 0;
  background: var(--zy-bg);
  border-bottom: 1rpx solid var(--zy-border);
}

.header-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 12rpx 24rpx;
}

.back-btn {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.source-mgr-btn {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.search-trigger {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 16rpx 24rpx;
  background: var(--zy-bg-card);
  border-radius: 36rpx;
  border: 1rpx solid var(--zy-border);
}

.search-placeholder {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* Tabs */
.home-tabs {
  display: flex;
  padding: 0 24rpx;
  gap: 40rpx;
}

.home-tab {
  position: relative;
  padding: 20rpx 0;
  font-size: 30rpx;
  color: var(--zy-text-secondary);
  display: flex;
  align-items: center;
  gap: 8rpx;

  &.active {
    color: var(--zy-text);
    font-weight: 600;

    &::after {
      content: '';
      position: absolute;
      bottom: 0;
      left: 20%;
      width: 60%;
      height: 4rpx;
      background: var(--zy-accent);
      border-radius: 2rpx;
    }
  }
}

.tab-badge {
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--wot-color-theme-rgb), 0.1);
  padding: 2rpx 10rpx;
  border-radius: 16rpx;
  font-weight: 400;
}

/* Tab content */
.tab-content {
  flex: 1;
  overflow: hidden;
}

/* Gender switch */
.gender-bar {
  display: flex;
  padding: 24rpx 36rpx 12rpx;
  gap: 32rpx;
}

.gender-btn {
  font-size: 28rpx;
  color: var(--zy-text-secondary);
  padding: 4rpx 0;

  &.active {
    color: var(--zy-text);
    font-weight: 600;
    font-size: 32rpx;
  }
}

/* Ranking tabs */
.ranking-tabs {
  display: flex;
  padding: 0 36rpx 16rpx;
  gap: 24rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.ranking-tab {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  padding: 8rpx 0;
  position: relative;

  &.active {
    color: var(--zy-accent);
    font-weight: 500;
  }
}


/* Ranking items */
.ranking-books {
  padding: 16rpx 24rpx;
}

.ranking-item {
  display: flex;
  gap: 20rpx;
  padding: 16rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:active { background: rgba(var(--wot-color-theme-rgb), 0.04); }

  /* 未收录的 item —— 整体降透明度，提示用户点进去会跳搜索 */
  &.ranking-item-unresolved {
    opacity: 0.7;
  }
}

.rank-cover {
  width: 100rpx;
  height: 140rpx;
  border-radius: 10rpx;
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.rank-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
}

.rank-index {
  font-size: 28rpx;
  font-weight: 700;
  color: var(--zy-accent);
}

.rank-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-around;
  min-width: 0;
}

.rank-title-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
  overflow: hidden;
}

.rank-title {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.rank-status {
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  padding: 2rpx 8rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 6rpx;
  flex-shrink: 0;
}

/* 连载中：绿色语义色，与已完结的灰形成区分 */
.rank-status--ongoing {
  color: #3fbf7f;
  border-color: rgba(63, 191, 127, 0.45);
}

.rank-score {
  font-size: 22rpx;
  color: var(--zy-accent);
  flex-shrink: 0;
}

.rank-author {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.rank-desc {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rank-unresolved-hint {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  font-style: italic;
}

/* Shelf */
.shelf-actions {
  display: flex;
  gap: 24rpx;
  padding: 20rpx 36rpx;
  justify-content: flex-end;
}

.shelf-action-btn {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 20rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;
}

.shelf-action-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.shelf-grid {
  display: flex;
  flex-wrap: wrap;
  padding: 0 20rpx 32rpx;
  gap: 20rpx;
}

.shelf-item {
  width: calc(25% - 15rpx);
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}

.shelf-cover {
  width: 100%;
  height: 0;
  padding-bottom: 140%;
  border-radius: 12rpx;
  background-size: cover;
  background-position: center;
  position: relative;
}

.shelf-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
}

.shelf-title {
  font-size: 22rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shelf-author {
  font-size: 18rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shelf-latest {
  font-size: 18rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Shelf batch select */
.shelf-select-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16rpx 36rpx;
}

.shelf-select-info {
  display: flex;
  align-items: center;
  gap: 20rpx;
}

.shelf-select-count {
  font-size: 24rpx;
  color: var(--zy-text);
  font-weight: 500;
}

.shelf-select-cancel {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.shelf-select-actions {
  display: flex;
  gap: 16rpx;
  align-items: center;
}

.shelf-select-btn {
  padding: 8rpx 24rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.shelf-select-btn-primary {
  border-color: var(--zy-accent);
  color: var(--zy-accent);
  background: rgba(var(--wot-color-theme-rgb), 0.08);
}

.shelf-item {
  position: relative;
}

.shelf-item-selected .shelf-cover {
  border: 4rpx solid var(--zy-accent);
  box-sizing: border-box;
}

.shelf-check {
  position: absolute;
  top: 8rpx;
  right: 8rpx;
  z-index: 2;
  width: 36rpx;
  height: 36rpx;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.45);
  border: 2rpx solid rgba(255, 255, 255, 0.8);
  display: flex;
  align-items: center;
  justify-content: center;
}

.shelf-check.checked {
  background: var(--zy-accent);
  border-color: var(--zy-accent);
}

/* History */
.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 36rpx;
}

.history-count {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.clear-btn {
  padding: 8rpx 16rpx;
}

.clear-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.history-list {
  padding: 0 24rpx;
}

.history-item {
  display: flex;
  gap: 20rpx;
  padding: 20rpx 12rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.history-cover {
  width: 80rpx;
  height: 112rpx;
  border-radius: 8rpx;
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.history-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
}

.history-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
  justify-content: center;
}

.history-title {
  font-size: 28rpx;
  color: var(--zy-text);
  font-weight: 500;
}

.history-author {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.history-chapter {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.history-time {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

.swipe-del {
  display: flex;
  align-items: center;
  justify-content: center;
  background: #e74c3c;
  padding: 0 32rpx;
  border-radius: 0 12rpx 12rpx 0;
}

.swipe-del-text {
  color: #fff;
  font-size: 26rpx;
}

/* Common */
.empty-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding: 60rpx 0;
}

.empty-text {
  font-size: 28rpx;
  color: var(--zy-text-dim);
}

.empty-hint {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  opacity: 0.6;
}

/* Category selector */
.category-bar {
  display: flex;
  white-space: nowrap;
  padding: 20rpx 24rpx 12rpx;
  gap: 20rpx;
}

.category-btn {
  display: inline-block;
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  padding: 10rpx 28rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 28rpx;
  flex-shrink: 0;

  &.active {
    color: #fff;
    background: var(--zy-accent);
    border-color: var(--zy-accent);
    font-weight: 500;
  }
}

/* Load more */
.load-more {
  display: flex;
  justify-content: center;
  padding: 32rpx 0;
}

.load-more-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.load-more-text.no-more {
  color: var(--zy-text-dim);
}

/* 书源健康状态 */
.source-health-bar {
  display: flex;
  gap: 12rpx;
  padding: 12rpx 24rpx;
  overflow-x: auto;
  flex-wrap: nowrap;
}

.source-health-pill {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 6rpx 14rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;
  flex-shrink: 0;

  &:active { opacity: 0.7; }
}

.health-dot {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  background: #ccc;
}

.source-health-name {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
}

/* 健康详情弹层 */
.health-detail {
  padding: 24rpx 32rpx 40rpx;
}

.health-row {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  padding: 16rpx 0;
}

.health-ok .health-status { color: #4caf50; font-size: 28rpx; font-weight: 600; }
.health-ok .health-metric { font-size: 24rpx; color: var(--zy-text-secondary); }
.health-warn .health-status { color: #ffa726; font-size: 28rpx; font-weight: 600; }
.health-warn .health-error { font-size: 22rpx; color: var(--zy-text-dim); }
.health-bad .health-status { color: #f44336; font-size: 28rpx; font-weight: 600; }
.health-bad .health-error { font-size: 22rpx; color: var(--zy-text-dim); }

.health-caps {
  display: flex;
  gap: 16rpx;
  margin-top: 4rpx;
}

.cap-item { font-size: 24rpx; }
.cap-ok { color: #4caf50; }
.cap-fail { color: #f44336; }

.health-time {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  margin-top: 8rpx;
}

.health-actions {
  margin-top: 16rpx;
}

.health-empty {
  padding: 40rpx;
  text-align: center;
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* 健康色点 */
.dot-healthy { background: #4caf50 !important; }
.dot-degraded { background: #ffa726 !important; }
.dot-unhealthy { background: #f44336 !important; }
.dot-unknown { background: #ccc !important; }
</style>
