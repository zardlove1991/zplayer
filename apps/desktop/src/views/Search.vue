<script setup lang="ts">
import { ref, watch, computed, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NInput, NEmpty, NSkeleton, NInfiniteScroll, NIcon, NTag } from 'naive-ui'
import { NRadioGroup, NRadioButton } from 'naive-ui'
import { SearchOutline, CloseCircle } from '@vicons/ionicons5'
import VideoCard from '@zplayer/app-core/components/VideoCard.vue'
import { useFilm } from '@zplayer/shared/video'
import { useSource } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { fetchHotSearch, fetchAssociations } from '@zplayer/shared/video'
import type { HotSearchItem, AssociationItem, CmsVideo } from '@zplayer/shared/video'
import { useInfiniteScrollGrid } from '../composables/useInfiniteScrollGrid'

defineOptions({ name: 'Search' })

const router = useRouter()
const route = useRoute()
const { search } = useFilm()
const { crossSourceSearch } = useFilm()
const { currentAdapter } = useSource()
const siteStore = useSiteStore()

const keyword = ref('')
const searched = ref(false)
const searchMode = ref<'single' | 'cross'>('cross')
const crossResults = ref<{ source: string, sourceId: string, video: CmsVideo }[]>([])
const hasMultipleSources = computed(() => siteStore.enabledSites.length > 1)

// 热搜榜 + 搜索联想
const hotItems = ref<HotSearchItem[]>([])
const hotLoading = ref(false)
const hotType = ref<number>(1) // 1:电影 2:电视剧 3:综艺
const suggestions = ref<AssociationItem[]>([])
const showSuggestions = ref(false)
// 联想浮层只在输入框聚焦时展示（失焦/点击页面其他区域自动收起）
const inputFocused = ref(false)
let suggestionTimer: ReturnType<typeof setTimeout> | null = null
// 请求序号：慢源（豆瓣）晚到的旧响应不得覆盖新关键词的联想结果
let suggestionSeq = 0

async function loadHot() {
  hotLoading.value = true
  try {
    hotItems.value = await fetchHotSearch({ type: hotType.value })
  } catch {
    hotItems.value = []
  } finally {
    hotLoading.value = false
  }
}

function onKeywordInput() {
  const q = keyword.value.trim()
  if (suggestionTimer) clearTimeout(suggestionTimer)
  if (!q) { suggestions.value = []; showSuggestions.value = false; return }
  suggestionTimer = setTimeout(async () => {
    const seq = ++suggestionSeq
    try {
      const list = await fetchAssociations(q)
      if (seq !== suggestionSeq) return
      suggestions.value = list
      showSuggestions.value = list.length > 0
    } catch {
      if (seq !== suggestionSeq) return
      suggestions.value = []
      showSuggestions.value = false
    }
  }, 300)
}

function closeSuggestions() {
  showSuggestions.value = false
  if (suggestionTimer) { clearTimeout(suggestionTimer); suggestionTimer = null }
}

// 阻止 mousedown 默认行为：否则先触发 input blur → 浮层卸载 → click 落空
function onSuggestionMousedown(e: MouseEvent) {
  e.preventDefault()
}

function selectSuggestion(kw: string) {
  keyword.value = kw
  closeSuggestions()
  handleSearch()
}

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

// 单源无限滚动（关键词变化 / 模式切到 single 时 reload）
const {
  items: results,
  loading,
  hasMore,
  scrollAreaRef,
  gridRef: posterGridRef,
  skeletonCount: SKELETON_GRID_COUNT,
  reload,
  handleLoad,
} = useInfiniteScrollGrid<CmsVideo>({
  fetchPage: async (page: number) => {
    const q = keyword.value.trim()
    if (!q || !currentAdapter.value) return { list: [], hasMore: false }
    const res = await search(q, page)
    if (!res) return { list: [], hasMore: false }
    const list = res.list || []
    const more = list.length > 0 && (!res.pageCount || (res.page || page) < res.pageCount)
    return { list, hasMore: more }
  },
})

const hasResults = computed(() => {
  if (searchMode.value === 'cross') return searched.value && crossResults.value.length > 0
  return searched.value && results.value.length > 0
})
const showHero = computed(() => !searched.value || (!loading.value && !hasResults.value))

async function doCrossSearch() {
  const q = keyword.value.trim()
  if (!q) return
  searched.value = true
  crossResults.value = []
  loading.value = true
  try {
    saveHistory(q)
    crossResults.value = await crossSourceSearch(q)
  } catch {
    crossResults.value = []
  } finally {
    loading.value = false
  }
}

