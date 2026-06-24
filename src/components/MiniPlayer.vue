<template>
  <view v-if="visible" class="mini-player" :class="{ collapsed: !showExpanded }" :style="{ bottom: miniPlayerBottom + 'px' }" @tap="onTap">
    <!-- Collapsed: floating circle -->
    <template v-if="!showExpanded">
      <view class="mini-collapsed" @tap="onTap">
        <view class="mini-collapsed-cover" :style="coverStyle" :class="{ spinning: musicStore.playing }" />
      </view>
    </template>
    <!-- Expanded: full bar -->
    <template v-else>
      <view class="mini-progress-track">
        <view class="mini-progress-fill" :style="{ width: progressPct + '%' }" />
      </view>
      <view class="mini-body">
        <view class="mini-cover-wrap">
          <view class="mini-cover" :style="coverStyle" :class="{ spinning: musicStore.playing }" />
        </view>
        <view class="mini-info">
          <text class="mini-title">{{ musicStore.currentSong?.title }}</text>
          <text class="mini-artist">{{ musicStore.currentSong?.artist }}</text>
        </view>
        <view class="mini-actions" @tap.stop>
          <view class="mini-btn" @tap.stop="togglePlay">
            <wd-icon :name="musicStore.playing ? 'pause' : 'play'" size="20px" color="var(--zy-text)" />
          </view>
          <view class="mini-btn" @tap.stop="playNext">
            <wd-icon name="next" size="20px" color="var(--zy-text)" />
          </view>
        </view>
      </view>
    </template>
  </view>
</template>

<script setup lang="ts">
import { useMusic } from '@/composables/useMusic'

const { musicStore, togglePlay, playSong } = useMusic()

const currentRoute = shallowRef('')

const TABBAR_ROUTES = ['pages/index/index', 'pages/favorites/index', 'pages/live/index', 'pages/my/index']

const visible = computed(() =>
  musicStore.currentSong && currentRoute.value !== 'pages-sub/music-player/index',
)

const showExpanded = computed(() =>
  currentRoute.value === 'pages-sub/music/index',
)

const miniPlayerBottom = computed(() => {
  if (!TABBAR_ROUTES.includes(currentRoute.value)) return 0
  const sys = uni.getSystemInfoSync()
  return 50 + (sys.safeAreaInsets?.bottom || 0)
})

function syncRoute() {
  const pages = getCurrentPages()
  currentRoute.value = pages[pages.length - 1]?.route || ''
}

onMounted(syncRoute)
onShow(syncRoute)

const coverStyle = computed(() => {
  const cover = musicStore.currentSong?.cover
  return cover ? { backgroundImage: `url(${cover})` } : {}
})

const progressPct = computed(() => {
  if (!musicStore.duration) return 0
  return Math.min((musicStore.currentTime / musicStore.duration) * 100, 100)
})

function playNext() {
  const nextSong = musicStore.pickNext({ auto: false })
  if (nextSong) playSong(nextSong)
}

// 快速连续点击 mini-player 会触发两次 navigateTo，把同一个 music-player 压栈两次。
// 500ms 时间窗内的重复点击直接吞掉，等导航落定后再放行下一次。
let lastNavAt = 0
function onTap() {
  const now = Date.now()
  if (now - lastNavAt < 500) return
  lastNavAt = now
  uni.navigateTo({ url: '/pages-sub/music-player/index' })
}
</script>

<style lang="scss" scoped>
.mini-player {
  position: fixed;
  right: 24rpx;
  z-index: 500;
  background: var(--zy-bg-card);
  border-radius: 32rpx;
  box-shadow: 0 4rpx 24rpx rgba(0, 0, 0, 0.12);
  overflow: hidden;
  transition: right 0.3s ease, width 0.3s ease, left 0.3s ease;
  left: 0;
}

.mini-player.collapsed {
  right: 24rpx;
  left: auto;
  border-radius: 50%;
  box-shadow: 0 4rpx 20rpx rgba(0, 0, 0, 0.15);
}

/* Collapsed state - floating circle */
.mini-collapsed {
  width: 88rpx;
  height: 88rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mini-collapsed-cover {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg-card-hover);
  animation: spin 12s linear infinite;
  animation-play-state: paused;

  &.spinning {
    animation-play-state: running;
  }
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* Expanded state */
.mini-progress-track {
  height: 3rpx;
  background: var(--zy-border);
}

.mini-progress-fill {
  height: 100%;
  background: var(--zy-accent);
  transition: width 0.5s linear;
  border-radius: 0 2rpx 2rpx 0;
}

.mini-body {
  display: flex;
  align-items: center;
  padding: 14rpx 24rpx;
}

.mini-cover-wrap {
  width: 72rpx;
  height: 72rpx;
  border-radius: 50%;
  overflow: hidden;
  flex-shrink: 0;
  box-shadow: 0 2rpx 8rpx rgba(0, 0, 0, 0.1);
}

.mini-cover {
  width: 100%;
  height: 100%;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg-card);
  animation: spin 12s linear infinite;
  animation-play-state: paused;

  &.spinning {
    animation-play-state: running;
  }
}

.mini-info {
  flex: 1;
  min-width: 0;
  margin-left: 20rpx;
}

.mini-title {
  display: block;
  font-size: 26rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mini-artist {
  display: block;
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  margin-top: 2rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mini-actions {
  display: flex;
  align-items: center;
  margin-left: 16rpx;
}

.mini-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;

  &:active {
    opacity: 0.6;
  }
}
</style>
