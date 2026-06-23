<script setup lang="ts">
import { useCacheQuota } from '@/composables/useCacheQuota'
import { useVideoCache } from '@/composables/useVideoCache'

const { totalLabel, softLimitLabel, showLimitWarning, setSoftLimit } = useCacheQuota()
const { clearAll } = useVideoCache()

const showLimitPicker = ref(false)
const presetLimits = [
  { label: '512 MB', value: 512 * 1024 * 1024 },
  { label: '1 GB', value: 1024 * 1024 * 1024 },
  { label: '2 GB', value: 2 * 1024 * 1024 * 1024 },
  { label: '5 GB', value: 5 * 1024 * 1024 * 1024 },
]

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
  <view class="quota-bar">
    <view class="quota-row">
      <text class="quota-label">已用</text>
      <text class="quota-value">{{ totalLabel }}<text class="quota-sep"> / </text>{{ softLimitLabel }}</text>
      <view class="quota-edit" @tap="showLimitPicker = true">
        <wd-icon name="setting" size="14px" color="var(--zy-text-dim)" />
      </view>
    </view>
    <view v-if="showLimitWarning" class="quota-warning">
      <text class="quota-warning-mark">!</text>
      <text>缓存已超过软上限，建议手动清理</text>
    </view>
    <view class="quota-clear" @tap="onClearAll">
      <wd-icon name="delete" size="16px" color="var(--zy-text-secondary)" />
      <text class="quota-clear-text">清空全部</text>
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
      </view>
    </view>
  </wd-action-sheet>
</template>

<style lang="scss" scoped>
.quota-bar {
  margin: 20rpx 32rpx;
  padding: 24rpx 28rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  border: 1rpx solid var(--zy-border);
}
.quota-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}
.quota-label {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  text-transform: uppercase;
  letter-spacing: 1rpx;
}
.quota-value {
  flex: 1;
  font-size: 28rpx;
  color: var(--zy-text);
  font-weight: 600;
  font-family: 'SF Mono', 'JetBrains Mono', monospace;
}
.quota-sep {
  color: var(--zy-text-dim);
  font-weight: 400;
}
.quota-edit { padding: 8rpx; }
.quota-warning {
  margin-top: 16rpx;
  padding: 12rpx 16rpx;
  background: rgba(232, 168, 56, 0.1);
  border: 1rpx solid rgba(232, 168, 56, 0.3);
  border-radius: 8rpx;
  font-size: 24rpx;
  color: var(--zy-accent);
  display: flex;
  align-items: center;
  gap: 12rpx;
}
.quota-warning-mark {
  display: inline-block;
  width: 28rpx;
  height: 28rpx;
  line-height: 28rpx;
  text-align: center;
  border-radius: 50%;
  background: var(--zy-accent);
  color: var(--zy-bg);
  font-weight: 700;
  font-family: 'SF Mono', monospace;
}
.quota-clear {
  margin-top: 20rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8rpx;
  padding: 16rpx 0;
  border-top: 1rpx solid var(--zy-border);
}
.quota-clear-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}
.limit-picker { padding: 0 32rpx; }
.limit-item { padding: 28rpx 0; border-bottom: 1rpx solid var(--zy-border); }
.limit-item:last-child { border-bottom: none; }
.limit-label {
  font-size: 28rpx;
  color: var(--zy-text);
  font-family: 'SF Mono', monospace;
}
</style>