async function doSearch() {
  const q = keyword.value.trim()
  if (!q) return
  if (searchMode.value === 'cross') {
    await doCrossSearch()
    return
  }
  if (!currentAdapter.value) return
  searched.value = true
  saveHistory(q)
  await reload()
}
// 当前源缺失 / 变化时清掉旧单源结果（避免显示与已切源无关的内容）
watch(currentAdapter, async () => {
  if (searchMode.value === 'single' && searched.value) {
    await reload()
  }
})

function handleSearch() {
  const q = keyword.value.trim()
  if (!q) return
  closeSuggestions()
  // 关键词与当前 URL 相同时 router.replace 不会触发路由 watcher，需直接重搜
  if (String(route.query.q || '') === q) {
    void doSearch()
  }
  else {
    router.replace({ path: '/search', query: { q } })
  }
}

onUnmounted(() => {
  if (suggestionTimer) clearTimeout(suggestionTimer)
})

function quickSearch(q: string) {
  keyword.value = q
  handleSearch()
}

// 模式切换：cross → 走聚合（一次性，不分页）；single → 走无限滚动
watch(searchMode, async () => {
  const q = keyword.value.trim()
  if (!q) return
  if (searchMode.value === 'cross') {
    await doCrossSearch()
  }
  else if (currentAdapter.value) {
    await reload()
  }
})

// URL ?q= 变化：触发搜索（按当前模式分发）
watch(() => route.query.q, (q) => {
  if (q) {
    keyword.value = q as string
    void doSearch()
  }
}, { immediate: true })

watch(hotType, () => loadHot(), { immediate: true })
</script>

<template>
  <div class="search-page -no-drag h-full flex flex-col overflow-hidden">
    <!-- 搜索条：始终居中顶部 -->
    <div class="search-bar-wrap" :class="{ 'compact': hasResults }">
      <div class="search-bar-inner">
        <n-input
          v-model:value="keyword"
          placeholder="搜索影片名、演员…"
          size="large"
          round
          clearable
          class="search-input"
          @input="onKeywordInput"
          @focus="inputFocused = true"
          @blur="inputFocused = false"
          @keyup.enter="handleSearch"
        >
          <template #prefix><n-icon><SearchOutline /></n-icon></template>
        </n-input>
        <button class="search-go" @click="handleSearch">搜索</button>
      </div>

      <!-- 搜索联想(AssociationItem 的展示字段是 keyword,豆瓣 title/爱奇艺 name 都映射到它) -->
      <div v-if="inputFocused && showSuggestions && suggestions.length" class="suggestion-dropdown">
        <div
          v-for="s in suggestions"
          :key="s.keyword"
          class="suggestion-item"
          @mousedown.prevent="onSuggestionMousedown"
          @click="selectSuggestion(s.keyword)"
        >
          <span class="suggestion-text">{{ s.keyword }}</span>
          <span v-if="s.remarks" class="suggestion-remarks">{{ s.remarks }}</span>
        </div>
      </div>
    </div>

    <!-- 搜索模式切换：多源时显示 -->
    <div v-if="hasMultipleSources" class="mode-toggle" :class="{ 'compact': hasResults }">
      <n-radio-group v-model:value="searchMode" size="small">
        <n-radio-button value="cross">聚合搜索</n-radio-button>
        <n-radio-button value="single">当前源搜索</n-radio-button>
      </n-radio-group>
    </div>

    <!-- 错误提示 / 空结果（hero 区域：热搜 + 历史） -->
    <div v-if="showHero" class="hero-area">
      <!-- 搜索历史 -->
      <div v-if="history.length" class="history-section">
        <div class="history-header">
          <span class="history-title">搜索历史</span>
          <button class="history-clear" @click="clearHistory">清空</button>
        </div>
        <div class="history-tags">
          <n-tag
            v-for="h in history"
            :key="h"
            size="small"
            round
            checkable
            class="history-tag"
            @click="quickSearch(h)"
          >
            {{ h }}
            <n-icon size="12" class="tag-close" @click.stop="removeHistoryItem(h)"><CloseCircle /></n-icon>
          </n-tag>
        </div>
      </div>

      <div v-if="!history.length" class="hero-hint">输入关键词开始搜索</div>

      <!-- 热搜榜 -->
      <div class="hot-section">
        <div class="hot-header">
          <span class="hot-title">热搜榜</span>
          <n-radio-group v-model:value="hotType" size="small">
            <n-radio-button :value="1">电影</n-radio-button>
            <n-radio-button :value="2">剧集</n-radio-button>
            <n-radio-button :value="3">综艺</n-radio-button>
          </n-radio-group>
        </div>
        <div v-if="hotLoading" class="hot-loading">
          <div v-for="i in 6" :key="i" class="hot-skel" />
        </div>
        <div v-else-if="!hotItems.length" class="no-result">
          <div class="no-result-text">暂无热搜</div>
        </div>
        <div v-else class="hot-grid">
          <div
            v-for="(item, idx) in hotItems.slice(0, 12)"
            :key="item.id"
            class="hot-item"
            @click="quickSearch(item.name)"
          >
            <span class="hot-rank" :class="{ top: idx < 3 }">{{ idx + 1 }}</span>
            <span class="hot-name">{{ item.name }}</span>
            <span v-if="item.hot" class="hot-score">{{ item.hot }}</span>
          </div>
        </div>
      </div>
    </div>

    <template v-else>
      <!-- 首屏骨架屏 -->
      <div v-if="loading && !results.length" class="scroll-area">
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
        ref="scrollAreaRef"
        class="scroll-area"
        :distance="300"
        @load="handleLoad"
      >
        <div ref="posterGridRef" class="poster-grid">
          <VideoCard v-for="film in results" :key="`${film.id}_${film.name}`" :film="film" />
        </div>
        <template #loading>
          <div class="loading-more">
            <n-skeleton v-for="i in SKELETON_GRID_COUNT" :key="i" animated height="0" :sharp="false" style="padding-bottom: 150%; border-radius: 12px;" />
          </div>
        </template>
      </n-infinite-scroll>

      <!-- 聚合搜索结果 -->
      <div v-else-if="searchMode === 'cross' && crossResults.length > 0" class="scroll-area overflow-y-auto">
        <div class="poster-grid">
          <div v-for="item in crossResults" :key="`${item.sourceId}_${item.video.id}`" class="cross-card-wrap">
            <VideoCard :film="item.video" :site-id="item.sourceId" />
            <span class="cross-source-tag">{{ item.source }}</span>
          </div>
        </div>
      </div>

      <n-empty v-else-if="searched" description="未找到结果" class="empty" />
    </template>
  </div>
