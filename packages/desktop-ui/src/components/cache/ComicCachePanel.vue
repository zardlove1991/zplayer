<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NProgress, useMessage } from 'naive-ui'
import { BookOutline, PlayOutline, RefreshOutline, StopOutline, TrashOutline } from '@vicons/ionicons5'
import { useComicHistoryStore } from '@zplayer/shared/comic'
import { useComicCacheStore, type CachedComicBook } from '@/stores/comic-cache'
import {
  cancelComicBookDownload,
  clearComicCache,
  downloadComicBook,
  readComicBookCatalog,
  removeComicBook,
} from '@/utils/comic-cache'
import { resolveImageSrc } from '@/composables/useFetchImage'

const props = defineProps<{
  exporting?: boolean
  exportDisabled?: boolean
  /** 搜索关键词过滤（全局缓存页工具栏搜索贯通四类） */
  filter?: string
}>()

const emit = defineEmits<{
  removed: []
  export: []
}>()

const router = useRouter()
const message = useMessage()
const cacheStore = useComicCacheStore()
const historyStore = useComicHistoryStore()
const resumingKey = ref('')

const books = computed(() => {
  const kw = props.filter?.trim().toLowerCase()
  if (!kw) return cacheStore.cachedBooks
  return cacheStore.cachedBooks.filter(b =>
    b.title.toLowerCase().includes(kw) || !!b.author && b.author.toLowerCase().includes(kw),
  )
})
const activeDownloads = computed(() => cacheStore.activeBooks)

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

