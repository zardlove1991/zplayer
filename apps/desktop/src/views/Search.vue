<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NInput, NSpin, NEmpty } from 'naive-ui'
import VideoCard from '../components/VideoCard.vue'
import { useFilm } from '@/composables/useFilm'
import { useSource } from '@/composables/useSource'

const router = useRouter()
const route = useRoute()
const { search } = useFilm()
const { currentAdapter } = useSource()

const keyword = ref('')
const results = ref<any[]>([])
const loading = ref(false)
const searched = ref(false)
const currentPage = ref(1)
const hasMore = ref(true)
const loadingMore = ref(false)

async function doSearch(page = 1) {
  const q = keyword.value.trim()
  if (!q || !currentAdapter.value) return
  if (page === 1) {
    loading.value = true
    searched.value = true
    results.value = []
  } else {
    loadingMore.value = true
  }
  try {
    const res = await search(q, page)
    if (res) {
      const list = res.list || []
      if (page === 1) {
        results.value = list
      } else {
        results.value = [...results.value, ...list]
      }
      currentPage.value = res.page || page
      // 判断是否还有更多
      hasMore.value = list.length > 0 && (!res.pageCount || currentPage.value < res.pageCount)
    } else {
      hasMore.value = false
    }
  } catch {
    if (page === 1) results.value = []
    hasMore.value = false
  } finally {
    loading.value = false
    loadingMore.value = false
  }
}

function handleSearch() {
  const q = keyword.value.trim()
  if (q) router.replace({ path: '/search', query: { q } })
}

function loadMore() {
  if (!loadingMore.value && hasMore.value) {
    doSearch(currentPage.value + 1)
  }
}

// 滚动到底部自动加载
function onScroll(e: Event) {
  const el = e.target as HTMLElement
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 100) {
    loadMore()
  }
}

watch(() => route.query.q, (q) => {
  if (q) { keyword.value = q as string; doSearch(1) }
}, { immediate: true })
</script>

<template>
  <div class="search -no-drag">
    <div class="search-box">
      <n-input
        v-model:value="keyword"
        placeholder="输入关键词搜索"
        round
        clearable
        @keyup.enter="handleSearch"
        size="large"
        class="search-input"
      >
        <template #prefix><span>⌕</span></template>
      </n-input>
    </div>

    <div v-if="!currentAdapter" class="empty-tip">请先添加 CMS 源</div>

    <template v-else>
      <div v-if="loading" class="flex justify-center py-10"><n-spin /></div>

      <template v-else-if="searched && results.length === 0">
        <n-empty description="无搜索结果" class="mt-16">
          <template #description>
            <span style="color: var(--text-muted);">未找到「{{ keyword }}」相关影片</span>
          </template>
        </n-empty>
      </template>

      <div v-else-if="results.length > 0" class="results-area" @scroll="onScroll">
        <div class="poster-grid">
          <VideoCard v-for="film in results" :key="`${film.id}_${film.name}`" :film="film" />
        </div>
        <div v-if="loadingMore" class="load-more"><n-spin size="small" /></div>
        <div v-else-if="!hasMore && results.length > 0" class="load-more">— 已经到底了 —</div>
      </div>

      <div v-else class="empty-tip">输入关键词开始搜索</div>
    </template>
  </div>
</template>

<style scoped>
.search { padding: 24px; height: 100%; display: flex; flex-direction: column; }
.search-box { margin-bottom: 20px; flex-shrink: 0; }
.search-input { max-width: 560px; }
.empty-tip { text-align: center; padding: 60px 0; font-size: 13px; color: var(--text-muted); }

.results-area { flex: 1; overflow-y: auto; padding-right: 4px; }
.poster-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(145px, 1fr)); gap: 16px; }
.load-more { text-align: center; padding: 20px 0; font-size: 12px; color: var(--text-muted); }

.flex { display: flex; }
.justify-center { justify-content: center; }
.py-10 { padding-top: 40px; padding-bottom: 40px; }
.mt-16 { margin-top: 64px; }
</style>
