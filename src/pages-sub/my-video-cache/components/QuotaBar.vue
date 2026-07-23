<script setup lang="ts">
import { useVideoCacheStore } from '@/stores/video-cache'
import { useVideoCache } from '@/composables/useVideoCache'
import { formatBytes } from '@/utils/cache'

const store = useVideoCacheStore()
const { clearAll } = useVideoCache()

const totalBytes = computed(() => store.totalBytes)
const softLimitBytes = computed(() => store.softLimitBytes)
const effectiveSoftLimit = computed(() => store.effectiveSoftLimit)
const showLimitWarning = computed(() => store.showLimitWarning)
const diskLowWarning = computed(() => store.diskLowWarning)
const totalEpCount = computed(() => Object.keys(store.entries).length)
const diskFreeBytes = computed(() => store.diskFreeBytes)
const diskFreeLabel = computed(() =>
  diskFreeBytes.value > 0 ? formatBytes(diskFreeBytes.value) : '—',
)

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
  const limit = effectiveSoftLimit.value || 1
  return Math.min(100, Math.round((total / limit) * 100))
})

const tone = computed(() => {
  // 磁盘严重不足 → 直接红，不再看百分比
  if (diskLowWarning.value) return 'danger'
  if (percent.value >= 90) return 'danger'
  if (percent.value >= 70) return 'warn'
  return 'normal'
})

const totalLabel = computed(() => formatBytes(totalBytes.value || 0))
const softLimitLabel = computed(() => formatBytes(effectiveSoftLimit.value || 1))

/** 28 格 monospace 进度条，█ 实心 / ░ 空心。比 CacheItem 内的进度条更宽，配合 QuotaBar 主指标感。 */
function asciiBar(pct: number): string {
  const total = 28
  const filled = Math.max(0, Math.min(total, Math.round((pct / 100) * total)))
  return '█'.repeat(filled) + '░'.repeat(total - filled)
}

function onPickLimit(bytes: number) {
  setSoftLimit(bytes)
  showLimitPicker.value = false
}

async function onClearAll() {
  const { confirm } = await uni.showModal({
    title: '清空全部缓存',
    content: `将永久移除 ${totalLabel.value} 缓存，此操作不可撤销。`,
    confirmText: '清空',
  })
  if (!confirm) return
  clearAll()
  uni.showToast({ title: '已清空', icon: 'none' })
}
</script>

<template>
  <!-- 单层 wrapper 提供 single root，否则 Vue 3 fragment root 丢弃父级 @removed 监听 -->
  <view>
    <view class="quota">
      <!-- 顶部：标题 + 当前/上限 -->
      <view class="quota-head">
        <view class="head-title">
          <text class="head-label">QUOTA · 配额</text>
          <text class="head-meta">{{ totalEpCount }} 条记录</text>
        </view>
        <view class="head-figures">
          <text class="fig-current" :class="`tone-${tone}`">{{ totalLabel }}</text>
          <text class="fig-sep">/</text>
          <text class="fig-cap">{{ softLimitLabel }}</text>
        </view>
      </view>

      <!-- 中部：ASCII 进度条 + 百分比 -->
      <view class="progress-block">
        <text class="progress-bar" :class="`tone-${tone}`">[{{ asciiBar(percent) }}]</text>
        <text class="progress-num" :class="`tone-${tone}`">{{ percent }}%</text>
      </view>

      <!-- 磁盘剩余横条（label-value monospace 对齐） -->
      <view class="disk-row">
        <text class="disk-key">DISK</text>
        <text class="disk-val" :class="{ 'tone-danger': diskLowWarning }">{{ diskFreeLabel }}</text>
        <text class="disk-suffix">FREE</text>
      </view>

      <!-- 警告：磁盘严重不足 OR 超过软上限 -->
      <view v-if="diskLowWarning" class="warning tone-danger">
        <text class="warning-mark">!</text>
        <text class="warning-text">磁盘严重不足，禁止下载。请先清理缓存。</text>
      </view>
      <view v-else-if="showLimitWarning" class="warning">
        <text class="warning-mark">!</text>
        <text class="warning-text">已超过软上限 {{ softLimitLabel }}，建议手动清理</text>
      </view>

      <!-- 底部操作 -->
      <view class="quota-actions">
        <view class="action-btn" @tap="showLimitPicker = true" hover-class="action-btn-hover">
          <text class="action-text">调整上限</text>
          <text class="action-suffix">SET CAP</text>
        </view>
        <text class="action-divider">│</text>
        <view class="action-btn action-danger" @tap="onClearAll" hover-class="action-btn-hover">
          <text class="action-text">清空全部</text>
          <text class="action-suffix">CLEAR ALL</text>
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
          <text v-if="opt.value === softLimitBytes" class="limit-check">▸ CURRENT</text>
        </view>
      </view>
    </wd-action-sheet>
  </view>
