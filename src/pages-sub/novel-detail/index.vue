<script setup lang="ts">
/**
 * Novel Book Detail Page
 *
 * Shows book info, description, chapter preview (first 10),
 * and bottom action bar (bookmark + continue/start reading).
 */
import { getNovelBookDetail } from '@/composables/useNovel'
import type { NovelBook, NovelChapter } from '@/adapters/novel/types'
import { proxyResourceUrl } from '@/api/http'
import { useNovelBookshelfStore } from '@/stores/novel-bookshelf'
import { useNovelHistoryStore } from '@/stores/novel-history'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const bookshelfStore = useNovelBookshelfStore()
const historyStore = useNovelHistoryStore()

const book = ref<NovelBook | null>(null)
const loading = ref(true)
const expanded = ref(false)
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// Route params
const site = ref('')
const bookId = ref('')

const isBookmarked = computed(() =>
  book.value ? bookshelfStore.isBookmarked(book.value.site, book.value.bookId) : false,
)

const lastReadInfo = computed(() => {
  if (!book.value) return null
  return historyStore.getLastChapter(book.value.site, book.value.bookId)
})

const continueText = computed(() => {
  if (lastReadInfo.value) {
    return `继续阅读 · ${lastReadInfo.value.chapterTitle}`
  }
  return '开始阅读'
})

// ─── Data loading ───────────────────────────────────────────

function loadDetail() {
  const pages = getCurrentPages()
  const currentPage = pages[pages.length - 1] as any
  const opts = currentPage?.options || currentPage?.$page?.options
  site.value = opts?.site || ''
  bookId.value = opts?.bookId || ''

  if (!site.value || !bookId.value) return

  loading.value = true
  getNovelBookDetail(site.value, bookId.value)
    .then((data) => {
      book.value = data
    })
    .catch((e: any) => {
      uni.showToast({ title: e?.message || '加载失败', icon: 'none' })
    })
    .finally(() => {
      loading.value = false
    })
}

// ─── Actions ────────────────────────────────────────────────

function goBack() {
  uni.navigateBack()
}

function toggleBookmark() {
  if (!book.value) return
  bookshelfStore.toggleBookmark({
    site: book.value.site,
    bookId: book.value.bookId,
    title: book.value.title,
    author: book.value.author,
    description: book.value.description,
    coverUrl: book.value.coverUrl,
    latestChapter: book.value.chapters?.[book.value.chapters.length - 1]?.title,
    sourceUrl: book.value.sourceUrl,
  })
}

function startReading(chapterIndex?: number, pageIndex?: number) {
  if (!book.value) return
  const idx = chapterIndex ?? lastReadInfo.value?.chapterIndex ?? 0
  const page = pageIndex ?? lastReadInfo.value?.chapterIndex === idx ? 0 : 0

  // Save chapters to temp storage for catalog page
  uni.setStorageSync('__novel_catalog_chapters__', JSON.stringify(book.value.chapters))

  uni.navigateTo({
    url: `/pages-sub/novel-reader/index?site=${site.value}&bookId=${encodeURIComponent(bookId.value)}&chapter=${idx}&page=${page}`,
  })
}

function openCatalog() {
  if (!book.value) return
  // Save chapters to temp storage
  uni.setStorageSync('__novel_catalog_chapters__', JSON.stringify(book.value.chapters))

  const lastChapter = lastReadInfo.value?.chapterIndex ?? 0
  uni.navigateTo({
    url: `/pages-sub/novel-catalog/index?site=${site.value}&bookId=${encodeURIComponent(bookId.value)}&chapter=${lastChapter}`,
  })
}

function toggleExpand() {
  expanded.value = !expanded.value
}

const previewChapters = computed(() => book.value?.chapters.slice(0, 10) || [])

onLoad(() => {
  loadDetail()
})
</script>

