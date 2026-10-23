<script setup lang="ts">
import type { AssociationItem, CmsVideo, HotSearchItem } from '@zplayer/shared/video'
/**
 * 视频搜索页（对齐 desktop Search.vue 的搜索体验）：
 * - 聚合搜索（默认，多源时）/ 当前源搜索 双模式切换
 * - 聚合结果带源标签，点卡片带 ?site= 进详情切到正确源
 * - 搜索历史（本地持久化，可单删/清空）+ 热搜榜（电影/剧集/综艺）+ 搜索联想（300ms 防抖）
 * - 当前源模式保留 z-paging 分页加载
 */
import { createAdapter, fetchAssociations, fetchHotSearch, useFilm, useSiteStore } from '@zplayer/shared/video'
definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const siteStore = useSiteStore()
const { crossSourceSearch } = useFilm()

const keyword = ref('')
const pagingRef = ref<any>(null)
const films = ref<CmsVideo[]>([])

// ─── 搜索模式（对齐 PC：聚合/当前源，多源时才显示切换） ───
type SearchMode = 'cross' | 'single'
const searchMode = ref<SearchMode>(siteStore.enabledSites.length > 1 ? 'cross' : 'single')
const hasMultipleSources = computed(() => siteStore.enabledSites.length > 1)

// ─── 聚合搜索（一次性并发全部源，每源限 60 条 + 逐源死线，不分页） ───
interface CrossItem { source: string, sourceId: string, video: CmsVideo }
const crossResults = ref<CrossItem[]>([])
const crossLoading = ref(false)
// 请求序号：批次 B 把轮次寿命拉长到 ~10s+，旧关键词晚到的并集不得覆写新搜索（存量竞态加固）
let crossSearchSeq = 0

async function doCrossSearch(q: string) {
  const seq = ++crossSearchSeq
  searched.value = true
  crossResults.value = []
  crossLoading.value = true
  try {
    const hits = await crossSourceSearch(q)
    if (seq !== crossSearchSeq) return
    crossResults.value = hits
  }
  catch {
    if (seq !== crossSearchSeq) return
    crossResults.value = []
  }
  finally {
    if (seq === crossSearchSeq) crossLoading.value = false
  }
}

// ─── 搜索历史（uni storage 持久化，语义同 PC：最新在前、去重、上限 12） ───
const HISTORY_KEY = 'zplayer:search-history'
const HISTORY_MAX = 12
const history = ref<string[]>(loadHistory())

function loadHistory(): string[] {
  try {
    return (uni.getStorageSync(HISTORY_KEY) as string[]) || []
  }
  catch {
    return []
  }
}

function saveHistory(q: string) {
  const filtered = history.value.filter(h => h !== q)
  history.value = [q, ...filtered].slice(0, HISTORY_MAX)
  try { uni.setStorageSync(HISTORY_KEY, history.value) } catch { /* 历史写失败不影响搜索 */ }
}

function removeHistoryItem(q: string) {
  history.value = history.value.filter(h => h !== q)
  try { uni.setStorageSync(HISTORY_KEY, history.value) } catch { /* 忽略 */ }
}

function clearHistory() {
  history.value = []
  try { uni.removeStorageSync(HISTORY_KEY) } catch { /* 忽略 */ }
}

// ─── 热搜榜（电影/剧集/综艺，对齐 PC） ───
const hotItems = ref<HotSearchItem[]>([])
const hotLoading = ref(false)
const hotType = ref<number>(1) // 1:电影 2:剧集 3:综艺

async function loadHot() {
  hotLoading.value = true
  try {
    hotItems.value = await fetchHotSearch({ type: hotType.value })
  }
  catch {
    hotItems.value = []
  }
  finally {
    hotLoading.value = false
  }
}
watch(hotType, () => loadHot(), { immediate: true })

// ─── 搜索联想（300ms 防抖；wd-search @change 只在用户输入时触发，程序化赋值不误触发） ───
const suggestions = ref<AssociationItem[]>([])
const showSuggestions = ref(false)
let suggestionTimer: ReturnType<typeof setTimeout> | null = null

function onKeywordChange() {
  const q = keyword.value.trim()
  if (suggestionTimer) clearTimeout(suggestionTimer)
  if (!q) {
    suggestions.value = []
    showSuggestions.value = false
    return
  }
  suggestionTimer = setTimeout(async () => {
    try {
      suggestions.value = await fetchAssociations(q)
      showSuggestions.value = suggestions.value.length > 0
    }
    catch {
      suggestions.value = []
      showSuggestions.value = false
    }
  }, 300)
}

