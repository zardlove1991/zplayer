<script setup lang="ts">
import type { CachedEpisode } from '@/stores/video-cache'
import { useVideoCache } from '@/composables/useVideoCache'
import { formatBytes } from '@/utils/cache'

const props = defineProps<{
  entry: CachedEpisode
  /** 档案编号，由父组件按 lastAccessedAt 倒序派生 ARCH-NNNN。 */
  archiveNo: string
}>()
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
      return { label: 'CACHED', tone: 'ok' }
    case 'downloading':
      return { label: 'SYNCING', tone: 'busy' }
    case 'partial':
      return { label: 'PARTIAL', tone: 'warn' }
    case 'corrupted':
      return { label: 'CORRUPT', tone: 'err' }
    case 'failed':
      return { label: 'FAILED', tone: 'err' }
    default:
      return { label: '·', tone: 'idle' }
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

/** 20 格 monospace 进度条，█ 实心 / ░ 空心。 */
function asciiBar(pct: number): string {
  const total = 20
  const filled = Math.max(0, Math.min(total, Math.round((pct / 100) * total)))
  return '█'.repeat(filled) + '░'.repeat(total - filled)
}

async function onRemove(e: any) {
  e?.stopPropagation?.()
  const { confirm } = await uni.showModal({
    title: '确认删除',
    content: `永久移除档案「${props.archiveNo} · ${props.entry.videoName} EP${String(props.entry.epIndex + 1).padStart(2, '0')}」的本地缓存`,
    confirmText: '移除',
  })
  if (!confirm) return
  removeOne(props.entry.siteId, props.entry.videoId, props.entry.key)
  emit('removed')
}

