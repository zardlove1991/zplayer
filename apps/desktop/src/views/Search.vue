<script setup lang="ts">
import { ref, watch, computed, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NInput, NEmpty, NSkeleton, NInfiniteScroll, NIcon, NTag } from 'naive-ui'
import { NRadioGroup, NRadioButton } from 'naive-ui'
import { SearchOutline, CloseCircle } from '@vicons/ionicons5'
import VideoCard from '@zplayer/app-core/components/VideoCard.vue'
import { useFilm, sortSearchResults, CROSS_SEARCH_MAX_TOTAL } from '@zplayer/shared/video'
import { useSource } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { fetchHotSearch, fetchAssociations } from '@zplayer/shared/video'
import type { HotSearchItem, AssociationItem, CmsVideo, SourceSearchOutcome } from '@zplayer/shared/video'
import { useInfiniteScrollGrid } from '../composables/useInfiniteScrollGrid'

defineOptions({ name: 'Search' })

const router = useRouter()
const route = useRoute()
const { search, crossSourceSearch, retrySourceSearch } = useFilm()
const { currentAdapter } = useSource()
const siteStore = useSiteStore()

const keyword = ref('')
const searched = ref(false)
const searchMode = ref<'single' | 'cross'>('cross')
const crossResults = ref<{ source: string, sourceId: string, video: CmsVideo }[]>([])
const hasMultipleSources = computed(() => siteStore.enabledSites.length > 1)

// ─── 聚合搜索渐进渲染（批次 B）：逐源死线 + 上屏即渲染 + 状态条 + 失败源重试 ───
interface SourceChip {
  siteId: string
  siteName: string
  status: 'pending' | 'ok' | 'failed'
  timedOut?: boolean
  count: number
  error?: string
  /** 该源当前列表批次来自一次成功交付（主轮或重试）：主轮终值到达时保护重试成果（审查 R1） */
  deliveredOk?: boolean
}
const sourceChips = ref<SourceChip[]>([])
const resultsTruncated = ref(false)
const retryingSiteId = ref<string | null>(null)
// 换关键词/卸载时 abort 上一轮；每个轮次一个新 controller，兼作代际 token（审查 B1/R2：
// 旧轮 abort 后的返回值/晚到的重试批次都拿它校验，防止覆写新搜索状态）
let crossAbort: AbortController | null = null
/** 本轮查询词：渐进 merge 的排序口径用轮次词，而非输入框实时值（审查 S2） */
let crossQuery = ''
/** 主轮 onSummary 的终态 outcomes（R1 判断「重试成功的源在主轮里是否失败」） */
let lastSummaryOutcomes: SourceSearchOutcome[] = []

function applySourceOutcome(outcome: SourceSearchOutcome) {
  // 渐进 merge：该源旧批次整体替换为新批次，再全量重排（≤300 条排序开销可忽略；
  // 与引擎终值同一排序口径，最终覆盖时不闪变）
  const kept = crossResults.value.filter(h => h.sourceId !== outcome.siteId)
  crossResults.value = sortSearchResults(kept.concat(outcome.list), crossQuery).slice(0, CROSS_SEARCH_MAX_TOTAL)
  const chip = sourceChips.value.find(c => c.siteId === outcome.siteId)
  if (chip) {
    chip.status = outcome.ok ? 'ok' : 'failed'
    chip.timedOut = outcome.timedOut
    chip.count = outcome.list.length
    chip.error = outcome.error
    if (outcome.ok) chip.deliveredOk = true
  }
}

const crossReadyCount = computed(() => sourceChips.value.filter(c => c.status !== 'pending').length)
const crossFailedChips = computed(() => sourceChips.value.filter(c => c.status === 'failed'))
const showCrossStatus = computed(() => searched.value && searchMode.value === 'cross' && sourceChips.value.length > 0)