function selectSuggestion(kw: string) {
  keyword.value = kw
  showSuggestions.value = false
  void doSearch()
}

// ─── 搜索状态与分发 ───
const searched = ref(false)

async function doSearch() {
  const q = keyword.value.trim()
  if (!q) return
  showSuggestions.value = false
  saveHistory(q)
  if (searchMode.value === 'cross') {
    await doCrossSearch(q)
    return
  }
  searched.value = true
  await nextTick()
  pagingRef.value?.reload()
}

function quickSearch(q: string) {
  keyword.value = q
  void doSearch()
}

function switchMode(mode: SearchMode) {
  if (searchMode.value === mode) return
  searchMode.value = mode
}

// 模式切换后按新模式重搜（关键词已有时）
watch(searchMode, () => {
  if (keyword.value.trim()) void doSearch()
})

function onClear() {
  films.value = []
  crossResults.value = []
  searched.value = false
  showSuggestions.value = false
}

// ─── 当前源搜索：z-paging 分页（保持原行为） ───
const pagingStyle = computed(() => {
  const sys = uni.getSystemInfoSync()
  // 头部 + （多源时的）模式切换行高度预留
  const reserved = 52 + (hasMultipleSources.value ? 42 : 0)
  return { height: `${sys.windowHeight - reserved}px` }
})

async function queryList(pageNo: number) {
  if (!siteStore.currentSite || !keyword.value.trim()) {
    pagingRef.value?.complete([])
    return
  }
  try {
    const adapter = createAdapter(siteStore.currentSite)
    if (!adapter.capabilities.search || !adapter.search) {
      pagingRef.value?.complete([])
      return
    }
    const result = await adapter.search(keyword.value.trim(), pageNo)
    pagingRef.value?.complete(result.list)
  }
  catch {
    pagingRef.value?.complete(false)
  }
}

function goBack() {
  uni.navigateBack()
}

let pendingKeyword = ''

onLoad((options) => {
  const q = options?.keyword
  if (q) {
    keyword.value = q
    pendingKeyword = q
  }
})

// z-paging 挂载完成后才触发首次搜索（onLoad 里 nextTick 可能太早，导致带参数跳转不自动搜索）
onReady(() => {
  if (!pendingKeyword)
    return
  pendingKeyword = ''
  setTimeout(() => {
    if (keyword.value.trim())
      void doSearch()
  }, 50)
})
</script>

