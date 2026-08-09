<script setup lang="ts">
/**
 * 漫画排行榜（移动端）
 *
 * 3 列网格 + 加载更多分页；数据源当前漫画源 ranks（shared getComicRanking，默认 copymanga）。
 */
import { getComicRanking, type ComicListItem } from '@zplayer/shared/comic'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

const list = ref<ComicListItem[]>([])
const loading = ref(false)
const loadingMore = ref(false)
const page = ref(1)
const hasMore = ref(true)

let loadSeq = 0

async function load(reset = false) {
  // 防重入：加载更多连点 / reset 与 append 并发时忽略重复触发
  if (loading.value || loadingMore.value) return
  const seq = ++loadSeq
  const p = reset ? 1 : page.value + 1
  if (reset) loading.value = true
  else loadingMore.value = true
  try {
    const items = await getComicRanking(p)
    if (seq !== loadSeq) return
    if (reset) list.value = items
    else list.value.push(...items)
    page.value = p
    hasMore.value = items.length > 0
  }
  catch (e) {
    console.error('[Comic] 排行榜加载失败:', e)
    uni.showToast({ title: '排行榜加载失败', icon: 'none' })
  }
  finally {
    if (seq === loadSeq) {
      loading.value = false
      loadingMore.value = false
    }
  }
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

onLoad(() => load(true))
</script>

<template>
  <view class="rank-page">
    <!-- Header -->
    <view class="nav" :style="{ paddingTop: statusBarHeight + 'px' }">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
      </view>
      <view class="nav-title">漫画排行</view>
      <view class="nav-btn" />
    </view>

    <!-- Skeleton -->
    <scroll-view v-if="loading" scroll-y class="rank-scroll">
      <view class="comic-grid">
        <view v-for="i in 9" :key="'sk' + i" class="comic-skel" />
      </view>
    </scroll-view>

    <!-- 内容 -->
    <scroll-view v-else scroll-y class="rank-scroll">
      <view v-if="list.length" class="comic-grid">
        <view v-for="(b, idx) in list" :key="b.bookId" class="rank-item">
          <view class="rank-no" :class="{ 'rank-no--top': idx < 3 }">{{ idx + 1 }}</view>
          <ComicCard
            :cover-url="b.coverUrl"
            :title="b.title"
            :authors="b.authors"
            :last-chapter="b.lastChapter"
            @tap="openComic(b)"
          />
        </view>
      </view>
      <view v-else class="empty-area">
        <wd-icon name="star" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">暂无排行数据</text>
      </view>
      <view v-if="hasMore" class="load-more" @tap="load(false)">
        <text class="load-more-text">{{ loadingMore ? '加载中...' : '加载更多' }}</text>
      </view>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.rank-page {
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

.rank-scroll {
  flex: 1;
  overflow: hidden;
}

.comic-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 20rpx;
  padding: 16rpx 24rpx 24rpx;
}

.rank-item {
  position: relative;
}

.rank-no {
  position: absolute;
  top: 8rpx;
  left: 8rpx;
  z-index: 2;
  min-width: 36rpx;
  height: 36rpx;
  padding: 0 8rpx;
  border-radius: 8rpx;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22rpx;
  font-weight: 700;
  color: #fff;
}

.rank-no--top {
  background: var(--zy-accent);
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
  padding: 160rpx 0;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.load-more {
  text-align: center;
  padding: 24rpx 0 48rpx;
}

.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}
</style>
