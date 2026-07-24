<script setup lang="ts">

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})
import { useSiteStore } from '@/stores/site'
import { useFavoriteStore } from '@/stores/favorite'
import { createAdapter } from '@/adapters/factory'
import type { CmsVideoDetail } from '@/adapters/types'
import { useHistoryStore } from '@/stores/history'
import { useVideoCache } from '@/composables/useVideoCache'
import { useVideoCacheStore } from '@/stores/video-cache'
import { deriveEpisodeKey } from '@/utils/cache-video'

const siteStore = useSiteStore()
const favoriteStore = useFavoriteStore()
const historyStore = useHistoryStore()
const cache = useVideoCache()
const cacheStore = useVideoCacheStore()

const detail = ref<CmsVideoDetail | null>(null)
const loading = ref(true)
const activeFlagIndex = ref(0)
const descExpanded = ref(false)
const scrollIntoEp = ref('')
const { statusBarHeight } = useStatusBar()

const isFav = computed(() =>
  detail.value ? favoriteStore.isFavorite(detail.value.id, siteStore.currentSiteId) : false,
)

function parseName(raw: string): string {
  const parts = raw.split('$')
  return parts.length > 1 ? parts[0] : raw
}

function parseUrl(raw: string): string {
  const parts = raw.split('$')
  return parts.length > 1 ? parts[1] : parts[0]
}

const episodes = computed(() => {
  if (!detail.value) return []
  const urls = detail.value.playUrls[activeFlagIndex.value] || []
  return urls.map((url, i) => ({
    index: i,
    name: parseName(url),
    url: parseUrl(url),
  }))
})

const shortDesc = computed(() => {
  const d = detail.value?.desc || ''
  if (!d || descExpanded.value) return d
  return d.length > 80 ? d.slice(0, 80) + '...' : d
})

const historyEpIndex = computed(() => {
  if (!detail.value) return -1
  const flag = detail.value.playFlags[activeFlagIndex.value]
  const hist = historyStore.history.find(
    h => h.id === detail.value!.id && h.siteId === siteStore.currentSiteId && h.playFlag === flag,
  )
  return hist?.episodeIndex ?? -1
})

const ctaLabel = computed(() => {
  if (historyEpIndex.value < 0 || historyEpIndex.value >= episodes.value.length) return '立即播放'
  const ep = episodes.value[historyEpIndex.value]
  return `继续播放 ${ep.name || `第${ep.index + 1}集`}`
})

function playCta() {
  if (historyEpIndex.value >= 0 && historyEpIndex.value < episodes.value.length) {
    goPlay(historyEpIndex.value)
  } else {
    playFirst()
  }
}

watch(activeFlagIndex, () => {
  scrollIntoEp.value = ''
  if (historyEpIndex.value >= 0) {
    nextTick(() => { scrollIntoEp.value = `ep-${historyEpIndex.value}` })
  }
})

async function loadDetail() {
  const pages = getCurrentPages()
  const currentPage = pages[pages.length - 1] as any
  const id = currentPage?.options?.id || currentPage?.$page?.options?.id
  if (!id || !siteStore.currentSite) return

  loading.value = true
  try {
    const adapter = createAdapter(siteStore.currentSite)
    detail.value = await adapter.getVideoDetail(id)
    if (detail.value) {
      const hist = historyStore.history.find(
        h => h.id === detail.value!.id && h.siteId === siteStore.currentSiteId,
      )
      if (hist) {
        const flagIdx = detail.value.playFlags.indexOf(hist.playFlag)
        if (flagIdx !== -1) activeFlagIndex.value = flagIdx
      }
    }
  } catch (e) {
    console.error('Failed to load detail:', e)
    uni.showToast({ title: '加载失败', icon: 'none' })
  } finally {
    loading.value = false
    if (historyEpIndex.value >= 0) {
      setTimeout(() => { scrollIntoEp.value = `ep-${historyEpIndex.value}` }, 100)
    }
  }
}

function goPlay(episodeIndex: number) {
  if (!detail.value) return
  const flag = detail.value.playFlags[activeFlagIndex.value] || ''
  const urls = JSON.stringify(detail.value.playUrls[activeFlagIndex.value] || [])
  const pic = detail.value.pic || ''
  const params = [
    'id=' + detail.value.id,
    'name=' + encodeURIComponent(detail.value.name),
    'pic=' + encodeURIComponent(pic),
    'flag=' + encodeURIComponent(flag),
    'index=' + episodeIndex,
    'urls=' + encodeURIComponent(urls),
  ].join('&')
  uni.navigateTo({ url: '/pages-sub/player/index?' + params })
}

function playFirst() {
  if (episodes.value.length) goPlay(0)
}

