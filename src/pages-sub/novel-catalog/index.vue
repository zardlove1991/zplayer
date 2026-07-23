<script setup lang="ts">
/**
 * Novel Catalog Page
 *
 * Displays full chapter list with virtual scrolling (batch render),
 * bookmark tab, and jump shortcuts (top / bottom / current position).
 */
import type { NovelChapter } from '@/adapters/novel/types'
import type { Bookmark } from '@/composables/novel-reader-engine'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

// ─── State ──────────────────────────────────────────────────

const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

const site = ref('')
const bookId = ref('')
const currentChapterIndex = ref(0)
const currentPageIndex = ref(0)

// Will be loaded from storage or route
const chapters = ref<NovelChapter[]>([])
const bookmarks = ref<Bookmark[]>([])
const currentTab = ref<'catalog' | 'bookmark'>('catalog')

// 无限滚动: 首批 100 章, 滚到底部前加载下一批 (避免一次性渲染上千章导致卡顿)
const visibleChapters = ref<NovelChapter[]>([])
const batchSize = 100
const loadedCount = ref(0)
const scrollThreshold = 300 // rpx, 距底部小于此值时触发加载
const isLoadingMore = ref(false)
const hasMore = computed(() => loadedCount.value < chapters.length)

// Scroll
const scrollTop = ref(0)
const oldScrollTop = ref(0)
const animation = ref(false)

// Jump state
enum JumpType { DOWN = 'down', UP = 'up', NOW = 'now' }
const jumpStatus = ref<JumpType>(JumpType.DOWN)

const jumpName = computed(() => {
  const map = {
    [JumpType.DOWN]: '去底部',
    [JumpType.UP]: '去顶部',
    [JumpType.NOW]: '去当前',
  }
  return map[jumpStatus.value]
})

// ─── Load data ──────────────────────────────────────────────

function loadFromStorage() {
  // Load chapters from temp storage set by reader/detail page
  const raw = uni.getStorageSync('__novel_catalog_chapters__')
  if (raw) {
    try {
      chapters.value = JSON.parse(raw)
    }
    catch {}
    uni.removeStorageSync('__novel_catalog_chapters__')
  }

  // Load bookmarks
  const marks = uni.getStorageSync(`__novel_marks_${site.value}_${bookId.value}`)
  if (marks) {
    try {
      bookmarks.value = JSON.parse(marks)
    }
    catch {}
  }
}

// ─── 无限滚动: 分批加载 ─────────────────────────────────────

/** 加载下一批章节 (滚到底部时触发) */
function loadNextBatch() {
  if (isLoadingMore.value || !hasMore.value) return
  isLoadingMore.value = true
  // setTimeout 让出主线程, 先渲染 loading 状态再加载
  setTimeout(() => {
    const nextEnd = Math.min(chapters.length, loadedCount.value + batchSize)
    visibleChapters.value.push(...chapters.value.slice(loadedCount.value, nextEnd))
    loadedCount.value = nextEnd
    isLoadingMore.value = false
    if (!hasMore.value) nextTick(() => initScrollPosition())
  }, 0)
}

/** 初始加载首批 */
function loadInitialBatch() {
  visibleChapters.value = chapters.value.slice(0, batchSize)
  loadedCount.value = visibleChapters.value.length
}

// ─── Scroll position ────────────────────────────────────────

let currentTop = 0
let bottomTop = 0

function initScrollPosition() {
  // Estimate current chapter position
  const itemHeight = 110 // rpx per item (matches .chapter-item height)
  const pxPerItem = itemHeight / 2 // rough rpx→px
  currentTop = currentChapterIndex.value * pxPerItem

  scrollTop.value = currentTop

  // Set initial jump state based on position
  const percent = chapters.value.length > 1
    ? currentChapterIndex.value / (chapters.value.length - 1)
    : 0
  jumpStatus.value = percent > 0.5 ? JumpType.UP : JumpType.DOWN

  nextTick(() => { animation.value = true })

  // Measure actual bottom position
  const query = uni.createSelectorQuery()
  query
    .select('#catalog_list')
    .boundingClientRect((data: any) => {
      if (data) bottomTop = data.height || 0
    })
    .exec()
}

