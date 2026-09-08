<script setup lang="ts">
import type {ComicBook, ComicChapter} from '@zplayer/shared/comic';
import {
  
  
  getComicBookDetail,
  getComicChapters,
  useComicBookshelfStore,
  useComicHistoryStore
} from '@zplayer/shared/comic'
/**
 * 漫画详情页（移动端）
 *
 * 封面 / 简介 / 标签 + 卷分组 tabs + 章节网格（滚动加载，头部固定）+ 底部操作栏（加入书架 / 继续阅读）。
 * 阅读进度来自 shared comic-history store，与桌面端同 schema。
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

// ─── 路由参数 ────────────────────────────────────────────────

const site = ref('')
const bookId = ref('')
const routeTitle = ref('')
const routeAuthors = ref('')

// ─── 数据状态 ────────────────────────────────────────────────

const book = ref<ComicBook | null>(null)
const loading = ref(true)
const expanded = ref(false)

const activeGroupId = ref('')
const chapters = ref<ComicChapter[]>([])
const loadingChapters = ref(false)
const chapterPage = ref(1)
// 追加页没涨长（空页 / 上游计数虚高）时判定已到末尾，终止滚动加载
const chapterExhausted = ref(false)

const groups = computed(() => {
  const g = book.value?.groups || []
  return g.length ? g : [{ id: 'default', name: '默认', chapterCount: 0 }]
})

const activeGroup = computed(() => groups.value.find(g => g.id === activeGroupId.value) || groups.value[0])

const canLoadMore = computed(() => {
  if (chapterExhausted.value) return false
  const count = activeGroup.value?.chapterCount ?? 0
  return count > chapters.value.length
})

const isBookmarked = computed(() => bookshelfStore.isBookmarked(site.value, bookId.value))
const lastReadInfo = computed(() => historyStore.getLastChapter(site.value, bookId.value))

const continueText = computed(() => {
  if (lastReadInfo.value) return `继续阅读 · ${lastReadInfo.value.chapterTitle}`
  return '开始阅读'
})

// ─── 数据加载 ────────────────────────────────────────────────

async function load() {
  loading.value = true
  try {
    const data = await getComicBookDetail(site.value, bookId.value)
    book.value = data
    // 详情返回的章节分组可能为空，兜底默认组
    const first = groups.value[0]
    if (first && !activeGroupId.value) activeGroupId.value = first.id
    await loadChapters()
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '加载漫画详情失败', icon: 'none' })
  }
  finally {
    loading.value = false
  }
}

let chapterLoadSeq = 0

async function loadChapters(append = false) {
  if (!activeGroupId.value) return
  // 防重入：不提前 return，而是作废在途请求——旧响应被 seq 丢弃，
  // 新请求（切分组 / 再次加载更多）继续，避免旧分组数据覆盖新分组
  const seq = ++chapterLoadSeq
  loadingChapters.value = true
  if (!append) chapterExhausted.value = false
  try {
    const page = append ? chapterPage.value + 1 : 1
    const prevLen = chapters.value.length
    const list = await getComicChapters(site.value, bookId.value, activeGroupId.value, page)
    // 过期响应丢弃：期间可能已切换到别的分组
    if (seq !== chapterLoadSeq) return
    if (append) chapters.value.push(...list)
    else chapters.value = list
    if (append && chapters.value.length === prevLen) chapterExhausted.value = true
    chapterPage.value = page
  }
  catch (e: any) {
    console.error('[Comic] 章节加载失败:', e)
    uni.showToast({ title: e?.message || '加载章节失败', icon: 'none' })
    if (!append) chapters.value = []
  }
  finally {
    if (seq === chapterLoadSeq) loadingChapters.value = false
  }
}

function onGroupTap(groupId: string) {
  if (groupId === activeGroupId.value) return
  activeGroupId.value = groupId
  chapters.value = []
  chapterPage.value = 1
  loadChapters()
}

/** 滚动到底 / 点「加载更多」共用的追加入口 */
function tryLoadMore() {
  if (!canLoadMore.value || loadingChapters.value) return
  loadChapters(true)
}

