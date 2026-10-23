<script setup lang="ts">
import { ref, watch, computed, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NInput, NEmpty, NSkeleton, NInfiniteScroll, NIcon, NTag } from 'naive-ui'
import { NRadioGroup, NRadioButton } from 'naive-ui'
import { SearchOutline, CloseCircle } from '@vicons/ionicons5'
import VideoCard from '@zplayer/app-core/components/VideoCard.vue'
import { useFilm } from '@zplayer/shared/video'
import { useSource } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { fetchHotSearch, fetchAssociations } from '@zplayer/shared/video'
import type { HotSearchItem, AssociationItem } from '@zplayer/shared/video'
import { focusTvElement } from '@/composables/useTvFocus'

defineOptions({ name: 'Search' })

const router = useRouter()
const route = useRoute()
const { search } = useFilm()
const { crossSourceSearch } = useFilm()
const { currentAdapter } = useSource()
const siteStore = useSiteStore()

const keyword = ref('')
const results = ref<any[]>([])
const loading = ref(false)
const searched = ref(false)
const currentPage = ref(1)
const hasMore = ref(true)
const loadingMore = ref(false)
const searchMode = ref<'single' | 'cross'>('cross')
const crossResults = ref<{ source: string, sourceId: string, video: any }[]>([])
// 请求序号：聚合搜索换词守卫（见 doCrossSearch）
let crossSearchSeq = 0
const hasMultipleSources = computed(() => siteStore.enabledSites.length > 1)

// 热搜榜 + 搜索联想
const hotItems = ref<HotSearchItem[]>([])
const hotLoading = ref(false)
const hotType = ref<number>(1) // 1:电影 2:电视剧 3:综艺
const suggestions = ref<AssociationItem[]>([])
const showSuggestions = ref(false)
let suggestionTimer: ReturnType<typeof setTimeout> | null = null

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
    try {
      suggestions.value = await fetchAssociations(q)
      showSuggestions.value = suggestions.value.length > 0
    } catch {
      suggestions.value = []
      showSuggestions.value = false
    }
  }, 300)
}

function selectSuggestion(kw: string) {
  keyword.value = kw
  showSuggestions.value = false
  handleSearch()
}

