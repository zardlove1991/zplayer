<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NEmpty, useMessage, NButton } from 'naive-ui'
import { useNovelHistoryStore, type NovelBook, type NovelChapter } from '@zplayer/shared/novel'
import { loadBook } from '../../composables/novel-book-cache'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const historyStore = useNovelHistoryStore()

const site = String(route.query.site || '')
const bookId = String(route.query.bookId || '')

const book = ref<NovelBook | null>(null)
const loading = ref(true)

async function load() {
  loading.value = true
  try {
    book.value = await loadBook(site, bookId)
  }
  catch (e: any) {
    message.error(`目录加载失败：${e?.message || e}`)
  }
  finally {
    loading.value = false
  }
}

function openChapter(c: NovelChapter) {
  router.push({ path: '/novel/reader', query: { site, bookId, chapterId: c.id } })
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
    <header class="page-header">
      <h1 class="page-title">{{ book?.title || '目录' }}</h1>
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
        <span class="catalog-index">{{ i + 1 }}</span>
        <span class="catalog-title">{{ c.title }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.page-actions { display: flex; gap: 8px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 800; color: var(--text-primary); }
.catalog { display: flex; flex-direction: column; gap: 4px; max-height: calc(100vh - 220px); overflow-y: auto; }
.catalog-item {
  display: flex; align-items: center; gap: 10px; padding: 8px 12px;
  background: var(--bg-elevated); border: 1px solid transparent; border-radius: 6px;
  font-size: 13px; color: var(--text-secondary); cursor: pointer; text-align: left;
}
.catalog-item:hover { border-color: var(--accent); color: var(--text-primary); }
.catalog-item--current { background: var(--accent-bg); color: var(--accent); }
.catalog-index { width: 28px; text-align: right; color: var(--text-muted); flex-shrink: 0; }
.catalog-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
