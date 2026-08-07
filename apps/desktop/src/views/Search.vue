<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NInput, NEmpty, NSkeleton, NInfiniteScroll, NIcon, NTag } from 'naive-ui'
import { SearchOutline, CloseCircle } from '@vicons/ionicons5'
import VideoCard from '../components/VideoCard.vue'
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

// 搜索历史（localStorage 持久化）
const HISTORY_KEY = 'zplayer:search-history'
const HISTORY_MAX = 12
const history = ref<string[]>(loadHistory())

function loadHistory(): string[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]')
  } catch { return [] }
}

function saveHistory(q: string) {
  const filtered = history.value.filter(h => h !== q)
  history.value = [q, ...filtered].slice(0, HISTORY_MAX)
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value))
}

function removeHistoryItem(q: string) {
  history.value = history.value.filter(h => h !== q)
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value))
}

function clearHistory() {
  history.value = []
  localStorage.removeItem(HISTORY_KEY)
}

const SKELETON_COUNT = 12
const hasResults = computed(() => searched.value && results.value.length > 0)
const showHero = computed(() => !searched.value || (!loading.value && results.value.length === 0))

async function doSearch(page = 1, append = false) {
  const q = keyword.value.trim()
  if (!q || !currentAdapter.value) return
  if (append) loadingMore.value = true
  else { loading.value = true; searched.value = true; results.value = [] }
  try {
    if (!append) saveHistory(q)
    const res = await search(q, page)
    if (res) {
      const list = res.list || []
      if (append) results.value = [...results.value, ...list]
      else results.value = list
      currentPage.value = res.page || page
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

async function handleLoad() {
  if (!hasMore.value) return Promise.reject()
  if (loading.value) return Promise.resolve()
  try {
    await doSearch(currentPage.value + 1, true)
    return hasMore.value ? Promise.resolve() : Promise.reject()
  } catch { return Promise.reject() }
}

function handleSearch() {
  const q = keyword.value.trim()
  if (q) router.replace({ path: '/search', query: { q } })
}

function quickSearch(q: string) {
  keyword.value = q
  handleSearch()
}

watch(() => route.query.q, (q) => {
  if (q) { keyword.value = q as string; doSearch(1) }
}, { immediate: true })
</script>

<template>
  <div class="search-page -no-drag h-full flex flex-col overflow-hidden">
    <!-- 搜索条：始终居中顶部 -->
    <div class="search-bar-wrap" :class="{ 'compact': hasResults }">
      <div class="search-bar-inner">
        <n-input
          v-model:value="keyword"
          placeholder="输入影片名称或关键词"
          round
          clearable
          :size="hasResults ? 'medium' : 'large'"
          @keyup.enter="handleSearch"
          class="search-input"
        >
          <template #prefix><n-icon :size="hasResults ? 18 : 22"><SearchOutline /></n-icon></template>
        </n-input>
        <div v-if="hasResults && siteStore.currentSite" class="source-info">
          <span class="source-dot"></span>
          <span class="source-name">{{ siteStore.currentSite.name }}</span>
          <span class="result-sep">·</span>
          <span class="result-num">{{ results.length }} 个结果</span>
        </div>
      </div>
    </div>

    <!-- 无 CMS 源 -->
    <div v-if="!currentAdapter" class="center-tip">请先添加 CMS 源</div>

    <template v-else>
      <!-- Hero 空状态：居中搜索历史 -->
      <div v-if="showHero" class="hero-area">
        <div v-if="history.length" class="history-section">
          <div class="history-header">
            <span class="history-title">搜索历史</span>
            <button class="history-clear" @click="clearHistory">清空</button>
          </div>
          <div class="history-tags">
            <NTag
              v-for="h in history"
              :key="h"
              round
              checkable
              :checked="false"
              class="history-tag"
              @click="quickSearch(h)"
            >
              {{ h }}
              <button class="tag-close" @click.stop="removeHistoryItem(h)">
                <n-icon :size="12"><CloseCircle /></n-icon>
              </button>
            </NTag>
          </div>
        </div>
        <div v-if="searched && !loading && results.length === 0" class="no-result">
          <NEmpty description="">
            <template #description>
              <span class="no-result-text">未找到「{{ keyword }}」相关影片</span>
            </template>
          </NEmpty>
        </div>
        <div v-if="!searched && history.length === 0" class="hero-hint">输入关键词开始搜索</div>
      </div>

      <!-- 首屏骨架屏 -->
      <div v-if="loading" class="scroll-area">
        <div class="poster-grid">
          <div v-for="i in SKELETON_COUNT" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" style="padding-bottom: 150%;" class="skeleton-img" />
            <n-skeleton animated text :repeat="2" class="skeleton-text" />
          </div>
        </div>
      </div>

      <!-- 无限滚动结果 -->
      <n-infinite-scroll
        v-else-if="results.length > 0"
        class="scroll-area"
        :distance="300"
        @load="handleLoad"
      >
        <div class="poster-grid">
          <VideoCard v-for="film in results" :key="`${film.id}_${film.name}`" :film="film" />
        </div>
        <template #loading>
          <div class="loading-more">
            <n-skeleton v-for="i in SKELETON_COUNT" :key="i" animated height="0" :sharp="false" style="padding-bottom: 150%; border-radius: 12px;" />
          </div>
        </template>
      </n-infinite-scroll>
    </template>
  </div>
</template>

<style scoped>
.search-page { padding: 24px 28px 32px; }

/* === 搜索条 === */
.search-bar-wrap {
  display: flex;
  justify-content: center;
  flex-shrink: 0;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
  transition: padding 0.2s;
}
.search-bar-wrap.compact {
  padding-bottom: 14px;
  margin-bottom: 16px;
}
.search-bar-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: 100%;
  max-width: 640px;
}
.search-bar-wrap.compact .search-bar-inner {
  flex-direction: row;
  justify-content: center;
  gap: 16px;
  max-width: 900px;
}
.search-input { width: 100%; }

.source-info {
  display: none;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.search-bar-wrap.compact .source-info { display: flex; }
.source-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
  flex-shrink: 0;
}
.source-name {
  max-width: 160px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.result-sep { color: var(--text-muted); }
.result-num { font-variant-numeric: tabular-nums; }

/* === Hero 空状态 === */
.hero-area {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 48px;
  min-height: 0;
}
.history-section { width: 100%; max-width: 640px; }
.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
.history-title { font-size: 13px; font-weight: 600; color: var(--text-secondary); }
.history-clear {
  font-size: 12px;
  color: var(--text-muted);
  background: none;
  border: none;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  transition: color 0.15s;
}
.history-clear:hover { color: var(--text-primary); }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.history-tag { cursor: pointer; transition: border-color 0.15s; }
.history-tag:hover { border-color: var(--accent) !important; }
.tag-close {
  display: inline-flex;
  align-items: center;
  margin-left: 4px;
  background: none;
  border: none;
  cursor: pointer;
  color: var(--text-muted);
  padding: 0;
  opacity: 0;
  transition: opacity 0.15s;
}
.history-tag:hover .tag-close { opacity: 1; }
.tag-close:hover { color: var(--text-primary); }

.no-result { margin-top: 60px; }
.no-result-text { font-size: 13px; color: var(--text-muted); }
.hero-hint { margin-top: 60px; font-size: 13px; color: var(--text-muted); }

.center-tip { text-align: center; padding: 80px 0; font-size: 13px; color: var(--text-muted); }
.scroll-area { flex: 1; min-height: 0; }

.poster-grid {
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
.skeleton-img { display: block; width: 100%; background: rgba(255, 255, 255, 0.06); }
.skeleton-text { padding: 10px 12px 12px; }
.skeleton-card :deep(.n-skeleton) { background: rgba(255, 255, 255, 0.06); }
.loading-more {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 16px;
  margin-top: 16px;
  padding-bottom: 8px;
}
.loading-more :deep(.n-skeleton) { background: rgba(255, 255, 255, 0.06); }
</style>