function toggleFavorite() {
  if (!detail.value) return
  favoriteStore.toggleFavorite({
    id: detail.value.id,
    name: detail.value.name,
    pic: detail.value.pic,
    type: detail.value.type,
    siteId: siteStore.currentSiteId,
    addedAt: Date.now(),
  })
}

function goBack() {
  uni.navigateBack()
}

onLoad(() => {
  loadDetail()
})

// 视频缓存(仅 APP 端)
function epCacheKey(ep: { index: number }): string {
  if (!detail.value) return ''
  const flag = detail.value.playFlags[activeFlagIndex.value] || ''
  return deriveEpisodeKey({ epIndex: ep.index, playFlag: flag })
}

function cacheEntryOf(ep: { index: number }) {
  if (!detail.value) return undefined
  return cacheStore.lookup(siteStore.currentSiteId || '', detail.value.id, epCacheKey(ep))
}

function cacheIconFor(ep: { index: number }): string {
  const e = cacheEntryOf(ep)
  if (!e) return 'download'
  if (e.status === 'downloading') return 'refresh'
  if (e.status === 'completed') return 'check'
  return 'download'
}

function cacheColorFor(ep: { index: number }): string {
  const e = cacheEntryOf(ep)
  if (e?.status === 'completed') return 'var(--zy-accent)'
  if (e?.status === 'downloading') return 'var(--zy-accent)'
  return 'var(--zy-text-dim)'
}

async function onCacheEpisode(ep: { index: number; name: string; url: string }) {
  if (!detail.value) return
  if (!cache.isSupported()) {
    uni.showToast({ title: '仅 APP 端支持', icon: 'none' })
    return
  }
  const flag = detail.value.playFlags[activeFlagIndex.value] || ''
  const result = await cache.download({
    siteId: siteStore.currentSiteId || '',
    videoId: detail.value.id,
    videoName: detail.value.name || '',
    epIndex: ep.index,
    epName: ep.name || `第${ep.index + 1}集`,
    epKey: deriveEpisodeKey({ epIndex: ep.index, playFlag: flag }),
    playFlag: flag,
    playUrl: ep.url,
    pic: detail.value.pic,
  })
  uni.showToast({ title: result.ok ? '已加入下载' : result.reason, icon: 'none' })
}
</script>

<template>
  <view class="detail-page">
    <!-- Nav -->
    <view class="nav" :style="{ paddingTop: statusBarHeight + 'px' }">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
      </view>
      <view class="nav-actions">
        <view class="nav-btn" :class="{ 'is-fav': isFav }" @tap="toggleFavorite">
          <text v-if="isFav" class="fav-icon-active">★</text>
          <wd-icon v-else name="star" size="20px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <template v-if="loading">
      <!-- Skeleton Hero -->
      <view class="hero">
        <view class="hero-body">
          <view class="skel skel-poster" />
          <view class="hero-meta">
            <view class="skel skel-title" />
            <view class="skel-pills">
              <view class="skel skel-pill" />
              <view class="skel skel-pill" />
              <view class="skel skel-pill" />
            </view>
          </view>
        </view>
      </view>
      <!-- Skeleton CTA -->
      <view class="cta-bar">
        <view class="skel skel-cta" />
      </view>
      <!-- Skeleton Content -->
      <view class="content">
        <view class="skel-lines">
          <view class="skel skel-line" />
          <view class="skel skel-line w80" />
          <view class="skel skel-line w60" />
        </view>
        <view class="skel-lines" style="margin-top: 28rpx;">
          <view class="skel skel-line w30" />
          <view class="skel skel-line w25" />
        </view>
        <view class="eps" style="margin-top: 28rpx;">
          <view class="eps-header">
            <view class="skel skel-line w20" />
          </view>
          <view class="eps-grid">
            <view class="skel skel-ep" v-for="i in 12" :key="i" />
          </view>
        </view>
      </view>
    </template>

    <template v-else-if="detail">
      <!-- Hero -->
      <view class="hero">
        <view class="hero-body">
          <image class="poster" :src="proxyResourceUrl(detail.pic || '')" mode="aspectFill" />
          <view class="hero-meta">
            <text class="title">{{ detail.name }}</text>
            <view class="meta-pills">
              <text class="pill" v-if="detail.type">{{ detail.type }}</text>
              <text class="pill" v-if="detail.year">{{ detail.year }}</text>
              <text class="pill" v-if="detail.area">{{ detail.area }}</text>
              <text class="pill dim" v-if="detail.last">{{ detail.last }}</text>
            </view>
          </view>
        </view>
      </view>

      <!-- Play CTA -->
      <view class="cta-bar" v-if="episodes.length">
        <view class="play-cta" @tap="playCta">
          <wd-icon name="play-circle-stroke" size="22px" />
          <text class="cta-text">{{ ctaLabel }}</text>
          <text class="cta-sub">共 {{ episodes.length }} 集</text>
        </view>
      </view>

      <!-- Content -->
      <view class="content">
        <!-- Description -->
        <view class="section" v-if="detail.desc">
          <text class="desc">{{ shortDesc }}</text>
          <text class="desc-toggle" v-if="detail.desc.length > 80" @tap="descExpanded = !descExpanded">
            {{ descExpanded ? '收起' : '展开' }}
          </text>
        </view>

        <!-- Credits -->
        <view class="credits" v-if="detail.director || detail.actor">
          <view class="credit-row" v-if="detail.director">
            <text class="credit-label">导演</text>
            <text class="credit-value">{{ detail.director }}</text>
          </view>
          <view class="credit-row" v-if="detail.actor">
            <text class="credit-label">演员</text>
            <text class="credit-value">{{ detail.actor }}</text>
          </view>
        </view>

        <!-- Flags -->
        <view class="flag-row" v-if="detail.playFlags.length > 1">
          <scroll-view scroll-x class="flag-scroll" :show-scrollbar="false">
            <view
              v-for="(flag, i) in detail.playFlags"
              :key="i"
              class="flag"
              :class="{ active: i === activeFlagIndex }"
              @tap="activeFlagIndex = i"
            >
              {{ flag }}
            </view>
          </scroll-view>
        </view>

        <!-- Episodes -->
        <view class="eps">
          <view class="eps-header">
            <text class="eps-title">选集</text>
            <text class="eps-count">{{ episodes.length }} 集</text>
          </view>
          <scroll-view scroll-y class="eps-scroll" :scroll-into-view="scrollIntoEp" scroll-with-animation>
            <view class="eps-grid">
              <view
                v-for="ep in episodes"
                :key="ep.index"
                :id="`ep-${ep.index}`"
                class="ep"
                :class="{ history: ep.index === historyEpIndex }"
                @tap="goPlay(ep.index)"
              >
                <text class="ep-name">{{ ep.name || `第${ep.index + 1}集` }}</text>
                <!-- #ifdef APP-PLUS -->
                <view class="ep-cache" @tap.stop="onCacheEpisode(ep)">
                  <wd-icon :name="cacheIconFor(ep)" size="16px" :color="cacheColorFor(ep)" />
                </view>
                <!-- #endif -->
              </view>
            </view>
          </scroll-view>
        </view>
      </view>
    </template>
  </view>
