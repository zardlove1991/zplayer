<script setup lang="ts">
import type {ComicBookshelfItem, ComicHistoryItem} from '@zplayer/shared/comic';
import {
  
  
  useComicBookshelfStore,
  useComicHistoryStore
} from '@zplayer/shared/comic'
/**
 * 漫画书架 + 阅读历史（移动端，APP 安卓重点）
 *
 * 单页双 tab：
 *   - 书架：ComicCard 网格，点击进详情，长按或右上角 ✕ 移出书架
 *   - 历史：最近阅读列表（继续阅读 / 章节名 / 进度），点击继续阅读，右上角 ✕ 删除
 * 数据来自 shared comic store（跨端同 schema，pinia persist 本地持久化）。
 */
import { proxyResourceUrl } from '@/api/http'
import { scheduleDataSync } from '@/utils/webdav'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const bookshelfStore = useComicBookshelfStore()
const historyStore = useComicHistoryStore()
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

const activeTab = ref<'shelf' | 'history'>('shelf')

onLoad((options) => {
  if (options?.tab === 'history') activeTab.value = 'history'
})

// ─── 工具 ────────────────────────────────────────────────────

function coverStyle(url?: string) {
  // 沿用 FilmCard 模式：CSS background-image 走 webview 渲染路径，APP 安卓行为一致
  return url ? { backgroundImage: `url(${proxyResourceUrl(url)})` } : {}
}

