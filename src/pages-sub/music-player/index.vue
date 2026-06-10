<template>
  <view class="player-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <!-- Ambient glow -->
    <view class="ambient-glow" :class="{ breathing: musicStore.playing }">
      <view class="glow-orb" :style="coverStyle" />
    </view>

    <!-- Header -->
    <view class="player-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-down" size="22px" color="var(--zy-text)" />
      </view>
      <view class="header-center">
        <text class="header-title">{{ musicStore.currentSong?.title || '未播放' }}</text>
        <text class="header-artist">{{ musicStore.currentSong?.artist || '' }}</text>
      </view>
      <view style="width: 72rpx" />
    </view>

    <!-- Swipeable area: cover / lyrics -->
    <swiper
      class="swipe-area"
      :current="swiperCurrent"
      :duration="300"
      :circular="false"
      @change="onSwiperChange"
    >
      <!-- Slide 1: Cover disc -->
      <swiper-item>
        <view class="cover-area">
          <view class="cover-disc" :class="{ spinning: musicStore.playing }">
            <view class="cover-inner" :style="coverStyle" />
          </view>
        </view>
      </swiper-item>

      <!-- Slide 2: Lyrics -->
      <swiper-item>
        <scroll-view scroll-y class="lyrics-scroll" :scroll-into-view="activeLyricId" scroll-with-animation>
          <view class="lyrics-pad-top" />
          <view v-if="!parsedLyrics.length" class="lyrics-empty">
            <text class="lyrics-empty-text">暂无歌词</text>
          </view>
          <view
            v-for="(line, idx) in parsedLyrics"
            :key="idx"
            :id="`lyric-${idx}`"
            class="lyric-line"
            :class="{ active: isLyricLineActive(idx) }"
          >
            <text class="lyric-text">{{ line.text }}</text>
          </view>
          <view class="lyrics-pad-bottom" />
        </scroll-view>
      </swiper-item>
    </swiper>

    <!-- Swipe hint -->
    <view class="swipe-hint">
      <text class="swipe-hint-text">{{ swiperCurrent === 0 ? '左滑查看歌词' : '右滑返回封面' }}</text>
    </view>

    <!-- Progress -->
    <view class="progress-area">
      <text class="time-label">{{ formatTime(musicStore.currentTime) }}</text>
      <slider
        class="progress-slider"
        :value="musicStore.currentTime"
        :max="musicStore.duration || 1"
        :block-size="14"
        active-color="var(--zy-accent)"
        background-color="var(--zy-border)"
        @change="onSliderChange"
      />
      <text class="time-label">{{ formatTime(musicStore.duration) }}</text>
    </view>

    <!-- Controls -->
    <view class="controls-area">
      <view class="ctrl-btn" @tap="playPrev">
        <wd-icon name="previous" size="26px" color="var(--zy-text)" />
      </view>
      <view class="ctrl-btn play-main" @tap="togglePlay">
        <wd-icon :name="musicStore.playing ? 'pause' : 'play'" size="34px" color="#fff" />
      </view>
      <view class="ctrl-btn" @tap="playNext">
        <wd-icon name="next" size="26px" color="var(--zy-text)" />
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { useMusic } from '@/composables/useMusic'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const { musicStore, togglePlay, playSong, seekTo } = useMusic()

const statusBarHeight = ref(uni.getSystemInfoSync().statusBarHeight || 0)
const swiperCurrent = ref(0)

function onSwiperChange(e: any) {
  swiperCurrent.value = e.detail.current
}

const coverStyle = computed(() => {
  const cover = musicStore.currentSong?.cover
  return cover ? { backgroundImage: `url(${cover})` } : {}
})

interface LyricLine {
  time: number
  text: string
}

const parsedLyrics = computed<LyricLine[]>(() => {
  const raw = musicStore.lyricText
  if (!raw) return []
  const lines: LyricLine[] = []
  for (const line of raw.split('\n')) {
    const match = line.match(/^\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/)
    if (match) {
      const time = Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / (match[3].length === 3 ? 1000 : 100)
      lines.push({ time, text: match[4].trim() })
    }
  }
  return lines
})

