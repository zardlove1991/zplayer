<script setup lang="ts">
import { useVideoCache } from '@/composables/useVideoCache'
import { useCacheQuota } from '@/composables/useCacheQuota'

const { clearAll } = useVideoCache()
const {
  totalLabel,
  diskTotalLabel,
  diskFreeLabel,
  totalEpCount,
  percent,
  tone,
  progressColor,
  diskLowWarning,
} = useCacheQuota()

async function onClearAll() {
  const { confirm } = await uni.showModal({
    title: '清空全部缓存',
    content: `将永久移除 ${totalLabel.value} 缓存，此操作不可撤销。`,
    confirmText: '清空',
    confirmColor: '#ef4444',
  })
  if (!confirm) return
  clearAll()
  uni.showToast({ title: '已清空', icon: 'none' })
}
</script>

<template>
  <view>
    <view class="storage">
      <!-- 右上角径向光晕装饰 -->
      <view class="storage-glow" />

      <!-- 头部：图标 + 用量 -->
      <view class="storage-header">
        <view class="storage-icon-wrap">
          <wd-icon name="download" size="20px" color="var(--zy-accent)" />
        </view>
        <view class="storage-stats">
          <text class="storage-used" :class="`tone-${tone}`">{{ totalLabel }}</text>
          <text class="storage-total">手机存储 {{ diskTotalLabel }} · 已用 {{ percent }}%</text>
        </view>
      </view>

      <!-- 进度条（相对手机存储总量） -->
      <wd-progress
        :percentage="percent"
        :color="progressColor"
        hide-text
        :stroke-width="14"
      />

      <!-- 辅助信息 -->
      <view class="storage-aux">
        <view class="aux-item">
          <text class="aux-key">剩余</text>
          <text class="aux-val" :class="{ 'val-danger': diskLowWarning }">{{ diskFreeLabel }}</text>
        </view>
        <view class="aux-sep" />
        <view class="aux-item">
          <text class="aux-key">已缓存</text>
          <text class="aux-val">{{ totalEpCount }} 部</text>
        </view>
      </view>

      <!-- 警告 -->
      <view v-if="diskLowWarning" class="warning tone-danger">
        <view class="warn-icon"><wd-icon name="warning" size="15px" color="#fff" /></view>
        <text class="warn-text">磁盘严重不足，已暂停下载</text>
      </view>

      <!-- 操作 -->
      <view class="storage-actions">
        <wd-button
          plain
          type="error"
          icon="delete"
          size="small"
          :round="false"
          custom-style="flex: 1;"
          @click="onClearAll"
        >
          清空全部缓存
        </wd-button>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.storage {
  position: relative;
  overflow: hidden;
  padding: 36rpx;
  background: var(--zy-bg-card);
  border-radius: 36rpx;
  border: 1rpx solid var(--zy-border);
  box-shadow: 0 2rpx 6rpx rgba(0, 0, 0, 0.04), 0 1rpx 4rpx rgba(0, 0, 0, 0.02);
  display: flex;
  flex-direction: column;
  gap: 28rpx;
}

/* 右上角光晕 */
.storage-glow {
  position: absolute;
  top: 0;
  right: 0;
  width: 280rpx;
  height: 280rpx;
  background: radial-gradient(circle at top right, color-mix(in srgb, var(--zy-accent) 8%, transparent) 0%, transparent 70%);
  pointer-events: none;
}

/* ---------- header ---------- */
.storage-header {
  position: relative;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
}
.storage-icon-wrap {
  width: 84rpx;
  height: 84rpx;
  background: linear-gradient(135deg, color-mix(in srgb, var(--zy-accent) 18%, transparent) 0%, color-mix(in srgb, var(--zy-accent) 32%, transparent) 100%);
  border-radius: 28rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4rpx 16rpx color-mix(in srgb, var(--zy-accent) 18%, transparent);
}
.storage-stats {
  text-align: right;
}
.storage-used {
  display: block;
  font-size: 44rpx;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--zy-text);
  line-height: 1.1;
}
.storage-used.tone-warn { color: #f59e0b; }
.storage-used.tone-danger { color: #ef4444; }
.storage-total {
  display: block;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  margin-top: 6rpx;
}

/* ---------- aux ---------- */
.storage-aux {
  position: relative;
  display: flex;
  align-items: center;
  gap: 20rpx;
}
.aux-item {
  display: flex;
  align-items: baseline;
  gap: 8rpx;
}
.aux-key {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
.aux-val {
  font-size: 24rpx;
  font-weight: 600;
  color: var(--zy-text);
  font-variant-numeric: tabular-nums;
}
.aux-val.val-danger { color: #ef4444; }
.aux-sep {
  width: 1rpx;
  height: 20rpx;
  background: var(--zy-border);
}

/* ---------- warning ---------- */
.warning {
  position: relative;
  display: flex;
  align-items: center;
  gap: 14rpx;
  padding: 16rpx 20rpx;
  border-radius: 20rpx;
  background: color-mix(in srgb, #ef4444 10%, transparent);
}
.warn-icon {
  width: 36rpx;
  height: 36rpx;
  border-radius: 50%;
  background: #ef4444;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.warn-text {
  font-size: 24rpx;
  color: #b91c1c;
  line-height: 1.4;
}

/* ---------- actions ---------- */
.storage-actions {
  position: relative;
  display: flex;
  gap: 16rpx;
  padding-top: 24rpx;
  border-top: 1rpx solid var(--zy-border);
}
</style>
