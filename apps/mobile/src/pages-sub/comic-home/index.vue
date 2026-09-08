<script setup lang="ts">
import type {ComicListItem,ComicSourceHealth} from '@zplayer/shared/comic';

import {  comicDotClassFor, comicFormatRelativeTime, getAllComicAdapters, getComicHome, summarizeComicHealth ,
  useComicBookshelfStore,
  useComicHistoryStore,
  
  useComicSettingStore,
  useComicSourceHealth,
  useComicSourceHealthStore,
  useComicSourceStore
 } from '@zplayer/shared/comic'

/**
 * 漫画首页（移动端）
 *
 * 顶部搜索入口 + 漫画源健康检测（pill + action-sheet）+ 每周免费 / 每周更新网格。
 * 数据源由手动导入或私有聚合插件启用后动态注册。
 */
import { computed, ref, shallowRef, watch } from 'vue'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

const bookshelfStore = useComicBookshelfStore()
const historyStore = useComicHistoryStore()
const settingStore = useComicSettingStore()

// ─── 首页数据 ────────────────────────────────────────────────

const loading = ref(true)
const weeklyFree = ref<ComicListItem[]>([])
const weeklyUpdates = ref<ComicListItem[]>([])
// 是否因「无源」跳过过上一次 load（用于 onShow 判断是否需要在用户拉取聚合插件后重载）
let skippedEmpty = false

async function load() {
  if (!getAllComicAdapters().length) {
    // 只首次提示，避免每次 onShow 都 toast
    if (!skippedEmpty) {
      uni.showToast({ title: '暂无漫画源，请先通过「聚合插件」导入', icon: 'none' })
      skippedEmpty = true
    }
    loading.value = false
    return
  }
  skippedEmpty = false
  loading.value = true
  try {
    const home = await getComicHome()
    weeklyFree.value = home.weeklyFree
    weeklyUpdates.value = home.weeklyUpdates
  }
  catch (e) {
    console.error('[Comic] 首页加载失败:', e)
    uni.showToast({ title: '漫画首页加载失败', icon: 'none' })
  }
  finally {
    loading.value = false
  }
}

function goToSearch() {
  uni.navigateTo({ url: '/pages-sub/comic-search/index' })
}

function goToShelf() {
  uni.navigateTo({ url: '/pages-sub/comic-shelf/index?tab=shelf' })
}

function goToHistory() {
  uni.navigateTo({ url: '/pages-sub/comic-shelf/index?tab=history' })
}

function goToRanking() {
  uni.navigateTo({ url: '/pages-sub/comic-ranking/index' })
}

function goBack() {
  uni.navigateBack()
}

function openComic(item: ComicListItem) {
  const params = [
    `site=${item.site}`,
    `bookId=${encodeURIComponent(item.bookId)}`,
    `title=${encodeURIComponent(item.title || '')}`,
    `authors=${encodeURIComponent(item.authors?.join(' / ') || '')}`,
  ].join('&')
  uni.navigateTo({ url: `/pages-sub/comic-detail/index?${params}` })
}

// ─── 漫画源健康检测（参照 novel-home：pill + action-sheet） ──

const healthStore = useComicSourceHealthStore()
const { checkOne } = useComicSourceHealth()
const comicSourceStore = useComicSourceStore()
const adapterRevision = shallowRef(0)
watch(
  () => ({
    customRules: comicSourceStore.customRules,
    enabledBuiltinKeys: comicSourceStore.enabledBuiltinKeys,
  }),
  () => {
    adapterRevision.value++
  },
  { deep: true },
)
const allAdapters = computed(() => {
  void adapterRevision.value
  return getAllComicAdapters()
})

const healthSheetVisible = ref(false)
const healthSheetSiteId = ref('')

const healthSheetTitle = computed(() => {
  const adapter = allAdapters.value.find(a => a.key === healthSheetSiteId.value)
  return adapter ? `${adapter.name} 健康状态` : '漫画源健康状态'
})

const healthSheetContent = computed<ComicSourceHealth | null>(() => {
  if (!healthSheetSiteId.value) return null
  return healthStore.results[healthSheetSiteId.value] || null
})

function onHealthDotTap(siteId: string) {
  healthSheetSiteId.value = siteId
  healthSheetVisible.value = true
}

async function onRefreshHealth() {
  if (!healthSheetSiteId.value) return
  await checkOne(healthSheetSiteId.value)
}

// ─── 漫画源切换（同族镜像：copymanga / rela1-3） ──────────

const siteSheetVisible = ref(false)

const currentSiteName = computed(() => {
  return allAdapters.value.find(a => a.key === settingStore.currentSite)?.name || '漫画源'
})

const siteActions = computed(() =>
  allAdapters.value.map(a => ({
    name: a.name,
    color: a.key === settingStore.currentSite ? 'var(--zy-accent)' : 'var(--zy-text)',
  })),
)

