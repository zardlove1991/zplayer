<script setup lang="ts">
import type { MergedSearchResult } from '@zplayer/shared/novel'
/**
 * Novel Search Page
 *
 * Cross-site aggregated search with:
 *   - Search history (localStorage)
 *   - Hot search words (追书神器 API)
 *   - Result cards with cover, author, description, multi-source badges
 */
import { aggregatedSearch, normalizeNovelStatus, setBookHandoff } from '@zplayer/shared/novel'
import { proxyResourceUrl } from '@/api/http'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// ─── Search state ───────────────────────────────────────────

const keyword = ref('')
const loading = ref(false)
const results = ref<MergedSearchResult[]>([])
const searched = ref(false)

// ─── Search history ─────────────────────────────────────────

const HISTORY_KEY = '__novel_search_history__'
const MAX_HISTORY = 20
const searchHistory = ref<string[]>([])

function loadHistory() {
  try {
    const raw = uni.getStorageSync(HISTORY_KEY)
    if (raw) searchHistory.value = JSON.parse(raw)
  }
  catch {}
}

function saveHistory(word: string) {
  const q = word.trim()
  if (!q) return
  const idx = searchHistory.value.indexOf(q)
  if (idx > -1) searchHistory.value.splice(idx, 1)
  searchHistory.value.unshift(q)
  if (searchHistory.value.length > MAX_HISTORY) searchHistory.value.splice(MAX_HISTORY)
  uni.setStorageSync(HISTORY_KEY, JSON.stringify(searchHistory.value))
}

function removeHistory(index: number) {
  searchHistory.value.splice(index, 1)
  uni.setStorageSync(HISTORY_KEY, JSON.stringify(searchHistory.value))
}

function clearHistory() {
  searchHistory.value = []
  uni.removeStorageSync(HISTORY_KEY)
}

function tapHistory(word: string) {
  keyword.value = word
  onSearch()
}

// ─── Hot words ──────────────────────────────────────────────

const hotWords = ref<string[]>([])

async function loadHotWords() {
  // Hot words source (zhuishushenqi) is no longer available.
  // Will be replaced when a new source is integrated.
}

// ─── Search ─────────────────────────────────────────────────

async function onSearch() {
  const q = keyword.value.trim()
  if (!q) return

  loading.value = true
  searched.value = true
  saveHistory(q)

  try {
    const resp = await aggregatedSearch(q)
    results.value = resp.results
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '搜索失败', icon: 'none' })
  }
  finally {
    loading.value = false
  }
}

function goDetail(result: MergedSearchResult) {
  // 整本书对象（含跨源候选 sources）交接给详情页：换源列表零延迟上屏。
  // 修复：旧移动端搜索→详情漏写 handoff（桌面搜索页同语义），导致详情页
  // sources.length<=1 直接 return，换源入口静默隐藏。
  setBookHandoff(result)
  const params = [
    `site=${result.preferredSite}`,
    `bookId=${encodeURIComponent(result.primary.bookId)}`,
    `title=${encodeURIComponent(result.title || '')}`,
    `author=${encodeURIComponent(result.author || '')}`,
  ].join('&')
  uni.navigateTo({ url: `/pages-sub/novel-detail/index?${params}` })
}

function goBack() {
  const pages = getCurrentPages()
  if (pages.length > 1) {
    uni.navigateBack()
  }
  else {
    uni.switchTab({ url: '/pages/my/index' })
  }
}

// ─── Lifecycle ──────────────────────────────────────────────

onLoad(() => {
  loadHistory()
  loadHotWords()
})
</script>

