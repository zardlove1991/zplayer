<script setup lang="ts">
import { useCacheQuota } from '@/composables/useCacheQuota'
import { useVideoCache } from '@zplayer/shared/video-cache'

/** 清空后要通知父页刷新磁盘剩余 —— 否则「剩余」数字停在清空前的值。
 *  单根节点(.quota)是必须的:fragment 根会让 uni-app 丢掉父级 @removed 监听。 */
const emit = defineEmits<{
  (e: 'removed'): void
}>()

const { clearAll } = useVideoCache()
const {
  totalLabel,
  diskFreeLabel,
  percent,
  tone,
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
  // 通知父页 refreshDiskInfo —— 不发这个事件「剩余」会停在清空前的旧值
  emit('removed')
  uni.showToast({ title: '已清空', icon: 'none' })
}

/** track 宽度:有占用但不足 1% 时给 2% 保底,否则细条看起来是空的。 */
const trackWidth = computed(() => `${percent.value > 0 ? Math.max(percent.value, 2) : 0}%`)
</script>

<template>
  <view class="quota" :class="`tone-${tone}`">
    <!-- 单行:已缓存 / 剩余 两个数字 + 清空入口。
         图标块 / 手机存储总量 / 已缓存部数 / 独立警告条都已下掉 ——
         只留用户真正要看的两个量,头部从 ~400rpx 压到 ~120rpx。 -->
    <view class="row">
      <view class="stat">
        <text class="stat-key">
          已缓存
        </text>
        <text class="stat-val stat-val-used">
          {{ totalLabel }}
        </text>
      </view>

      <view class="divider" />

      <view class="stat">
        <text class="stat-key">
          剩余
        </text>
        <text class="stat-val" :class="{ 'val-danger': diskLowWarning }">
          {{ diskFreeLabel }}
        </text>
      </view>

      <!-- 磁盘告急:「已暂停下载」必须留 —— 否则用户看不出下载为什么停了。
           但不再单独占一个警告条,而是缩成同行的小字标签。 -->
      <text v-if="diskLowWarning" class="warn-inline">
        已暂停下载
      </text>

      <view class="spacer" />

      <!-- 清空:降级成图标按钮,不再占满整行 -->
      <view class="btn-clear" hover-class="btn-clear-hover" :hover-stay-time="80" @tap="onClearAll">
        <wd-icon name="delete" size="17px" color="var(--zy-text-secondary)" />
      </view>
    </view>

    <!-- 4rpx 细track:占比信息保留,但不再用 wd-progress(自带高度+边距太厚) -->
    <view class="track">
      <view class="track-fill" :style="{ width: trackWidth }" />
    </view>
  </view>
</template>

<style lang="scss" scoped>
.quota {
  padding: 24rpx 28rpx 22rpx;
  background: var(--zy-bg-card);
  border-radius: 24rpx;
  border: 1rpx solid var(--zy-border);
  box-shadow: 0 2rpx 6rpx rgba(0, 0, 0, 0.03);
  display: flex;
  flex-direction: column;
  gap: 18rpx;
}

/* ---------- 数字行 ---------- */
.row {
  display: flex;
  align-items: baseline;
  gap: 18rpx;
}
.stat {
  display: flex;
  align-items: baseline;
  gap: 10rpx;
  min-width: 0;
}
.stat-key {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
}
.stat-val {
  font-size: 32rpx;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--zy-text);
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}
.stat-val.val-danger { color: #ef4444; }

/* 已缓存跟随整体色调（≥70% 转黄,≥90% / 磁盘告急转红） */
.tone-warn .stat-val-used { color: #f59e0b; }
.tone-danger .stat-val-used { color: #ef4444; }

.divider {
  width: 1rpx;
  height: 24rpx;
  background: var(--zy-border);
  align-self: center;
  flex-shrink: 0;
}
.spacer { flex: 1; }

/* 磁盘告急标签:红底小胶囊,跟数字同行 */
.warn-inline {
  flex-shrink: 0;
  align-self: center;
  padding: 4rpx 14rpx;
  border-radius: 999rpx;
  background: color-mix(in srgb, #ef4444 12%, transparent);
  font-size: 20rpx;
  font-weight: 600;
  color: #ef4444;
  line-height: 1.4;
}

/* 磁盘告急内联标签 */
.warn-inline {
  flex-shrink: 0;
  align-self: center;
  padding: 4rpx 12rpx;
  border-radius: 8rpx;
  background: color-mix(in srgb, #ef4444 12%, transparent);
  font-size: 20rpx;
  font-weight: 600;
  color: #ef4444;
  line-height: 1.4;
}

/* ---------- 清空按钮 ---------- */
.btn-clear {
  flex-shrink: 0;
  align-self: center;
  width: 56rpx;
  height: 56rpx;
  border-radius: 50%;
  background: var(--zy-bg-card-hover);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 120ms ease, background 200ms ease;
}
.btn-clear-hover {
  transform: scale(0.92);
  background: color-mix(in srgb, #ef4444 14%, transparent);
}

/* ---------- 细进度 track ---------- */
.track {
  height: 4rpx;
  border-radius: 999rpx;
  background: var(--zy-border);
  overflow: hidden;
}
.track-fill {
  height: 100%;
  border-radius: 999rpx;
  background: var(--zy-accent);
  transition: width 480ms cubic-bezier(0.22, 1, 0.36, 1), background 240ms ease;
}
.tone-warn .track-fill { background: #f59e0b; }
.tone-danger .track-fill { background: #ef4444; }
</style>