function formatTime(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function formatProgress(item: ComicHistoryItem): string {
  const p = item.chapterProgressMap?.[item.chapterId]?.progress ?? 0
  const pct = Math.round(p * 100)
  return pct > 0 ? `已读 ${pct}%` : '未开始'
}

// ─── 导航 ────────────────────────────────────────────────────

function goBack() {
  uni.navigateBack()
}

function goDetail(item: ComicBookshelfItem) {
  const params = [
    `site=${encodeURIComponent(item.site)}`,
    `bookId=${encodeURIComponent(item.bookId)}`,
    `title=${encodeURIComponent(item.title || '')}`,
    `authors=${encodeURIComponent(item.authors?.join(' / ') || '')}`,
  ].join('&')
  uni.navigateTo({ url: `/pages-sub/comic-detail/index?${params}` })
}

function goReader(item: ComicHistoryItem) {
  const params = [
    `site=${encodeURIComponent(item.site)}`,
    `bookId=${encodeURIComponent(item.bookId)}`,
    `chapterId=${encodeURIComponent(item.chapterId)}`,
    `title=${encodeURIComponent(item.title || '')}`,
    `authors=${encodeURIComponent(item.authors?.join(' / ') || '')}`,
    `coverUrl=${encodeURIComponent(item.coverUrl || '')}`,
    `lastChapter=${encodeURIComponent(item.lastChapter || '')}`,
  ].join('&')
  uni.navigateTo({ url: `/pages-sub/comic-reader/index?${params}` })
}

// ─── 书架操作 ────────────────────────────────────────────────

function removeBook(item: ComicBookshelfItem) {
  bookshelfStore.removeBook(item.site, item.bookId)
  scheduleDataSync()
  uni.showToast({ title: '已移出书架', icon: 'none' })
}

function clearShelf() {
  const count = bookshelfStore.books.length
  uni.showModal({
    title: '清空书架',
    content: `确定清空 ${count} 本漫画吗？`,
    confirmColor: '#e5484d',
    success: (res) => {
      if (res.confirm) {
        bookshelfStore.clearAll()
        scheduleDataSync()
        uni.showToast({ title: '已清空', icon: 'none' })
      }
    },
  })
}

// ─── 历史操作 ────────────────────────────────────────────────

function removeHistory(item: ComicHistoryItem) {
  historyStore.removeHistory(item.site, item.bookId)
  scheduleDataSync()
  uni.showToast({ title: '已删除记录', icon: 'none' })
}

function clearHistory() {
  const count = historyStore.history.length
  uni.showModal({
    title: '清空历史',
    content: `确定清空 ${count} 条阅读记录吗？`,
    confirmColor: '#e5484d',
    success: (res) => {
      if (res.confirm) {
        historyStore.clearHistory()
        scheduleDataSync()
        uni.showToast({ title: '已清空', icon: 'none' })
      }
    },
  })
}
</script>

<template>
  <view class="shelf-page">
    <!-- 顶栏 -->
    <view class="nav" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
      </view>
      <view class="nav-title">
        漫画书架
      </view>
      <view class="nav-btn" @tap="activeTab === 'shelf' ? clearShelf() : clearHistory()">
        <wd-icon name="delete" size="18px" color="var(--zy-text-dim)" />
      </view>
    </view>

    <!-- Tab 切换 -->
    <view class="tab-bar">
      <view
        class="tab-item"
        :class="{ 'tab-active': activeTab === 'shelf' }"
        @tap="activeTab = 'shelf'"
      >
        <text class="tab-text">
          书架
        </text>
        <text v-if="bookshelfStore.books.length" class="tab-count">
          {{ bookshelfStore.books.length }}
        </text>
      </view>
      <view
        class="tab-item"
        :class="{ 'tab-active': activeTab === 'history' }"
        @tap="activeTab = 'history'"
      >
        <text class="tab-text">
          历史
        </text>
        <text v-if="historyStore.history.length" class="tab-count">
          {{ historyStore.history.length }}
        </text>
      </view>
    </view>

    <!-- 书架 -->
    <scroll-view v-if="activeTab === 'shelf'" scroll-y class="shelf-scroll">
      <view v-if="!bookshelfStore.books.length" class="empty-area">
        <wd-icon name="photo" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">
          书架空空如也，去漫画库发现好漫画
        </text>
      </view>
      <view v-else class="shelf-grid">
        <view
          v-for="b in bookshelfStore.books"
          :key="b.id"
          class="shelf-item"
          @tap="goDetail(b)"
          @longpress="removeBook(b)"
        >
          <ComicCard
            :cover-url="b.coverUrl"
            :title="b.title"
            :authors="b.authors"
            :last-chapter="b.lastChapter"
          />
          <view class="shelf-remove" @tap.stop="removeBook(b)">
            <wd-icon name="close" size="12px" color="#fff" />
          </view>
        </view>
      </view>
    </scroll-view>

    <!-- 历史 -->
    <scroll-view v-else scroll-y class="shelf-scroll">
      <view v-if="!historyStore.history.length" class="empty-area">
        <wd-icon name="photo" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">
          暂无阅读记录
        </text>
      </view>
      <view v-else class="history-list">
        <view
          v-for="h in historyStore.history"
          :key="h.id"
          class="history-item"
          @tap="goReader(h)"
        >
          <view class="history-cover" :style="coverStyle(h.coverUrl)">
            <view v-if="!h.coverUrl" class="history-cover-fallback">
              <wd-icon name="photo" size="20px" color="var(--zy-text-dim)" />
            </view>
          </view>
          <view class="history-info">
            <text class="history-title">
              {{ h.title }}
            </text>
            <text class="history-chapter">
              {{ h.chapterTitle }}
            </text>
            <view class="history-meta">
              <text class="history-progress">
                {{ formatProgress(h) }}
              </text>
              <text class="history-time">
                {{ formatTime(h.updatedAt) }}
              </text>
            </view>
          </view>
          <view class="history-remove" @tap.stop="removeHistory(h)">
            <wd-icon name="close" size="14px" color="var(--zy-text-dim)" />
          </view>
        </view>
      </view>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.shelf-page {
  height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* ── 顶栏 ── */
.nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 24rpx;
  flex-shrink: 0;
}

.nav-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.nav-title {
  flex: 1;
  text-align: center;
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 16rpx;
}

/* ── Tab ── */
.tab-bar {
  display: flex;
  padding: 8rpx 24rpx 16rpx;
  gap: 24rpx;
  flex-shrink: 0;
}

.tab-item {
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 10rpx 24rpx;
  border-radius: 999rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);

  &.tab-active {
    color: var(--zy-accent);
    border-color: var(--zy-accent);
    background: rgba(var(--wot-color-theme-rgb), 0.08);
  }
}

.tab-text {
  font-size: 26rpx;
  font-weight: 500;
}

.tab-count {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

/* ── 书架 ── */
.shelf-scroll {
  flex: 1;
  overflow: hidden;
}

.shelf-grid {
  display: grid;
  /* auto-fill：列数随屏宽自适应（手机 3 列不变）；固定 min 200rpx 防止 nowrap 文本 min-content 撑破轨道 */
  grid-template-columns: repeat(auto-fill, minmax(200rpx, 1fr));
  gap: 20rpx;
  padding: 8rpx 24rpx 32rpx;
}

.shelf-item {
  position: relative;
}

.shelf-remove {
  position: absolute;
  top: 8rpx;
  right: 8rpx;
  z-index: 2;
  width: 40rpx;
  height: 40rpx;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
}

/* ── 历史 ── */
.history-list {
  padding: 8rpx 24rpx 32rpx;
}

.history-item {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 20rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.04);
  }
}

.history-cover {
  width: 120rpx;
  height: 160rpx;
  border-radius: 12rpx;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg-card);
  flex-shrink: 0;
  position: relative;
}

.history-cover-fallback {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.history-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}

.history-title {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-chapter {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-meta {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.history-progress {
  font-size: 22rpx;
  color: var(--zy-accent);
}

.history-time {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.history-remove {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

/* ── 空态 ── */
.empty-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding: 160rpx 0;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}
</style>