function formatDate(ts?: number): string {
  if (!ts) return '--'
  const date = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function openBook(book: CachedComicBook) {
  const cached = cacheStore.getCachedChapters(book.site, book.comicId)
  const cachedIds = new Set(cached.map(chapter => chapter.chapterId))
  const catalog = await readComicBookCatalog(book.site, book.comicId, book.title)
  const last = historyStore.getLastChapter(book.site, book.comicId)
  const ordered = catalog?.chapters?.length
    ? catalog.chapters.filter(chapter => cachedIds.has(chapter.id))
    : [...cached].sort((a, b) => a.updatedAt - b.updatedAt)
  const chapter = last && cachedIds.has(last.chapterId)
    ? { id: last.chapterId, groupId: '' }
    : ordered[0]

  if (!chapter) {
    router.push({ path: '/comic/detail', query: { site: book.site, bookId: book.comicId, title: book.title } })
    return
  }
  router.push({
    path: '/comic/reader',
    query: {
      site: book.site,
      bookId: book.comicId,
      chapterId: 'id' in chapter ? chapter.id : chapter.chapterId,
      title: book.title,
      authors: book.author || '',
      groupId: ('groupId' in chapter ? chapter.groupId : '') || catalog?.book.groups[0]?.id || '',
    },
  })
}

async function resumeBook(book: CachedComicBook) {
  if (resumingKey.value) return
  const active = cacheStore.activeBooks.find(item =>
    item.site === book.site && item.comicId === book.comicId,
  )
  if (active?.status === 'downloading') return

  resumingKey.value = book.key
  try {
    const catalog = await readComicBookCatalog(book.site, book.comicId, book.title)
    if (!catalog?.chapters?.length) {
      router.push({ path: '/comic/detail', query: { site: book.site, bookId: book.comicId, title: book.title } })
      return
    }
    const missing = catalog.chapters.filter(chapter =>
      !cacheStore.isChapterCached(book.site, book.comicId, chapter.id),
    )
    if (!missing.length) return

    const result = await downloadComicBook({
      site: book.site,
      comicId: book.comicId,
      comicTitle: book.title,
      author: book.author,
      coverUrl: book.coverUrl,
      chapters: missing,
      catalog: catalog.book,
      catalogChapters: catalog.chapters,
    })
    if (result.canceled) {
      message.info('已取消续下，已完成章节会保留')
      return
    }
    if (result.failed) {
      message.warning(`续下完成：${result.failed} 话失败，可稍后重试`)
    }
    else {
      message.success(`续下完成：新增 ${result.downloaded} 话`)
    }
  }
  finally {
    resumingKey.value = ''
  }
}

function cancelDownload(site: string, comicId: string) {
  cancelComicBookDownload(site, comicId)
}

async function deleteBook(book: CachedComicBook) {
  const ok = window.confirm(`删除「${book.title}」的本地缓存？此操作不可撤销。`)
  if (!ok) return
  await removeComicBook(book.site, book.comicId, book.title)
  emit('removed')
}

async function clearAll() {
  const ok = window.confirm('清除全部漫画缓存？此操作不可撤销。')
  if (!ok) return
  await clearComicCache()
  emit('removed')
}
</script>

<template>
  <div class="comic-cache">
    <div class="toolbar">
      <span class="toolbar-label">
        漫画缓存
        <span v-if="cacheStore.totalBytes" class="toolbar-meta"> · {{ formatBytes(cacheStore.totalBytes) }}</span>
      </span>
      <div class="toolbar-actions">
        <n-button
          size="small"
          quaternary
          :loading="props.exporting"
          :disabled="props.exportDisabled"
          @click="emit('export')"
        >导出本类</n-button>
        <n-button size="small" type="error" ghost :disabled="!books.length" @click="clearAll">清除全部</n-button>
      </div>
    </div>

    <section v-if="activeDownloads.length" class="active-section">
      <div class="section-head">
        <h3>正在缓存</h3>
        <span>{{ activeDownloads.length }}</span>
      </div>
      <div v-for="item in activeDownloads" :key="item.key" class="active-row">
        <div class="active-main">
          <div class="active-title">{{ item.title }}</div>
          <div class="active-meta">
            {{ item.status === 'downloading' ? `${item.done}/${item.total}` : item.status }}
            <template v-if="item.failed"> · 失败 {{ item.failed }}</template>
          </div>
          <n-progress
            type="line"
            :percentage="item.total ? Math.round((item.done / item.total) * 100) : 0"
            :show-indicator="false"
          />
        </div>
        <n-button size="small" type="warning" ghost @click="cancelDownload(item.site, item.comicId)">
          <template #icon><n-icon><StopOutline /></n-icon></template>
          取消
        </n-button>
      </div>
    </section>

    <div v-if="books.length" class="book-list">
      <div v-for="book in books" :key="book.key" class="book-row" @dblclick="openBook(book)">
        <div class="cover" @click="openBook(book)">
          <img v-if="book.coverUrl" :src="resolveImageSrc(book.coverUrl)" loading="lazy" :alt="book.title">
          <div v-else class="cover-empty"><n-icon><BookOutline /></n-icon></div>
          <span class="cover-play"><n-icon size="16"><PlayOutline /></n-icon></span>
        </div>
        <div class="meta">
          <div class="title">{{ book.title }}</div>
          <div class="subtitle">{{ book.author || '未知作者' }} · {{ book.chapterCount }} 话</div>
        </div>
        <div class="info">
          <span>{{ formatBytes(book.totalBytes) }}</span>
          <span>{{ formatDate(book.lastAccessedAt || book.updatedAt) }}</span>
        </div>
        <div class="actions">
          <n-button
            quaternary
            circle
            size="small"
            :loading="resumingKey === book.key"
            title="续下缺失章节"
            aria-label="续下缺失章节"
            @click.stop="resumeBook(book)"
          >
            <template #icon><n-icon><RefreshOutline /></n-icon></template>
          </n-button>
          <n-button quaternary circle size="small" type="error" title="删除本地缓存" aria-label="删除本地缓存" @click.stop="deleteBook(book)">
            <template #icon><n-icon><TrashOutline /></n-icon></template>
          </n-button>
        </div>
      </div>
    </div>

    <div v-else class="empty">
      <n-empty description="暂无漫画缓存">
        <template #extra>
          <n-button size="small" type="primary" @click="router.push('/comic')">去漫画库</n-button>
        </template>
      </n-empty>
      <p class="empty-hint">详情页「缓存全本」批量缓存 / 阅读页「缓存本章」单章缓存</p>
    </div>
  </div>
</template>

<style scoped>
.comic-cache { display: flex; flex-direction: column; gap: 16px; }
.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.toolbar-actions { display: flex; align-items: center; gap: 8px; }
.toolbar-label { color: var(--text-primary); font-size: 14px; font-weight: 700; }
.toolbar-meta { color: var(--text-muted); font-weight: 400; font-size: 12px; }

.active-section { border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-surface); }
.section-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 10px 14px 0; color: var(--text-secondary); font-size: 12px;
}
.section-head h3 { margin: 0; font-size: 13px; font-weight: 700; color: var(--text-primary); }
.active-row {
  display: flex; align-items: center; gap: 16px;
  padding: 12px 14px;
}
.active-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.active-title { overflow: hidden; color: var(--text-primary); font-size: 13px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.active-meta { color: var(--text-muted); font-size: 12px; }

.book-list { display: flex; flex-direction: column; gap: 4px; }
.book-row {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) 190px auto;
  align-items: center;
  gap: 14px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
}
.book-row:hover { background: var(--bg-hover); }
.cover {
  position: relative;
  width: 52px;
  height: 68px;
  overflow: hidden;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  cursor: pointer;
}
.cover img { width: 100%; height: 100%; object-fit: cover; }
.cover-empty { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; color: var(--text-muted); }
.cover-play {
  position: absolute;
  inset: 0;
  display: flex; align-items: center; justify-content: center;
  color: #fff;
  background: rgba(0, 0, 0, 0.45);
  opacity: 0;
  transition: opacity 0.15s;
}
.cover:hover .cover-play { opacity: 1; }
.meta { min-width: 0; }
.title { overflow: hidden; color: var(--text-primary); font-size: 13px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.subtitle { margin-top: 3px; color: var(--text-muted); font-size: 12px; }
.info { display: flex; flex-direction: column; gap: 3px; color: var(--text-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.actions { display: flex; gap: 4px; }

.empty { padding: 32px 0; }
.empty-hint { margin: 10px 0 0; color: var(--text-muted); font-size: 12px; text-align: center; }
</style>
