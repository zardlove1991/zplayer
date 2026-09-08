<script setup lang="ts">
/**
 * Novel Catalog Page
 *
 * 章节列表由 detail 页面后台预加载 full chapters 写入 storage (见 novel-detail/index.vue)。
 * 渲染时直接展示 chapters 数组，不再做按需加载/分页/滚动触发。
 */
import type { NovelChapter } from '@zplayer/shared/novel'
import type { Bookmark } from '@zplayer/shared/novel'
import { safeDecodeNovelId } from '@/utils/novel-url'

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

// 从 storage 读取 detail 页面预加载的完整 chapters
const chapters = ref<NovelChapter[]>([])
const bookmarks = ref<Bookmark[]>([])
const currentTab = ref<'catalog' | 'bookmark'>('catalog')

// Scroll
const scrollTop = ref(0)
const oldScrollTop = ref(0)
const animation = ref(false)

// Jump state (顶部 / 底部 / 当前章节 三向翻页)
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
  // 读 detail 页面预加载的完整 NovelBook (含完整 chapters)
  const bookRaw = uni.getStorageSync('__novel_catalog_book__')
  if (bookRaw) {
    try {
      const book = JSON.parse(bookRaw)
      chapters.value = Array.isArray(book.chapters) ? book.chapters : []
    }
    catch {
      chapters.value = []
    }
    uni.removeStorageSync('__novel_catalog_book__')
  }
  else {
    // 兼容旧版本: 旧 detail/reader 只存 chapters 数组
    const raw = uni.getStorageSync('__novel_catalog_chapters__')
    if (raw) {
      try {
        chapters.value = JSON.parse(raw)
      }
      catch {}
      uni.removeStorageSync('__novel_catalog_chapters__')
    }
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
  // 滚动到底时由 @scrolltolower 事件触发 loadNextChapterPage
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
  bookId.value = safeDecodeNovelId(params?.bookId)
  currentChapterIndex.value = Number(params?.chapter || 0)
})

onShow(() => {
  loadFromStorage()
  if (chapters.value.length) {
    nextTick(() => initScrollPosition())
  }
})
</script>

<template>
  <view class="catalog-page">
    <!-- Header -->
    <view class="header" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
        <text class="header-title">
          目录
        </text>
        <view class="header-right">
          <text class="chapter-total">
            共 {{ chapters.length }} 章
          </text>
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
          <text class="jump-text">
            {{ jumpName }}
          </text>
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
      :style="{ height: `calc(100vh - ${statusBarHeight}px - 200rpx)` }"
      @scroll="handleScroll"
    >
      <view id="catalog_list" class="chapter-list">
        <view
          v-for="(ch, i) in chapters"
          :key="ch.id"
          class="chapter-item"
          :class="{ current: i === currentChapterIndex }"
          @tap="toChapter(i)"
        >
          <text class="chapter-name" :class="{ 'chapter-active': i === currentChapterIndex }">
            {{ ch.title }}
          </text>
        </view>
      </view>
    </scroll-view>

    <!-- Bookmark tab -->
    <scroll-view
      v-show="currentTab === 'bookmark'"
      scroll-y
      class="catalog-scroll"
      :style="{ height: `calc(100vh - ${statusBarHeight}px - 280rpx)` }"
    >
      <view class="bookmark-list">
        <view v-if="!bookmarks.length" class="empty-bookmarks">
          <text class="empty-text">
            暂无书签
          </text>
        </view>
        <view
          v-for="(bm, i) in bookmarks"
          :key="i"
          class="bookmark-item"
          @tap="toBookmarkPage(bm)"
        >
          <view class="bookmark-info">
            <text class="bookmark-title">
              {{ bm.title }}
            </text>
            <text class="bookmark-meta">
              {{ bm.time }} · 第{{ bm.pageIndex + 1 }}页
            </text>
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