</template>

<style lang="scss" scoped>
.detail-page {
  min-height: 100vh;
  background: var(--zy-bg);
  padding-bottom: env(safe-area-inset-bottom);
}

/* Nav */
.nav {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24rpx 16rpx;
}

.nav-actions {
  display: flex;
  gap: 12rpx;
}

.nav-btn {
  width: 68rpx;
  height: 68rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 50%;
  box-shadow: 0 2rpx 12rpx rgba(0, 0, 0, 0.08);
  transition: all 0.2s;

  &:active {
    transform: scale(0.92);
    background: var(--zy-bg);
  }

  &.is-fav {
    background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
    border-color: transparent;
    box-shadow: 0 2rpx 12rpx rgba(var(--zy-accent-rgb), 0.4);

    &:active {
      background: linear-gradient(135deg, var(--zy-accent-dark) 0%, var(--zy-accent-darker) 100%);
    }
  }
}

.fav-icon-active {
  font-size: 20px;
  color: #ffffff;
  line-height: 1;
}

/* Hero */
.hero {
  position: relative;
  overflow: hidden;
  background: var(--zy-bg);
}

.hero-body {
  display: flex;
  gap: 32rpx;
  padding: 32rpx 36rpx 36rpx;
  align-items: flex-end;
}

.poster {
  width: 200rpx;
  height: 280rpx;
  border-radius: 16rpx;
  flex-shrink: 0;
  position: relative;
  z-index: 2;
  box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.12);
}

.poster-glow {
  position: absolute;
  bottom: 30rpx;
  left: 56rpx;
  width: 160rpx;
  height: 200rpx;
  background: rgba(var(--zy-accent-rgb), 0.08);
  filter: blur(40rpx);
  border-radius: 50%;
  z-index: 1;
}

.hero-meta {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 16rpx;
  padding-bottom: 8rpx;
}

.title {
  font-size: 40rpx;
  font-weight: 800;
  color: var(--zy-text);
  line-height: 1.25;
  letter-spacing: -0.5rpx;
}

.meta-pills {
  display: flex;
  gap: 10rpx;
  flex-wrap: wrap;
}

.pill {
  padding: 6rpx 18rpx;
  font-size: 20rpx;
  font-weight: 500;
  color: var(--zy-accent);
  background: rgba(var(--zy-accent-rgb), 0.08);
  border-radius: 8rpx;
  border: 1rpx solid rgba(var(--zy-accent-rgb), 0.12);
  letter-spacing: 0.5rpx;

  &.dim {
    color: var(--zy-text-secondary);
    background: rgba(0, 0, 0, 0.03);
    border-color: var(--zy-border);
  }
}