// TV/键盘：编辑态下方向键被焦点引擎让给文本编辑，联想列表无法进入。
// 输入框内按 ArrowDown 且联想打开时，blur 并把焦点交给第一条联想。
const suggestionDropRef = ref<HTMLElement | null>(null)
function enterSuggestions() {
  if (!showSuggestions.value || !suggestions.value.length) return
  ;(document.activeElement as HTMLElement | null)?.blur()
  nextTick(() => {
    const first = suggestionDropRef.value?.querySelector<HTMLElement>('[data-tv-focus]')
    if (first) focusTvElement(first)
  })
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
const hasResults = computed(() => {
  if (searchMode.value === 'cross') return searched.value && crossResults.value.length > 0
  return searched.value && results.value.length > 0
})
const showHero = computed(() => !searched.value || (!loading.value && !hasResults.value))

async function doCrossSearch() {
  const q = keyword.value.trim()
  if (!q) return
  // 请求序号：批次 B 把轮次寿命拉长到 ~10s+，旧关键词晚到的并集不得覆写新搜索（存量竞态加固）
  const seq = ++crossSearchSeq
  loading.value = true
  searched.value = true
  crossResults.value = []
  results.value = []
  hasMore.value = false
  try {
    saveHistory(q)
    const hits = await crossSourceSearch(q)
    if (seq !== crossSearchSeq) return
    crossResults.value = hits
  } catch {
    if (seq !== crossSearchSeq) return
    crossResults.value = []
  } finally {
    if (seq === crossSearchSeq) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

async function doSearch(page = 1, append = false) {
  const q = keyword.value.trim()
  if (!q || !currentAdapter.value) return
  if (searchMode.value === 'cross') return doCrossSearch()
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
  if (!q) return
  if (route.query.q === q) {
    // 相同关键词重复回车：route 不变、watch 不触发，直接重搜
    doSearch(1)
  }
  else {
    router.replace({ path: '/search', query: { q } })
  }
}

function quickSearch(q: string) {
  keyword.value = q
  handleSearch()
}

watch(() => route.query.q, (q) => {
  if (q) { keyword.value = q as string; doSearch(1) }
}, { immediate: true })

watch(hotType, () => loadHot(), { immediate: true })
</script>

<template>
  <div class="search-page h-full flex flex-col overflow-hidden">
    <!-- 搜索条：始终居中顶部 -->
    <div class="search-bar-wrap" :class="{ 'compact': hasResults }">
      <div class="search-bar-inner">
        <n-input
          v-model:value="keyword"
          v-tv-focus
          placeholder="输入影片名称或关键词"
          round
          clearable
          :size="hasResults ? 'medium' : 'large'"
          @keyup.enter="handleSearch"
          @keydown.down.prevent="enterSuggestions"
          class="search-input"
        >
          <template #prefix><n-icon :size="hasResults ? 18 : 22"><SearchOutline /></n-icon></template>
        </n-input>
        <!-- 搜索联想下拉 -->
        <div v-if="showSuggestions && suggestions.length" ref="suggestionDropRef" class="suggestion-dropdown">
          <div
            v-for="s in suggestions.slice(0, 8)"
            :key="s.keyword"
            class="suggestion-item"
            v-tv-focus
            @click="selectSuggestion(s.keyword)"
          >
            <span class="suggestion-text">{{ s.keyword }}</span>
            <span v-if="s.remarks" class="suggestion-remarks">{{ s.remarks }}</span>
          </div>
        </div>
        <div v-if="hasMultipleSources" class="mode-toggle" :class="{ compact: hasResults }">
          <NRadioGroup v-model:value="searchMode" size="small" @update:value="handleSearch">
            <NRadioButton value="cross" v-tv-focus>聚合</NRadioButton>
            <NRadioButton value="single" v-tv-focus>当前源</NRadioButton>
          </NRadioGroup>
        </div>
        <div v-if="hasResults" class="source-info">
          <span class="source-dot"></span>
          <span class="source-name">{{ searchMode === 'cross' ? `聚合 ${siteStore.enabledSites.length} 源` : siteStore.currentSite?.name }}</span>
          <span class="result-sep">·</span>
          <span class="result-num">{{ searchMode === 'cross' ? crossResults.length : results.length }} 个结果</span>
        </div>
      </div>
    </div>

    <!-- 无 CMS 源 -->
    <div v-if="!currentAdapter" class="center-tip">请先添加 CMS 源</div>

    <template v-else>
      <!-- Hero 空状态：居中搜索历史 + 热搜 -->
      <div v-if="showHero" class="hero-area">
        <div v-if="history.length" class="history-section">
          <div class="history-header">
            <span class="history-title">搜索历史</span>
            <button class="history-clear" v-tv-focus @click="clearHistory">清空</button>
          </div>
          <div class="history-tags">
            <NTag
              v-for="h in history"
              :key="h"
              round
              checkable
              :checked="false"
              class="history-tag"
              v-tv-focus
              @click="quickSearch(h)"
            >
              {{ h }}
              <button class="tag-close" v-tv-focus @click.stop="removeHistoryItem(h)">
                <n-icon :size="12"><CloseCircle /></n-icon>
              </button>
            </NTag>
          </div>
        </div>

        <!-- 热搜榜 -->
        <div v-if="!searched" class="hot-section">
          <div class="hot-header">
            <span class="hot-title">热门榜单</span>
            <NRadioGroup v-model:value="hotType" size="small">
              <NRadioButton :value="1" v-tv-focus>电影</NRadioButton>
              <NRadioButton :value="2" v-tv-focus>电视剧</NRadioButton>
              <NRadioButton :value="3" v-tv-focus>综艺</NRadioButton>
            </NRadioGroup>
          </div>
          <div v-if="hotLoading" class="hot-loading">
            <n-skeleton v-for="i in 6" :key="i" text :repeat="1" />
          </div>
          <div v-else class="hot-grid">
            <div
              v-for="(item, idx) in hotItems.slice(0, 18)"
              :key="item.id"
              class="hot-item"
              v-tv-focus
              @click="quickSearch(item.name)"
            >
              <span class="hot-rank" :class="{ top: idx < 3 }">{{ idx + 1 }}</span>
              <span class="hot-name">{{ item.name }}</span>
              <span v-if="item.score" class="hot-score">{{ item.score }}</span>
            </div>
          </div>
        </div>

        <div v-if="searched && !loading && !hasResults" class="no-result">
          <!-- NEmpty 无 #description slot,描述走默认 slot -->
          <NEmpty>
            <span class="no-result-text">未找到「{{ keyword }}」相关影片</span>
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

      <!-- 聚合搜索结果 -->
      <div v-else-if="searchMode === 'cross' && crossResults.length > 0" class="scroll-area overflow-y-auto">
        <div class="poster-grid">
          <div v-for="item in crossResults" :key="`${item.sourceId}_${item.video.id}`" class="cross-card-wrap">
            <VideoCard :film="item.video" :site-id="item.sourceId" />
            <span class="cross-source-tag">{{ item.source }}</span>
          </div>
        </div>
      </div>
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
  position: relative; /* 锚定 .suggestion-dropdown 的 absolute 定位 */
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
.history-tag.tv-focused { border-color: var(--accent) !important; }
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
.history-tag.tv-focused .tag-close { opacity: 1; }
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
.skeleton-img { display: block; width: 100%; background: var(--skeleton-bg); }
.skeleton-text { padding: 10px 12px 12px; }
.skeleton-card :deep(.n-skeleton) { background: var(--skeleton-bg); }
.loading-more {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 16px;
  margin-top: 16px;
  padding-bottom: 8px;
}
.loading-more :deep(.n-skeleton) { background: var(--skeleton-bg); }

.mode-toggle {
  display: flex;
  justify-content: center;
  margin-bottom: 4px;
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
  border-radius: 6px;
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
  left: 0;
  right: 0;
  margin-top: 4px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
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
.suggestion-item:hover, .suggestion-item.tv-focused { background: var(--bg-hover); }
.suggestion-text { font-size: 13px; color: var(--text-primary); }
.suggestion-remarks { font-size: 11px; color: var(--text-muted); max-width: 50%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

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
  border-radius: 6px;
  transition: background 0.15s;
}
.hot-item:hover, .hot-item.tv-focused { background: var(--bg-hover); }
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
