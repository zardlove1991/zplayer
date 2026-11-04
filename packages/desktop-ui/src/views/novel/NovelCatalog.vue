<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NEmpty, useMessage, NButton, NIcon, NPagination } from 'naive-ui'
import { ArrowBackOutline } from '@vicons/ionicons5'
import { useNovelHistoryStore, getNovelBookDetail, getNovelCatalogPage, type NovelBook, type NovelChapter } from '@zplayer/shared/novel'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const historyStore = useNovelHistoryStore()

const site = String(route.query.site || '')
const bookId = String(route.query.bookId || '')

const book = ref<NovelBook | null>(null)
const loading = ref(true)
const loadingPage = ref(false)
const currentPage = ref(1)
const totalPages = ref(1)

async function load() {
  loading.value = true
  try {
    // 只取第一页 + 总页数，目录按页拉取，避免一次性返回全书目导致页面卡顿
    const data = await getNovelBookDetail(site, bookId)
    book.value = data
    totalPages.value = Math.max(1, data.totalPages || 1)
    currentPage.value = 1
  }
  catch (e: any) {
    message.error(`目录加载失败：${e?.message || e}`)
  }
  finally {
    loading.value = false
  }
}

async function gotoPage(page: number) {
  if (!book.value || page < 1 || page > totalPages.value || page === currentPage.value) return
  loadingPage.value = true
  try {
    const chapters = await getNovelCatalogPage(site, bookId, page)
    if (!chapters.length) {
      message.error('该源暂不支持目录分页')
      return
    }
    book.value = { ...book.value, chapters }
    currentPage.value = page
    scrollToTop()
  }
  catch (e: any) {
    message.error(`目录加载失败：${e?.message || e}`)
  }
  finally {
    loadingPage.value = false
  }
}

function openChapter(c: NovelChapter) {
  router.push({ path: '/novel/reader', query: { site, bookId, chapterId: c.id } })
}

/** 返回上一级（详情页进来的历史回退）；直开页面无历史时兜底回详情 */
function goBack() {
  if (window.history.length > 1) router.back()
  else router.push({ path: '/novel/detail', query: { site, bookId } })
}

const currentChapterId = computed(() => historyStore.getLastChapter(site, bookId)?.chapterId || '')

const listEl = ref<HTMLElement | null>(null)
function scrollToTop() {
  if (listEl.value) listEl.value.scrollTop = 0
}
function scrollToBottom() {
  if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
}

onMounted(load)
</script>

<template>
  <div class="page">
    <div class="nav-bar">
      <button class="nav-back" type="button" aria-label="返回" @click="goBack">
        <n-icon :component="ArrowBackOutline" size="20" />
      </button>
    </div>

    <header class="page-header">
      <div class="page-title-wrap">
        <h1 class="page-title">{{ book?.title || '目录' }}</h1>
        <span v-if="book?.totalChapters" class="catalog-count">共 {{ book.totalChapters }} 章</span>
      </div>
      <div class="page-actions">
        <n-button v-if="book?.chapters.length" size="small" @click="scrollToTop">顶部</n-button>
        <n-button v-if="book?.chapters.length" size="small" @click="scrollToBottom">底部</n-button>
      </div>
    </header>
    <!-- Skeleton -->
    <div v-if="loading" class="catalog">
      <div v-for="i in 20" :key="'sk' + i" class="catalog-item" style="cursor: default;">
        <span class="catalog-index">{{ i }}</span>
        <div class="nv-skel nv-skel-text" :style="{ width: (50 + (i * 7) % 40) + '%' }" />
      </div>
    </div>

    <n-empty v-else-if="!book" description="目录加载失败" />
    <div v-else-if="book" ref="listEl" class="catalog">
      <button
        v-for="(c, i) in book.chapters"
        :key="c.id"
        class="catalog-item"
        :class="{ 'catalog-item--current': c.id === currentChapterId }"
        @click="openChapter(c)"
      >
        <span class="catalog-index">{{ (currentPage - 1) * 100 + i + 1 }}</span>
        <span class="catalog-title">{{ c.title }}</span>
      </button>
    </div>

    <div v-if="book && totalPages > 1" class="pager">
      <n-pagination
        :page="currentPage"
        :page-count="totalPages"
        :show-quick-jumper="true"
        :disabled="loadingPage"
        @update:page="gotoPage"
      />
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
/* 返回上一级：与 ComicDetail/作者页同款导航条 */
.nav-bar { margin-bottom: 10px; }
.nav-back {
  width: 36px; height: 36px; border-radius: var(--radius-md);
  display: flex; align-items: center; justify-content: center;
  background: var(--bg-elevated); border: 1px solid var(--border);
  color: var(--text-secondary); cursor: pointer; transition: all 0.15s;
}
.nav-back:hover { color: var(--text-primary); border-color: var(--border-hover); }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.page-title-wrap { display: flex; align-items: baseline; gap: 10px; }
.page-actions { display: flex; gap: 8px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 600; letter-spacing: var(--tracking-tighter); color: var(--text-primary); }
.catalog-count { font-size: 13px; color: var(--text-muted); }
.pager { display: flex; justify-content: center; margin-top: 16px; }
.catalog { display: flex; flex-direction: column; gap: 4px; max-height: calc(100vh - 280px); overflow-y: auto; }
.catalog-item {
  display: flex; align-items: center; gap: 10px; padding: 8px 12px;
  background: var(--bg-elevated); border: 1px solid transparent; border-radius: var(--radius-sm);
  font-size: 13px; color: var(--text-secondary); cursor: pointer; text-align: left;
}
.catalog-item:hover { border-color: var(--accent); color: var(--text-primary); }
.catalog-item--current { background: var(--accent-bg); color: var(--accent); }
.catalog-index { width: 28px; text-align: right; color: var(--text-muted); flex-shrink: 0; }
.catalog-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
