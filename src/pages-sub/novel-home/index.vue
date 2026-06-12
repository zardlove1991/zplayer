<script setup lang="ts">
/**
 * Novel Home Page
 *
 * Three-tab layout: 发现 / 书架 / 历史
 *
 * 发现: Rankings by gender + category browsing
 * 书架: Grid of saved books with groups, pin, import/export
 * 历史: Reading history with swipe-to-delete
 */
import type { NovelSearchResult } from '@/adapters/novel/types'
import { useNovelBookshelfStore, type BookshelfItem } from '@/stores/novel-bookshelf'
import { useNovelHistoryStore } from '@/stores/novel-history'
import { proxyResourceUrl } from '@/api/http'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const bookshelfStore = useNovelBookshelfStore()
const historyStore = useNovelHistoryStore()
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// ─── Tab state ──────────────────────────────────────────────

const currentTab = ref<'discover' | 'shelf' | 'history'>('discover')

// ─── Search shortcut ────────────────────────────────────────

function goToSearch() {
  uni.navigateTo({ url: '/pages-sub/novel-search/index' })
}

function goBack() {
  uni.navigateBack()
}

// ═══════════════════════════════════════════════════════════
// DISCOVER TAB
// ═══════════════════════════════════════════════════════════

const gender = ref<'male' | 'female'>('male')
const rankingsLoading = ref(false)

interface RankingItem {
  id: string
  title: string
  books: NovelSearchResult[]
}

const rankingTabs = ref<{ name: string; key: string }[]>([
  { name: '小说热搜', key: 'hot' },
  { name: '好评榜', key: 'good' },
  { name: '飙升榜', key: 'up' },
  { name: '新书榜', key: 'new' },
])
const currentRankingTab = ref(0)
const rankingData = ref<Record<string, Record<string, NovelSearchResult[]>>>({})

async function loadRankings() {
  // Rankings data source (zhuishushenqi) is no longer available.
  // Will be replaced when a new ranking source is integrated.
  rankingsLoading.value = false
}

const currentRankingBooks = computed(() => {
  const key = rankingTabs.value[currentRankingTab.value]?.key
  return rankingData.value[gender.value]?.[key] || []
})

function goToDetail(result: NovelSearchResult) {
  uni.navigateTo({
    url: `/pages-sub/novel-detail/index?site=${result.site}&bookId=${encodeURIComponent(result.bookId)}`,
  })
}

function goToSearchWithKeyword(keyword: string) {
  uni.navigateTo({ url: `/pages-sub/novel-search/index?keyword=${encodeURIComponent(keyword)}` })
}

// ═══════════════════════════════════════════════════════════
// SHELF TAB
// ═══════════════════════════════════════════════════════════

const shelfList = computed(() => {
  return [...bookshelfStore.books].sort((a, b) => {
    // Pinned first, then by addedAt desc
    return b.addedAt - a.addedAt
  })
})

function goToBookDetail(item: BookshelfItem) {
  uni.navigateTo({
    url: `/pages-sub/novel-detail/index?site=${item.site}&bookId=${encodeURIComponent(item.bookId)}`,
  })
}

function removeBook(item: BookshelfItem) {
  uni.showModal({
    title: '提示',
    content: `确定将《${item.title}》从书架移除？`,
    success: (res) => {
      if (res.confirm) bookshelfStore.removeBook(item.site, item.bookId)
    },
  })
}

function importBookshelf() {
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async (e: any) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      const data = JSON.parse(text)
      if (Array.isArray(data)) {
        data.forEach((item: any) => {
          if (item.site && item.bookId && item.title) {
            bookshelfStore.addBook({
              site: item.site,
              bookId: item.bookId,
              title: item.title,
              author: item.author || '',
              description: item.description,
              coverUrl: item.coverUrl,
              latestChapter: item.latestChapter,
              sourceUrl: item.sourceUrl,
            })
          }
        })
        uni.showToast({ title: `导入 ${data.length} 本书`, icon: 'success' })
      }
    }
    catch {
      uni.showToast({ title: '导入失败', icon: 'none' })
    }
  }
  input.click()
  // #endif

  // #ifdef APP-PLUS
  uni.chooseFile({
    count: 1,
    extension: ['.json'],
    success: (res) => {
      // File reading on APP is limited; show placeholder
      uni.showToast({ title: 'APP端导入开发中', icon: 'none' })
    },
  })
  // #endif
}

