<script setup lang="ts">
import type {ComicChapter, ComicGroup} from '@zplayer/shared/comic';
import type {ComicReaderHint} from '@/composables/useComicReader';
import {
  
  
  getComicBookDetail,
  getComicChapters
} from '@zplayer/shared/comic'
/**
 * 漫画阅读器（移动端，APP 安卓重点）
 *
 * scroll-view 竖排图片流：
 *   - useComicReader 统一进度 / 历史 / 上下话切换（:key 重建 + :scroll-top 恢复进度）
 *   - 图片 mode="widthFix" 自适应宽度，点击 uni.previewImage 放大
 *   - 明暗背景由 shared comic-setting store 管理（跨端同偏好）
 *   - 图片 URL 规范化：copymanga 正常返回完整 https URL；遇到 // 或相对路径兜底补全
 */
import { proxyResourceUrl } from '@/api/http'
import {  useComicReader } from '@/composables/useComicReader'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// ─── 路由参数 ────────────────────────────────────────────────

const site = ref('')
const bookId = ref('')
const chapterId = ref('')
const routeTitle = ref('')
const routeAuthors = ref('')

const routeCoverUrl = ref('')
const routeLastChapter = ref('')

const hint = computed<ComicReaderHint | undefined>(() =>
  routeTitle.value || routeAuthors.value || routeCoverUrl.value || routeLastChapter.value
    ? {
        title: routeTitle.value,
        authors: routeAuthors.value ? routeAuthors.value.split(' / ') : undefined,
        coverUrl: routeCoverUrl.value || undefined,
        lastChapter: routeLastChapter.value || undefined,
      }
    : undefined,
)

const reader = useComicReader(site, bookId, hint)
const {
  chapter,
  pages,
  loading,
  error,
  scrollTop,
  progress,
  hasPrev,
  hasNext,
  openChapter,
  requestedChapterId,
  onScroll,
  saveNow,
  prevChapter,
  nextChapter,
  setViewportHeight,
  settingStore,
} = reader

const isLight = computed(() => settingStore.readerBackground === 'light')

function toggleBackground() {
  settingStore.readerBackground = isLight.value ? 'dark' : 'light'
}

// ─── 目录弹窗（章节选择） ────────────────────────────────────

const catalogVisible = ref(false)
const catalogGroups = ref<ComicGroup[]>([])
const catalogActiveGroupId = ref('')
const catalogChapters = ref<ComicChapter[]>([])
const catalogChapterPage = ref(1)
const catalogCanLoadMore = ref(false)
const catalogLoading = ref(false)

let catalogLoadSeq = 0

async function openCatalog() {
  catalogVisible.value = true
  catalogLoading.value = true
  try {
    if (catalogGroups.value.length) {
      // 重新打开时重置到第一页，避免残留上次的分页状态
      catalogChapters.value = []
      catalogChapterPage.value = 1
      catalogCanLoadMore.value = false
      // 详情已缓存时直接重拉第一页（loading 由 loadCatalogChapters 接管）
      catalogLoading.value = false
      await loadCatalogChapters(true)
      return
    }
    const detail = await getComicBookDetail(site.value, bookId.value)
    const groups = detail.groups?.length
      ? detail.groups
      : [{ id: 'default', name: '默认', chapterCount: 0 }]
    catalogGroups.value = groups
    catalogActiveGroupId.value = groups[0].id
    // 详情加载完成，章节拉取（loading 由 loadCatalogChapters 接管）
    catalogLoading.value = false
    await loadCatalogChapters(true)
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '加载目录失败', icon: 'none' })
  }
  finally {
    catalogLoading.value = false
  }
}

async function loadCatalogChapters(reset = false) {
  if (!catalogActiveGroupId.value) return
  // 防重入：不提前 return，而是作废在途请求——旧响应被 seq 丢弃，
  // 新请求（切分组 / 再次加载更多）继续，避免旧分组数据覆盖新分组
  const seq = ++catalogLoadSeq
  catalogLoading.value = true
  const p = reset ? 1 : catalogChapterPage.value + 1
  try {
    const list = await getComicChapters(site.value, bookId.value, catalogActiveGroupId.value, p)
    // 过期响应丢弃：期间可能已切换到别的分组
    if (seq !== catalogLoadSeq) return
    if (reset) catalogChapters.value = list
    else catalogChapters.value.push(...list)
    catalogChapterPage.value = p
    const group = catalogGroups.value.find(g => g.id === catalogActiveGroupId.value)
    catalogCanLoadMore.value = !!group && group.chapterCount > catalogChapters.value.length
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '加载章节失败', icon: 'none' })
  }
  finally {
    if (seq === catalogLoadSeq) catalogLoading.value = false
  }
}