function onTapRow() {
  if (!props.entry.playUrl) {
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
    class="card"
    :class="{ 'is-streaming': entry.status === 'downloading' }"
    @tap="onTapRow"
  >
    <!-- 顶部：档案编号 + 状态徽章（typewriter 风 ASCII brackets） -->
    <view class="card-head">
      <text class="archive-no">{{ archiveNo }}</text>
      <text class="status" :class="`status-${statusMeta.tone}`">[ {{ statusMeta.label }} ]</text>
    </view>

    <!-- 主体：标题 + 集次（横向对齐 editorial 排版） -->
    <view class="card-body">
      <view class="title-row">
        <text class="title">{{ entry.videoName }}</text>
        <text class="ep-tag">EP{{ String(entry.epIndex + 1).padStart(2, '0') }}</text>
      </view>
      <text v-if="entry.epName" class="ep-name">{{ entry.epName }}</text>
    </view>

    <!-- 底部：元数据 / 进度条 / 操作（分栏布局） -->
    <view class="card-foot">
      <view class="meta-row">
        <text class="meta-key">TYPE</text>
        <text class="meta-val">{{ entry.type === 'm3u8' ? 'HLS' : 'HTML' }}</text>
        <text class="meta-sep">/</text>
        <text class="meta-key">SIZE</text>
        <text class="meta-val">{{ formatBytes(entry.cachedBytes) }}</text>
      </view>

      <!-- 下载中：ASCII 进度条 -->
      <view v-if="entry.status === 'downloading' && progressPct !== null" class="progress">
        <text class="progress-bar">[{{ asciiBar(progressPct) }}]</text>
        <text class="progress-num">{{ progressPct }}%</text>
      </view>

      <!-- 操作按钮 -->
      <view class="actions">
        <view
          class="btn-play"
          :class="{ 'is-ready': isPlayable }"
          hover-class="btn-play-hover"
          :hover-stay-time="80"
        >
          <text class="btn-play-text">▶ PLAY</text>
        </view>
        <view class="btn-remove" @tap.stop="onRemove" hover-class="btn-remove-hover" :hover-stay-time="80">
          <text class="btn-remove-text">× REMOVE</text>
        </view>
      </view>
    </view>

    <!-- 角标：左下 / 右下角"档案标签"小字（杂志 footer feel） -->
    <text class="corner corner-bl">▮</text>
    <text class="corner corner-br">▮</text>
  </view>
</template>

<style lang="scss" scoped>
.card {
  position: relative;
  padding: 32rpx 32rpx 28rpx;
  background: var(--zy-bg-card);
  border-radius: 4rpx;
  border: 1rpx solid var(--zy-border);
  display: flex;
  flex-direction: column;
  gap: 24rpx;
  animation: cardIn 480ms cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--row-delay, 0ms);
  transition: border-color 200ms ease, transform 120ms ease;

  &:active {
    transform: scale(0.992);
    border-color: var(--zy-accent);
  }
}
@keyframes cardIn {
  from { opacity: 0; transform: translateY(8rpx); }
  to { opacity: 1; transform: translateY(0); }
}

/* ---------- Head：编号 + 状态 ---------- */
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
}
.archive-no {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 22rpx;
  font-weight: 600;
  letter-spacing: 0.12em;
  color: var(--zy-text-dim);
}
.status {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 20rpx;
  font-weight: 700;
  letter-spacing: 0.08em;
  padding: 4rpx 10rpx;
  border: 1rpx solid currentColor;
  border-radius: 2rpx;
}
.status-ok { color: var(--zy-accent); }
.status-busy {
  color: var(--zy-accent);
  animation: statusPulse 1.6s ease-in-out infinite;
}
.status-warn { color: #d97706; }
.status-err { color: #dc2626; }
.status-idle { color: var(--zy-text-dim); }
@keyframes statusPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

/* ---------- Body：标题 + 集次 ---------- */
.card-body {
  display: flex;
  flex-direction: column;
  gap: 6rpx;
  padding: 8rpx 0 16rpx;
  border-bottom: 1rpx dashed var(--zy-border);
}
.title-row {
  display: flex;
  align-items: baseline;
  gap: 16rpx;
}
.title {
  flex: 1;
  font-family: Georgia, 'Songti SC', 'STSong', serif;
  font-size: 36rpx;
  font-weight: 400;
  line-height: 1.2;
  letter-spacing: -0.01em;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ep-tag {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 22rpx;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--zy-accent);
  flex-shrink: 0;
  padding: 4rpx 10rpx;
  background: color-mix(in srgb, var(--zy-accent) 12%, transparent);
  border-radius: 2rpx;
}
.ep-name {
  font-family: 'PingFang SC', system-ui, sans-serif;
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  letter-spacing: 0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 70%;
}

/* ---------- Foot：元数据 + 进度 + 操作 ---------- */
.card-foot {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.meta-row {
  display: flex;
  align-items: baseline;
  gap: 8rpx;
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 20rpx;
  letter-spacing: 0.06em;
}
.meta-key {
  color: var(--zy-text-dim);
  font-weight: 500;
}
.meta-val {
  color: var(--zy-text);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.meta-sep {
  color: var(--zy-border);
  margin: 0 4rpx;
}

/* ---------- ASCII 进度条 ---------- */
.progress {
  display: flex;
  align-items: center;
  gap: 16rpx;
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
}
.progress-bar {
  font-size: 22rpx;
  letter-spacing: 0.02em;
  color: var(--zy-accent);
  font-weight: 700;
  overflow: hidden;
}
.progress-num {
  font-size: 22rpx;
  font-weight: 700;
  color: var(--zy-text);
  font-variant-numeric: tabular-nums;
}

/* ---------- Actions ---------- */
.actions {
  display: flex;
  align-items: stretch;
  gap: 12rpx;
  margin-top: 4rpx;
}
.btn-play {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14rpx 0;
  border: 1rpx solid var(--zy-border);
  border-radius: 2rpx;
  background: transparent;
  transition: all 180ms ease;
}
.btn-play.is-ready {
  border-color: var(--zy-accent);
  background: var(--zy-accent);
}
.btn-play-hover { opacity: 0.7; }
.btn-play-text {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 24rpx;
  font-weight: 700;
  letter-spacing: 0.12em;
  color: var(--zy-text-secondary);
}
.btn-play.is-ready .btn-play-text { color: #fff; }

.btn-remove {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14rpx 24rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 2rpx;
  transition: all 180ms ease;
}
.btn-remove-hover {
  border-color: #dc2626;
}
.btn-remove-text {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 22rpx;
  font-weight: 500;
  letter-spacing: 0.1em;
  color: var(--zy-text-dim);
}
.btn-remove-hover .btn-remove-text { color: #dc2626; }

/* ---------- Corner 装饰 ---------- */
.corner {
  position: absolute;
  font-size: 18rpx;
  color: var(--zy-border);
  font-family: monospace;
  line-height: 1;
}
.corner-bl { left: 12rpx; bottom: 6rpx; }
.corner-br { right: 12rpx; bottom: 6rpx; }
</style>