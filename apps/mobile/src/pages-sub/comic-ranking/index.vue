<script setup lang="ts">
/**
 * 漫画排行榜（移动端）
 *
 * 3 列网格 + z-paging 滚动加载更多；数据源当前漫画源 ranks（shared getComicRanking，默认 copymanga）。
 */
import { getComicRanking, type ComicListItem } from '@zplayer/shared/comic'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const sysInfo = uni.getSystemInfoSync()
const statusBarHeight = sysInfo.statusBarHeight || 0

// px → rpx：1rpx = windowWidth / 750，1rpx 高度在不同屏幕宽度下视觉一致（项目 z-paging 惯例）
function px2rpx(px: number) {
  return Math.round(px * 750 / sysInfo.windowWidth)
}

const pagingRef = ref<any>(null)
const list = ref<ComicListItem[]>([])
const pagingStyle = reactive<{ height: string; backgroundColor: string }>({
  // 兜底值，onMounted 量完 header 后覆盖
  height: `${px2rpx(sysInfo.windowHeight - statusBarHeight - 44)}rpx`,
  backgroundColor: 'var(--zy-bg)',
})

onMounted(() => {
  const query = uni.createSelectorQuery()
  query
    .select('.nav')
    .boundingClientRect((rect: any) => {
      if (rect) {
        pagingStyle.height = `${px2rpx(sysInfo.windowHeight - rect.height)}rpx`
      }
    })
    .exec()
})

async function queryList(pageNo: number) {
  try {
    const items = await getComicRanking(pageNo)
    pagingRef.value?.complete(items)
  }
  catch {
    pagingRef.value?.complete(false)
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

    <z-paging
      ref="pagingRef"
      v-model="list"
      :fixed="false"
      :paging-style="pagingStyle"
      :default-page-size="21"
      :refresher-enabled="true"
      @query="queryList"
    >
      <view class="comic-grid">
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

      <template #empty>
        <view class="empty-area">
          <wd-icon name="star" size="48px" color="var(--zy-text-dim)" />
          <text class="empty-text">暂无排行数据</text>
        </view>
      </template>
    </z-paging>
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

.comic-grid {
  display: grid;
  /* minmax(0,1fr)：禁止 nowrap 文本 min-content 撑破轨道，保证三列严格等宽不溢出 */
  grid-template-columns: repeat(3, minmax(0, 1fr));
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