/* CTA */
.cta-bar {
  padding: 0 36rpx;
  position: relative;
  z-index: 5;
}

.play-cta {
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 24rpx 36rpx;
  background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
  border-radius: 16rpx;
  box-shadow: 0 8rpx 32rpx rgba(var(--zy-accent-rgb), 0.2);
  transition: transform 0.15s, box-shadow 0.15s;

  &:active {
    transform: scale(0.98);
    box-shadow: 0 4rpx 16rpx rgba(var(--zy-accent-rgb), 0.15);
  }
}

.cta-text {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-bg);
}

.cta-sub {
  font-size: 22rpx;
  color: var(--zy-bg);
  opacity: 0.7;
  margin-left: auto;
}

/* Content */
.content {
  padding: 32rpx 36rpx 48rpx;
}

/* Description */
.section {
  margin-bottom: 28rpx;
}

.desc {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  line-height: 1.8;
  word-break: break-all;
}

.desc-toggle {
  display: inline;
  font-size: 24rpx;
  color: var(--zy-accent);
  margin-left: 8rpx;
}

/* Credits */
.credits {
  display: flex;
  flex-direction: column;
  gap: 14rpx;
  margin-bottom: 28rpx;
  padding: 24rpx;
  background: var(--zy-bg-card);
  border-radius: 14rpx;
  border: 1rpx solid var(--zy-border);
}

.credit-row {
  display: flex;
  gap: 20rpx;
}

.credit-label {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
  width: 72rpx;
}

.credit-value {
  font-size: 24rpx;
  color: var(--zy-text);
  flex: 1;
  line-height: 1.5;
}

/* Flags */
.flag-row {
  margin-bottom: 28rpx;
}

.flag-scroll {
  white-space: nowrap;
}

.flag {
  display: inline-block;
  padding: 12rpx 32rpx;
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  background: var(--zy-bg-card);
  border-radius: 32rpx;
  margin-right: 14rpx;
  border: 1rpx solid var(--zy-border);
  transition: all 0.2s;

  &.active {
    color: var(--zy-bg);
    background: linear-gradient(135deg, var(--zy-accent), var(--zy-accent-dark));
    border-color: transparent;
    font-weight: 600;
    box-shadow: 0 4rpx 16rpx rgba(var(--zy-accent-rgb), 0.2);
  }
}

/* Episodes */
.eps {
  margin-top: 8rpx;
}

.eps-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 20rpx;
}

.eps-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.eps-count {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.eps-scroll {
  max-height: 500rpx;
}

.eps-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160rpx, 1fr));
  gap: 14rpx;
}

.ep {
  position: relative;
  padding: 20rpx 0;
  text-align: center;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  border: 1rpx solid var(--zy-border);
  transition: all 0.15s;

  &:active {
    background: rgba(var(--zy-accent-rgb), 0.12);
    border-color: rgba(var(--zy-accent-rgb), 0.2);
    transform: scale(0.96);
  }

  &.history {
    border-left: 4rpx solid var(--zy-accent);
    background: rgba(var(--zy-accent-rgb), 0.06);

    .ep-name {
      color: var(--zy-accent);
    }
  }
}

.ep-name {
  font-size: 24rpx;
  color: var(--zy-text);
  line-height: 1.3;
}

/* Cache badge (absolute, top-right) */
.ep-cache {
  position: absolute;
  top: 4rpx;
  right: 4rpx;
  width: 36rpx;
  height: 36rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8rpx;

  &:active {
    background: rgba(var(--zy-accent-rgb), 0.12);
  }
}

/* Skeleton */
.skel {
  background: var(--zy-border);
  border-radius: 8rpx;
  animation: skel-pulse 1.5s ease-in-out infinite;
}

@keyframes skel-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

.skel-poster {
  width: 200rpx;
  height: 280rpx;
  border-radius: 16rpx;
  flex-shrink: 0;
}

.skel-title {
  height: 44rpx;
  width: 60%;
}

.skel-pills {
  display: flex;
  gap: 10rpx;
}

.skel-pill {
  width: 80rpx;
  height: 32rpx;
  border-radius: 8rpx;
}

.skel-cta {
  height: 84rpx;
  border-radius: 16rpx;
}

.skel-lines {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

.skel-line {
  height: 28rpx;
  width: 100%;

  &.w80 { width: 80%; }
  &.w60 { width: 60%; }
  &.w40 { width: 40%; }
  &.w30 { width: 30%; }
  &.w25 { width: 25%; }
  &.w20 { width: 20%; }
}

.skel-ep {
  height: 64rpx;
  border-radius: 12rpx;
}
</style>
