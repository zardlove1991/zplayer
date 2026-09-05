<script setup lang="ts">
import { ref, computed, onMounted, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  NButton, NTabs, NTab, NEmpty, NIcon, NSpin, useMessage,
} from 'naive-ui'
import { ArrowBackOutline, BookOutline, AddOutline, CheckmarkOutline, DownloadOutline, PlayCircleOutline, StopOutline } from '@vicons/ionicons5'
import {
  getComicBookDetail, getComicChapters,
  useComicBookshelfStore, useComicHistoryStore,
  type ComicBook, type ComicChapter,
} from '@zplayer/shared/comic'
import { scheduleDataSync } from '@/utils/webdav'
import { cancelComicBookDownload, downloadComicBook } from '@/utils/comic-cache'
import { useComicCacheStore } from '@/stores/comic-cache'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const bookshelfStore = useComicBookshelfStore()
const historyStore = useComicHistoryStore()
const cacheStore = useComicCacheStore()

const site = String(route.query.site || '')
const bookId = String(route.query.bookId || '')
const routeTitle = String(route.query.title || '')
const routeAuthors = String(route.query.authors || '')

const book = ref<ComicBook | null>(null)
const loading = ref(true)
const activeGroupId = ref('')
const chapters = ref<ComicChapter[]>([])
const loadingChapters = ref(false)
const chapterPage = ref(1)
// 追加页没变长（空页 / 上游计数虚高）时判定已到末尾，终止滚动加载
const chapterExhausted = ref(false)
const chaptersScrollEl = ref<HTMLElement | null>(null)

const groups = computed(() => {
  const g = book.value?.groups || []
  return g.length ? g : [{ id: 'default', name: '默认', chapterCount: 0 }]
})

const activeGroup = computed(() => groups.value.find(g => g.id === activeGroupId.value) || groups.value[0])
const canLoadMore = computed(() => {
  if (chapterExhausted.value) return false
  const count = activeGroup.value?.chapterCount ?? 0
  return count > chapters.value.length
})
const isShelf = computed(() => bookshelfStore.isBookmarked(site, bookId))
const lastReadChapterId = computed(() => historyStore.getLastChapter(site, bookId)?.chapterId || '')
const activeDownload = computed(() =>
  cacheStore.activeBooks.find(item => item.site === site && item.comicId === bookId),
)
const preparingCache = ref(false)

async function load() {
  loading.value = true
  try {
    const data = await getComicBookDetail(site, bookId)
    book.value = data
    const first = groups.value[0]
    if (first && !activeGroupId.value) activeGroupId.value = first.id
    await loadChapters()
  }
  catch (e: any) {
    message.error(`加载漫画详情失败：${e?.message || e}`)
  }
  finally {
    loading.value = false
    // 骨架屏卸载后章节滚动容器才存在，此时再做首屏填页检查
    maybeFillViewport()
  }
}

let chapterLoadSeq = 0

async function loadChapters(append = false) {
  if (!activeGroupId.value) return
  // 防重入：不提前 return，而是作废在途请求——旧响应被 seq 丢弃，
  // 新请求（切分组 / 滚动加载更多）继续，避免旧分组数据覆盖新分组
  const seq = ++chapterLoadSeq
  loadingChapters.value = true
  if (!append) chapterExhausted.value = false
  try {
    const page = append ? chapterPage.value + 1 : 1
    const prevLen = chapters.value.length
    const list = await getComicChapters(site, bookId, activeGroupId.value, page)
    // 过期响应丢弃：期间可能已切换到别的分组
    if (seq !== chapterLoadSeq) return
    if (append) chapters.value.push(...list)
    else chapters.value = list
    if (append && chapters.value.length === prevLen) chapterExhausted.value = true
    chapterPage.value = page
  }
  catch (e: any) {
    console.error('[Comic] 章节加载失败:', e)
    message.error(`加载章节失败：${e?.message || e}`)
    if (!append) chapters.value = []
  }
  finally {
    if (seq === chapterLoadSeq) loadingChapters.value = false
  }
}

/** 滚动到底 / 点「加载更多」共用的追加入口 */
function tryLoadMore() {
  if (!canLoadMore.value || loadingChapters.value) return
  loadChapters(true)
}

/** 首页不足一屏时 scroll 事件不会触发，补页直到可滚动或加载完 */
async function maybeFillViewport() {
  await nextTick()
  const el = chaptersScrollEl.value
  if (!el || el.scrollHeight > el.clientHeight + 1) return
  tryLoadMore()
}

function onChaptersScroll(e: Event) {
  const el = e.target as HTMLElement
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 200) tryLoadMore()
}

function onGroupChange(key: string | number) {
  activeGroupId.value = String(key)
  chapters.value = []
  chapterPage.value = 1
  loadChapters()
}

