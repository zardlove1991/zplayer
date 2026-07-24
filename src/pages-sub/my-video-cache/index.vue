<script setup lang="ts">
import { useVideoCacheStore } from '@/stores/video-cache'
import CacheItem from './components/CacheItem.vue'
import QuotaBar from './components/QuotaBar.vue'
// #ifdef H5
import type { CachedEpisode } from '@/stores/video-cache'
// #endif

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '视频缓存', navigationStyle: 'custom' },
})

const store = useVideoCacheStore()
const { cleanupLegacyCache, entries } = useVideoCache()
const { refreshDiskInfo } = useCacheQuota()
const { statusBarHeight } = useStatusBar()

// #ifdef H5
// ============ 临时 mock 数据（H5 预览样式用）
// 还原步骤：① 删除本 MOCK 块 ② 删除 .env 的 VITE_H5_MOCK_ENABLED ③ 删除 import（CachedEpisode）④ 删除 onMounted/onUnmounted 里的 #ifdef H5 mock 分支 ============
const MOCK_ON = import.meta.env.VITE_H5_MOCK_ENABLED === 'true'
const _NOW = Date.now()
const _MB = 1024 * 1024
const MOCK_ENTRIES: CachedEpisode[] = [
  { key: 'm1', siteId: 'mock', videoId: 'v1', videoName: '庆余年 第二季', epIndex: 11, epName: '第十二集 · 风起云涌', playFlag: '线路一', playUrl: 'https://example.com/v1.m3u8', type: 'm3u8', status: 'completed', totalBytes: 88 * _MB, cachedBytes: 88 * _MB, startedAt: _NOW - 86400000, updatedAt: _NOW - 3600000, lastAccessedAt: _NOW - 1800000 },
  { key: 'm2', siteId: 'mock', videoId: 'v2', videoName: '繁花', epIndex: 0, epName: '第一集 · 沧浪之水', playFlag: '线路一', playUrl: 'https://example.com/v2.m3u8', type: 'm3u8', status: 'completed', totalBytes: 92 * _MB, cachedBytes: 92 * _MB, startedAt: _NOW - 172800000, updatedAt: _NOW - 7200000, lastAccessedAt: _NOW - 7200000 },
  { key: 'm3', siteId: 'mock', videoId: 'v3', videoName: '三体', epIndex: 7, epName: '第八集 · 黑暗森林', playFlag: '线路一', playUrl: 'https://example.com/v3.m3u8', type: 'm3u8', status: 'completed', totalBytes: 76 * _MB, cachedBytes: 76 * _MB, startedAt: _NOW - 259200000, updatedAt: _NOW - 86400000, lastAccessedAt: _NOW - 86400000 },
  { key: 'm4', siteId: 'mock', videoId: 'v4', videoName: '流浪地球 2', epIndex: 0, epName: '第一集 · 移山计划', playFlag: '线路一', playUrl: 'https://example.com/v4.m3u8', type: 'm3u8', status: 'downloading', totalBytes: 96 * _MB, cachedBytes: 65 * _MB, segmentCount: 100, downloadedSegments: 68, startedAt: _NOW - 600000, updatedAt: _NOW - 30000, lastAccessedAt: _NOW - 30000 },
  { key: 'm5', siteId: 'mock', videoId: 'v5', videoName: '权力的游戏 第八季', epIndex: 2, epName: '第三集 · 长夜', playFlag: '线路一', playUrl: 'https://example.com/v5.m3u8', type: 'm3u8', status: 'downloading', totalBytes: 88 * _MB, cachedBytes: 28 * _MB, segmentCount: 100, downloadedSegments: 32, startedAt: _NOW - 300000, updatedAt: _NOW - 10000, lastAccessedAt: _NOW - 10000 },
  { key: 'm6', siteId: 'mock', videoId: 'v6', videoName: '沙丘 第二部', epIndex: 4, epName: '第五集 · 沙漠之心', playFlag: '线路一', playUrl: 'https://example.com/v6.m3u8', type: 'm3u8', status: 'partial', totalBytes: 120 * _MB, cachedBytes: 52 * _MB, segmentCount: 100, downloadedSegments: 43, startedAt: _NOW - 43200000, updatedAt: _NOW - 14400000, lastAccessedAt: _NOW - 14400000 },
  { key: 'm7', siteId: 'mock', videoId: 'v7', videoName: '银翼杀手 2049', epIndex: 1, epName: '第二集 · 复制人', playFlag: '线路一', playUrl: '', type: 'm3u8', status: 'failed', totalBytes: 90 * _MB, cachedBytes: 6 * _MB, startedAt: _NOW - 86400000, updatedAt: _NOW - 86400000, lastAccessedAt: _NOW - 172800000, error: '网络中断，分段下载失败' },
  { key: 'm8', siteId: 'mock', videoId: 'v8', videoName: '阿凡达 2', epIndex: 0, epName: '第一集 · 水之道', playFlag: '线路一', playUrl: '', type: 'html', status: 'corrupted', totalBytes: 0, cachedBytes: 0, startedAt: _NOW - 172800000, updatedAt: _NOW - 86400000, lastAccessedAt: _NOW - 259200000, error: '文件校验失败' },
]
// ============ MOCK END ============
// #endif