<template>
  <view class="detail-page">
    <!-- Nav -->
    <view class="nav" :style="{ paddingTop: statusBarHeight + 'px' }">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
      </view>
      <view class="nav-spacer" />
      <view class="nav-btn" :class="{ 'is-fav': isBookmarked }" @tap="toggleBookmark">
        <text v-if="isBookmarked" class="fav-active">★</text>
        <wd-icon v-else name="star" size="20px" color="var(--zy-text)" />
      </view>
    </view>

    <!-- Loading -->
    <template v-if="loading">
      <view class="hero">
        <view class="hero-body">
          <view class="skel skel-poster" />
          <view class="hero-meta">
            <view class="skel skel-title" />
            <view class="skel skel-line w60" />
          </view>
        </view>
      </view>
    </template>

    <template v-else-if="book">
      <scroll-view
        scroll-y
        class="content-scroll"
        :style="{ height: `calc(100vh - ${statusBarHeight}px - 120rpx)` }"
      >
        <!-- Hero -->
        <view class="hero">
          <view class="hero-body">
            <view
              v-if="book.coverUrl"
              class="poster"
              :style="{ backgroundImage: `url(${proxyResourceUrl(book.coverUrl)})` }"
            />
            <view v-else class="poster poster-placeholder">
              <wd-icon name="read" size="40px" color="var(--zy-text-dim)" />
            </view>
            <view class="hero-meta">
              <text class="title">{{ book.title }}</text>
              <text class="author">{{ book.author || '未知作者' }}</text>
              <view class="meta-pills">
                <text v-if="book.tags?.length" class="pill">{{ book.tags[0] }}</text>
                <text class="pill dim">{{ book.chapters.length }} 章</text>
              </view>
            </view>
          </view>
        </view>

        <!-- Description -->
        <view v-if="book.description" class="desc-section">
          <text
            class="desc-text"
            :class="{ 'desc-collapsed': !expanded }"
          >{{ book.description }}</text>
          <view v-if="book.description.length > 100" class="expand-btn" @tap="toggleExpand">
            <text class="expand-text">{{ expanded ? '收起' : '展开' }}</text>
          </view>
        </view>

        <!-- Chapter preview -->
        <view class="chapters-section">
          <view class="chapters-header">
            <text class="chapters-title">目录</text>
            <view class="chapters-right" @tap="openCatalog">
              <text class="chapters-link">查看全部</text>
              <wd-icon name="arrow-right" size="14px" color="var(--zy-accent)" />
            </view>
          </view>
          <view class="chapters-list">
            <view
              v-for="(ch, i) in previewChapters"
              :key="ch.id"
              class="chapter-item"
              @tap="startReading(i, 0)"
            >
              <text class="chapter-name">{{ ch.title }}</text>
            </view>
          </view>
          <view class="chapters-more" @tap="openCatalog">
            <text class="chapters-more-text">查看完整目录 ({{ book.chapters.length }} 章)</text>
          </view>
        </view>
      </scroll-view>

      <!-- Bottom action bar -->
      <view class="action-bar">
        <view class="action-btn action-secondary" @tap="toggleBookmark">
          <text :class="isBookmarked ? 'action-fav-active' : ''">{{ isBookmarked ? '已收藏' : '加入书架' }}</text>
        </view>
        <view class="action-btn action-primary" @tap="startReading()">
          <text>{{ continueText }}</text>
        </view>
      </view>
    </template>
  </view>
</template>

<style lang="scss" scoped>
.detail-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

/* Nav */
.nav {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24rpx 16rpx;
}

.nav-spacer { flex: 1; }

.nav-btn {
  width: 68rpx;
  height: 68rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 50%;

  &:active { transform: scale(0.92); }

  &.is-fav {
    background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
    border-color: transparent;
  }
}

.fav-active {
  font-size: 20px;
  color: #fff;
}

/* Content scroll */
.content-scroll {
  overflow: hidden;
}

/* Hero */
.hero-body {
  display: flex;
  gap: 28rpx;
  padding: 32rpx 36rpx;
  align-items: flex-end;
}

.poster {
  width: 200rpx;
  height: 280rpx;
  border-radius: 16rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.poster-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-border);
}

.hero-meta {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 12rpx;
}

.title {
  font-size: 40rpx;
  font-weight: 800;
  color: var(--zy-text);
  line-height: 1.25;
}

.author {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}

.meta-pills {
  display: flex;
  gap: 10rpx;
  flex-wrap: wrap;
}

.pill {
  padding: 6rpx 18rpx;
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--wot-color-theme-rgb), 0.08);
  border-radius: 8rpx;
  border: 1rpx solid rgba(var(--wot-color-theme-rgb), 0.12);

  &.dim {
    color: var(--zy-text-secondary);
    background: var(--zy-bg-card);
    border-color: var(--zy-border);
  }
}

/* Description */
.desc-section {
  padding: 0 36rpx 28rpx;
}

.desc-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  line-height: 1.8;

  &.desc-collapsed {
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
}

.expand-btn {
  padding-top: 12rpx;
}

.expand-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

/* Chapters */
.chapters-section {
  padding: 0 24rpx 32rpx;
}

.chapters-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12rpx 20rpx;
}

.chapters-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.chapters-right {
  display: flex;
  align-items: center;
  gap: 4rpx;
}

.chapters-link {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.chapters-list {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.chapter-item {
  padding: 22rpx 20rpx;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  border: 1rpx solid var(--zy-border);

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.06);
  }
}

.chapter-name {
  font-size: 26rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chapters-more {
  margin-top: 16rpx;
  padding: 20rpx;
  text-align: center;
  background: var(--zy-bg-card);
  border-radius: 40rpx;
  border: 1rpx solid var(--zy-border);
}

.chapters-more-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

/* Bottom action bar */
.action-bar {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  display: flex;
  gap: 20rpx;
  padding: 20rpx 32rpx;
  padding-bottom: calc(20rpx + env(safe-area-inset-bottom));
  background: var(--zy-bg);
  border-top: 1rpx solid var(--zy-border);
}

.action-btn {
  flex: 1;
  height: 88rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 44rpx;
  font-size: 28rpx;
  font-weight: 500;
}

.action-secondary {
  background: var(--zy-bg-card);
  color: var(--zy-text);
  border: 1rpx solid var(--zy-border);
}

.action-primary {
  background: var(--zy-accent);
  color: #fff;
}

.action-fav-active {
  color: var(--zy-accent);
}

/* Skeleton */
.skel {
  background: var(--zy-border);
  border-radius: 8rpx;
  height: 28rpx;
  width: 100%;
  animation: skel-pulse 1.5s ease-in-out infinite;
}

.skel-poster {
  width: 200rpx;
  height: 280rpx;
  border-radius: 16rpx;
  flex-shrink: 0;
}

.skel-title {
  width: 60%;
  height: 44rpx;
}

.skel-line {
  margin-bottom: 16rpx;
  &.w60 { width: 60%; }
}

@keyframes skel-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
</style>
