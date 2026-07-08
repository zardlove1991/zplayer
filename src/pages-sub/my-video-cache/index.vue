<script setup lang="ts">
import { useVideoCacheStore } from '@/stores/video-cache'
import CacheItem from './components/CacheItem.vue'
import QuotaBar from './components/QuotaBar.vue'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '视频缓存', navigationStyle: 'custom' },
})

const store = useVideoCacheStore()
const { statusBarHeight } = useStatusBar()

const sortedEntries = computed(() => {
  return Object.values(store.entries).sort((a, b) => b.lastAccessedAt - a.lastAccessedAt)
})

const mounted = ref(false)

function onRemoved() {
  store.updateQuotaWarning()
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
      + `&urls=${encodeURIComponent(urls)}`,
  })
}

onMounted(() => {
  requestAnimationFrame(() => { mounted.value = true })
})

onShow(() => {
  store.updateQuotaWarning()
})
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight + 12}px` }">
    <!-- Header: 编辑风格的刊物标头 -->
    <view class="header" :class="{ 'is-mounted': mounted }">
      <view class="kicker">
        <text class="kicker-num">№ 02</text>
        <view class="kicker-rule" />
        <text class="kicker-label">Personal Vault</text>
      </view>
      <text class="title">我的</text>
      <text class="title-accent">缓存</text>
      <view class="lede">
        <text class="lede-text">下载的影片离线保存在本机。点击条目即可播放。</text>
      </view>
    </view>

    <view class="quota-slot" :class="{ 'is-mounted': mounted }">
      <QuotaBar @removed="onRemoved" />
    </view>

    <view v-if="sortedEntries.length" class="list">
      <CacheItem
        v-for="(entry, idx) in sortedEntries"
        :key="entry.key"
        :entry="entry"
        :style="{ '--row-delay': `${idx * 35}ms` }"
        @removed="onRemoved"
        @play="onPlay"
      />
    </view>
    <view v-else class="empty">
      <view class="empty-ornament">
        <text class="ornament-mark">◐</text>
      </view>
      <text class="empty-title">还没有任何缓存</text>
      <text class="empty-hint">在详情页或播放页点击「缓存」按钮下载</text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.page {
  min-height: 100vh;
  background: var(--zy-bg);
}

/* ---------- Header ---------- */
.header {
  padding: 32rpx 40rpx 28rpx;
  opacity: 0;
  transform: translateY(-12rpx);
  transition: opacity 520ms cubic-bezier(0.22, 1, 0.36, 1), transform 520ms cubic-bezier(0.22, 1, 0.36, 1);
}
.header.is-mounted {
  opacity: 1;
  transform: translateY(0);
}

.kicker {
  display: flex;
  align-items: center;
  gap: 16rpx;
  margin-bottom: 24rpx;
}
.kicker-num {
  font-family: 'SF Mono', 'JetBrains Mono', monospace;
  font-size: 20rpx;
  font-weight: 600;
  color: var(--zy-accent);
  letter-spacing: 0.15em;
  text-transform: uppercase;
}
.kicker-rule {
  flex: 1;
  height: 1rpx;
  background: var(--zy-border);
  max-width: 80rpx;
}
.kicker-label {
  font-family: 'SF Mono', 'JetBrains Mono', monospace;
  font-size: 20rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  letter-spacing: 0.18em;
  text-transform: uppercase;
}

.title {
  display: block;
  font-family: Georgia, 'Times New Roman', 'Songti SC', 'STSong', serif;
  font-size: 88rpx;
  font-weight: 400;
  color: var(--zy-text);
  line-height: 1;
  letter-spacing: -0.04em;
}
.title-accent {
  display: block;
  font-family: Georgia, 'Times New Roman', 'Songti SC', 'STSong', serif;
  font-size: 88rpx;
  font-weight: 400;
  font-style: italic;
  color: var(--zy-accent);
  line-height: 1;
  letter-spacing: -0.04em;
  margin-top: -8rpx;
}

.lede {
  margin-top: 28rpx;
  padding-right: 80rpx;
}
.lede-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  line-height: 1.6;
  letter-spacing: 0.01em;
}

/* ---------- Quota slot ---------- */
.quota-slot {
  margin: 0 40rpx;
  opacity: 0;
  transform: translateY(8rpx);
  transition: opacity 480ms 120ms cubic-bezier(0.22, 1, 0.36, 1), transform 480ms 120ms cubic-bezier(0.22, 1, 0.36, 1);
}
.quota-slot.is-mounted {
  opacity: 1;
  transform: translateY(0);
}

/* ---------- List ---------- */
.list {
  margin: 32rpx 40rpx 48rpx;
  display: flex;
  flex-direction: column;
  gap: 20rpx;
}

/* ---------- Empty ---------- */
.empty {
  padding: 160rpx 80rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20rpx;
}
.empty-ornament {
  width: 96rpx;
  height: 96rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1rpx solid var(--zy-border);
  border-radius: 50%;
  margin-bottom: 12rpx;
}
.ornament-mark {
  font-size: 56rpx;
  color: var(--zy-text-dim);
  font-family: Georgia, serif;
  line-height: 1;
}
.empty-title {
  font-family: Georgia, 'Songti SC', 'STSong', serif;
  font-size: 36rpx;
  font-weight: 400;
  color: var(--zy-text);
  letter-spacing: -0.01em;
}
.empty-hint {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  text-align: center;
  line-height: 1.6;
}
</style>