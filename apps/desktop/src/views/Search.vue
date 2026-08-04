<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NInput, NEmpty, NSkeleton, NInfiniteScroll, NIcon } from 'naive-ui'
import { SearchOutline } from '@vicons/ionicons5'
import VideoCard from '../components/VideoCard.vue'
import PageHeader from '../components/PageHeader.vue'
import { useFilm } from '@zplayer/shared/video'
import { useSource } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'

defineOptions({ name: 'Search' })

const router = useRouter()
const route = useRoute()
const { search } = useFilm()
const { currentAdapter } = useSource()
const siteStore = useSiteStore()

const keyword = ref('')
const results = ref<any[]>([])
const loading = ref(false)
const searched = ref(false)
const currentPage = ref(1)
const hasMore = ref(true)
const loadingMore = ref(false)

// 骨架屏占位数量（对齐 Home：auto-fill 网格，多出的在滚动容器内）
const SKELETON_COUNT = 12

async function doSearch(page = 1, append = false) {
  const q = keyword.value.trim()
  if (!q || !currentAdapter.value) return
  if (append) loadingMore.value = true
  else { loading.value = true; searched.value = true; results.value = [] }
  try {
    const res = await search(q, page)
    if (res) {
      const list = res.list || []
      if (append) {
        results.value = [...results.value, ...list]
      } else {
        results.value = list
      }
      currentPage.value = res.page || page
      // 判断是否还有更多
      hasMore.value = list.length > 0 && (!res.pageCount || currentPage.value < res.pageCount)
    } else {
      hasMore.value = false
    }
  } catch {
    if (!append) results.value = []
    hasMore.value = false
  } finally {
    loading.value = false
    loadingMore.value = false
  }
}

// 无限滚动加载下一页（naive-ui NInfiniteScroll 的 @load 需返回 Promise）
async function handleLoad() {
  if (!hasMore.value) return Promise.reject()
  if (loading.value) return Promise.resolve()
  try {
    await doSearch(currentPage.value + 1, true)
    return hasMore.value ? Promise.resolve() : Promise.reject()
  } catch (e) {
    return Promise.reject()
  }
}

function handleSearch() {
  const q = keyword.value.trim()
  if (q) router.replace({ path: '/search', query: { q } })
}

watch(() => route.query.q, (q) => {
  if (q) { keyword.value = q as string; doSearch(1) }
}, { immediate: true })
</script>

<template>
  <div class="search -no-drag h-full flex flex-col overflow-hidden">
    <PageHeader kicker="影视搜索" title="搜索" description="跨源检索影片与剧集">
      <template #side>
        <span v-if="siteStore.currentSite" class="source-badge">
          <span class="source-dot"></span>
          {{ siteStore.currentSite.name }}
        </span>
        <span v-if="searched && results.length" class="result-count">{{ results.length }} 个结果</span>
      </template>
    </PageHeader>

    <div class="search-box flex-shrink-0">
      <n-input
        v-model:value="keyword"
        placeholder="输入关键词搜索"
        round
        clearable
        @keyup.enter="handleSearch"
        size="large"
        class="search-input"
      >
        <template #prefix><n-icon><SearchOutline /></n-icon></template>
      </n-input>
    </div>

    <div v-if="!currentAdapter" class="empty-tip">请先添加 CMS 源</div>

    <template v-else>
      <!-- 首屏骨架屏 -->
      <div v-if="loading" class="scroll-area">
        <div class="skeleton-grid">
          <div v-for="i in SKELETON_COUNT" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" style="padding-bottom: 150%;" class="skeleton-img" />
            <n-skeleton animated text :repeat="2" class="skeleton-text" />
          </div>
        </div>
      </div>

      <!-- 空结果 -->
      <n-empty v-else-if="searched && results.length === 0" class="mt-16">
        <template #description>
          <span style="color: var(--text-muted);">未找到「{{ keyword }}」相关影片</span>
        </template>
      </n-empty>

      <!-- 无限滚动结果网格（n-infinite-scroll 内部自带滚动容器） -->
      <n-infinite-scroll
        v-else-if="results.length > 0"
        class="scroll-area"
        :distance="300"
        @load="handleLoad"
      >
        <div class="poster-grid">
          <VideoCard v-for="film in results" :key="`${film.id}_${film.name}`" :film="film" />
        </div>

        <!-- 加载更多骨架屏 -->
        <template #loading>
          <div class="loading-more">
            <n-skeleton v-for="i in SKELETON_COUNT" :key="i" animated height="0" :sharp="false" style="padding-bottom: 150%; border-radius: 12px;" />
          </div>
        </template>
      </n-infinite-scroll>

      <div v-else class="empty-tip">输入关键词开始搜索</div>
    </template>
  </div>
</template>

<style scoped>
.search { padding: 24px 28px 32px; }
.search-box { margin-bottom: 20px; flex-shrink: 0; }
.search-input { max-width: 560px; }
.empty-tip { text-align: center; padding: 60px 0; font-size: 13px; color: var(--text-muted); }

/* === 头部 badge === */
.source-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  max-width: 260px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.source-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
  flex-shrink: 0;
}
.result-count {
  flex-shrink: 0;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

/* === 滚动区（n-infinite-scroll 内部自带 NxScrollbar，只需撑满剩余高度） === */
.scroll-area {
  flex: 1;
  min-height: 0;
}

/* === 海报网格（auto-fill 自适应，对齐 Home） === */
.poster-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 16px;
}

/* === 骨架屏（对齐 Home） === */
.skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 16px;
}
.skeleton-card {
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
}
.skeleton-img {
  display: block;
  width: 100%;
  background: rgba(255, 255, 255, 0.06);
}
.skeleton-text {
  padding: 10px 12px 12px;
}
.skeleton-card :deep(.n-skeleton) {
  background: rgba(255, 255, 255, 0.06);
}
.loading-more {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 16px;
  margin-top: 16px;
  padding-bottom: 8px;
}
.loading-more :deep(.n-skeleton) {
  background: rgba(255, 255, 255, 0.06);
}

.flex { display: flex; }
.justify-center { justify-content: center; }
.py-10 { padding-top: 40px; padding-bottom: 40px; }
.mt-16 { margin-top: 64px; }
</style>
