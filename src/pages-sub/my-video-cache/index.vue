<script setup lang="ts">
import { useVideoCacheStore } from '@/stores/video-cache'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '视频缓存', navigationStyle: 'custom' },
})

const store = useVideoCacheStore()
const { statusBarHeight } = useStatusBar()

const sortedEntries = computed(() => {
  return Object.values(store.entries).sort((a, b) => b.lastAccessedAt - a.lastAccessedAt)
})

function onRemoved() {
  store.updateQuotaWarning()
}

onShow(() => {
  store.updateQuotaWarning()
  // [vcache-dbg] 诊断代码 — 定位「列表找不到」根因，定位后删除本块(含标记)
  const dbgKeys = Object.keys(store.entries)
  const dbgRaw = uni.getStorageSync('video-cache')
  uni.showModal({
    title: '诊断[2]列表页',
    content: `内存entries: ${dbgKeys.length}条\nkeys: ${(dbgKeys.join(', ') || '(无)').slice(0, 120)}\nstorage: ${dbgRaw ? `有 ${String(dbgRaw).length}字符` : '空'}`,
    showCancel: false,
    confirmText: '知道了',
  })
  // [vcache-dbg] end
})
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight + 12}px` }">
    <view class="header">
      <text class="title">视频缓存</text>
      <text class="subtitle">APP-VUE 离线观看</text>
    </view>

    <QuotaBar @removed="onRemoved" />

    <view v-if="sortedEntries.length" class="list">
      <CacheItem
        v-for="entry in sortedEntries"
        :key="entry.key"
        :entry="entry"
        @removed="onRemoved"
      />
    </view>
    <view v-else class="empty">
      <text class="empty-mark">∅</text>
      <text class="empty-text">还没有缓存</text>
      <text class="empty-hint">在详情页或播放页点"缓存"按钮下载</text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.page {
  min-height: 100vh;
  background: var(--zy-bg);
}
.header {
  padding: 12rpx 32rpx 24rpx;
  display: flex;
  align-items: baseline;
  gap: 16rpx;
}
.title {
  font-size: 44rpx;
  font-weight: 800;
  color: var(--zy-text);
  letter-spacing: -1rpx;
}
.subtitle {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  text-transform: uppercase;
  letter-spacing: 1rpx;
  font-family: 'SF Mono', monospace;
}
.list {
  margin: 0 32rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  overflow: hidden;
  border: 1rpx solid var(--zy-border);
}
.empty {
  padding: 160rpx 32rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
}
.empty-mark {
  font-size: 88rpx;
  color: var(--zy-text-dim);
  font-family: 'SF Mono', monospace;
  font-weight: 200;
  line-height: 1;
}
.empty-text {
  font-size: 30rpx;
  color: var(--zy-text-secondary);
}
.empty-hint {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}
</style>