<template>
  <view class="search-page">
    <view class="search-header-wrap">
      <view class="search-header">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
        </view>
        <view class="search-input-wrap">
          <wd-search
            v-model="keyword"
            placeholder="搜索影片、演员..."
            @search="doSearch"
            @clear="onClear"
            @change="onKeywordChange"
          />
        </view>
      </view>

      <!-- 搜索联想 -->
      <view v-if="showSuggestions && suggestions.length" class="suggestion-panel">
        <view
          v-for="s in suggestions"
          :key="s.keyword"
          class="suggestion-item"
          @tap="selectSuggestion(s.keyword)"
        >
          <text class="suggestion-text">
            {{ s.keyword }}
          </text>
          <text v-if="s.remarks" class="suggestion-remarks">
            {{ s.remarks }}
          </text>
        </view>
      </view>
    </view>

    <!-- 模式切换：多源时显示（对齐 PC：聚合搜索为默认） -->
    <view v-if="hasMultipleSources" class="mode-toggle">
      <view class="mode-pill" :class="{ active: searchMode === 'cross' }" @tap="switchMode('cross')">
        <text>聚合搜索</text>
      </view>
      <view class="mode-pill" :class="{ active: searchMode === 'single' }" @tap="switchMode('single')">
        <text>当前源</text>
      </view>
    </view>

    <view v-if="!siteStore.enabledSites.length" class="search-empty">
      <text class="empty-text">
        请先配置数据源
      </text>
    </view>

    <!-- 未搜索：搜索历史 + 热搜榜 -->
    <view v-else-if="!searched" class="hero-area">
      <view v-if="history.length" class="history-section">
        <view class="section-header">
          <text class="section-title">
            搜索历史
          </text>
          <text class="section-action" @tap="clearHistory">
            清空
          </text>
        </view>
        <view class="history-tags">
          <view v-for="h in history" :key="h" class="history-tag" @tap="quickSearch(h)">
            <text class="history-tag-text">
              {{ h }}
            </text>
            <text class="history-tag-close" @tap.stop="removeHistoryItem(h)">
              ×
            </text>
          </view>
        </view>
      </view>
      <view v-else class="hero-hint">
        <text>输入关键词开始搜索</text>
      </view>

      <view class="hot-section">
        <view class="section-header">
          <text class="section-title">
            热搜榜
          </text>
          <view class="hot-type-pills">
            <text class="hot-type-pill" :class="{ active: hotType === 1 }" @tap="hotType = 1">
              电影
            </text>
            <text class="hot-type-pill" :class="{ active: hotType === 2 }" @tap="hotType = 2">
              剧集
            </text>
            <text class="hot-type-pill" :class="{ active: hotType === 3 }" @tap="hotType = 3">
              综艺
            </text>
          </view>
        </view>
        <view v-if="hotLoading" class="hot-loading">
          <view v-for="i in 4" :key="i" class="hot-skel" />
        </view>
        <view v-else-if="!hotItems.length" class="hot-empty">
          <text>暂无热搜</text>
        </view>
        <view v-else class="hot-grid">
          <view
            v-for="(item, idx) in hotItems.slice(0, 12)"
            :key="item.id"
            class="hot-item"
            @tap="quickSearch(item.name)"
          >
            <text class="hot-rank" :class="{ top: idx < 3 }">
              {{ idx + 1 }}
            </text>
            <text class="hot-name">
              {{ item.name }}
            </text>
            <text v-if="item.hot" class="hot-score">
              {{ item.hot }}
            </text>
          </view>
        </view>
      </view>
    </view>

    <!-- 聚合搜索结果：带源标签，点击带 site 进详情 -->
    <template v-else-if="searchMode === 'cross'">
      <view v-if="crossLoading" class="film-grid">
        <view v-for="i in 9" :key="i" class="skel-card">
          <view class="skel-img" />
          <view class="skel-line" />
          <view class="skel-line short" />
        </view>
      </view>
      <view v-else-if="crossResults.length" class="film-grid">
        <view
          v-for="item in crossResults"
          :key="`${item.sourceId}_${item.video.id}`"
          class="cross-card-wrap"
        >
          <FilmCard :film="item.video" :site-id="item.sourceId" />
          <text class="cross-source-tag">
            {{ item.source }}
          </text>
        </view>
      </view>
      <view v-else class="empty-state">
        <wd-icon name="search" size="40px" color="var(--zy-text-dim)" />
        <text class="empty-text">
          未找到相关影片
        </text>
      </view>
    </template>

    <!-- 当前源搜索：z-paging 分页 -->
    <z-paging
      v-else
      ref="pagingRef"
      v-model="films"
      :fixed="false"
      :paging-style="pagingStyle"
      :default-page-size="20"
      :auto="false"
      :refresher-enabled="true"
      :loading-more-enabled="true"
      :empty-view-enabled="false"
      @query="queryList"
    >
      <view v-if="films.length" class="film-grid">
        <FilmCard v-for="film in films" :key="film.id" :film="film" />
      </view>

      <template #empty>
        <view class="empty-state">
          <wd-icon name="search" size="40px" color="var(--zy-text-dim)" />
          <text class="empty-text">
            {{ keyword ? '未找到相关影片' : '输入关键词搜索影片' }}
          </text>
        </view>
      </template>
    </z-paging>
  </view>
</template>

<style lang="scss" scoped>
.search-page {
  min-height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

.search-header-wrap {
  position: relative;
  z-index: 10;
}

.search-header {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 56rpx 24rpx 12rpx;
  flex-shrink: 0;
}

.back-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.search-input-wrap {
  flex: 1;
}

/* === 搜索联想 === */
.suggestion-panel {
  position: absolute;
  top: 100%;
  left: 88rpx;
  right: 24rpx;
  margin-top: 4rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  box-shadow: 0 8rpx 32rpx rgba(0, 0, 0, 0.12);
  overflow: hidden;
  max-height: 480rpx;
  overflow-y: auto;
}

.suggestion-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  padding: 18rpx 28rpx;

  &:active {
    background: var(--zy-bg-card-hover);
  }
}

.suggestion-text {
  font-size: 26rpx;
  color: var(--zy-text);
  flex-shrink: 0;
}