</template>

<style scoped>
.search-page { padding: 24px 28px 32px; }

/* === 搜索条 === */
.search-bar-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex-shrink: 0;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
  transition: padding 0.2s, margin 0.2s;
  position: relative;
}
.search-bar-wrap.compact { padding-bottom: 12px; margin-bottom: 12px; }
.search-bar-inner { display: flex; gap: 8px; width: 100%; max-width: 640px; }
.search-input :deep(.n-input__input-el) { font-size: 14px; }
.search-go {
  flex-shrink: 0;
  height: 40px;
  padding: 0 18px;
  border: 1px solid var(--accent);
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s;
}
.search-go:hover { opacity: 0.9; }

/* === 当前源 badge === */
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
  overflow-y: auto;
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
  border-radius: var(--radius-xs);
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

.mode-toggle {
  display: flex;
  justify-content: center;
  flex-shrink: 0;
  margin-bottom: 12px;
}
.mode-toggle.compact { margin-bottom: 0; }

.cross-card-wrap { position: relative; }
.cross-source-tag {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 1;
  padding: 2px 7px;
  font-size: 10px;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.92);
  background: rgba(0, 0, 0, 0.65);
  border-radius: var(--radius-sm);
  backdrop-filter: blur(4px);
  max-width: 80px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* 搜索联想 */
.suggestion-dropdown {
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translateX(-50%);
  width: 100%;
  max-width: 640px;
  margin-top: 4px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow-md);
  z-index: 100;
  overflow: hidden;
}
.suggestion-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 16px;
  cursor: pointer;
  transition: background 0.15s;
}
.suggestion-item:hover { background: var(--bg-hover); }
.suggestion-text { font-size: 13px; color: var(--text-primary); }
.suggestion-remarks { font-size: 11px; color: var(--text-muted); max-width: 50%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

.empty { padding: 80px 0; }

/* 热搜榜 */
.hot-section { width: 100%; max-width: 640px; margin-top: 28px; }
.hot-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
.hot-title { font-size: 13px; font-weight: 600; color: var(--text-secondary); }
.hot-loading { display: flex; flex-direction: column; gap: 12px; }
.hot-skel {
  height: 24px;
  background: var(--bg-elevated);
  border-radius: var(--radius-sm);
}
.hot-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 2px 16px;
}
.hot-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 4px;
  cursor: pointer;
  border-radius: var(--radius-sm);
  transition: background 0.15s;
}
.hot-item:hover { background: var(--bg-hover); }
.hot-rank {
  width: 18px;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.hot-rank.top { color: var(--accent); }
.hot-name {
  flex: 1;
  font-size: 13px;
  color: var(--text-primary);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.hot-score { font-size: 11px; color: var(--accent); font-variant-numeric: tabular-nums; }
</style>
