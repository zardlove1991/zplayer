<script setup lang="ts">
import type { CachedEpisode } from '@/stores/video-cache'
import { useVideoCache } from '@/composables/useVideoCache'
import { formatBytes } from '@/utils/cache'

const props = defineProps<{ entry: CachedEpisode }>()
const emit = defineEmits<{ (e: 'removed'): void }>()
const { removeOne } = useVideoCache()

const statusLabel = computed(() => {
  switch (props.entry.status) {
    case 'downloading': return '下载中'
    case 'completed': return '已缓存'
    case 'partial': return '部分下载'
    case 'corrupted': return '已损坏'
    case 'failed': return '下载失败'
    default: return ''
  }
})

const typeLabel = computed(() => props.entry.type === 'm3u8' ? 'HLS' : 'HTML')

const progress = computed(() => {
  const segs = props.entry.segmentCount
  const done = props.entry.downloadedSegments
  if (!segs || !done || segs === 0) return null
  return `${done}/${segs}`
})

async function onRemove() {
  const { confirm } = await uni.showModal({
    title: '删除缓存',
    content: `将删除「${props.entry.videoName} · ${props.entry.epName}」的本地缓存`,
    confirmText: '删除',
  })
  if (!confirm) return
  removeOne(props.entry.siteId, props.entry.videoId, props.entry.key)
  emit('removed')
}
</script>

<template>
  <view class="cache-item">
    <view class="cache-meta">
      <text class="cache-title">{{ entry.videoName }}</text>
      <text class="cache-ep">EP{{ String(entry.epIndex + 1).padStart(2, '0') }} · {{ entry.epName }}</text>
    </view>
    <view class="cache-info">
      <text class="cache-type">{{ typeLabel }}</text>
      <text class="cache-size">{{ formatBytes(entry.cachedBytes) }}</text>
      <text v-if="progress" class="cache-progress">{{ progress }}</text>
      <text class="cache-status" :class="`status-${entry.status}`">{{ statusLabel }}</text>
    </view>
    <view class="cache-actions" @tap="onRemove">
      <wd-icon name="delete" size="20px" color="var(--zy-text-dim)" />
    </view>
  </view>
</template>

<style lang="scss" scoped>
.cache-item {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 24rpx 28rpx;
  border-bottom: 1rpx solid var(--zy-border);
  &:last-child { border-bottom: none; }
}
.cache-meta {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
  min-width: 0;
}
.cache-title {
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cache-ep {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  font-family: 'SF Mono', monospace;
  letter-spacing: 0.5rpx;
}
.cache-info {
  display: flex;
  align-items: center;
  gap: 12rpx;
  flex-shrink: 0;
}
.cache-type {
  font-size: 20rpx;
  padding: 2rpx 8rpx;
  border: 1rpx solid var(--zy-border);
  color: var(--zy-text-secondary);
  border-radius: 4rpx;
  font-family: 'SF Mono', monospace;
  letter-spacing: 0.5rpx;
}
.cache-size {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  font-family: 'SF Mono', monospace;
  min-width: 100rpx;
  text-align: right;
}
.cache-progress {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  font-family: 'SF Mono', monospace;
  min-width: 60rpx;
  text-align: right;
}
.cache-status {
  font-size: 22rpx;
  min-width: 100rpx;
  text-align: right;
  font-family: 'SF Mono', monospace;
}
.status-downloading { color: var(--zy-accent); }
.status-completed { color: #4caf50; }
.status-failed, .status-corrupted { color: #f44336; }
.status-partial { color: var(--zy-text-dim); }
.cache-actions { padding: 12rpx; }
</style>