</template>

<style lang="scss" scoped>
.quota {
  padding: 32rpx 32rpx 24rpx;
  background: var(--zy-bg-card);
  border-radius: 4rpx;
  border: 1rpx solid var(--zy-border);
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}

/* ---------- Head ---------- */
.quota-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24rpx;
}
.head-title {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}
.head-label {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 20rpx;
  font-weight: 700;
  letter-spacing: 0.16em;
  color: var(--zy-text-dim);
}
.head-meta {
  font-family: Georgia, 'Songti SC', serif;
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  letter-spacing: 0.01em;
}
.head-figures {
  display: flex;
  align-items: baseline;
  gap: 6rpx;
  flex-shrink: 0;
}
.fig-current {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 38rpx;
  font-weight: 700;
  color: var(--zy-accent);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}
.fig-sep {
  font-family: monospace;
  font-size: 26rpx;
  color: var(--zy-border);
  margin: 0 2rpx;
}
.fig-cap {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  font-variant-numeric: tabular-nums;
}
.tone-warn .fig-current { color: #d97706; }
.tone-danger .fig-current { color: #dc2626; }

/* ---------- ASCII 进度条 ---------- */
.progress-block {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  padding: 12rpx 0;
}
.progress-bar {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 24rpx;
  letter-spacing: 0.02em;
  color: var(--zy-accent);
  font-weight: 700;
  overflow: hidden;
}
.progress-bar.tone-warn { color: #d97706; }
.progress-bar.tone-danger { color: #dc2626; }
.progress-num {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 22rpx;
  font-weight: 700;
  color: var(--zy-text-dim);
  align-self: flex-end;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.06em;
}
.tone-warn + .progress-num,
.progress-num.tone-warn { color: #d97706; }
.tone-danger + .progress-num,
.progress-num.tone-danger { color: #dc2626; }

/* ---------- Disk row ---------- */
.disk-row {
  display: flex;
  align-items: baseline;
  gap: 12rpx;
  padding-top: 8rpx;
  border-top: 1rpx dashed var(--zy-border);
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
}
.disk-key {
  font-size: 20rpx;
  font-weight: 700;
  letter-spacing: 0.16em;
  color: var(--zy-text-dim);
}
.disk-val {
  font-size: 26rpx;
  font-weight: 700;
  color: var(--zy-text);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}
.disk-val.tone-danger { color: #dc2626; }
.disk-suffix {
  font-size: 18rpx;
  font-weight: 600;
  letter-spacing: 0.16em;
  color: var(--zy-text-dim);
  margin-left: auto;
}

/* ---------- Warning ---------- */
.warning {
  padding: 14rpx 18rpx;
  background: rgba(245, 158, 11, 0.08);
  border: 1rpx solid rgba(245, 158, 11, 0.3);
  border-radius: 2rpx;
  display: flex;
  align-items: center;
  gap: 12rpx;
}
.warning-mark {
  width: 32rpx;
  height: 32rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: #f59e0b;
  color: #fff;
  font-family: 'JetBrains Mono', monospace;
  font-size: 24rpx;
  font-weight: 700;
  flex-shrink: 0;
}
.warning-text {
  font-size: 24rpx;
  color: #92400e;
  line-height: 1.4;
}
.warning.tone-danger {
  background: rgba(220, 38, 38, 0.08);
  border-color: rgba(220, 38, 38, 0.3);
}
.warning.tone-danger .warning-mark { background: #dc2626; }
.warning.tone-danger .warning-text { color: #991b1b; }

/* ---------- Actions ---------- */
.quota-actions {
  padding-top: 16rpx;
  border-top: 1rpx solid var(--zy-border);
  display: flex;
  align-items: stretch;
  gap: 0;
}
.action-btn {
  flex: 1;
  padding: 12rpx 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2rpx;
}
.action-btn-hover { opacity: 0.55; }
.action-text {
  font-family: Georgia, 'Songti SC', serif;
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  letter-spacing: 0.01em;
}
.action-suffix {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 18rpx;
  font-weight: 600;
  letter-spacing: 0.12em;
  color: var(--zy-text-dim);
}
.action-danger .action-text { color: #dc2626; }
.action-divider {
  width: 1rpx;
  background: var(--zy-border);
  margin: 0 8rpx;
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
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
  letter-spacing: 0.02em;
}
.limit-check {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 20rpx;
  font-weight: 700;
  letter-spacing: 0.1em;
  color: var(--zy-accent);
}
</style>