async function onCatalogGroupTap(groupId: string) {
  if (groupId === catalogActiveGroupId.value) return
  catalogActiveGroupId.value = groupId
  catalogChapters.value = []
  catalogChapterPage.value = 1
  await loadCatalogChapters(true)
}

function pickChapter(c: ComicChapter) {
  catalogVisible.value = false
  chapterId.value = c.id
  openChapter(c.id)
}

// ─── 图片 URL 处理 ───────────────────────────────────────────

function normalizePageUrl(url: string): string {
  if (!url) return ''
  if (url.startsWith('http://') || url.startsWith('https://')) {
    return proxyResourceUrl(url)
  }
  if (url.startsWith('//')) {
    return proxyResourceUrl(`https:${url}`)
  }
  // 理论上的相对路径兜底：直接透传（H5 代理 / APP 直连都按原样处理）
  return proxyResourceUrl(url)
}

const previewUrls = computed(() => pages.value.map(p => normalizePageUrl(p.url)))

function previewImage(url: string) {
  const current = normalizePageUrl(url)
  uni.previewImage({
    urls: previewUrls.value,
    current,
  })
}

function goBack() {
  const pagesStack = getCurrentPages()
  if (pagesStack.length > 1) {
    uni.navigateBack()
  }
  else {
    uni.switchTab({ url: '/pages/my/index' })
  }
}

// ─── 生命周期 ────────────────────────────────────────────────

onLoad((options) => {
  site.value = options?.site || ''
  bookId.value = options?.bookId || ''
  chapterId.value = options?.chapterId ? decodeURIComponent(options.chapterId) : ''
  routeTitle.value = options?.title ? decodeURIComponent(options.title) : ''
  routeAuthors.value = options?.authors ? decodeURIComponent(options.authors) : ''
  routeCoverUrl.value = options?.coverUrl ? decodeURIComponent(options.coverUrl) : ''
  routeLastChapter.value = options?.lastChapter ? decodeURIComponent(options.lastChapter) : ''
  if (chapterId.value) {
    openChapter(chapterId.value)
  }
})

onReady(() => {
  // 测量 scroll-view 视口高度，用于进度计算
  uni.createSelectorQuery()
    .select('.reader-scroll')
    .boundingClientRect((rect: any) => {
      if (rect?.height) setViewportHeight(rect.height)
    })
    .exec()
})

onUnmounted(() => {
  saveNow()
})
</script>