// ─── Actions ────────────────────────────────────────────────

function goBack() {
  uni.navigateBack()
}

function goReader(chapterId: string) {
  const b = book.value
  uni.navigateTo({
    url: `/pages-sub/comic-reader/index?site=${site.value}&bookId=${encodeURIComponent(bookId.value)}&chapterId=${encodeURIComponent(chapterId)}&title=${encodeURIComponent(b?.title || routeTitle.value || '')}&authors=${encodeURIComponent(b?.authors?.join(' / ') || routeAuthors.value || '')}&coverUrl=${encodeURIComponent(b?.coverUrl || '')}&lastChapter=${encodeURIComponent(b?.lastChapter || '')}`,
  })
}

async function startRead() {
  const last = historyStore.getLastChapter(site.value, bookId.value)
  if (last?.chapterId) {
    goReader(last.chapterId)
    return
  }
  if (!chapters.value.length) await loadChapters()
  const first = chapters.value[0]
  if (first) goReader(first.id)
  else uni.showToast({ title: '暂无章节', icon: 'none' })
}

function toggleShelf() {
  const b = book.value
  if (!b) return
  bookshelfStore.toggleBookmark({
    site: site.value,
    bookId: bookId.value,
    title: b.title,
    authors: b.authors,
    description: b.description,
    coverUrl: b.coverUrl,
    lastChapter: b.lastChapter,
    sourceUrl: b.sourceUrl,
  })
  scheduleDataSync()
  uni.showToast({
    title: isBookmarked.value ? '已加入书架' : '已移出书架',
    icon: 'none',
  })
}

onLoad((options) => {
  site.value = options?.site || ''
  bookId.value = options?.bookId || ''
  routeTitle.value = options?.title ? decodeURIComponent(options.title) : ''
  routeAuthors.value = options?.authors ? decodeURIComponent(options.authors) : ''
  if (site.value && bookId.value) load()
  else loading.value = false
})
</script>