async function retrySource(siteId: string) {
  const q = crossQuery || keyword.value.trim()
  if (!q || retryingSiteId.value) return
  retryingSiteId.value = siteId
  const round = crossAbort // 代际：重试慢源期间用户换词则丢弃结果（审查 R2）
  const chip = sourceChips.value.find(c => c.siteId === siteId)
  if (chip) chip.status = 'pending'
  try {
    const outcome = await retrySourceSearch(siteId, q)
    if (outcome && crossAbort === round) applySourceOutcome(outcome)
  }
  finally {
    retryingSiteId.value = null
  }
}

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
  saveHistory(q)
  crossResults.value = []
  // B2：切聚合模式时清掉旧单源结果，防 v-else-if 分支链被旧列表遮蔽（TV 同款）
  results.value = []
  hasMore.value = false
  resultsTruncated.value = false
  // abort 上一轮并换新代际 token：旧轮的 onSource 批次停发，返回值/finally 也不再落屏（审查 B1）
  crossAbort?.abort()
  const round = new AbortController()
  crossAbort = round
  crossQuery = q
  lastSummaryOutcomes = []
  const snapshot = siteStore.enabledSites
  sourceChips.value = snapshot.map(s => ({ siteId: s.id, siteName: s.name, status: 'pending', count: 0 }))
  loading.value = true
  try {
    // 渐进回调驱动上屏；最终 await 值与渐进状态同口径（同排序同截断），覆盖不闪变
    const final = await crossSourceSearch(q, {
      signal: round.signal,
      onSource: applySourceOutcome,
      onSummary: (s) => {
        resultsTruncated.value = s.truncated
        lastSummaryOutcomes = s.outcomes
      },
    })
    // B1：abort 同步 resolve 旧轮的 await 续体——换词后落在这里的是旧关键词快照，直接丢弃
    if (crossAbort !== round) return
    // R1：重试已成功、但主轮终态仍失败的源，终值里是空批——保留重试成果不被整体覆盖
    const keepSites = new Set(
      sourceChips.value
        .filter(c => c.deliveredOk && !lastSummaryOutcomes.find(o => o.siteId === c.siteId)?.ok)
        .map(c => c.siteId),
    )
    if (keepSites.size) {
      const kept = crossResults.value.filter(h => keepSites.has(h.sourceId))
      const rest = final.filter(h => !keepSites.has(h.sourceId))
      crossResults.value = sortSearchResults(rest.concat(kept), q).slice(0, CROSS_SEARCH_MAX_TOTAL)
    }
    else {
      crossResults.value = final
    }
  }
  catch {
    if (crossAbort === round) crossResults.value = []
  }
  finally {
    if (crossAbort === round) loading.value = false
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
  crossAbort?.abort()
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

    <!-- 聚合搜索状态条（批次 B）：已就绪进度 + 失败/超时源可点重试 + 截断提示 -->
    <div v-if="showCrossStatus" class="cross-status">
      <span class="status-text">
        {{ crossReadyCount }}/{{ sourceChips.length }} 源就绪<template v-if="loading">…</template>
      </span>
      <button
        v-for="chip in crossFailedChips"
        :key="chip.siteId"
        class="retry-chip"
        :title="chip.error || ''"
        @click="retrySource(chip.siteId)"
      >
        {{ chip.siteName }}·{{ chip.timedOut ? '超时' : '失败' }}{{ retryingSiteId === chip.siteId ? '…' : '↻' }}
      </button>
      <span v-if="resultsTruncated" class="status-truncated">结果较多，仅显示前 {{ CROSS_SEARCH_MAX_TOTAL }} 条</span>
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
      <!-- 首屏骨架屏（聚合模式渐进渲染期间已有批次时不显示，避免闪骨架） -->
      <div v-if="loading && (searchMode === 'single' ? !results.length : !crossResults.length)" class="scroll-area">
        <div class="poster-grid">
          <div v-for="i in SKELETON_COUNT" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" style="padding-bottom: 150%;" class="skeleton-img" />
            <n-skeleton animated text :repeat="2" class="skeleton-text" />
          </div>
        </div>
      </div>

      <!-- 无限滚动结果（single 模式专属；cross 模式防旧单源列表遮蔽聚合结果——审查 B2） -->
      <n-infinite-scroll
        v-else-if="searchMode === 'single' && results.length > 0"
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

/* === 聚合搜索状态条（批次 B）=== */
.cross-status {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
  padding: 2px 0 10px;
}
.status-text {
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.retry-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 10px;
  font-size: 11px;
  color: var(--warning);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 999px;
  cursor: pointer;
  max-width: 160px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  transition: border-color 0.15s;
}
.retry-chip:hover { border-color: var(--accent); }
.status-truncated {
  font-size: 11px;
  color: var(--text-muted);
}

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
