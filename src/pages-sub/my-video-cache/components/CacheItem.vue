<script setup lang="ts">
import type { CachedEpisode } from '@/stores/video-cache'
import { useVideoCache } from '@/composables/useVideoCache'
import { formatBytes } from '@/utils/cache'

const props = defineProps<{ entry: CachedEpisode }>()
const emit = defineEmits<{
  (e: 'removed'): void
  (e: 'play', payload: {
    siteId: string
    videoId: string
    videoName: string
    epIndex: number
    epName: string
    playFlag: string
    playUrl: string
  }): void
}>()
const { removeOne } = useVideoCache()

const statusMeta = computed(() => {
  switch (props.entry.status) {
    case 'completed':
      return { label: '已缓存', tone: 'ok' }
    case 'downloading':
      return { label: '下载中', tone: 'busy' }
    case 'partial':
      return { label: '部分', tone: 'warn' }
    case 'corrupted':
      return { label: '已损坏', tone: 'err' }
    case 'failed':
      return { label: '失败', tone: 'err' }
    default:
      return { label: '', tone: 'idle' }
  }
})

const isPlayable = computed(() =>
  props.entry.status === 'completed' || props.entry.status === 'partial',
)

const progressPct = computed(() => {
  const segs = props.entry.segmentCount
  const done = props.entry.downloadedSegments
  if (!segs || !done) return null
  return Math.min(100, Math.floor((done / segs) * 100))
})

async function onRemove(e: any) {
  e?.stopPropagation?.()
  const { confirm } = await uni.showModal({
    title: '删除缓存',
    content: `将删除「${props.entry.videoName} · ${props.entry.epName}」的本地缓存`,
    confirmText: '删除',
  })
  if (!confirm) return
  removeOne(props.entry.siteId, props.entry.videoId, props.entry.key)
  emit('removed')
}

function onTapRow() {
  if (!props.entry.playUrl) {
    // 老条目（缓存早于 schema 升级）没有 playUrl 兜底 → 走详情页让 player 自动 resolve cache
    uni.navigateTo({
      url: `/pages-sub/detail/index?id=${encodeURIComponent(props.entry.videoId)}`,
    })
    return
  }
  emit('play', {
    siteId: props.entry.siteId,
    videoId: props.entry.videoId,
    videoName: props.entry.videoName,
    epIndex: props.entry.epIndex,
    epName: props.entry.epName,
    playFlag: props.entry.playFlag,
    playUrl: props.entry.playUrl,
  })
}
</script>

<template>
  <view
    class="item"
    :class="{ 'is-streaming': entry.status === 'downloading' }"
    @tap="onTapRow"
  >
    <view class="item-body">
      <view class="meta-top">
        <text class="ep-index">EP{{ String(entry.epIndex + 1).padStart(2, '0') }}</text>
        <view class="title-wrap">
          <text class="title">{{ entry.videoName }}</text>
          <text class="ep-name">{{ entry.epName }}</text>
        </view>
      </view>

      <view class="meta-bottom">
        <view class="status-pill" :class="`status-${statusMeta.tone}`">
          <view class="status-dot" />
          <text class="status-text">{{ statusMeta.label }}</text>
        </view>
        <text class="type-tag">{{ entry.type === 'm3u8' ? 'HLS' : 'HTML' }}</text>
        <text class="size">{{ formatBytes(entry.cachedBytes) }}</text>
      </view>

      <view v-if="entry.status === 'downloading' && progressPct !== null" class="progress-track">
        <view class="progress-fill" :style="{ width: `${progressPct}%` }" />
      </view>
    </view>

    <view class="item-side">
      <view class="play-btn" :class="{ 'is-ready': isPlayable }">
        <text class="play-glyph">▶</text>
      </view>
      <view class="delete-btn" @tap.stop="onRemove" hover-class="delete-btn-hover" :hover-stay-time="80">
        <text class="delete-text">删除</text>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.item {
  display: flex;
  align-items: stretch;
  gap: 24rpx;
  padding: 28rpx 28rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  box-shadow: 0 4rpx 18rpx rgba(20, 20, 40, 0.04);
  animation: itemIn 420ms cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--row-delay, 0ms);
  transition: transform 120ms ease, box-shadow 120ms ease;

  &:active {
    transform: scale(0.985);
    box-shadow: 0 2rpx 8rpx rgba(20, 20, 40, 0.06);
  }
}
@keyframes itemIn {
  from { opacity: 0; transform: translateY(10rpx); }
  to { opacity: 1; transform: translateY(0); }
}

