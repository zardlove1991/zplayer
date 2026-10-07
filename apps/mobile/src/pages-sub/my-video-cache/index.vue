<script setup lang="ts">
import { useVideoCache, useVideoCacheStore } from '@zplayer/shared/video-cache'
import QuotaBar from './components/QuotaBar.vue'
import ShowCard from './components/ShowCard.vue'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '视频缓存', navigationStyle: 'custom' },
})

const store = useVideoCacheStore()
const { cleanupLegacyCache, shows } = useVideoCache()
const { refreshDiskInfo } = useCacheQuota()
const { statusBarHeight } = useStatusBar()

/** 按剧聚合,按 lastAccessedAt 降序(shows computed 已排好序,这里再保险一下)。 */
const sortedShows = computed(() =>
  shows.value.slice().sort((a, b) => b.lastAccessedAt - a.lastAccessedAt),
)

/** 正在下载的剧 / 已缓存的剧(按剧级状态分两个 section)。 */
const downloadingShows = computed(() =>
  sortedShows.value.filter(s => s.downloadingEpisodes > 0),
)
const cachedShows = computed(() =>
  sortedShows.value.filter(s => s.downloadingEpisodes === 0),
)
const totalCount = computed(() => sortedShows.value.length)

const mounted = ref(false)

function onBack() {
  uni.navigateBack()
}

function onRemoved() {
  void refreshDiskInfo()
}

onMounted(() => {
  // APP 端逻辑层（JSCore/V8 isolate）无 window.requestAnimationFrame，
  // 直接调会 ReferenceError 炸掉 mounted 钩子。这里 typeof 兜底，H5 走原生 raf，
  // APP 走 setTimeout 模拟（视觉差异 16ms 可忽略）。
  const raf: (cb: () => void) => void =
    typeof requestAnimationFrame !== 'undefined'
      ? requestAnimationFrame
      : cb => setTimeout(cb, 16)
  raf(() => { mounted.value = true })

  // 一次性清理 v1 旧缓存目录（内部按持久化标记去重）
  cleanupLegacyCache()
})

onShow(() => {
  // 进页面顺手拉一次磁盘剩余（refreshDiskInfo 自身 5 分钟去重）
  void refreshDiskInfo()
})
</script>

<template>
  <view
    class="page"
    :style="{
      paddingTop: `${statusBarHeight}px`,
      backgroundColor: 'var(--zy-bg)',
    }"
  >
    <!-- ========== 导航栏：返回 + 标题 + 占位（标题居中，对齐 music-mine 惯例） ========== -->
    <view class="nav-bar" :class="{ 'is-mounted': mounted }">
      <view class="back-btn" @tap="onBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="nav-title">
        视频缓存
      </text>
      <view class="nav-placeholder" />
    </view>

    <view class="app">
      <!-- ========== Storage ========== -->
      <view class="storage-slot" :class="{ 'is-mounted': mounted }">
        <QuotaBar @removed="onRemoved" />
      </view>

      <!-- ========== 正在下载(剧聚合) ========== -->
      <view v-if="downloadingShows.length" class="section" :class="{ 'is-mounted': mounted }">
        <view class="section-header">
          <view class="section-title-row">
            <text class="section-title">
              正在下载
            </text>
            <view class="section-count">
              {{ downloadingShows.length }}
            </view>
          </view>
        </view>
        <view class="card-list">
          <ShowCard
            v-for="(show, idx) in downloadingShows"
            :key="`${show.siteId}::${show.videoId}`"
            :show="show"
            :style="{ '--row-delay': `${idx * 50}ms` }"
            @removed="onRemoved"
          />
        </view>
      </view>

      <!-- ========== 已缓存(剧聚合) ========== -->
      <view v-if="cachedShows.length" class="section" :class="{ 'is-mounted': mounted }">
        <view class="section-header">
          <view class="section-title-row">
            <text class="section-title">
              已缓存
            </text>
            <view class="section-count">
              {{ cachedShows.length }}
            </view>
          </view>
        </view>
        <view class="card-list">
          <ShowCard
            v-for="(show, idx) in cachedShows"
            :key="`${show.siteId}::${show.videoId}`"
            :show="show"
            :style="{ '--row-delay': `${idx * 50}ms` }"
            @removed="onRemoved"
          />
        </view>
      </view>

      <!-- ========== Empty ========== -->
      <view v-if="!totalCount" class="empty-state" :class="{ 'is-mounted': mounted }">
        <wd-status-tip image="content" tip="暂无缓存" />
        <text class="empty-desc">
          在影片详情页或播放页点击「缓存」
        </text>
        <text class="empty-desc dim">
          下载后即可离线观看
        </text>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.page {
  min-height: 100vh;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', system-ui, sans-serif;
  background:
    radial-gradient(ellipse at 0% 0%, color-mix(in srgb, var(--zy-accent) 4%, transparent) 0%, transparent 50%),
    radial-gradient(ellipse at 100% 100%, color-mix(in srgb, var(--zy-accent) 3%, transparent) 0%, transparent 50%),
    var(--zy-bg);
  padding-bottom: 80rpx;
  -webkit-font-smoothing: antialiased;
}

/* ---------- 导航栏（对齐 music-mine 惯例） ---------- */
.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
  opacity: 0;
  transform: translateY(-6rpx);
  transition: opacity 400ms ease, transform 400ms ease;
}
.nav-bar.is-mounted { opacity: 1; transform: translateY(0); }

.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
.nav-title {
  flex: 1;
  text-align: center;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
}
/* 右侧占位：跟 back-btn 等宽，配合 space-between 让标题真正居中 */
.nav-placeholder {
  width: 72rpx;
}

/* ---------- App container ---------- */
.app {
  padding: 0 32rpx;
}

/* ---------- Storage slot ---------- */
/* 头部压扁后 40rpx 的下边距显得过空,收到 28rpx */
.storage-slot {
  margin-bottom: 28rpx;
  opacity: 0;
  transform: translateY(12rpx);
  transition: opacity 560ms 100ms cubic-bezier(0.22, 1, 0.36, 1),
              transform 560ms 100ms cubic-bezier(0.22, 1, 0.36, 1);
}
.storage-slot.is-mounted { opacity: 1; transform: translateY(0); }

/* ---------- Section ---------- */
.section {
  margin-bottom: 40rpx;
  opacity: 0;
  transform: translateY(10rpx);
  transition: opacity 540ms 200ms cubic-bezier(0.22, 1, 0.36, 1),
              transform 540ms 200ms cubic-bezier(0.22, 1, 0.36, 1);
}
.section.is-mounted { opacity: 1; transform: translateY(0); }

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 24rpx;
  padding: 0 4rpx;
}
.section-title-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
}
.section-title {
  font-size: 22rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.section-count {
  min-width: 32rpx;
  text-align: center;
  font-size: 20rpx;
  font-weight: 600;
  color: var(--zy-accent);
  background: color-mix(in srgb, var(--zy-accent) 15%, transparent);
  padding: 4rpx 12rpx;
  border-radius: 10rpx;
  font-variant-numeric: tabular-nums;
}

.card-list {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

/* ---------- Empty ---------- */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 100rpx 40rpx;
  opacity: 0;
  transform: translateY(10rpx);
  transition: opacity 600ms 220ms cubic-bezier(0.22, 1, 0.36, 1),
              transform 600ms 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
.empty-state.is-mounted { opacity: 1; transform: translateY(0); }

.empty-desc {
  margin-top: 16rpx;
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  line-height: 1.5;
}
.empty-desc.dim { color: var(--zy-text-dim); }
</style>