<template>
  <view class="reader" :class="{ 'reader--light': isLight }">
    <!-- 顶栏 -->
    <view class="reader-topbar" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="topbar-row">
        <view class="topbar-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
        <view class="topbar-title">
          {{ routeTitle || '漫画阅读' }}
        </view>
        <view class="topbar-btn" @tap="toggleBackground">
          <wd-icon :name="isLight ? 'moon' : 'sunny'" size="18px" color="var(--zy-text)" />
        </view>
      </view>
      <view class="chapter-nav-row">
        <view
          class="chapter-nav-btn"
          :class="{ 'chapter-nav-disabled': !hasPrev }"
          @tap="prevChapter"
        >
          <text>上一话</text>
        </view>
        <view class="chapter-nav-btn chapter-nav-btn--catalog" @tap="openCatalog">
          <wd-icon name="list" size="14px" color="var(--zy-text-secondary)" />
          <text>目录</text>
        </view>
        <view class="chapter-nav-title" @tap="openCatalog">
          {{ chapter?.title || '加载中...' }}
        </view>
        <view
          class="chapter-nav-btn chapter-nav-btn--primary"
          :class="{ 'chapter-nav-disabled': !hasNext }"
          @tap="nextChapter"
        >
          <text>下一话</text>
        </view>
      </view>
    </view>

    <!-- 进度条 -->
    <view class="progress-track">
      <view class="progress-fill" :style="{ width: `${(progress * 100).toFixed(2)}%` }" />
    </view>

    <!-- 正文 -->
    <scroll-view
      :key="chapter?.id || 'empty'"
      scroll-y
      class="reader-scroll"
      :scroll-top="scrollTop"
      @scroll="onScroll"
    >
      <!-- Skeleton -->
      <view v-if="loading" class="reader-loading">
        <view v-for="i in 3" :key="`sk${ i}`" class="comic-skel" />
      </view>

      <!-- Error -->
      <view v-else-if="error" class="reader-error">
        <wd-icon name="info-circle" size="48px" color="var(--zy-text-dim)" />
        <text class="reader-error-text">
          {{ error }}
        </text>
        <view class="retry-btn" @tap="requestedChapterId && openChapter(requestedChapterId)">
          <text class="retry-text">
            重试
          </text>
        </view>
      </view>

      <!-- Pages -->
      <view v-else-if="pages.length" class="page-list">
        <image
          v-for="p in pages"
          :key="p.index"
          :src="normalizePageUrl(p.url)"
          mode="widthFix"
          class="comic-page"
          :lazy-load="true"
          :show-menu-by-longpress="true"
          @tap="previewImage(p.url)"
        />
        <view class="chapter-nav-bottom">
          <view
            class="nav-chapter-btn"
            :class="{ 'nav-chapter-disabled': !hasPrev }"
            @tap="prevChapter"
          >
            <text>上一话</text>
          </view>
          <view
            class="nav-chapter-btn nav-chapter-btn--primary"
            :class="{ 'nav-chapter-disabled': !hasNext }"
            @tap="nextChapter"
          >
            <text>下一话</text>
          </view>
        </view>
      </view>

      <!-- Empty -->
      <view v-else class="reader-error">
        <wd-icon name="photo" size="48px" color="var(--zy-text-dim)" />
        <text class="reader-error-text">
          章节内容为空
        </text>
      </view>
    </scroll-view>

    <!-- 目录弹窗 -->
    <wd-popup
      v-model="catalogVisible"
      position="bottom"
      :safe-area-inset-bottom="true"
      custom-style="border-radius: 24rpx 24rpx 0 0; max-height: 80vh; background: var(--zy-bg);"
    >
      <view class="catalog">
        <view class="catalog-header">
          <text class="catalog-title">
            目录
          </text>
          <view class="catalog-close" @tap="catalogVisible = false">
            <wd-icon name="close" size="16px" color="var(--zy-text-secondary)" />
          </view>
        </view>
        <scroll-view scroll-x class="catalog-groups">
          <view
            v-for="g in catalogGroups"
            :key="g.id"
            class="catalog-group"
            :class="{ 'catalog-group--active': g.id === catalogActiveGroupId }"
            @tap="onCatalogGroupTap(g.id)"
          >
            <text class="catalog-group-name">
              {{ g.name }}
            </text>
            <text class="catalog-group-count">
              {{ g.chapterCount }}
            </text>
          </view>
        </scroll-view>
        <scroll-view scroll-y class="catalog-chapters">
          <view v-if="catalogLoading" class="catalog-tip">
            <text class="catalog-tip-text">
              加载中...
            </text>
          </view>
          <view v-else-if="catalogChapters.length" class="catalog-chapter-grid">
            <view
              v-for="c in catalogChapters"
              :key="c.id"
              class="catalog-chapter"
              :class="{ 'catalog-chapter--current': c.id === chapter?.id }"
              @tap="pickChapter(c)"
            >
              <text class="catalog-chapter-text">
                {{ c.title }}
              </text>
            </view>
          </view>
          <view v-else class="catalog-tip">
            <text class="catalog-tip-text">
              暂无章节
            </text>
          </view>
          <view v-if="catalogCanLoadMore" class="catalog-more" @tap="loadCatalogChapters(false)">
            <text class="catalog-more-text">
              加载更多
            </text>
          </view>
        </scroll-view>
      </view>
    </wd-popup>
  </view>
</template>

