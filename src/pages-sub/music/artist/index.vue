<script setup lang="ts">
import SongItem from '@/components/music/SongItem.vue'
import { useMusicBrowse } from '@/composables/useMusicBrowse'
import { useMusic } from '@/composables/useMusic'
import type { MusicSong } from '@/adapters/music/types'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const browse = useMusicBrowse()
const { playSong } = useMusic()
const { statusBarHeight } = useStatusBar()

const id = ref('')
const name = ref('')
const avatar = ref('')
const songs = ref<MusicSong[]>([])
const loading = ref(false)
const error = ref(false)

async function loadDetail() {
  if (!id.value) return
  loading.value = true
  error.value = false
  try {
    songs.value = await browse.loadArtistDetail(id.value, name.value)
  }
  catch {
    error.value = true
  }
  finally {
    loading.value = false
  }
}

function goBack() { uni.navigateBack({ delta: 1 }) }

async function playAll() {
  if (!songs.value.length) return
  const ok = await playSong(songs.value[0], songs.value)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
}

onLoad((options) => {
  const opts = (options || {}) as Record<string, string | undefined>
  // APP 端 uni-app 不自动 decode queryString，H5 会自动 decode；
  // decodeURIComponent 对已解码的明文是 no-op，统一调用兼容两端
  id.value = opts.id || ''
  name.value = decodeURIComponent(opts.name || '') || '歌手'
  avatar.value = decodeURIComponent(opts.avatar || '')
  loadDetail()
})
</script>

<template>
  <view class="artist-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">{{ name }}</text>
      <view class="header-placeholder" />
    </view>

    <view v-if="!loading && !error" class="hero">
      <view class="hero-avatar" :style="avatar ? { backgroundImage: `url(${avatar})` } : {}">
        <text v-if="!avatar" class="hero-avatar-fallback">{{ name.slice(0, 1) }}</text>
      </view>
      <text class="hero-name">{{ name }}</text>
      <text class="hero-count">{{ songs.length }} 首热门</text>
      <view v-if="songs.length" class="play-all-btn" @tap="playAll">
        <wd-icon name="play" size="16px" color="#fff" />
        <text class="play-all-text">播放热门歌曲</text>
      </view>
    </view>

    <scroll-view v-if="!loading && !error && songs.length" scroll-y class="list-scroll">
      <view class="list">
        <SongItem
          v-for="(song, idx) in songs"
          :key="`${song.source}-${song.id}`"
          :song="song"
          :index="idx + 1"
          :playlist="songs"
        />
      </view>
    </scroll-view>

    <view v-else-if="loading" class="state">
      <text class="state-text">加载中…</text>
    </view>

    <view v-else-if="error" class="state" @tap="loadDetail">
      <text class="state-text">加载失败，点击重试</text>
    </view>

    <view v-else class="state">
      <text class="state-text">暂无热门歌曲</text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.artist-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
  overflow: hidden;
}

/* Header */
.header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  height: 88rpx;
  padding: 0 24rpx;
  background: var(--zy-bg);
}

.back-btn,
.header-placeholder {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.back-btn:active { opacity: 0.6; }

.header-title {
  flex: 1;
  text-align: center;
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 0.5rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 8rpx;
}

/* Hero：居中布局 */
.hero {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding: 32rpx 32rpx 40rpx;
  background: var(--zy-bg);
}

.hero-avatar {
  width: 180rpx;
  height: 180rpx;
  border-radius: 50%;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  box-shadow: 0 8rpx 24rpx rgba(0, 0, 0, 0.18);
}

.hero-avatar-fallback {
  font-size: 72rpx;
  font-weight: 700;
  color: var(--zy-text-secondary);
  letter-spacing: -1rpx;
}

.hero-name {
  margin-top: 8rpx;
  font-size: 40rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 1rpx;
  text-align: center;
  max-width: 600rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hero-count {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}

.play-all-btn {
  display: inline-flex;
  align-items: center;
  gap: 10rpx;
  margin-top: 12rpx;
  padding: 16rpx 48rpx;
  background: var(--zy-accent);
  border-radius: 48rpx;
  box-shadow: 0 4rpx 12rpx color-mix(in srgb, var(--zy-accent) 30%, transparent);
  transition: opacity 0.2s, transform 0.15s;

  &:active {
    opacity: 0.85;
    transform: scale(0.97);
  }
}

.play-all-text {
  font-size: 28rpx;
  font-weight: 600;
  color: #fff;
  letter-spacing: 0.5rpx;
}

/* 列表 */
.list-scroll {
  flex: 1;
  min-height: 0;
  width: 100%;
}

.list {
  padding: 8rpx 0 64rpx;
}

/* 状态 */
.state {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 200rpx 0;
}

.state-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.5rpx;
}
</style>