<template>
  <view class="detail-page">
    <!-- Nav -->
    <view class="nav" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
      </view>
      <view class="nav-title">
        {{ routeTitle || '漫画详情' }}
      </view>
      <view class="nav-btn" :class="{ 'is-fav': isBookmarked }" @tap="toggleShelf">
        <wd-icon
          :name="isBookmarked ? 'star-filled' : 'star'"
          size="20px"
          :color="isBookmarked ? '#ffffff' : 'var(--zy-text)'"
        />
      </view>
    </view>

    <!-- Skeleton -->
    <template v-if="loading">
      <view class="hero">
        <view class="hero-body">
          <view class="nv-skel skel-poster" />
          <view class="hero-meta">
            <view class="nv-skel" style="width: 50%; height: 40rpx; margin-bottom: 16rpx;" />
            <view class="nv-skel" style="width: 30%; height: 28rpx; margin-bottom: 20rpx;" />
            <view style="display: flex; gap: 12rpx;">
              <view class="nv-skel" style="width: 80rpx; height: 36rpx; border-radius: 8rpx;" />
              <view class="nv-skel" style="width: 100rpx; height: 36rpx; border-radius: 8rpx;" />
            </view>
          </view>
        </view>
      </view>
      <view style="padding: 32rpx 24rpx 0;">
        <view class="nv-skel" style="width: 120rpx; height: 32rpx; margin-bottom: 24rpx;" />
        <view style="display: flex; flex-direction: column; gap: 20rpx;">
          <view v-for="i in 6" :key="`sk${ i}`" class="nv-skel" :style="{ width: `${50 + (i * 11) % 40 }%`, height: '32rpx' }" />
        </view>
      </view>
    </template>

    <template v-else-if="book">
      <!-- 固定头部：封面信息 + 简介 + 分卷 + 目录计数，仅章节区滚动 -->
      <view class="page-head">
        <!-- Hero -->
        <view class="hero">
          <view class="hero-body">
            <view
              v-if="book.coverUrl"
              class="poster"
              :style="{ backgroundImage: `url(${proxyResourceUrl(book.coverUrl)})` }"
            />
            <view v-else class="poster poster-placeholder">
              <wd-icon name="photo" size="40px" color="var(--zy-text-dim)" />
            </view>
            <view class="hero-meta">
              <text class="title">
                {{ book.title }}
              </text>
              <text class="author">
                {{ book.authors?.join(' / ') || routeAuthors || '未知作者' }}
              </text>
              <view class="meta-pills">
                <text v-if="book.status" class="pill">
                  {{ book.status }}
                </text>
                <text v-if="book.region" class="pill">
                  {{ book.region }}
                </text>
                <text v-if="book.tags?.length" class="pill">
                  {{ book.tags[0] }}
                </text>
                <text v-if="book.groups?.length" class="pill dim">
                  {{ book.groups.length }} 卷
                </text>
              </view>
            </view>
          </view>
        </view>

        <!-- Description -->
        <view v-if="book.description" class="desc-section">
          <text class="desc-text" :class="{ 'desc-collapsed': !expanded }">
            {{ book.description }}
          </text>
          <view v-if="book.description.length > 100" class="expand-btn" @tap="expanded = !expanded">
            <text class="expand-text">
              {{ expanded ? '收起' : '展开' }}
            </text>
          </view>
        </view>

        <!-- Groups -->
        <scroll-view v-if="groups.length > 1" scroll-x class="group-bar" :show-scrollbar="false">
          <view
            v-for="g in groups"
            :key="g.id"
            class="group-btn"
            :class="{ active: g.id === activeGroupId }"
            @tap="onGroupTap(g.id)"
          >
            <text>{{ g.name }}</text>
            <text class="group-count">
              {{ g.chapterCount }}
            </text>
          </view>
        </scroll-view>

        <!-- 目录计数 -->
        <view class="chapters-header">
          <text class="chapters-title">
            目录
          </text>
          <text class="chapters-count">
            {{ chapters.length }} / {{ activeGroup?.chapterCount || 0 }} 话
          </text>
        </view>
      </view>

      <!-- 章节区：滚动到底自动加载下一页 -->
      <scroll-view
        scroll-y
        class="content-scroll"
        :lower-threshold="200"
        @scrolltolower="tryLoadMore"
      >
        <view class="chapters-section">
          <view v-if="chapters.length" class="chapter-grid">
            <view
              v-for="c in chapters"
              :key="c.id"
              class="chapter-cell"
              :class="{ 'chapter-cell--current': c.id === lastReadInfo?.chapterId }"
              @tap="goReader(c.id)"
            >
              <text class="chapter-cell-text">
                {{ c.title }}
              </text>
            </view>
          </view>
          <view v-else-if="loadingChapters" class="empty-area">
            <text class="empty-text">
              章节加载中...
            </text>
          </view>
          <view v-else class="empty-area">
            <text class="empty-text">
              暂无章节
            </text>
          </view>
          <view v-if="canLoadMore" class="load-more" @tap="tryLoadMore">
            <text class="load-more-text" :class="{ 'load-more-disabled': loadingChapters }">
              {{ loadingChapters ? '加载中...' : '加载更多章节' }}
            </text>
          </view>
        </view>
      </scroll-view>

      <!-- Bottom action bar -->
      <view class="action-bar">
        <view class="action-btn action-secondary" @tap="toggleShelf">
          <text :class="isBookmarked ? 'action-fav-active' : ''">
            {{ isBookmarked ? '已收藏' : '加入书架' }}
          </text>
        </view>
        <view class="action-btn action-primary" @tap="startRead">
          <text>{{ continueText }}</text>
        </view>
      </view>
    </template>

    <view v-else class="empty-state">
      <wd-icon name="info-circle" size="48px" color="var(--zy-text-dim)" />
      <text class="empty-text">
        加载失败
      </text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.detail-page {
  /* 必须 height 而非 min-height：容器高度不定时 scroll-view 会被内容撑开、
     整页走 window 滚动，scrolltolower 永远不触发 */
  height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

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

/* 收藏点亮态：accent 圆钮白星 + 弹跳（与视频详情统一） */
.nav-btn.is-fav {
  background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
  border-color: transparent;
  box-shadow: 0 2rpx 12rpx rgba(var(--zy-accent-rgb), 0.4);

  :deep(.wd-icon) {
    animation: fav-pop 0.35s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
}

@keyframes fav-pop {
  0% { transform: scale(0.4); }
  60% { transform: scale(1.25); }
  100% { transform: scale(1); }
}

/* Hero */
.hero {
  padding: 16rpx 24rpx;
}

.hero-body {
  display: flex;
  gap: 24rpx;
}

.poster {
  width: 200rpx;
  height: 300rpx;
  border-radius: 16rpx;
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  background-color: var(--zy-bg-card);
}

.poster-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
}

.hero-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  padding-bottom: 8rpx;
}

