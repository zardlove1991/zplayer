<template>
  <view class="fav-page">
    <view class="fav-header">
      <text class="fav-title">{{ activeTab === 0 ? '收藏' : '历史' }}</text>
      <view class="tab-switch">
        <view class="tab-btn" :class="{ active: activeTab === 0 }" @tap="activeTab = 0">
          <text class="tab-btn-text">收藏</text>
        </view>
        <view class="tab-btn" :class="{ active: activeTab === 1 }" @tap="activeTab = 1">
          <text class="tab-btn-text">历史</text>
        </view>
      </view>
    </view>

    <view v-if="activeTab === 0" class="fav-content">
      <view v-if="favoriteStore.favorites.length" class="list">
        <view
          v-for="item in favoriteStore.favorites"
          :key="`${item.id}-${item.siteId}`"
          class="list-item"
          @tap="goDetail(item.id, item.siteId)"
        >
          <image class="item-poster" :src="item.pic" mode="aspectFill" lazy-load />
          <view class="item-info">
            <text class="item-name">{{ item.name }}</text>
            <text v-if="item.type" class="item-sub">{{ item.type }}</text>
          </view>
        </view>
      </view>
      <view v-else class="empty">
        <text class="empty-text">暂无收藏</text>
      </view>
    </view>

    <view v-else class="fav-content">
      <view v-if="historyStore.history.length" class="history-bar">
        <text class="history-count">{{ historyStore.history.length }} 条记录</text>
        <text class="clear-link" @tap="clearAllHistory">清除</text>
      </view>
      <view v-if="historyStore.history.length" class="list">
        <view
          v-for="item in historyStore.history"
          :key="`${item.id}-${item.siteId}-${item.playFlag}`"
          class="list-item"
          @tap="goPlay(item)"
        >
          <image class="item-poster" :src="item.pic" mode="aspectFill" lazy-load />
          <view class="item-info">
            <text class="item-name">{{ item.name }}</text>
            <text class="item-sub">{{ getSiteName(item.siteId) }} · {{ item.episodeName }}</text>
            <view class="item-meta">
              <text class="item-time">{{ formatTime(item.updatedAt) }}</text>
              <text v-if="item.duration" class="item-progress">{{ formatProgress(item.progress, item.duration) }}</text>
            </view>
          </view>
        </view>
      </view>
      <view v-else class="empty">
        <text class="empty-text">暂无播放记录</text>
      </view>
    </view>

    <wd-tabbar
      :model-value="currentTab"
      fixed
      safe-area-inset-bottom
      bordered
      placeholder
      @change="handleTabChange"
    >
      <wd-tabbar-item name="home" title="首页" icon="home" />
      <wd-tabbar-item name="star" title="收藏" icon="star" />
      <wd-tabbar-item name="live" title="直播" icon="play-circle-stroke" />
      <wd-tabbar-item name="user" title="我的" icon="user" />
    </wd-tabbar>
  </view>
</template>
<script setup lang="ts">
definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});
import { useFavoriteStore } from '@/stores/favorite';
import type { HistoryItem } from '@/stores/history';
import { useHistoryStore } from '@/stores/history';
import { useSiteStore } from '@/stores/site';

const siteStore = useSiteStore();
const favoriteStore = useFavoriteStore();
const historyStore = useHistoryStore();

const activeTab = ref(0);

function goDetail(id: string, siteId: string) {
  const prevSiteId = siteStore.currentSiteId;
  if (siteId !== prevSiteId) {
    siteStore.setCurrentSite(siteId);
  }
  uni.navigateTo({ url: `/pages-sub/detail/index?id=${id}` });
}

function getSiteName(siteId: string): string {
  return siteStore.sites.find(s => s.id === siteId)?.name || '未知源';
}

function goPlay(item: HistoryItem) {
  if (!item.playUrls?.length) {
    goDetail(item.id, item.siteId);
    return;
  }
  const prevSiteId = siteStore.currentSiteId;
  if (item.siteId !== prevSiteId) {
    siteStore.setCurrentSite(item.siteId);
  }
  const urls = JSON.stringify(item.playUrls);
  const params = [
    `id=${item.id}`,
    `name=${encodeURIComponent(item.name)}`,
    `pic=${encodeURIComponent(item.pic || '')}`,
    `flag=${encodeURIComponent(item.playFlag)}`,
    `index=${item.episodeIndex}`,
    `urls=${encodeURIComponent(urls)}`,
  ].join('&');
  uni.navigateTo({ url: `/pages-sub/player/index?${params}` });
}

function formatTime(ts: number) {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatProgress(progress: number, duration: number) {
  if (!duration) return '';
  return `${Math.round((progress / duration) * 100)}%`;
}

function clearAllHistory() {
  uni.showModal({
    title: '确认清除',
    content: '确定要清除所有播放记录吗？',
    success: (res) => {
      if (res.confirm) historyStore.clearHistory();
    },
  });
}

const currentTab = ref('star');
const tabUrlMap: Record<string, string> = {
  home: '/pages/index/index',
  star: '/pages/favorites/index',
  live: '/pages/live/index',
  user: '/pages/my/index',
};
function handleTabChange({ value }: { value: string }) {
  if (value === currentTab.value) return;
  uni.switchTab({ url: tabUrlMap[value] });
}
</script>
<style lang="scss" scoped>
.fav-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

.fav-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 60rpx 32rpx 20rpx;
}

.fav-title {
  font-size: 44rpx;
  font-weight: 800;
  color: var(--zy-text);
}

.tab-switch {
  display: flex;
  background: var(--zy-border);
  border-radius: 32rpx;
  padding: 4rpx;
}

.tab-btn {
  padding: 10rpx 28rpx;
  border-radius: 28rpx;
  transition: all 0.2s;

  &.active {
    background: var(--zy-accent);
  }
}

.tab-btn-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.tab-btn.active .tab-btn-text {
  color: var(--zy-bg);
  font-weight: 600;
}

.fav-content {
  padding: 12rpx 32rpx;
}

.history-bar {
  display: flex;
  justify-content: space-between;
  padding: 8rpx 0 16rpx;
}

.history-count {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.clear-link {
  font-size: 24rpx;
  color: var(--zy-accent);
  opacity: 0.7;
}

.list-item {
  display: flex;
  gap: 24rpx;
  padding: 20rpx;
  background: var(--zy-bg-card);
  border-radius: 14rpx;
  margin-bottom: 16rpx;
  border: 1rpx solid var(--zy-border);
}

.item-poster {
  width: 130rpx;
  height: 180rpx;
  border-radius: 10rpx;
  flex-shrink: 0;
  background: var(--zy-bg-card-hover);
}

.item-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6rpx;
  overflow: hidden;
}

.item-name {
  font-size: 28rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-sub {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.item-meta {
  display: flex;
  gap: 16rpx;
  margin-top: 4rpx;
}

.item-time {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.item-progress {
  font-size: 22rpx;
  color: var(--zy-accent);
  font-weight: 500;
}

.empty {
  display: flex;
  align-items: center;
  justify-content: center;
  padding-top: 200rpx;
}

.empty-text {
  font-size: 28rpx;
  color: var(--zy-text-dim);
}
</style>