function goReader(chapterId: string) {
  const b = book.value
  router.push({
    path: '/comic/reader',
    query: {
      site,
      bookId,
      chapterId,
      title: b?.title || routeTitle,
      authors: b?.authors?.join(' / ') || routeAuthors,
      groupId: activeGroupId.value,
    },
  })
}

async function startRead() {
  const last = historyStore.getLastChapter(site, bookId)
  if (last?.chapterId) {
    goReader(last.chapterId)
    return
  }
  if (!chapters.value.length) await loadChapters()
  const first = chapters.value[0]
  if (first) goReader(first.id)
  else message.warning('暂无章节')
}

function toggleShelf() {
  if (!book.value) return
  bookshelfStore.toggleBookmark({
    site,
    bookId,
    title: book.value.title,
    authors: book.value.authors,
    description: book.value.description,
    coverUrl: book.value.coverUrl,
    lastChapter: book.value.lastChapter,
    sourceUrl: book.value.sourceUrl,
  })
  scheduleDataSync()
}

async function fetchGroupChapters(groupId: string, expectedCount: number): Promise<ComicChapter[]> {
  const list: ComicChapter[] = []
  const seen = new Set<string>()
  let page = 1
  let lastBatchSize = 100
  let guard = 0
  // expectedCount 为 0 的规则源无法精确知道终止条件，以“空页”作为终止信号。
  while ((page === 1 || lastBatchSize > 0) && guard++ < 100) {
    if (expectedCount && list.length >= expectedCount) break
    const batch = await getComicChapters(site, bookId, groupId, page)
    if (!batch.length) break
    lastBatchSize = batch.length
    for (const chapter of batch) {
      if (seen.has(chapter.id)) continue
      seen.add(chapter.id)
      list.push(chapter)
    }
    page++
  }
  return list
}

async function fetchAllChapters(): Promise<ComicChapter[]> {
  if (!book.value) return []
  const all: ComicChapter[] = []
  const seen = new Set<string>()
  for (const group of groups.value) {
    const list = await fetchGroupChapters(group.id, group.chapterCount)
    for (const chapter of list) {
      if (seen.has(chapter.id)) continue
      seen.add(chapter.id)
      all.push(chapter)
    }
  }
  return all
}

async function cacheWholeBook() {
  if (!book.value || activeDownload.value || preparingCache.value) return
  let all: ComicChapter[]
  preparingCache.value = true
  try {
    all = await fetchAllChapters()
  }
  catch (error: unknown) {
    message.error(error instanceof Error ? error.message : '章节目录获取失败')
    return
  }
  finally {
    preparingCache.value = false
  }
  if (!all.length) {
    message.warning('暂无可缓存章节')
    return
  }
  if (all.length > 20 && !window.confirm(`共 ${all.length} 话，图片缓存可能占用较多空间，确认下载？`)) return

  const result = await downloadComicBook({
    site,
    comicId: bookId,
    comicTitle: book.value.title,
    author: book.value.authors?.join(' / '),
    coverUrl: book.value.coverUrl,
    chapters: all,
    catalog: book.value,
  })
  if (result.canceled) return
  if (result.failed) message.warning(`缓存完成：${result.failed} 话失败`)
  else message.success(`缓存完成：共 ${result.downloaded + result.skipped} 话`)
}

function cancelCache() {
  cancelComicBookDownload(site, bookId)
  message.info('已取消缓存，已完成的章节会保留')
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push('/comic')
}

onMounted(load)
</script>

