<script setup lang="ts">
import { useVideoCacheStore } from '@/stores/video-cache'
import { useVideoCache } from '@/composables/useVideoCache'
import { formatBytes } from '@/utils/cache'

const store = useVideoCacheStore()
const { clearAll } = useVideoCache()

const totalBytes = computed(() => store.totalBytes)
const softLimitBytes = computed(() => store.softLimitBytes)
const showLimitWarning = computed(() => store.showLimitWarning)

const showLimitPicker = ref(false)
const presetLimits = [
  { label: '512 MB', value: 512 * 1024 * 1024 },
  { label: '1 GB', value: 1024 * 1024 * 1024 },
  { label: '2 GB', value: 2 * 1024 * 1024 * 1024 },
  { label: '5 GB', value: 5 * 1024 * 1024 * 1024 },
]

function setSoftLimit(bytes: number): void {
  store.setSoftLimit(bytes)
  store.updateQuotaWarning()
}

const percent = computed(() => {
  const total = totalBytes.value || 0
  const limit = softLimitBytes.value || 1
  return Math.min(100, Math.round((total / limit) * 100))
})

const tone = computed(() => {
  if (percent.value >= 90) return 'danger'
  if (percent.value >= 70) return 'warn'
  return 'normal'
})

const totalLabel = computed(() => formatBytes(totalBytes.value || 0))
const softLimitLabel = computed(() => formatBytes(softLimitBytes.value || 1))

function onPickLimit(bytes: number) {
  setSoftLimit(bytes)
  showLimitPicker.value = false
}

async function onClearAll() {
  const { confirm } = await uni.showModal({
    title: '清空全部缓存',
    content: `将删除 ${totalLabel.value} 缓存，不可恢复。`,
    confirmText: '清空',
  })
  if (!confirm) return
  clearAll()
  uni.showToast({ title: '已清空', icon: 'none' })
}
</script>

<template>
  <view class="quota">
    <view class="quota-head">
      <view class="head-left">
        <text class="quota-label">已用空间</text>
        <view class="quota-value-row">
          <text class="quota-value">{{ totalLabel }}</text>
          <text class="quota-divider">/</text>
          <text class="quota-cap">{{ softLimitLabel }}</text>
        </view>
      </view>
      <view class="head-right">
        <text class="percent-num" :class="`tone-${tone}`">{{ percent }}</text>
        <text class="percent-sign" :class="`tone-${tone}`">%</text>
      </view>
    </view>

    <view class="progress-track" :class="`tone-${tone}`">
      <view
        class="progress-fill"
        :class="`tone-${tone}`"
        :style="{ width: `${percent}%` }"
      />
    </view>

    <view v-if="showLimitWarning" class="warning">
      <text class="warning-mark">!</text>
      <text class="warning-text">已超过软上限，建议手动清理</text>
    </view>

    <view class="quota-actions">
      <view class="action-btn" @tap="showLimitPicker = true" hover-class="action-btn-hover">
        <text class="action-text">调整上限</text>
      </view>
      <view class="action-divider" />
      <view class="action-btn action-danger" @tap="onClearAll" hover-class="action-btn-hover">
        <text class="action-text">清空全部</text>
      </view>
    </view>
  </view>

  <wd-action-sheet v-model="showLimitPicker" title="软上限设置">
    <view class="limit-picker">
      <view
        v-for="opt in presetLimits"
        :key="opt.value"
        class="limit-item"
        @tap="onPickLimit(opt.value)"
      >
        <text class="limit-label">{{ opt.label }}</text>
        <text v-if="opt.value === softLimitBytes" class="limit-check">✓</text>
      </view>
    </view>
  </wd-action-sheet>
</template>

<style lang="scss" scoped>
.quota {
  padding: 32rpx 32rpx 24rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  box-shadow: 0 4rpx 18rpx rgba(20, 20, 40, 0.04);
}

/* ---------- Head ---------- */
.quota-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24rpx;
}
.head-left {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  min-width: 0;
}
.quota-label {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  letter-spacing: 0.02em;
}
.quota-value-row {
  display: flex;
  align-items: baseline;
  gap: 8rpx;
  flex-wrap: wrap;
}
.quota-value {
  font-family: 'SF Mono', 'JetBrains Mono', monospace;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}
.quota-divider {
  font-family: 'SF Mono', monospace;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  margin: 0 2rpx;
}
.quota-cap {
  font-family: 'SF Mono', 'JetBrains Mono', monospace;
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  font-variant-numeric: tabular-nums;
}

.head-right {
  display: flex;
  align-items: baseline;
  flex-shrink: 0;
}
.percent-num {
  font-family: Georgia, 'Times New Roman', 'Songti SC', 'STSong', serif;
  font-size: 72rpx;
  font-weight: 400;
  font-style: italic;
  line-height: 1;
  letter-spacing: -0.04em;
  font-variant-numeric: tabular-nums;
  color: var(--zy-accent);
}
.percent-sign {
  font-family: Georgia, 'Times New Roman', serif;
  font-size: 32rpx;
  font-style: italic;
  margin-left: 4rpx;
  color: var(--zy-accent);
}
.tone-warn { color: #d97706 !important; }
.tone-danger { color: #dc2626 !important; }

/* ---------- Progress ---------- */
.progress-track {
  margin-top: 24rpx;
  height: 6rpx;
  background: var(--zy-bg-card-hover);
  border-radius: 3rpx;
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  background: var(--zy-accent);
  border-radius: 3rpx;
  transition: width 480ms cubic-bezier(0.22, 1, 0.36, 1);
}
.progress-fill.tone-warn { background: #f59e0b; }
.progress-fill.tone-danger { background: #ef4444; }

/* ---------- Warning ---------- */
.warning {
  margin-top: 20rpx;
  padding: 14rpx 18rpx;
  background: rgba(245, 158, 11, 0.08);
  border-radius: 10rpx;
  display: flex;
  align-items: center;
  gap: 12rpx;
}
.warning-mark {
  width: 30rpx;
  height: 30rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: #f59e0b;
  color: #fff;
  font-family: Georgia, serif;
  font-size: 24rpx;
  font-weight: 700;
  flex-shrink: 0;
}
.warning-text {
  font-size: 24rpx;
  color: #92400e;
  line-height: 1.4;
}

/* ---------- Actions ---------- */
.quota-actions {
  margin-top: 24rpx;
  padding-top: 20rpx;
  border-top: 1rpx solid var(--zy-border);
  display: flex;
  align-items: center;
  gap: 8rpx;
}
.action-btn {
  flex: 1;
  padding: 12rpx 0;
  text-align: center;
}
.action-btn-hover {
  opacity: 0.55;
}
.action-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  letter-spacing: 0.02em;
}
.action-danger .action-text {
  color: #dc2626;
}
.action-divider {
  width: 1rpx;
  height: 24rpx;
  background: var(--zy-border);
}

/* ---------- Limit picker ---------- */
.limit-picker { padding: 0 32rpx; }
.limit-item {
  padding: 28rpx 0;
  border-bottom: 1rpx solid var(--zy-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.limit-item:last-child { border-bottom: none; }
.limit-label {
  font-size: 28rpx;
  color: var(--zy-text);
}
.limit-check {
  font-size: 28rpx;
  color: var(--zy-accent);
  font-weight: 600;
}
</style>