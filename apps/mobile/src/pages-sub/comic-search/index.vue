<script setup lang="ts">
import type {ComicListItem} from '@zplayer/shared/comic';
/**
 * 漫画搜索页（移动端）
 *
 * 顶栏搜索框 + 本地搜索历史（uni storage）+ 结果网格（ComicCard）。
 * 支持从首页 / 详情页带 keyword 参数进入自动搜索。
 */
import {  searchComic, useComicSettingStore } from '@zplayer/shared/comic'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const settingStore = useComicSettingStore()
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// ─── Search state ───────────────────────────────────────────

const keyword = ref('')
const loading = ref(false)
const searched = ref(false)
const results = ref<ComicListItem[]>([])

// ─── Search history ─────────────────────────────────────────

const HISTORY_KEY = '__comic_search_history__'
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

// ─── Search ─────────────────────────────────────────────────

async function onSearch() {
  const q = keyword.value.trim()
  if (!q) return

  loading.value = true
  searched.value = true
  saveHistory(q)
  settingStore.lastSearchKeyword = q

  try {
    results.value = await searchComic(q)
  }
  catch (e: any) {
    console.error('[Comic] 搜索失败:', e)
    uni.showToast({ title: e?.message || '搜索失败', icon: 'none' })
  }
  finally {
    loading.value = false
  }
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

// 路由参数安全解码：关键词可能包含 % 等特殊字符，decodeURIComponent 会抛 URIError
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  }
  catch {
    return value
  }
}

onLoad((options) => {
  loadHistory()
  const kw = options?.keyword ? safeDecode(options.keyword) : (settingStore.lastSearchKeyword || '')
  if (kw) {
    keyword.value = kw
    onSearch()
  }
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
            placeholder="漫画名 / 作者..."
            @search="onSearch"
            @clear="keyword = ''; searched = false; results = []"
          />
        </view>
      </view>
    </view>

    <!-- Skeleton -->
    <view v-if="loading" class="comic-grid" style="padding: 24rpx;">
      <view v-for="i in 9" :key="`sk${ i}`" class="comic-skel" />
    </view>

    <!-- Results -->
    <scroll-view v-else-if="results.length" scroll-y class="results-scroll">
      <view class="comic-grid" style="padding: 24rpx;">
        <ComicCard
          v-for="b in results"
          :key="b.bookId"
          :cover-url="b.coverUrl"
          :title="b.title"
          :authors="b.authors"
          :last-chapter="b.lastChapter"
          @tap="openComic(b)"
        />
      </view>
    </scroll-view>

    <!-- Empty result -->
    <view v-else-if="searched" class="empty-state">
      <wd-icon name="search" size="48px" color="var(--zy-text-dim)" />
      <text class="empty-text">
        未找到相关漫画
      </text>
    </view>

    <!-- Initial: history -->
    <scroll-view v-else scroll-y class="initial-scroll">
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

      <!-- Nothing at all -->
      <view v-if="!searchHistory.length" class="empty-state">
        <wd-icon name="photo" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">
          搜索漫画，发现好看的作品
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
  padding: 12rpx 24rpx;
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

.results-scroll,
.initial-scroll {
  flex: 1;
  overflow: hidden;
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

/* Tags */
.tag-section {
  padding: 24rpx;
}

.tag-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20rpx;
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
  padding: 10rpx 20rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;
}

.tag-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.tag-del {
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding-top: 200rpx;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}
</style>