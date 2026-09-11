<script setup lang="ts">
// useFavoriteStore 是值(store hook),不能进 import type —— eslint sort-imports 自动
// 修复曾把它并进 type import,运行时会变 undefined(2026-09 审查发现)
import type { FavoriteItem, HistoryItem } from '@zplayer/shared/video';
import { refreshUpdates, useFavoriteStore, useHistoryStore, useSiteStore, useUpdatesStore } from '@zplayer/shared/video';

import { handoffPlayUrls } from '@/utils/player-handoff';
import { scheduleDataSync } from '@/utils/webdav';
import SwipeRow from './components/SwipeRow.vue';
definePage({
  layout: 'tabbar',
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});

const siteStore = useSiteStore();
const favoriteStore = useFavoriteStore();
const historyStore = useHistoryStore();
const { statusBarHeight } = useStatusBar();

const activeTab = ref(0);

// 更新检测：进页静默刷新（30 分钟节流），有新集的剧在列表里标角标
const updatesStore = useUpdatesStore();
onShow(() => {
  updatesStore.ensureSchema();
  refreshUpdates();
});

/** 某条目的更新跟踪信息（无则 undefined） */
function trackedOf(id: string, siteId: string) {
  return updatesStore.tracked.find(t => t.id === id && t.siteId === siteId);
}
/** 收藏 tab 排序：有更新的排前（其余保持原 addedAt 倒序） */
const sortedFavorites = computed(() => {
  const list = favoriteStore.favorites;
  const withUpdate = list.filter(f => (trackedOf(f.id, f.siteId)?.newCount ?? 0) > 0);
  if (withUpdate.length === 0) return list;
  return [...withUpdate, ...list.filter(f => !withUpdate.includes(f))];
});
function updateFlagOf(id: string, siteId: string): string {
  const t = trackedOf(id, siteId);
  return t && t.newCount > 0 ? `更新至第${t.lastEpisodeCount}集` : '';
}

// 左滑互斥：记录当前展开的 item key；切 tab 自动收起
const openKey = ref<string | null>(null);
watch(activeTab, () => { openKey.value = null });
function onItemOpen(key: string | null) {
  openKey.value = key;
}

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
  // 剧集列表走 handoff 直通(2026-09 审计 4.8)
  handoffPlayUrls(item.playUrls);
  const params = [
    `id=${item.id}`,
    `name=${encodeURIComponent(item.name)}`,
    `pic=${encodeURIComponent(item.pic || '')}`,
    `flag=${encodeURIComponent(item.playFlag)}`,
    `index=${item.episodeIndex}`,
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
    title: '确认清空',
    content: '确定要清空所有播放记录吗？',
    success: (res) => {
      if (res.confirm) {
        historyStore.clearHistory();
        scheduleDataSync();
      }
    },
  });
}

function clearAllFavorites() {
  if (!favoriteStore.favorites.length) return;
  uni.showModal({
    title: '确认清空',
    content: '确定要清空所有收藏吗？',
    success: (res) => {
      if (res.confirm) {
        favoriteStore.clearFavorites();
        scheduleDataSync();
      }
    },
  });
}

function deleteFavorite(item: FavoriteItem) {
  favoriteStore.removeFavorite(item.id, item.siteId);
  scheduleDataSync();
}