<template>
  <div class="detail-page">
    <div class="nav-bar">
      <button class="nav-back" @click="goBack">
        <n-icon :component="ArrowBackOutline" size="20" />
      </button>
    </div>

    <template v-if="loading">
      <div class="hero">
        <div class="hero-content">
          <div class="nv-skel hero-cover" style="border-radius: var(--radius-lg);" />
          <div class="hero-info">
            <div class="nv-skel nv-skel-title" style="width: 45%; margin-bottom: 12px;" />
            <div class="nv-skel nv-skel-text" style="width: 25%; margin-bottom: 16px;" />
            <div class="nv-skel nv-skel-text" style="width: 100%; margin-bottom: 6px;" />
            <div class="nv-skel nv-skel-text" style="width: 70%;" />
          </div>
        </div>
      </div>
    </template>

    <template v-else-if="book">
      <!-- 固定头部：封面信息 + 简介 + 卷 tab，仅章节列表滚动 -->
      <div class="detail-head">
        <div class="hero">
          <div class="hero-bg" :style="book.coverUrl ? { backgroundImage: `url(${book.coverUrl})` } : {}" />
          <div class="hero-overlay" />
          <div class="hero-content">
            <div class="hero-cover">
              <img v-if="book.coverUrl" :src="book.coverUrl" :alt="book.title" />
              <div v-else class="hero-cover-ph">漫</div>
            </div>
            <div class="hero-info">
              <h1 class="hero-title">{{ book.title }}</h1>
              <div class="hero-author">{{ book.authors?.join(' / ') || '未知作者' }}</div>
              <div class="hero-meta">
                <span v-if="book.status" class="meta-badge">{{ book.status }}</span>
                <span v-if="book.region" class="meta-badge">{{ book.region }}</span>
                <span v-for="t in book.tags" :key="t" class="meta-badge meta-badge--tag">{{ t }}</span>
              </div>
              <div class="hero-actions">
                <n-button type="primary" @click="startRead">
                  <template #icon><n-icon :component="PlayCircleOutline" /></template>
                  开始阅读
                </n-button>
                <n-button @click="toggleShelf">
                  <template #icon><n-icon :component="isShelf ? CheckmarkOutline : AddOutline" /></template>
                  {{ isShelf ? '已在书架' : '加入书架' }}
                </n-button>
                <n-button v-if="activeDownload" type="warning" @click="cancelCache">
                  <template #icon><n-icon :component="StopOutline" /></template>
                  {{ activeDownload.status === 'downloading' ? `取消缓存 ${activeDownload.done}/${activeDownload.total}` : '缓存处理中' }}
                </n-button>
                <n-button v-else :disabled="!book.groups.length || preparingCache" :loading="preparingCache" @click="cacheWholeBook">
                  <template #icon><n-icon :component="DownloadOutline" /></template>
                  缓存全本
                </n-button>
              </div>
            </div>
          </div>
        </div>

        <div v-if="book.description" class="desc-section">
          <p class="desc-text">{{ book.description }}</p>
        </div>

        <div class="chapters-top">
          <div class="section-header">
            <h2 class="section-title">章节</h2>
            <span class="section-count">{{ chapters.length }} / {{ activeGroup?.chapterCount || 0 }} 话</span>
          </div>
          <n-tabs v-if="groups.length > 1" type="line" :value="activeGroupId" @update:value="onGroupChange">
            <n-tab v-for="g in groups" :key="g.id" :name="g.id" :label="g.name" />
          </n-tabs>
        </div>
      </div>

      <!-- 章节区：滚动到底自动加载下一页 -->
      <div ref="chaptersScrollEl" class="chapters-scroll" @scroll="onChaptersScroll">
        <div class="chapters-section">
          <n-spin :show="loadingChapters && !chapters.length">
            <template v-if="chapters.length">
              <div class="chapter-grid">
                <button
                  v-for="c in chapters"
                  :key="c.id"
                  class="chapter-cell"
                  :class="{ 'chapter-cell--current': c.id === lastReadChapterId }"
                  @click="goReader(c.id)"
                >
                  <span class="chapter-cell-text">{{ c.title }}</span>
                </button>
              </div>
              <button v-if="canLoadMore" class="load-more" :disabled="loadingChapters" @click="tryLoadMore">
                加载更多章节
              </button>
            </template>
            <n-empty v-else-if="!loadingChapters" description="暂无章节" class="empty" />
          </n-spin>
        </div>
      </div>
    </template>

    <n-empty v-else description="加载失败" class="empty" />
  </div>
</template>

<style scoped>
/* 固定头部 + 章节区独立滚动：撑满 content-area，页面本身不滚 */
.detail-page { position: relative; height: 100%; display: flex; flex-direction: column; overflow: hidden; }

.nav-bar { padding: 16px 24px 0; flex-shrink: 0; }
.nav-back {
  width: 36px; height: 36px; border-radius: var(--radius-md);
  display: flex; align-items: center; justify-content: center;
  background: var(--bg-elevated); border: 1px solid var(--border);
  color: var(--text-secondary); cursor: pointer; transition: all 0.15s;
}
.nav-back:hover { color: var(--text-primary); border-color: var(--border-hover); }

.detail-head { flex-shrink: 0; }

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
  width: 150px; height: 225px; flex-shrink: 0;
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
.meta-badge--tag { background: var(--bg-elevated); color: var(--text-secondary); }
.hero-actions { display: flex; gap: 10px; }

/* 简介在固定头部内限高自滚，防止超长简介吃掉章节区 */
.desc-section { padding: 20px 56px 0; max-height: 150px; overflow-y: auto; }
.desc-text { font-size: 14px; line-height: 1.75; color: var(--text-secondary); white-space: pre-line; }

.chapters-top { padding: 24px 56px 0; }
.section-header { display: flex; align-items: baseline; gap: 8px; margin-bottom: 14px; }
.section-title { font-family: var(--font-display); font-size: 16px; font-weight: 700; color: var(--text-primary); }
.section-count { font-size: 13px; color: var(--text-muted); }

.chapters-scroll { flex: 1; min-height: 0; overflow-y: auto; }
.chapters-section { padding: 0 56px 24px; }
.chapter-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px; }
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
.load-more {
  margin-top: 16px; font-size: 13px; color: var(--accent);
  background: none; border: none; cursor: pointer;
}
.load-more:hover { text-decoration: underline; }
.load-more:disabled { opacity: 0.4; cursor: not-allowed; }
.empty { padding: 40px 0; }
</style>