<template>
  <view class="search-page">
    <!-- Header -->
    <view class="search-header" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
        </view>
        <view class="search-input-wrap">
          <wd-search
            v-model="keyword"
            placeholder="搜索小说..."
            @search="onSearch"
            @clear="searched = false; results = []"
          />
        </view>
      </view>
    </view>

    <!-- Skeleton -->
    <view v-if="loading" class="results-list" style="padding: 24rpx;">
      <view v-for="i in 5" :key="`sk${ i}`" class="result-card" style="opacity: 0.8;">
        <view class="nv-skel result-cover" />
        <view class="result-info">
          <view class="nv-skel" style="width: 50%; height: 32rpx; margin-bottom: 12rpx;" />
          <view class="nv-skel" style="width: 30%; height: 24rpx; margin-bottom: 16rpx;" />
          <view class="nv-skel" style="width: 90%; height: 24rpx; margin-bottom: 8rpx;" />
          <view class="nv-skel" style="width: 70%; height: 24rpx;" />
        </view>
      </view>
    </view>

    <!-- Results -->
    <scroll-view v-else-if="results.length" scroll-y class="results-scroll">
      <view class="results-list">
        <view
          v-for="item in results"
          :key="item.key"
          class="result-card"
          @tap="goDetail(item)"
        >
          <view
            v-if="item.coverUrl"
            class="result-cover"
            :style="{ backgroundImage: `url(${proxyResourceUrl(item.coverUrl)})` }"
          />
          <view v-else class="result-cover result-cover-placeholder">
            <wd-icon name="read" size="32px" color="var(--zy-text-dim)" />
          </view>
          <view class="result-info">
            <text class="result-title">
              {{ item.title }}
            </text>
            <text class="result-author">
              {{ item.author || '未知作者' }}
            </text>
            <text v-if="item.description" class="result-desc">
              {{ item.description }}
            </text>
            <view class="result-meta">
              <text v-if="item.status" class="result-status" :class="{ 'result-status--ongoing': normalizeNovelStatus(item.status) === 'ongoing' }">
                {{ item.status }}
              </text>
              <text class="result-site-badge">
                {{ item.preferredSite }}
              </text>
              <text v-if="item.sourceCount > 1" class="result-sources">
                +{{ item.sourceCount - 1 }} 源
              </text>
              <text v-if="item.latestChapter" class="result-latest">
                {{ item.latestChapter }}
              </text>
            </view>
          </view>
        </view>
      </view>
    </scroll-view>

    <!-- Empty result -->
    <view v-else-if="searched" class="empty-state">
      <wd-icon name="search" size="48px" color="var(--zy-text-dim)" />
      <text class="empty-text">
        未找到相关小说
      </text>
    </view>

    <!-- Initial: history + hot words -->
    <scroll-view v-else scroll-y class="initial-scroll">
      <!-- Search history -->
      <view v-if="searchHistory.length" class="tag-section">
        <view class="tag-header">
          <text class="tag-title">
            搜索历史
          </text>
          <wd-icon name="delete" size="16px" color="var(--zy-text-dim)" @click="clearHistory" />
        </view>
        <view class="tag-list">
          <view
            v-for="(word, i) in searchHistory"
            :key="i"
            class="tag-item"
            @tap="tapHistory(word)"
          >
            <text class="tag-text">
              {{ word }}
            </text>
            <view class="tag-del" @tap.stop="removeHistory(i)">
              <wd-icon name="close" size="10px" color="var(--zy-text-dim)" />
            </view>
          </view>
        </view>
      </view>

      <!-- Hot words -->
      <view v-if="hotWords.length" class="tag-section">
        <view class="tag-header">
          <text class="tag-title">
            热门搜索
          </text>
        </view>
        <view class="tag-list">
          <view
            v-for="(word, i) in hotWords"
            :key="i"
            class="tag-item tag-hot"
            @tap="tapHistory(word)"
          >
            <text class="tag-rank" :class="{ 'rank-top': i < 3 }">
              {{ i + 1 }}
            </text>
            <text class="tag-text">
              {{ word }}
            </text>
          </view>
        </view>
      </view>

      <!-- Nothing at all -->
      <view v-if="!searchHistory.length && !hotWords.length" class="empty-state">
        <wd-icon name="note" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">
          搜索小说，跨站聚合结果
        </text>
      </view>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.search-page {
  height: 100vh;
  overflow: hidden;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

.search-header {
  flex-shrink: 0;
  background: var(--zy-bg);
}

.header-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 12rpx 24rpx 12rpx;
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

/* Results */
.results-scroll {
  flex: 1;
  overflow: hidden;
}

.results-list {
  padding: 12rpx 24rpx;
}

.result-card {
  display: flex;
  gap: 24rpx;
  padding: 24rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  border: 1rpx solid var(--zy-border);
  margin-bottom: 16rpx;

  &:active {
    transform: scale(0.98);
    background: var(--zy-bg-card-hover, rgba(0, 0, 0, 0.02));
  }
}

.result-cover {
  width: 120rpx;
  height: 160rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.result-cover-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-border);
}

.result-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.result-title {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result-author {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.result-desc {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.result-meta {
  display: flex;
  align-items: center;
  gap: 12rpx;
  margin-top: 4rpx;
}

.result-site-badge {
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--wot-color-theme-rgb), 0.08);
  padding: 4rpx 12rpx;
  border-radius: 6rpx;
}

.result-status {
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  padding: 4rpx 12rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 6rpx;
}

/* 连载中：绿色语义色 */
.result-status--ongoing {
  color: #3fbf7f;
  border-color: rgba(63, 191, 127, 0.45);
}

.result-sources {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

.result-latest {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Empty */
.empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20rpx;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* Initial scroll */
.initial-scroll {
  flex: 1;
  overflow: hidden;
}

.tag-section {
  padding: 24rpx 36rpx;
}

.tag-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16rpx;
}

.tag-title {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 16rpx;
}

.tag-item {
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 12rpx 24rpx;
  background: var(--zy-bg-card);
  border-radius: 28rpx;
  border: 1rpx solid var(--zy-border);
  max-width: 100%;

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.06);
  }
}

.tag-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 280rpx;
}

.tag-del {
  padding: 4rpx;
}

.tag-hot {
  padding: 12rpx 20rpx;
}

.tag-rank {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  font-weight: 600;
  min-width: 28rpx;
  text-align: center;

  &.rank-top {
    color: var(--zy-accent);
  }
}
</style>