const sortedEntries = computed(() =>
  entries.value.slice().sort((a, b) => b.lastAccessedAt - a.lastAccessedAt),
)

/** 按状态分区：正在下载 / 已缓存（含已完成、不完整、失败等）。 */
const downloadingEntries = computed(() =>
  sortedEntries.value.filter(e => e.status === 'downloading'),
)
const cachedEntries = computed(() =>
  sortedEntries.value.filter(e => e.status !== 'downloading'),
)
const totalCount = computed(() => sortedEntries.value.length)

const mounted = ref(false)

function onBack() {
  uni.navigateBack()
}

function onRemoved() {
  void refreshDiskInfo()
}

interface PlayPayload {
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  playFlag: string
  playUrl: string
}

function onPlay(p: PlayPayload) {
  const urls = JSON.stringify([p.playUrl])
  uni.navigateTo({
    url: `/pages-sub/player/index?id=${encodeURIComponent(p.videoId)}`
      + `&name=${encodeURIComponent(p.videoName)}`
      + `&flag=${encodeURIComponent(p.playFlag)}`
      + `&index=${p.epIndex}`
      + `&siteId=${encodeURIComponent(p.siteId)}`
      + `&urls=${encodeURIComponent(urls)}`,
  })
}

onMounted(() => {
  // #ifdef H5
  // mock 预览（仅 H5 + 开关开启时注入；APP 端用真实数据，不受影响）
  if (MOCK_ON) {
    MOCK_ENTRIES.forEach(e => store.upsert(e))
    store.diskTotalBytes = 2 * 1024 * 1024 * 1024
    store.diskFreeBytes = 1.6 * 1024 * 1024 * 1024
  }
  // #endif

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

// #ifdef H5
// mock 清理：离开页面移除假数据，避免 persist 残留污染真实缓存
onUnmounted(() => {
  if (MOCK_ON) MOCK_ENTRIES.forEach(e => store.remove(e.siteId, e.videoId, e.key))
})
// #endif
</script>

<template>
  <view
    class="page"
    :style="{
      paddingTop: `${statusBarHeight}px`,
      backgroundColor: '#f5f5f5',
    }"
  >
    <!-- ========== 导航栏：返回 + 标题 + 占位（标题居中，对齐 music-mine 惯例） ========== -->
    <view class="nav-bar" :class="{ 'is-mounted': mounted }">
      <view class="back-btn" @tap="onBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="nav-title">视频缓存</text>
      <view class="nav-placeholder" />
    </view>

    <view class="app">
      <!-- ========== Storage ========== -->
      <view class="storage-slot" :class="{ 'is-mounted': mounted }">
        <QuotaBar @removed="onRemoved" />
      </view>

      <!-- ========== 正在下载 ========== -->
      <view v-if="downloadingEntries.length" class="section" :class="{ 'is-mounted': mounted }">
        <view class="section-header">
          <view class="section-title-row">
            <text class="section-title">正在下载</text>
            <view class="section-count">{{ downloadingEntries.length }}</view>
          </view>
        </view>
        <view class="card-list">
          <CacheItem
            v-for="(entry, idx) in downloadingEntries"
            :key="entry.key"
            :entry="entry"
            :style="{ '--row-delay': `${idx * 50}ms` }"
            @removed="onRemoved"
            @play="onPlay"
          />
        </view>
      </view>

      <!-- ========== 已缓存 ========== -->
      <view v-if="cachedEntries.length" class="section" :class="{ 'is-mounted': mounted }">
        <view class="section-header">
          <view class="section-title-row">
            <text class="section-title">已缓存</text>
            <view class="section-count">{{ cachedEntries.length }}</view>
          </view>
        </view>
        <view class="card-list">
          <CacheItem
            v-for="(entry, idx) in cachedEntries"
            :key="entry.key"
            :entry="entry"
            :style="{ '--row-delay': `${idx * 50}ms` }"
            @removed="onRemoved"
            @play="onPlay"
          />
        </view>
      </view>

      <!-- ========== Empty ========== -->
      <view v-if="!totalCount" class="empty-state" :class="{ 'is-mounted': mounted }">
        <wd-status-tip image="content" tip="暂无缓存" />
        <text class="empty-desc">在影片详情页或播放页点击「缓存」</text>
        <text class="empty-desc dim">下载后即可离线观看</text>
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
.storage-slot {
  margin-bottom: 40rpx;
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