.suggestion-remarks {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* === 模式切换 === */
.mode-toggle {
  display: flex;
  justify-content: center;
  gap: 16rpx;
  padding: 8rpx 24rpx 16rpx;
  flex-shrink: 0;
}

.mode-pill {
  padding: 10rpx 32rpx;
  border-radius: 999rpx;
  background: var(--zy-bg-card);
  font-size: 24rpx;
  color: var(--zy-text-secondary);

  &.active {
    background: var(--zy-accent);
    color: #fff;
    font-weight: 600;
  }
}

/* === Hero：历史 + 热搜 === */
.hero-area {
  padding: 16rpx 28rpx 40rpx;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20rpx;
}

.section-title {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text-secondary);
}

.section-action {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  padding: 4rpx 8rpx;
}

.history-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 16rpx;
}

.history-tag {
  display: inline-flex;
  align-items: center;
  gap: 6rpx;
  padding: 10rpx 20rpx;
  border-radius: 999rpx;
  background: var(--zy-bg-card);
  max-width: 100%;

  &:active {
    background: var(--zy-bg-card-hover);
  }
}

.history-tag-text {
  font-size: 24rpx;
  color: var(--zy-text);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.history-tag-close {
  font-size: 28rpx;
  line-height: 1;
  color: var(--zy-text-dim);
  padding-right: 2rpx;
}

.hero-hint {
  padding: 120rpx 0 40rpx;
  text-align: center;
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.hot-section {
  margin-top: 40rpx;
}

.hot-type-pills {
  display: flex;
  gap: 12rpx;
}

.hot-type-pill {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  padding: 6rpx 20rpx;
  border-radius: 999rpx;
  background: var(--zy-bg-card);

  &.active {
    background: var(--zy-accent);
    color: #fff;
    font-weight: 600;
  }
}

.hot-loading {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

.hot-skel {
  height: 44rpx;
  border-radius: 12rpx;
  background: var(--zy-bg-card-hover);
  animation: skel-pulse 1.2s ease-in-out infinite;
}

.hot-empty {
  padding: 40rpx 0;
  text-align: center;
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.hot-grid {
  display: grid;
  /* auto-fill：列数随屏宽自适应（手机 2 列不变） */
  grid-template-columns: repeat(auto-fill, minmax(300rpx, 1fr));
  gap: 4rpx 32rpx;
}

.hot-item {
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 12rpx 8rpx;
  border-radius: 12rpx;

  &:active {
    background: var(--zy-bg-card-hover);
  }
}

.hot-rank {
  width: 36rpx;
  text-align: center;
  font-size: 24rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  flex-shrink: 0;

  &.top {
    color: var(--zy-accent);
  }
}

.hot-name {
  flex: 1;
  font-size: 26rpx;
  color: var(--zy-text);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.hot-score {
  font-size: 22rpx;
  color: var(--zy-accent);
  flex-shrink: 0;
}

/* === 结果网格 === */
.film-grid {
  display: grid;
  /* auto-fill：列数随屏宽自适应（手机 3 列不变） */
  grid-template-columns: repeat(auto-fill, minmax(200rpx, 1fr));
  gap: 16rpx;
  padding: 16rpx 28rpx;
}

.cross-card-wrap {
  position: relative;
}

.cross-source-tag {
  position: absolute;
  top: 6rpx;
  right: 6rpx;
  z-index: 1;
  padding: 4rpx 12rpx;
  font-size: 18rpx;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.92);
  background: rgba(0, 0, 0, 0.65);
  border-radius: 8rpx;
  max-width: 160rpx;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* === 骨架屏（聚合搜索加载中） === */
.skel-card {
  border-radius: 16rpx;
  overflow: hidden;
  background: var(--zy-bg-card);
}

.skel-img {
  width: 100%;
  aspect-ratio: 2 / 3;
  background: var(--zy-bg-card-hover);
  animation: skel-pulse 1.2s ease-in-out infinite;
}

.skel-line {
  height: 22rpx;
  margin: 14rpx 14rpx 0;
  border-radius: 8rpx;
  background: var(--zy-bg-card-hover);
  animation: skel-pulse 1.2s ease-in-out infinite;

  &.short {
    width: 60%;
    margin-bottom: 16rpx;
  }
}

@keyframes skel-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}

/* === 空状态 === */
.search-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120rpx 0;
  gap: 20rpx;
  color: var(--zy-text-dim);
}
</style>
