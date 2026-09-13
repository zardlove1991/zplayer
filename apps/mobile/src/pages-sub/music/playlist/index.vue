<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'
import SongItem from '@/components/music/SongItem.vue'
import PlaylistPickSheet from '@/components/music/PlaylistPickSheet.vue'
import SongRowSkeleton from '@/components/music/SongRowSkeleton.vue'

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

// 加入歌单页面级弹层（SongItem 行内 fixed 弹层在部分上下文会偏出屏幕，统一由页面根承接）
const pickerSong = ref<MusicSong | null>(null)

const id = ref('')
const name = ref('')
const cover = ref('')
const songs = ref<MusicSong[]>([])
const loading = ref(false)
const error = ref(false)

async function loadDetail() {
  if (!id.value) return
  loading.value = true
  error.value = false
  try {
    songs.value = await browse.loadPlaylistDetail(id.value)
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
  name.value = decodeURIComponent(opts.name || '') || '歌单'
  cover.value = decodeURIComponent(opts.cover || '')
  loadDetail()
})
</script>

<template>
  <view class="playlist-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">
        {{ name }}
      </text>
      <view class="header-placeholder" />
    </view>

    <view v-if="!loading && !error && songs.length" class="hero">
      <view class="hero-cover" :style="cover ? { backgroundImage: `url(${cover})` } : {}" />
      <view class="hero-info">
        <text class="hero-name">
          {{ name }}
        </text>
        <text class="hero-count">
          {{ songs.length }} 首
        </text>
        <view class="play-all-btn" @tap="playAll">
          <wd-icon name="play" size="16px" color="#fff" />
          <text class="play-all-text">
            播放全部
          </text>
        </view>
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
          @add="pickerSong = $event"
        />
      </view>
    </scroll-view>

    <template v-else-if="loading">
      <view class="skel-hero">
        <view class="zy-skel skel-hero-cover" />
        <view class="skel-hero-info">
          <view class="zy-skel skel-hero-name" />
          <view class="zy-skel skel-hero-count" />
          <view class="zy-skel skel-hero-btn" />
        </view>
      </view>
      <view class="skel-list">
        <SongRowSkeleton v-for="i in 10" :key="i" index />
      </view>
    </template>

    <view v-else-if="error" class="state" @tap="loadDetail">
      <text class="state-text">
        加载失败，点击重试
      </text>
    </view>

    <view v-else class="state">
      <text class="state-text">
        该歌单暂无歌曲
      </text>
    </view>
  </view>

  <PlaylistPickSheet :song="pickerSong" @close="pickerSong = null" />
</template>

<style lang="scss" scoped>
.playlist-page {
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

/* Hero */
.hero {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 24rpx;
  padding: 16rpx 32rpx 28rpx;
  background: var(--zy-bg);
}

.hero-cover {
  width: 140rpx;
  height: 140rpx;
  border-radius: 16rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.15);
}

.hero-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12rpx;
}

.hero-name {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 0.5rpx;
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
  gap: 8rpx;
  align-self: flex-start;
  margin-top: 4rpx;
  padding: 12rpx 28rpx;
  background: var(--zy-accent);
  border-radius: 40rpx;
  transition: opacity 0.2s, transform 0.15s;

  &:active {
    opacity: 0.85;
    transform: scale(0.97);
  }
}

.play-all-text {
  font-size: 26rpx;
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

/* 骨架屏（尺寸对齐 hero + SongItem） */
.skel-hero {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 24rpx;
  padding: 16rpx 32rpx 28rpx;
}

.skel-hero-cover {
  width: 140rpx;
  height: 140rpx;
  border-radius: 16rpx;
  flex-shrink: 0;
}

.skel-hero-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14rpx;
}

.skel-hero-name {
  width: 55%;
  height: 32rpx;
}

.skel-hero-count {
  width: 20%;
  height: 22rpx;
}

.skel-hero-btn {
  width: 200rpx;
  height: 58rpx;
  border-radius: 40rpx;
  margin-top: 6rpx;
}

.skel-list {
  flex: 1;
  min-height: 0;
  overflow: hidden;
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