function exportBookshelf() {
  const data = JSON.stringify(bookshelfStore.books, null, 2)
  // #ifdef H5
  const blob = new Blob([data], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `novel-bookshelf-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
  // #endif

  // #ifdef APP-PLUS
  uni.setClipboardData({
    data,
    success: () => uni.showToast({ title: '已复制到剪贴板', icon: 'success' }),
  })
  // #endif
}

// ═══════════════════════════════════════════════════════════
// HISTORY TAB
// ═══════════════════════════════════════════════════════════

function continueReading(item: any) {
  uni.setStorageSync('__novel_catalog_chapters__', JSON.stringify([]))
  uni.navigateTo({
    url: `/pages-sub/novel-reader/index?site=${item.site}&bookId=${encodeURIComponent(item.bookId)}&chapter=${item.chapterIndex}`,
  })
}

function deleteHistory(index: number) {
  const item = historyStore.history[index]
  if (item) {
    historyStore.removeHistory(item.site, item.bookId)
  }
}

function clearAllHistory() {
  uni.showModal({
    title: '提示',
    content: '确定清空所有阅读历史？',
    success: (res) => {
      if (res.confirm) historyStore.clearHistory()
    },
  })
}

// ─── Lifecycle ──────────────────────────────────────────────

onLoad(() => {
  loadRankings()
})
</script>

<template>
  <view class="home-page">
    <!-- Header -->
    <view class="home-header" :style="{ paddingTop: statusBarHeight + 'px' }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
        <view class="search-trigger" @tap="goToSearch">
          <wd-icon name="search" size="16px" color="var(--zy-text-dim)" />
          <text class="search-placeholder">搜索小说...</text>
        </view>
      </view>

      <!-- Tab bar -->
      <view class="home-tabs">
        <view
          v-for="tab in ([
            { key: 'discover', label: '发现' },
            { key: 'shelf', label: '书架' },
            { key: 'history', label: '历史' },
          ] as const)"
          :key="tab.key"
          class="home-tab"
          :class="{ active: currentTab === tab.key }"
          @tap="currentTab = tab.key"
        >
          <text>{{ tab.label }}</text>
          <text v-if="tab.key === 'shelf' && bookshelfStore.bookCount" class="tab-badge">
            {{ bookshelfStore.bookCount }}
          </text>
        </view>
      </view>
    </view>

    <!-- ═══ DISCOVER TAB ═══ -->
    <scroll-view v-show="currentTab === 'discover'" scroll-y class="tab-content">
      <!-- Gender switch -->
      <view class="gender-bar">
        <view
          class="gender-btn"
          :class="{ active: gender === 'male' }"
          @tap="gender = 'male'"
        >男生</view>
        <view
          class="gender-btn"
          :class="{ active: gender === 'female' }"
          @tap="gender = 'female'"
        >女生</view>
      </view>

      <!-- Ranking tabs -->
      <view class="ranking-tabs">
        <view
          v-for="(rt, ri) in rankingTabs"
          :key="rt.key"
          class="ranking-tab"
          :class="{ active: currentRankingTab === ri }"
          @tap="currentRankingTab = ri"
        >{{ rt.name }}</view>
      </view>

      <!-- Loading -->
      <view v-if="rankingsLoading" class="loading-area">
        <wd-loading />
      </view>

      <!-- Ranking books -->
      <view v-else class="ranking-books">
        <view
          v-for="(book, bi) in currentRankingBooks.slice(0, 20)"
          :key="bi"
          class="ranking-item"
          @tap="goToDetail(book)"
        >
          <view
            v-if="book.coverUrl"
            class="rank-cover"
            :style="{ backgroundImage: `url(${proxyResourceUrl(book.coverUrl)})` }"
          />
          <view v-else class="rank-cover rank-cover-empty">
            <text class="rank-index">{{ bi + 1 }}</text>
          </view>
          <view class="rank-info">
            <text class="rank-title">{{ book.title }}</text>
            <text class="rank-author">{{ book.author }}</text>
            <text v-if="book.description" class="rank-desc">{{ book.description }}</text>
          </view>
        </view>
        <view v-if="!currentRankingBooks.length && !rankingsLoading" class="empty-area">
          <text class="empty-text">暂无排行榜数据</text>
        </view>
      </view>
    </scroll-view>

    <!-- ═══ SHELF TAB ═══ -->
    <scroll-view v-show="currentTab === 'shelf'" scroll-y class="tab-content">
      <!-- Shelf actions -->
      <view class="shelf-actions">
        <view class="shelf-action-btn" @tap="importBookshelf">
          <wd-icon name="upload" size="16px" color="var(--zy-accent)" />
          <text class="shelf-action-text">导入</text>
        </view>
        <view class="shelf-action-btn" @tap="exportBookshelf">
          <wd-icon name="download" size="16px" color="var(--zy-accent)" />
          <text class="shelf-action-text">导出</text>
        </view>
      </view>

      <!-- Book grid -->
      <view v-if="shelfList.length" class="shelf-grid">
        <view
          v-for="item in shelfList"
          :key="item.id"
          class="shelf-item"
          @tap="goToBookDetail(item)"
          @longpress="removeBook(item)"
        >
          <view
            v-if="item.coverUrl"
            class="shelf-cover"
            :style="{ backgroundImage: `url(${proxyResourceUrl(item.coverUrl)})` }"
          />
          <view v-else class="shelf-cover shelf-cover-empty">
            <wd-icon name="read" size="32px" color="var(--zy-text-dim)" />
          </view>
          <text class="shelf-title">{{ item.title }}</text>
          <text v-if="item.latestChapter" class="shelf-latest">{{ item.latestChapter }}</text>
        </view>
      </view>

      <!-- Empty -->
      <view v-else class="empty-area" style="padding-top: 120rpx;">
        <wd-icon name="star" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">书架空空如也</text>
        <text class="empty-hint">去发现页添加喜欢的小说吧</text>
      </view>
    </scroll-view>

    <!-- ═══ HISTORY TAB ═══ -->
    <scroll-view v-show="currentTab === 'history'" scroll-y class="tab-content">
      <!-- Clear all -->
      <view v-if="historyStore.history.length" class="history-header">
        <text class="history-count">{{ historyStore.historyCount }} 条记录</text>
        <view class="clear-btn" @tap="clearAllHistory">
          <text class="clear-text">清空</text>
        </view>
      </view>

      <view v-if="historyStore.history.length" class="history-list">
        <wd-swipe-action v-for="(item, i) in historyStore.history" :key="item.id">
          <view class="history-item" @tap="continueReading(item)">
            <view
              v-if="item.coverUrl"
              class="history-cover"
              :style="{ backgroundImage: `url(${proxyResourceUrl(item.coverUrl)})` }"
            />
            <view v-else class="history-cover history-cover-empty">
              <wd-icon name="read" size="24px" color="var(--zy-text-dim)" />
            </view>
            <view class="history-info">
              <text class="history-title">{{ item.title }}</text>
              <text class="history-chapter">读到：{{ item.chapterTitle }}</text>
              <text class="history-time">{{ new Date(item.updatedAt).toLocaleDateString() }}</text>
            </view>
          </view>
          <template #right>
            <view class="swipe-del" @tap="deleteHistory(i)">
              <text class="swipe-del-text">删除</text>
            </view>
          </template>
        </wd-swipe-action>
      </view>

      <!-- Empty -->
      <view v-else class="empty-area" style="padding-top: 120rpx;">
        <wd-icon name="time" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">暂无阅读历史</text>
      </view>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.home-page {
  height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* Header */
.home-header {
  flex-shrink: 0;
  background: var(--zy-bg);
  border-bottom: 1rpx solid var(--zy-border);
}

.header-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 12rpx 24rpx;
}

.back-btn {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.search-trigger {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 16rpx 24rpx;
  background: var(--zy-bg-card);
  border-radius: 36rpx;
  border: 1rpx solid var(--zy-border);
}

.search-placeholder {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* Tabs */
.home-tabs {
  display: flex;
  padding: 0 24rpx;
  gap: 40rpx;
}

.home-tab {
  position: relative;
  padding: 20rpx 0;
  font-size: 30rpx;
  color: var(--zy-text-secondary);
  display: flex;
  align-items: center;
  gap: 8rpx;

  &.active {
    color: var(--zy-text);
    font-weight: 600;

    &::after {
      content: '';
      position: absolute;
      bottom: 0;
      left: 20%;
      width: 60%;
      height: 4rpx;
      background: var(--zy-accent);
      border-radius: 2rpx;
    }
  }
}

.tab-badge {
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--wot-color-theme-rgb), 0.1);
  padding: 2rpx 10rpx;
  border-radius: 16rpx;
  font-weight: 400;
}

/* Tab content */
.tab-content {
  flex: 1;
  overflow: hidden;
}

/* Gender switch */
.gender-bar {
  display: flex;
  padding: 24rpx 36rpx 12rpx;
  gap: 32rpx;
}

.gender-btn {
  font-size: 28rpx;
  color: var(--zy-text-secondary);
  padding: 4rpx 0;

  &.active {
    color: var(--zy-text);
    font-weight: 600;
    font-size: 32rpx;
  }
}

/* Ranking tabs */
.ranking-tabs {
  display: flex;
  padding: 0 36rpx 16rpx;
  gap: 24rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.ranking-tab {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  padding: 8rpx 0;
  position: relative;

  &.active {
    color: var(--zy-accent);
    font-weight: 500;
  }
}

.loading-area {
  padding: 80rpx 0;
  display: flex;
  justify-content: center;
}

/* Ranking items */
.ranking-books {
  padding: 16rpx 24rpx;
}

.ranking-item {
  display: flex;
  gap: 20rpx;
  padding: 16rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:active { background: rgba(var(--wot-color-theme-rgb), 0.04); }
}

.rank-cover {
  width: 100rpx;
  height: 140rpx;
  border-radius: 10rpx;
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.rank-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
}

.rank-index {
  font-size: 28rpx;
  font-weight: 700;
  color: var(--zy-accent);
}

.rank-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-around;
  min-width: 0;
}

.rank-title {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rank-author {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.rank-desc {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Shelf */
.shelf-actions {
  display: flex;
  gap: 24rpx;
  padding: 20rpx 36rpx;
  justify-content: flex-end;
}

.shelf-action-btn {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 20rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;
}

.shelf-action-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.shelf-grid {
  display: flex;
  flex-wrap: wrap;
  padding: 0 20rpx 32rpx;
  gap: 20rpx;
}

.shelf-item {
  width: calc(25% - 15rpx);
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}

.shelf-cover {
  width: 100%;
  height: 0;
  padding-bottom: 140%;
  border-radius: 12rpx;
  background-size: cover;
  background-position: center;
  position: relative;
}

.shelf-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
}

.shelf-title {
  font-size: 22rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shelf-latest {
  font-size: 18rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* History */
.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 36rpx;
}

.history-count {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.clear-btn {
  padding: 8rpx 16rpx;
}

.clear-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.history-list {
  padding: 0 24rpx;
}

.history-item {
  display: flex;
  gap: 20rpx;
  padding: 20rpx 12rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.history-cover {
  width: 80rpx;
  height: 112rpx;
  border-radius: 8rpx;
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.history-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
}

.history-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
  justify-content: center;
}

.history-title {
  font-size: 28rpx;
  color: var(--zy-text);
  font-weight: 500;
}

.history-chapter {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.history-time {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

.swipe-del {
  display: flex;
  align-items: center;
  justify-content: center;
  background: #e74c3c;
  padding: 0 32rpx;
  border-radius: 0 12rpx 12rpx 0;
}

.swipe-del-text {
  color: #fff;
  font-size: 26rpx;
}

/* Common */
.empty-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding: 60rpx 0;
}

.empty-text {
  font-size: 28rpx;
  color: var(--zy-text-dim);
}

.empty-hint {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  opacity: 0.6;
}
</style>
