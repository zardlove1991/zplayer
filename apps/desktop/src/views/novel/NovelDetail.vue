<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NSpin, NButton, NDropdown, NEmpty, useMessage } from 'naive-ui'
import {
  getNovelAdapter, resolveBookSources, lookupBook, useNovelBookshelfStore, useNovelHistoryStore,
  type NovelBook, type BookLookupHint,
} from '@zplayer/shared/novel'
import { loadBook } from '../../composables/novel-book-cache'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const bookshelfStore = useNovelBookshelfStore()
const historyStore = useNovelHistoryStore()

// 原路由参数（不变，store 比对用）
const routeSite = String(route.query.site || '')
const routeBookId = String(route.query.bookId || '')
const routeTitle = String(route.query.title || '')
const routeAuthor = String(route.query.author || '')

// 当前源（可随换源变化，章节抓取用）
const currentSite = ref(routeSite)
const currentBookId = ref(routeBookId)

const book = ref<NovelBook | null>(null)
const loading = ref(true)
const sourceOptions = ref<Array<{ label: string, key: string }>>([])
const fallbackTitle = ref(routeTitle)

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
  // 用户主动换源不走 fallback——直接用 loadBook (缓存的 getNovelBookDetail)
  loading.value = true
  loadBook(currentSite.value, currentBookId.value)
    .then((data) => {
      book.value = data
      loading.value = false
    })
    .catch((e: any) => {
      message.error(`换源失败：${e?.message || e}`)
      loading.value = false
    })
}

// store 比对用原路由 key
const isShelf = computed(() => bookshelfStore.isBookmarked(routeSite, routeBookId))

function toggleShelf() {
  if (!book.value) return
  bookshelfStore.toggleBookmark({
    site: routeSite,
    bookId: routeBookId,
    title: book.value.title,
    author: book.value.author,
    description: book.value.description,
    coverUrl: book.value.coverUrl,
    latestChapter: book.value.latestChapter,
    sourceUrl: book.value.sourceUrl,
  })
}

function openCatalog() {
  router.push({ path: '/novel/catalog', query: { site: currentSite.value, bookId: currentBookId.value } })
}

function startRead(chapterId = '') {
  const target = chapterId || historyStore.getLastChapter(routeSite, routeBookId)?.chapterId || book.value?.chapters[0]?.id || ''
  const b = book.value
  router.push({ path: '/novel/reader', query: { site: routeSite, bookId: routeBookId, chapterId: target, title: b?.title || '', author: b?.author || '' } })
}

function goToFallbackSearch() {
  router.push({ path: '/novel/search', query: { q: fallbackTitle.value } })
}

const showFallback = computed(() => !loading.value && !book.value && !!fallbackTitle.value)

onMounted(async () => {
  await load()
  if (book.value) refreshSources()
})
</script>

<template>
  <div class="page">
    <n-spin :show="loading">
      <n-empty v-if="!book && !loading && !showFallback" description="加载失败" />
      <!-- 全失败兜底 -->
      <div v-if="showFallback" class="fallback">
        <n-empty description="《{{ fallbackTitle }}》暂时无法加载" />
        <n-button type="primary" @click="goToFallbackSearch">在其他源搜索</n-button>
      </div>
      <div v-else-if="book" class="detail">
        <div class="detail-head">
          <img v-if="book.coverUrl" :src="book.coverUrl" class="detail-cover" />
          <div class="detail-info">
            <h1 class="detail-title">{{ book.title }}</h1>
            <div class="detail-author">作者：{{ book.author }}</div>
            <div v-if="book.tags?.length" class="detail-tags">
              <span v-for="t in book.tags" :key="t" class="detail-tag">{{ t }}</span>
            </div>
            <div class="detail-actions">
              <n-button type="primary" @click="startRead()">开始 / 继续阅读</n-button>
              <n-button @click="toggleShelf">{{ isShelf ? '移出书架' : '加入书架' }}</n-button>
              <n-button @click="openCatalog">目录</n-button>
              <n-dropdown :options="sourceOptions" @select="onSwitchSource">
                <n-button>换源（{{ getNovelAdapter(currentSite)?.name || currentSite }}）</n-button>
              </n-dropdown>
            </div>
          </div>
        </div>
        <p v-if="book.description" class="detail-desc">{{ book.description }}</p>
        <div class="detail-chapters">
          <h2 class="detail-section">章节（前 {{ Math.min(book.chapters.length, 10) }} 章）</h2>
          <div class="chapter-list">
            <button
              v-for="c in book.chapters.slice(0, 10)"
              :key="c.id"
              class="chapter-item"
              @click="startRead(c.id)"
            >
              {{ c.title }}
            </button>
          </div>
          <n-button v-if="book.chapters.length > 10" class="chapter-more" @click="openCatalog">查看全部 {{ book.chapters.length }} 章</n-button>
        </div>
      </div>
    </n-spin>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.detail-head { display: flex; gap: 24px; }
.detail-cover { width: 150px; height: 210px; object-fit: cover; border-radius: 10px; flex-shrink: 0; }
.detail-info { min-width: 0; flex: 1; }
.detail-title { font-family: var(--font-display); font-size: 26px; font-weight: 800; color: var(--text-primary); }
.detail-author { font-size: 14px; color: var(--text-muted); margin: 6px 0; }
.detail-tags { display: flex; gap: 6px; margin-bottom: 14px; flex-wrap: wrap; }
.detail-tag { font-size: 12px; padding: 2px 10px; border-radius: 4px; background: var(--accent-bg); color: var(--accent); }
.detail-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.detail-desc {
  margin-top: 24px; font-size: 14px; line-height: 1.7; color: var(--text-secondary);
  white-space: pre-line;
}
.detail-chapters { margin-top: 28px; }
.detail-section { font-size: 16px; font-weight: 700; color: var(--text-primary); margin-bottom: 12px; }
.chapter-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
.chapter-item {
  padding: 8px 12px; text-align: left; font-size: 13px; color: var(--text-secondary);
  background: var(--bg-elevated); border: 1px solid var(--border); border-radius: 6px; cursor: pointer;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.chapter-item:hover { color: var(--accent); border-color: var(--accent); }
.chapter-more { margin-top: 14px; }
</style>