function onSiteSelect({ index }: { index: number }) {
  const adapter = allAdapters.value[index]
  if (!adapter) return
  siteSheetVisible.value = false
  if (adapter.key === settingStore.currentSite) return
  settingStore.currentSite = adapter.key
  uni.showToast({ title: `已切换到 ${  adapter.name}`, icon: 'none' })
  load()
  checkOne(adapter.key)
}

onLoad(load)
watch(allAdapters, (adapters) => {
  if (skippedEmpty && adapters.length > 0) void load()
})
// 用户从聚合插件页 navigateBack 回来时 onShow 触发：之前因无源跳过、现在有源了 → 重新加载
onShow(() => {
  if (skippedEmpty && getAllComicAdapters().length) load()
})
</script>

<template>
  <view class="home-page">
    <!-- Header -->
    <view class="home-header" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
        <view class="search-trigger" @tap="goToSearch">
          <wd-icon name="search" size="16px" color="var(--zy-text-dim)" />
          <text class="search-placeholder">
            搜索漫画...
          </text>
        </view>
        <view class="site-switch-btn" @tap="siteSheetVisible = true">
          <wd-icon name="swap" size="14px" color="var(--zy-text-dim)" />
          <text class="site-switch-text">
            {{ currentSiteName }}
          </text>
        </view>
      </view>
    </view>

    <!-- 漫画源健康状态 -->
    <view class="source-health-bar">
      <view
        v-for="adapter in allAdapters"
        :key="adapter.key"
        class="source-health-pill"
        @tap="onHealthDotTap(adapter.key)"
      >
        <view class="health-dot" :class="comicDotClassFor(adapter.key, healthStore.results)" />
        <text class="source-health-name">
          {{ adapter.name }}
        </text>
      </view>
    </view>

    <!-- 快捷入口：书架 / 历史 / 排行 -->
    <view class="quick-bar">
      <view class="quick-item" @tap="goToShelf">
        <view class="quick-icon">
          <wd-icon name="folder-open" size="18px" color="var(--zy-accent)" />
        </view>
        <text class="quick-label">
          书架
        </text>
        <text v-if="bookshelfStore.books.length" class="quick-count">
          {{ bookshelfStore.books.length }}
        </text>
      </view>
      <view class="quick-item" @tap="goToHistory">
        <view class="quick-icon">
          <wd-icon name="time" size="18px" color="var(--zy-accent)" />
        </view>
        <text class="quick-label">
          历史
        </text>
        <text v-if="historyStore.history.length" class="quick-count">
          {{ historyStore.history.length }}
        </text>
      </view>
      <view class="quick-item" @tap="goToRanking">
        <view class="quick-icon">
          <wd-icon name="star" size="18px" color="var(--zy-accent)" />
        </view>
        <text class="quick-label">
          排行
        </text>
      </view>
    </view>

    <!-- Skeleton -->
    <scroll-view v-if="loading" scroll-y class="content-scroll">
      <view v-for="i in 2" :key="`sec${ i}`" class="section">
        <view class="nv-skel" style="width: 160rpx; height: 36rpx; margin-bottom: 20rpx;" />
        <view class="comic-grid">
          <view v-for="j in 6" :key="`sk${ i }-${ j}`" class="comic-skel" />
        </view>
      </view>
    </scroll-view>

    <!-- 内容 -->
    <scroll-view v-else scroll-y class="content-scroll">
      <view class="section">
        <view class="section-header">
          <text class="section-title">
            每周免费
          </text>
          <text class="section-count">
            {{ weeklyFree.length }} 部
          </text>
        </view>
        <view v-if="weeklyFree.length" class="comic-grid">
          <ComicCard
            v-for="b in weeklyFree"
            :key="b.bookId"
            :cover-url="b.coverUrl"
            :title="b.title"
            :authors="b.authors"
            :last-chapter="b.lastChapter"
            @tap="openComic(b)"
          />
        </view>
        <view v-else class="empty-area">
          <text class="empty-text">
            暂无每周免费
          </text>
        </view>
      </view>

      <view class="section">
        <view class="section-header">
          <text class="section-title">
            每周更新
          </text>
          <text class="section-count">
            {{ weeklyUpdates.length }} 部
          </text>
        </view>
        <view v-if="weeklyUpdates.length" class="comic-grid">
          <ComicCard
            v-for="b in weeklyUpdates"
            :key="b.bookId"
            :cover-url="b.coverUrl"
            :title="b.title"
            :authors="b.authors"
            :last-chapter="b.lastChapter"
            @tap="openComic(b)"
          />
        </view>
        <view v-else class="empty-area">
          <text class="empty-text">
            暂无每周更新
          </text>
        </view>
      </view>
    </scroll-view>

    <!-- 漫画源健康详情 -->
    <wd-action-sheet v-model="healthSheetVisible" :title="healthSheetTitle">
      <view v-if="healthSheetContent" class="health-detail">
        <view v-if="healthSheetContent.status === 'healthy'" class="health-row health-ok">
          <text class="health-status">
            健康
          </text>
          <text class="health-metric">
            {{ summarizeComicHealth(healthSheetContent) }}
          </text>
        </view>
        <view v-else-if="healthSheetContent.status === 'degraded'" class="health-row health-warn">
          <text class="health-status">
            部分能力异常
          </text>
          <view v-if="healthSheetContent.capabilities" class="health-caps">
            <text
              v-for="(status, cap) in healthSheetContent.capabilities"
              :key="cap"
              class="cap-item"
              :class="status === 'fail' ? 'cap-fail' : 'cap-ok'"
            >
              {{ cap }} {{ status === 'fail' ? '✗' : '✓' }}
            </text>
          </view>
          <text v-if="healthSheetContent.error" class="health-error">
            {{ healthSheetContent.error }}
          </text>
        </view>
        <view v-else-if="healthSheetContent.status === 'unhealthy'" class="health-row health-bad">
          <text class="health-status">
            检测失败
          </text>
          <text class="health-error">
            {{ healthSheetContent.error }}
          </text>
        </view>
        <view class="health-time">
          检测于 {{ comicFormatRelativeTime(healthSheetContent.checkedAt) }}
        </view>
        <view class="health-actions" @tap="onRefreshHealth">
          <wd-button size="small" plain :loading="healthStore.isSiteChecking(healthSheetSiteId)">
            重新检测
          </wd-button>
        </view>
      </view>
      <view v-else class="health-empty">
        <text>未检测</text>
      </view>
    </wd-action-sheet>

    <!-- 切换漫画源 -->
    <wd-action-sheet
      v-model="siteSheetVisible"
      :actions="siteActions"
      title="切换漫画源"
      cancel-text="取消"
      @select="onSiteSelect"
    />
  </view>
