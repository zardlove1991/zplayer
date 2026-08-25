<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NDropdown, NEmpty, NIcon, useMessage } from 'naive-ui'
import {
  ArrowBackOutline, BookOutline, AddOutline, GridOutline,
  SwapHorizontalOutline, PlayCircleOutline, DownloadOutline, SaveOutline,
} from '@vicons/ionicons5'
import {
  getNovelAdapter, resolveBookSources, lookupBook, getNovelBookDetail,
  preloadNovelAllChapters, exportNovelToTxt, exportNovelToEpub, exportNovelToHtml, sanitizeFileName, bytesToBase64,
  useNovelBookshelfStore, useNovelHistoryStore, useNovelExportStore,
  type NovelBook, type BookLookupHint,
} from '@zplayer/shared/novel'
import { scheduleDataSync } from '@/utils/webdav'
import { downloadNovelBook, type DownloadBookResult } from '@/utils/novel-cache'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const bookshelfStore = useNovelBookshelfStore()
const historyStore = useNovelHistoryStore()
const exportStore = useNovelExportStore()

const routeSite = String(route.query.site || '')
const routeBookId = String(route.query.bookId || '')
const routeTitle = String(route.query.title || '')
const routeAuthor = String(route.query.author || '')

const currentSite = ref(routeSite)
const currentBookId = ref(routeBookId)

const book = ref<NovelBook | null>(null)
const loading = ref(true)
const sourceOptions = ref<Array<{ label: string, key: string }>>([])
const fallbackTitle = ref(routeTitle)
const descExpanded = ref(false)
const exporting = ref(false)
const downloadingBook = ref<{ done: number, total: number, failed: number } | null>(null)
const showExportMenu = ref(false)
const exportFormatOptions = [
  { label: 'TXT 纯文本', key: 'txt' },
  { label: 'TXT(GBK)', key: 'txt-gbk' },
  { label: 'EPUB 电子书', key: 'epub' },
  { label: 'HTML 网页', key: 'html' },
]
/** 导出进行中的 AbortController；组件卸载时中止，避免离开后仍在后台抓正文 */
let exportAbort: AbortController | null = null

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
  const srcs = await resolveBookSources(book.value.title, book.value.author)
  const preferred = getNovelAdapter(currentSite.value)
  const all = srcs.length ? srcs : preferred ? [{ site: currentSite.value }] : []
  sourceOptions.value = all.map((s: any) => ({
    label: getNovelAdapter(s.site)?.name || s.site,
    key: s.site,
  }))
}