<style lang="scss" scoped>
.reader {
  height: 100vh;
  background: #141518;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* ── 顶栏 ── */
.reader-topbar {
  flex-shrink: 0;
  background: #1a1c20;
  border-bottom: 1rpx solid rgba(255, 255, 255, 0.06);
}

.topbar-row {
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 8rpx 16rpx;
}

.topbar-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.topbar-title {
  flex: 1;
  min-width: 0;
  text-align: center;
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chapter-nav-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 0 24rpx 16rpx;
}

.chapter-nav-btn {
  padding: 10rpx 24rpx;
  border-radius: 999rpx;
  background: rgba(255, 255, 255, 0.06);
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  flex-shrink: 0;

  &:active:not(.chapter-nav-disabled) {
    background: rgba(255, 255, 255, 0.12);
  }
}

.chapter-nav-btn--primary {
  background: rgba(var(--wot-color-theme-rgb), 0.15);
  color: var(--zy-accent);
}

.chapter-nav-disabled {
  opacity: 0.35;
}

.chapter-nav-title {
  flex: 1;
  min-width: 0;
  text-align: center;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── 进度条 ── */
.progress-track {
  height: 4rpx;
  background: rgba(255, 255, 255, 0.06);
  flex-shrink: 0;
}

.progress-fill {
  height: 100%;
  background: var(--zy-accent);
  transition: width 0.1s linear;
  border-radius: 0 2rpx 2rpx 0;
}

/* ── 正文 ── */
.reader-scroll {
  flex: 1;
  overflow: hidden;
}

.page-list {
  padding: 20rpx 0 40rpx;
}

.comic-page {
  display: block;
  width: 100%;
  margin-bottom: 8rpx;
  background: #22242a;
}

.reader-loading {
  padding: 24rpx;
}

.comic-skel {
  aspect-ratio: 2 / 3;
  border-radius: 8rpx;
  background: #22242a;
  margin-bottom: 16rpx;
}

.reader-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding-top: 200rpx;
}

.reader-error-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.retry-btn {
  margin-top: 16rpx;
  padding: 12rpx 48rpx;
  border-radius: 999rpx;
  background: rgba(255, 255, 255, 0.08);
}

.retry-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.chapter-nav-bottom {
  display: flex;
  gap: 20rpx;
  justify-content: center;
  padding: 32rpx 24rpx 48rpx;
}

.nav-chapter-btn {
  flex: 1;
  max-width: 360rpx;
  height: 80rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 999rpx;
  background: rgba(255, 255, 255, 0.06);
  font-size: 26rpx;
  color: var(--zy-text-secondary);

  &:active:not(.nav-chapter-disabled) {
    background: rgba(255, 255, 255, 0.12);
  }
}

.nav-chapter-btn--primary {
  background: rgba(var(--wot-color-theme-rgb), 0.15);
  color: var(--zy-accent);
}

.nav-chapter-disabled {
  opacity: 0.35;
}

/* ── 目录弹窗 ── */
.catalog {
  display: flex;
  flex-direction: column;
  max-height: 80vh;
}

.catalog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 24rpx 32rpx 16rpx;
  flex-shrink: 0;
}

.catalog-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.catalog-close {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.catalog-groups {
  white-space: nowrap;
  padding: 8rpx 32rpx 16rpx;
  flex-shrink: 0;
}

.catalog-group {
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

  &.catalog-group--active {
    color: var(--zy-accent);
    border-color: var(--zy-accent);
    background: rgba(var(--wot-color-theme-rgb), 0.08);
  }
}

.catalog-group-count {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

.catalog-chapters {
  max-height: 50vh;
  padding: 8rpx 32rpx 32rpx;
  box-sizing: border-box;
}

.catalog-chapter-grid {
  display: grid;
  /* minmax(0,1fr)：防止长章节名 min-content 撑破轨道导致横向溢出 */
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12rpx;
}

.catalog-chapter {
  padding: 16rpx 12rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
  overflow: hidden;

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.06);
  }

  &.catalog-chapter--current {
    background: rgba(var(--wot-color-theme-rgb), 0.08);
    border-color: var(--zy-accent);

    .catalog-chapter-text {
      color: var(--zy-accent);
    }
  }
}

.catalog-chapter-text {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.catalog-tip {
  padding: 60rpx 0;
  text-align: center;
}

.catalog-tip-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.catalog-more {
  text-align: center;
  padding: 24rpx 0 8rpx;
}

.catalog-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

/* ── 日间模式覆盖 ── */
.reader--light {
  background: #f5f5f4;

  .reader-topbar {
    background: #fff;
    border-bottom: 1rpx solid rgba(0, 0, 0, 0.08);
  }

  .chapter-nav-btn {
    background: rgba(0, 0, 0, 0.05);
    color: #555;
  }

  .chapter-nav-btn--primary {
    background: rgba(var(--wot-color-theme-rgb), 0.12);
    color: var(--zy-accent);
  }

  .chapter-nav-title {
    color: #999;
  }

  .progress-track {
    background: rgba(0, 0, 0, 0.08);
  }

  .comic-page {
    background: #e8e8e6;
  }

  .comic-skel {
    background: #e8e8e6;
  }

  .retry-btn {
    background: rgba(0, 0, 0, 0.06);
  }

  .nav-chapter-btn {
    background: #fff;
    border: 1rpx solid rgba(0, 0, 0, 0.1);
    color: #444;
  }

  .nav-chapter-btn--primary {
    background: rgba(var(--wot-color-theme-rgb), 0.12);
    color: var(--zy-accent);
    border-color: transparent;
  }
}
</style>