</template>

<style lang="scss" scoped>
/* ── 快捷入口 ── */
.quick-bar {
  display: flex;
  gap: 16rpx;
  padding: 16rpx 24rpx;
  flex-shrink: 0;
}

.quick-item {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10rpx;
  height: 72rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.06);
  }
}

.quick-icon {
  display: flex;
  align-items: center;
}

.quick-label {
  font-size: 26rpx;
  color: var(--zy-text);
}

.quick-count {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.home-page {
  height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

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
  height: 64rpx;
  padding: 0 20rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;
}

.search-placeholder {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.site-switch-btn {
  display: flex;
  align-items: center;
  gap: 8rpx;
  height: 64rpx;
  padding: 0 20rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;
  flex-shrink: 0;
}

.site-switch-text {
  font-size: 24rpx;
  color: var(--zy-text);
  max-width: 160rpx;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* 漫画源健康状态 */
.source-health-bar {
  display: flex;
  gap: 12rpx;
  padding: 16rpx 24rpx;
  overflow-x: auto;
  flex-wrap: nowrap;
  flex-shrink: 0;
}

.source-health-pill {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 6rpx 14rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;
  flex-shrink: 0;
}

.health-dot {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  background: #ccc;
}

.source-health-name {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
}

/* 健康色点 */
.dot-healthy { background: #4caf50 !important; }
.dot-degraded { background: #ffa726 !important; }
.dot-unhealthy { background: #f44336 !important; }
.dot-unknown { background: #ccc !important; }

/* 健康详情弹层 */
.health-detail {
  padding: 24rpx 32rpx 40rpx;
}

.health-row {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  padding: 16rpx 0;
}

.health-ok .health-status { color: #4caf50; font-size: 28rpx; font-weight: 600; }
.health-ok .health-metric { font-size: 24rpx; color: var(--zy-text-secondary); }
.health-warn .health-status { color: #ffa726; font-size: 28rpx; font-weight: 600; }
.health-warn .health-error { font-size: 22rpx; color: var(--zy-text-dim); }
.health-bad .health-status { color: #f44336; font-size: 28rpx; font-weight: 600; }
.health-bad .health-error { font-size: 22rpx; color: var(--zy-text-dim); }

.health-caps {
  display: flex;
  gap: 16rpx;
  margin-top: 4rpx;
  flex-wrap: wrap;
}

.cap-item { font-size: 24rpx; }
.cap-ok { color: #4caf50; }
.cap-fail { color: #f44336; }

.health-time {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  margin-top: 8rpx;
}

.health-actions {
  margin-top: 16rpx;
}

.health-empty {
  padding: 40rpx;
  text-align: center;
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* 内容 */
.content-scroll {
  flex: 1;
  overflow: hidden;
}

.section {
  padding: 24rpx 24rpx 8rpx;
}

.section-header {
  display: flex;
  align-items: baseline;
  gap: 12rpx;
  margin-bottom: 20rpx;
}

.section-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.section-count {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.comic-grid {
  display: grid;
  /* auto-fill：列数随屏宽自适应（手机 3 列不变）；固定 min 200rpx 防止 nowrap 文本 min-content 撑破轨道 */
  grid-template-columns: repeat(auto-fill, minmax(200rpx, 1fr));
  gap: 20rpx;
}

.comic-skel {
  aspect-ratio: 2 / 3;
  border-radius: 16rpx;
  background: var(--zy-bg-card);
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
</style>