function deleteHistory(item: HistoryItem) {
  historyStore.removeHistory(item.id, item.siteId);
  scheduleDataSync();
}
</script>
<template>
  <view class="fav-page">
    <view class="fav-header" :style="{ paddingTop: `${statusBarHeight + 12}px` }">
      <text class="fav-title">
        {{ activeTab === 0 ? '收藏' : '历史' }}
      </text>
      <view class="tab-switch">
        <view class="tab-btn" :class="{ active: activeTab === 0 }" @tap="activeTab = 0">
          <text class="tab-btn-text">
            收藏
          </text>
        </view>
        <view class="tab-btn" :class="{ active: activeTab === 1 }" @tap="activeTab = 1">
          <text class="tab-btn-text">
            历史
          </text>
        </view>
      </view>
    </view>

    <view v-if="activeTab === 0" class="fav-content">
      <view v-if="favoriteStore.favorites.length" class="list-bar">
        <text class="list-count">
          {{ favoriteStore.favorites.length }} 条收藏
        </text>
        <text class="clear-link" @tap="clearAllFavorites">
          清空
        </text>
      </view>
      <view v-if="favoriteStore.favorites.length" class="list">
        <SwipeRow
          v-for="item in sortedFavorites"
          :key="`${item.id}-${item.siteId}`"
          :item-key="`${item.id}-${item.siteId}`"
          :open-key="openKey"
          @press="goDetail(item.id, item.siteId)"
          @delete="deleteFavorite(item)"
          @open="onItemOpen"
        >
          <view class="list-item">
            <image class="item-poster" :src="proxyResourceUrl(item.pic || '')" mode="aspectFill" lazy-load />
            <view class="item-info">
              <text class="item-name">
                {{ item.name }}
              </text>
              <text v-if="updateFlagOf(item.id, item.siteId)" class="item-update">
                {{ updateFlagOf(item.id, item.siteId) }} · 有新集
              </text>
              <text v-else-if="item.type" class="item-sub">
                {{ item.type }}
              </text>
            </view>
          </view>
        </SwipeRow>
      </view>
      <view v-else class="empty">
        <text class="empty-text">
          暂无收藏
        </text>
      </view>
    </view>

    <view v-else class="fav-content">
      <view v-if="historyStore.history.length" class="list-bar">
        <text class="list-count">
          {{ historyStore.history.length }} 条记录
        </text>
        <text class="clear-link" @tap="clearAllHistory">
          清空
        </text>
      </view>
      <view v-if="historyStore.history.length" class="list">
        <SwipeRow
          v-for="item in historyStore.history"
          :key="`${item.id}-${item.siteId}-${item.playFlag}`"
          :item-key="`${item.id}-${item.siteId}-${item.playFlag}`"
          :open-key="openKey"
          @press="goPlay(item)"
          @delete="deleteHistory(item)"
          @open="onItemOpen"
        >
          <view class="list-item">
            <image class="item-poster" :src="proxyResourceUrl(item.pic || '')" mode="aspectFill" lazy-load />
            <view class="item-info">
              <text class="item-name">
                {{ item.name }}
              </text>
              <text v-if="updateFlagOf(item.id, item.siteId)" class="item-update">
                {{ updateFlagOf(item.id, item.siteId) }}
              </text>
              <text class="item-sub">
                {{ getSiteName(item.siteId) }} · {{ item.episodeName }}
              </text>
              <view class="item-meta">
                <text class="item-time">
                  {{ formatTime(item.updatedAt) }}
                </text>
                <text v-if="item.duration" class="item-progress">
                  {{ formatProgress(item.progress, item.duration) }}
                </text>
              </view>
            </view>
          </view>
        </SwipeRow>
      </view>
      <view v-else class="empty">
        <text class="empty-text">
          暂无播放记录
        </text>
      </view>
    </view>
  </view>
</template>
<style lang="scss" scoped>
.fav-page {
  min-height: 100vh;
  // 底部固定 wd-tabbar(fixed 不占文档流)的占位:100rpx(≈50px 主体) + 底部安全区,
  // 否则列表最后一行被 tabbar 永久遮挡(2026-09 审计 P0 同款)
  padding-bottom: calc(100rpx + env(safe-area-inset-bottom));
  background: var(--zy-bg);
}

.fav-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 20rpx;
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

.item-update {
  font-size: 22rpx;
  color: var(--zy-accent);
}

.tab-btn.active .tab-btn-text {
  color: var(--zy-bg);
  font-weight: 600;
}

.fav-content {
  padding: 12rpx 32rpx;
}

.list-bar {
  display: flex;
  justify-content: space-between;
  padding: 8rpx 0 16rpx;
}

.list-count {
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