function handleScroll(e: any) {
  oldScrollTop.value = e.detail.scrollTop
  // 距底部小于阈值且还有未加载章节 → 加载下一批
  const remainRpx = (chapters.length - loadedCount.value) * 55 // 每章约 55rpx
  if (remainRpx < scrollThreshold && hasMore.value) {
    loadNextBatch()
  }
}

function jump() {
  if (currentTab.value !== 'catalog') return
  scrollTop.value = oldScrollTop.value
  nextTick(() => {
    switch (jumpStatus.value) {
      case JumpType.DOWN:
        scrollTop.value = bottomTop
        jumpStatus.value = JumpType.UP
        break
      case JumpType.UP:
        scrollTop.value = 0
        jumpStatus.value = JumpType.NOW
        break
      case JumpType.NOW:
        scrollTop.value = currentTop
        jumpStatus.value = JumpType.DOWN
        break
    }
  })
}

// ─── Actions ────────────────────────────────────────────────

function goBack() {
  uni.navigateBack()
}

/**
 * 跳转到指定章节。
 *
 * 区分入口：
 *   - 从阅读器打开本目录：存 target 后 navigateBack，阅读器 onShow 读 target 跳转（原设计）
 *   - 从详情页等打开本目录：直接 navigateTo 阅读器（阅读器会用 site/bookId 自行拉取章节）
 *
 * 之前无条件 navigateBack，导致从详情页进目录选章后只是回到详情页、毫无反应。
 */
function jumpToChapter(chapterIndex: number, pageIndex: number) {
  const pages = getCurrentPages()
  const prev = pages[pages.length - 2] as any
  const fromReader = !!prev?.route?.includes('novel-reader')

  if (fromReader) {
    uni.setStorageSync('__novel_catalog_target_chapter__', chapterIndex)
    uni.setStorageSync('__novel_catalog_target_page__', pageIndex)
    uni.navigateBack()
  }
  else {
    uni.navigateTo({
      url: `/pages-sub/novel-reader/index?site=${site.value}&bookId=${encodeURIComponent(bookId.value)}&chapter=${chapterIndex}&page=${pageIndex}`,
    })
  }
}

function toChapter(index: number) {
  jumpToChapter(index, 0)
}

function toBookmarkPage(bm: Bookmark) {
  jumpToChapter(bm.chapterIndex, bm.pageIndex)
}

function deleteBookmark(index: number) {
  bookmarks.value.splice(index, 1)
  uni.setStorageSync(`__novel_marks_${site.value}_${bookId.value}`, JSON.stringify(bookmarks.value))
}

function changeTab(tab: 'catalog' | 'bookmark') {
  if (currentTab.value === tab) return
  currentTab.value = tab
}

// ─── Lifecycle ──────────────────────────────────────────────

onLoad((params: any) => {
  site.value = params?.site || ''
  bookId.value = params?.bookId || ''
  currentChapterIndex.value = Number(params?.chapter || 0)
  currentPageIndex.value = Number(params?.page || 0)
})

onShow(() => {
  loadFromStorage()
  if (chapters.value.length) {
    loadInitialBatch()
    // 当前章节超出首批范围 → 加载到包含该章节的批次, 再滚动定位
    if (currentChapterIndex.value >= loadedCount.value) {
      while (loadedCount.value < chapters.length && loadedCount.value <= currentChapterIndex.value) {
        const nextEnd = Math.min(chapters.length, loadedCount.value + batchSize)
        visibleChapters.value.push(...chapters.value.slice(loadedCount.value, nextEnd))
        loadedCount.value = nextEnd
      }
    }
    nextTick(() => initScrollPosition())
  }
})
</script>