.title {
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
  line-height: 1.3;
  margin-bottom: 12rpx;
}

.author {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  margin-bottom: 20rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
}

.pill {
  font-size: 22rpx;
  color: var(--zy-accent);
  background: rgba(var(--wot-color-theme-rgb), 0.08);
  padding: 6rpx 16rpx;
  border-radius: 999rpx;
}

.pill.dim {
  color: var(--zy-text-secondary);
  background: var(--zy-bg-card);
}

/* Description */
.desc-section {
  padding: 8rpx 24rpx 16rpx;
}

.desc-text {
  font-size: 26rpx;
  line-height: 1.7;
  color: var(--zy-text-secondary);
  white-space: pre-line;
}

.desc-collapsed {
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.expand-btn {
  margin-top: 8rpx;
}

.expand-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

/* Groups */
.group-bar {
  white-space: nowrap;
  padding: 8rpx 24rpx 16rpx;
  flex-shrink: 0;
}

.group-btn {
  display: inline-flex;
  align-items: center;
  gap: 8rpx;
  padding: 10rpx 22rpx;
  margin-right: 12rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;
  font-size: 24rpx;
  color: var(--zy-text-secondary);

  &.active {
    color: var(--zy-accent);
    border-color: var(--zy-accent);
    background: rgba(var(--wot-color-theme-rgb), 0.08);
  }
}

.group-count {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

/* Chapters */
.page-head {
  flex-shrink: 0;
}

.content-scroll {
  flex: 1;
  overflow: hidden;
  padding-bottom: 160rpx;
}

.chapters-section {
  padding: 0 24rpx 32rpx;
}

.chapters-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 8rpx 24rpx 0;
  margin-bottom: 20rpx;
}

.chapters-title {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.chapters-count {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.chapter-grid {
  display: grid;
  /* auto-fill：列数随屏宽自适应（手机 3 列不变）；固定 min 200rpx 同时防止长章节名 min-content 撑破轨道 */
  grid-template-columns: repeat(auto-fill, minmax(200rpx, 1fr));
  gap: 12rpx;
}

.chapter-cell {
  padding: 16rpx 12rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
  overflow: hidden;

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.06);
  }

  &.chapter-cell--current {
    background: rgba(var(--wot-color-theme-rgb), 0.08);
    border-color: var(--zy-accent);

    .chapter-cell-text {
      color: var(--zy-accent);
    }
  }
}

.chapter-cell-text {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.load-more {
  margin-top: 24rpx;
  text-align: center;
  padding: 16rpx;
}

.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.load-more-disabled {
  opacity: 0.5;
}

.empty-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding: 80rpx 0;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding-top: 200rpx;
}

/* Bottom action bar */
.action-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  gap: 20rpx;
  padding: 20rpx 24rpx calc(20rpx + env(safe-area-inset-bottom));
  background: var(--zy-bg);
  border-top: 1rpx solid var(--zy-border);
  z-index: 10;
}

.action-btn {
  flex: 1;
  height: 88rpx;
  border-radius: 999rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28rpx;
}

.action-secondary {
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  color: var(--zy-text);
}

.action-primary {
  background: var(--zy-accent);
  color: #fff;
}

.action-fav-active {
  color: var(--zy-accent);
}
</style>