function onSwitchSource(key: string | number) {
  currentSite.value = String(key)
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

async function exportNovel() {
  if (exporting.value || !book.value) return
  if (!getNovelAdapter(currentSite.value)?.getChapterContent) {
    message.warning('当前源不支持导出正文')
    return
  }
  showExportMenu.value = true
}

async function downloadBook() {
  if (downloadingBook.value || !book.value) return
  const adapter = getNovelAdapter(currentSite.value)
  if (!adapter?.getChapterContent && !adapter?.getChapterPage) {
    message.warning('当前源不支持缓存正文')
    return
  }
  const b = book.value
  // 分页源详情页只给首页 ~100 章，先补齐完整目录再缓存
  let chapters = b.chapters
  let loadingMsg: ReturnType<typeof message.loading> | null = null
  try {
    if ((b.totalPages || 1) > 1) {
      loadingMsg = message.loading('正在准备目录…', { duration: 0 })
      try {
        const all = await preloadNovelAllChapters(currentSite.value, currentBookId.value)
        if (all.length > chapters.length) chapters = all
      }
      catch { /* 预加载失败时用现有目录缓存 */ }
      finally {
        loadingMsg?.destroy()
        loadingMsg = null
      }
    }
    if (!chapters.length) {
      message.warning('该书暂无章节可缓存')
      return
    }
    downloadingBook.value = { done: 0, total: chapters.length, failed: 0 }
    const result: DownloadBookResult = await downloadNovelBook({
      site: currentSite.value,
      bookId: currentBookId.value,
      bookTitle: b.title || '未知书名',
      author: b.author,
      coverUrl: b.coverUrl,
      chapters,
      catalog: { ...b, chapters },
      onProgress: (done, total, failed) => {
        downloadingBook.value = { done, total, failed }
      },
    })
    if (result.canceled) return
    if (result.failed > 0) {
      message.warning(`缓存完成：${result.downloaded} 章成功 / ${result.failed} 章失败`)
    }
    else {
      message.success(`缓存完成：共 ${result.downloaded + result.skipped} 章`)
    }
  }
  catch (e: any) {
    message.error(`缓存失败：${e?.message || e}`)
  }
  finally {
    downloadingBook.value = null
  }
}

async function exportNovelAs(format: 'txt' | 'txt-gbk' | 'epub' | 'html') {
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
  // 分页源（sourceB/sourceC 等）详情页只给首页 ~100 章，先补齐完整目录再导出
  let chapters = b.chapters
  let loadingMsg: ReturnType<typeof message.loading> | null = null
  let lastProgressAt = 0
  try {
    if ((b.totalPages || 1) > 1) {
      loadingMsg = message.loading('正在准备目录…', { duration: 0 })
      try {
        const all = await preloadNovelAllChapters(currentSite.value, currentBookId.value)
        if (all.length > chapters.length) chapters = all
      }
      catch { /* 预加载失败时用现有目录导出 */ }
      finally {
        loadingMsg?.destroy()
        loadingMsg = null
      }
    }
    if (controller.signal.aborted) return
    if (!chapters.length) {
      message.warning('该书暂无章节可导出')
      return
    }
    loadingMsg = message.loading('正在导出 0/' + chapters.length, { duration: 0 })
    const fetchOptions = {
      concurrency: 3,
      signal: controller.signal,
      onProgress: (done: number, total: number) => {
        const now = Date.now()
        // 节流：500ms 内最多刷新一次；最后一章强制刷新，保证进度到位
        if (now - lastProgressAt < 500 && done < total) return
        lastProgressAt = now
        loadingMsg?.destroy()
        loadingMsg = message.loading('正在导出 ' + done + '/' + total, { duration: 0 })
      },
    }
    const title = b.title || '未知书名'
    // 导出格式：txt / txt-gbk 都算 TXT，只是编码不同；epub / html 为二进制单文件
    const encoding: 'utf-8' | 'gbk' = format === 'txt-gbk' ? 'gbk' : 'utf-8'
    const recordFormat: 'txt' | 'epub' | 'html' = format === 'html' ? 'html' : format === 'epub' ? 'epub' : 'txt'
    let fileName: string
    let bytes: number
    let chars: number
    let exported: number
    let failed: number
    let save: () => Promise<{ canceled: boolean; filePath?: string }>
    if (format === 'epub') {
      const result = await exportNovelToEpub(adapter, { ...b, chapters }, fetchOptions)
      fileName = result.fileName
      bytes = result.bytes.length
      chars = result.chars
      exported = result.exported
      failed = result.failed
      save = async () => {
        if (window.electronAPI?.saveNovelEpub) {
          return window.electronAPI.saveNovelEpub({ defaultName: fileName, base64: bytesToBase64(result.bytes) })
        }
        // 非 Electron 环境降级为浏览器下载
        triggerBrowserDownload(new Blob([result.bytes], { type: 'application/epub+zip' }), fileName)
        return { canceled: false }
      }
    }
    else if (format === 'html') {
      const result = await exportNovelToHtml(adapter, { ...b, chapters }, fetchOptions)
      fileName = result.fileName
      bytes = result.bytes.length
      chars = result.chars
      exported = result.exported
      failed = result.failed
      save = async () => {
        if (window.electronAPI?.saveNovelHtml) {
          return window.electronAPI.saveNovelHtml({ defaultName: fileName, base64: bytesToBase64(result.bytes) })
        }
        triggerBrowserDownload(new Blob([result.bytes], { type: 'text/html;charset=utf-8' }), fileName)
        return { canceled: false }
      }
    }
    else {
      const result = await exportNovelToTxt(adapter, { ...b, chapters }, { ...fetchOptions, encoding })
      fileName = sanitizeFileName(title) + '.txt'
      bytes = result.bytes.length
      chars = result.text.length
      exported = result.exported
      failed = result.failed
      save = async () => {
        if (window.electronAPI?.saveNovelTxt) {
          return window.electronAPI.saveNovelTxt({
            defaultName: fileName,
            text: result.text,
            encoding,
            base64: bytesToBase64(result.bytes),
          })
        }
        // 非 Electron 环境降级为浏览器下载（UTF-8 带 BOM；GBK 直接写字节）
        triggerBrowserDownload(
          encoding === 'gbk'
            ? new Blob([result.bytes], { type: 'text/plain;charset=gbk' })
            : new Blob(['\ufeff' + result.text], { type: 'text/plain;charset=utf-8' }),
          fileName,
        )
        return { canceled: false }
      }
    }
    const res = await save()
    if (res.canceled) return
    const isElectron = !!window.electronAPI?.saveNovelTxt
    message.success((failed ? '导出完成（' + failed + ' 章失败）：' : '导出完成：') + (res.filePath || '已触发浏览器下载'))
    exportStore.addRecord({
      site: currentSite.value,
      sourceName: getNovelAdapter(currentSite.value)?.name || currentSite.value,
      bookId: currentBookId.value,
      title,
      author: b.author || '',
      kind: isElectron ? 'desktop' : 'h5',
      format: recordFormat,
      encoding: recordFormat === 'txt' ? encoding : undefined,
      fileName,
      savedPath: res.filePath,
      bytes,
      chars,
      chapterTotal: chapters.length,
      chapterExported: exported,
      chapterFailed: failed,
      note: isElectron ? undefined : '已触发浏览器下载，文件在浏览器默认下载目录',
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
  showExportMenu.value = false
  exportNovelAs(String(key) as 'txt' | 'txt-gbk' | 'epub' | 'html')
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

onMounted(async () => {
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
              <div class="hero-author">{{ book.author || routeAuthor || '未知作者' }}</div>
              <div class="hero-meta">
                <span v-if="book.tags?.length" class="meta-badge">{{ book.tags[0] }}</span>
                <span class="meta-chapter-count">{{ book.totalChapters || book.chapters.length }} 章</span>
              </div>
              <div class="hero-actions">
                <n-button type="primary" size="medium" @click="startRead()">
                  <template #icon><n-icon :component="PlayCircleOutline" /></template>
                  {{ lastReadChapter ? '继续阅读' : '开始阅读' }}
                </n-button>
                <n-button size="medium" :type="isShelf ? 'default' : 'primary'" :secondary="isShelf" @click="toggleShelf">
                  <template #icon><n-icon :component="isShelf ? BookOutline : AddOutline" /></template>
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
          <button class="action-btn" :disabled="downloadingBook !== null" @click="downloadBook">
            <n-icon :component="SaveOutline" size="18" />
            <span>{{ downloadingBook ? `缓存中 ${downloadingBook.done}/${downloadingBook.total}` : '缓存全书' }}</span>
          </button>
          <n-dropdown :options="exportFormatOptions" trigger="click" @select="onExportSelect">
            <button class="action-btn" :disabled="exporting">
              <n-icon :component="DownloadOutline" size="18" />
              <span>{{ exporting ? '导出中…' : '导出' }}</span>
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

.nav-bar { padding: 16px 24px 0; }
.nav-back {
  width: 36px; height: 36px; border-radius: var(--radius-md);
  display: flex; align-items: center; justify-content: center;
  background: var(--bg-elevated); border: 1px solid var(--border);
  color: var(--text-secondary); cursor: pointer; transition: all 0.15s;
}
.nav-back:hover { color: var(--text-primary); border-color: var(--border-hover); }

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
.hero-meta { display: flex; align-items: center; gap: 8px; margin-bottom: 20px; flex-wrap: wrap; }
.meta-badge {
  font-size: 12px; padding: 3px 10px; border-radius: 999px;
  background: var(--accent-bg); color: var(--accent); font-weight: 500;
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