<template>
  <view class="catalog-page">
    <!-- Header -->
    <view class="header" :style="{ paddingTop: statusBarHeight + 'px' }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
        <text class="header-title">目录</text>
        <view class="header-right">
          <text class="chapter-total">{{ hasMore ? `${loadedCount}/${chapters.length}` : `${chapters.length}` }} 章</text>
        </view>
      </view>

      <view class="tab-bar">
        <view
          class="tab"
          :class="{ active: currentTab === 'catalog' }"
          @tap="changeTab('catalog')"
        >
          <text>目录</text>
        </view>
        <view
          class="tab"
          :class="{ active: currentTab === 'bookmark' }"
          @tap="changeTab('bookmark')"
        >
          <text>书签</text>
        </view>
        <view class="jump-btn" @tap="jump">
          <wd-icon name="arrow-down" size="16px" color="var(--zy-accent)" />
          <text class="jump-text">{{ jumpName }}</text>
        </view>
      </view>
    </view>

    <!-- Catalog tab -->
    <scroll-view
      v-show="currentTab === 'catalog'"
      scroll-y
      class="catalog-scroll"
      :scroll-top="scrollTop"
      :scroll-with-animation="animation"
      @scroll="handleScroll"
      :style="{ height: `calc(100vh - ${statusBarHeight}px - 200rpx)` }"
    >
      <view id="catalog_list" class="chapter-list">
        <view
          v-for="(ch, i) in visibleChapters"
          :key="ch.id"
          class="chapter-item"
          :class="{ current: i === currentChapterIndex }"
          @tap="toChapter(i)"
        >
          <text class="chapter-name" :class="{ 'chapter-active': i === currentChapterIndex }">
            {{ ch.title }}
          </text>
        </view>
        <!-- 底部 loading: 还有未加载章节时显示 -->
        <view v-if="hasMore" class="scroll-loading">
          <wd-loading size="16px" />
          <text class="scroll-loading-text">加载更多 ({{ chapters.length - loadedCount }} 章未显示)</text>
        </view>
      </view>
    </scroll-view>

    <!-- Bookmark tab -->
    <scroll-view
      v-show="currentTab === 'bookmark'"
      scroll-y
      class="catalog-scroll"
      :style="{ height: `calc(100vh - ${statusBarHeight}px - 200rpx)` }"
    >
      <view class="bookmark-list">
        <view v-if="!bookmarks.length" class="empty-bookmarks">
          <text class="empty-text">暂无书签</text>
        </view>
        <view
          v-for="(bm, i) in bookmarks"
          :key="i"
          class="bookmark-item"
          @tap="toBookmarkPage(bm)"
        >
          <view class="bookmark-info">
            <text class="bookmark-title">{{ bm.title }}</text>
            <text class="bookmark-meta">{{ bm.time }} · 第{{ bm.pageIndex + 1 }}页</text>
          </view>
          <view class="bookmark-del" @tap.stop="deleteBookmark(i)">
            <wd-icon name="delete" size="16px" color="var(--zy-text-dim)" />
          </view>
        </view>
      </view>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.catalog-page {
  height: 100vh;
  background: var(--zy-bg);
  overflow: hidden;
}

.header {
  background: var(--zy-bg);
  border-bottom: 1rpx solid var(--zy-border);
}

.header-row {
  display: flex;
  align-items: center;
  padding: 12rpx 24rpx;
  height: 88rpx;
}

.back-btn {
  padding: 10rpx;
}

.header-title {
  flex: 1;
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
  text-align: center;
}

.header-right {
  flex-shrink: 0;
}

.chapter-total {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.tab-bar {
  display: flex;
  align-items: center;
  padding: 0 24rpx 16rpx;
  gap: 32rpx;
}

.tab {
  font-size: 28rpx;
  color: var(--zy-text-secondary);
  padding-bottom: 8rpx;
  position: relative;

  &.active {
    color: var(--zy-accent);
    font-weight: 600;

    &::after {
      content: '';
      position: absolute;
      bottom: 0;
      left: 30%;
      width: 40%;
      height: 4rpx;
      background: var(--zy-accent);
      border-radius: 2rpx;
    }
  }
}

.jump-btn {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4rpx;
}

.jump-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.catalog-scroll {
  overflow: hidden;
}

.chapter-list {
  padding: 0 24rpx 32rpx;
}

.chapter-item {
  padding: 28rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.04);
  }
}

.chapter-name {
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chapter-active {
  color: var(--zy-accent);
  font-weight: 500;
}

/* 无限滚动底部 loading */
.scroll-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8rpx;
  padding: 28rpx 0;
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.current {
  background: rgba(var(--wot-color-theme-rgb), 0.04);
}

/* Bookmarks */
.bookmark-list {
  padding: 0 24rpx 32rpx;
}

.empty-bookmarks {
  padding: 80rpx 0;
  text-align: center;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.bookmark-item {
  display: flex;
  align-items: center;
  padding: 24rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.04);
  }
}

.bookmark-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.bookmark-title {
  font-size: 28rpx;
  color: var(--zy-accent);
}

.bookmark-meta {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.bookmark-del {
  padding: 12rpx;
}
</style>