.item-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 14rpx;
}

/* ---------- Meta top ---------- */
.meta-top {
  display: flex;
  align-items: baseline;
  gap: 18rpx;
}
.ep-index {
  font-family: 'SF Mono', 'JetBrains Mono', monospace;
  font-size: 22rpx;
  font-weight: 600;
  color: var(--zy-accent);
  letter-spacing: 0.08em;
  flex-shrink: 0;
}
.title-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}
.title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
  letter-spacing: -0.01em;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ep-name {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---------- Meta bottom ---------- */
.meta-bottom {
  display: flex;
  align-items: center;
  gap: 14rpx;
  flex-wrap: wrap;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 8rpx;
  padding: 4rpx 12rpx 4rpx 10rpx;
  border-radius: 999rpx;
  background: var(--zy-bg-card-hover);
}
.status-dot {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--zy-text-dim);
}
.status-text {
  font-size: 22rpx;
  font-weight: 500;
  letter-spacing: 0.02em;
}
.status-ok { color: var(--zy-accent); }
.status-ok .status-dot { background: var(--zy-accent); }
.status-busy { color: var(--zy-accent); }
.status-busy .status-dot {
  background: var(--zy-accent);
  animation: dotPulse 1.6s ease-in-out infinite;
}
@keyframes dotPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
.status-warn { color: #d97706; }
.status-warn .status-dot { background: #f59e0b; }
.status-err { color: #dc2626; }
.status-err .status-dot { background: #ef4444; }

.type-tag {
  font-family: 'SF Mono', 'JetBrains Mono', monospace;
  font-size: 20rpx;
  font-weight: 600;
  color: var(--zy-text-secondary);
  letter-spacing: 0.05em;
  padding: 4rpx 10rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 6rpx;
}
.size {
  font-family: 'SF Mono', 'JetBrains Mono', monospace;
  font-size: 22rpx;
  font-weight: 500;
  color: var(--zy-text-secondary);
  font-variant-numeric: tabular-nums;
  margin-left: auto;
}

/* ---------- Progress (downloading) ---------- */
.progress-track {
  height: 4rpx;
  background: var(--zy-bg-card-hover);
  border-radius: 2rpx;
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  background: var(--zy-accent);
  border-radius: 2rpx;
  transition: width 320ms ease-out;
}

/* ---------- Side (play + delete) ---------- */
.item-side {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  flex-shrink: 0;
  padding-left: 4rpx;
}
.play-btn {
  width: 80rpx;
  height: 80rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--zy-bg-card-hover);
  color: var(--zy-text-secondary);
  transition: background 180ms ease, transform 120ms ease, color 180ms ease;
}
.play-btn.is-ready {
  background: var(--zy-accent);
  color: #fff;
  box-shadow: 0 6rpx 20rpx rgba(16, 185, 129, 0.28);
}
.item.is-streaming .play-btn {
  background: var(--zy-accent);
  color: #fff;
  box-shadow: 0 6rpx 20rpx rgba(16, 185, 129, 0.28);
}
.play-glyph {
  font-size: 28rpx;
  margin-left: 4rpx; // 视觉居中三角
}
.delete-btn {
  padding: 6rpx 4rpx;
}
.delete-btn-hover {
  opacity: 0.5;
}
.delete-text {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.02em;
}
</style>