const activeLyricIdx = computed(() => {
  const t = musicStore.currentTime
  let idx = -1
  for (let i = 0; i < parsedLyrics.value.length; i++) {
    if (parsedLyrics.value[i].time <= t) idx = i
    else break
  }
  return idx
})

const activeLyricId = computed(() => {
  if (activeLyricIdx.value < 0) return ''
  return `lyric-${activeLyricIdx.value}`
})

function isLyricLineActive(idx: number): boolean {
  return idx === activeLyricIdx.value
}

function onSliderChange(e: any) {
  seekTo(e.detail.value)
}

function playNext() {
  const song = musicStore.next()
  if (song) playSong(song)
}

function playPrev() {
  const song = musicStore.prev()
  if (song) playSong(song)
}

function goBack() {
  uni.navigateBack({ delta: 1 })
}

function formatTime(secs: number): string {
  if (!secs || secs <= 0) return '0:00'
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}
</script>

<style lang="scss" scoped>
.player-page {
  height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

/* Ambient glow */
.ambient-glow {
  position: absolute;
  top: 25%;
  left: 50%;
  width: 500rpx;
  height: 500rpx;
  margin-left: -250rpx;
  opacity: 0.2;
  pointer-events: none;
  z-index: 0;

  &.breathing {
    animation: breathe 4s ease-in-out infinite;
  }
}

.glow-orb {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background-size: cover;
  background-position: center;
  filter: blur(80rpx);
}

@keyframes breathe {
  0%, 100% { opacity: 0.15; transform: scale(1); }
  50% { opacity: 0.3; transform: scale(1.06); }
}

/* Header */
.player-header {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16rpx 32rpx 8rpx;
}

.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.header-center {
  flex: 1;
  text-align: center;
  min-width: 0;
}

.header-title {
  display: block;
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.header-artist {
  display: block;
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  margin-top: 4rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Swiper: cover / lyrics */
.swipe-area {
  position: relative;
  z-index: 1;
  flex: 1;
  min-height: 0;
}

/* Cover disc */
.cover-area {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.cover-disc {
  width: 440rpx;
  height: 440rpx;
  border-radius: 50%;
  background: var(--zy-bg-card);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow:
    0 16rpx 48rpx rgba(0, 0, 0, 0.18),
    0 0 100rpx rgba(0, 0, 0, 0.06);
  border: 14rpx solid rgba(0, 0, 0, 0.03);
  animation: spin 20s linear infinite;
  animation-play-state: paused;

  &.spinning {
    animation-play-state: running;
  }
}

.cover-inner {
  width: 280rpx;
  height: 280rpx;
  border-radius: 50%;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg-card-hover);
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* Lyrics scroll */
.lyrics-scroll {
  height: 100%;
}

.lyrics-pad-top {
  height: 40%;
}

.lyrics-pad-bottom {
  height: 50%;
}

.lyrics-empty {
  text-align: center;
  padding-top: 40%;
}

.lyrics-empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.lyric-line {
  padding: 16rpx 48rpx;
  text-align: center;
  opacity: 0.35;
  transition: opacity 0.4s;

  &.active {
    opacity: 1;
  }
}

.lyric-text {
  font-size: 30rpx;
  color: var(--zy-text);
  line-height: 1.6;
}

.lyric-line.active .lyric-text {
  color: var(--zy-accent);
  font-size: 34rpx;
  font-weight: 600;
}

/* Swipe hint */
.swipe-hint {
  position: relative;
  z-index: 1;
  text-align: center;
  padding: 8rpx 0 4rpx;
}

.swipe-hint-text {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  opacity: 0.6;
}

/* Progress */
.progress-area {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  padding: 0 48rpx;
}

.time-label {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  min-width: 64rpx;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.progress-slider {
  flex: 1;
  margin: 0 8rpx;
}

/* Controls */
.controls-area {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24rpx 0 48rpx;
}

.ctrl-btn {
  width: 88rpx;
  height: 88rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0 32rpx;
}

.play-main {
  width: 112rpx;
  height: 112rpx;
  border-radius: 50%;
  background: var(--zy-accent);
  box-shadow: 0 8rpx 32rpx rgba(0, 0, 0, 0.15);
  margin: 0 40rpx;

  &:active {
    transform: scale(0.94);
  }
}
</style>
