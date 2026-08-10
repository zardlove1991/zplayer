<script setup lang="ts">
import { findActiveLyricIndex, parseLyrics } from '@zplayer/shared/music'
import { formatTime } from '@/utils/format-time'
import type { PlayMode } from '@zplayer/shared/music'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const { musicStore, togglePlay, playSong, seekTo, cyclePlayMode, refreshLyrics, cycleMusicRate, getMusicRate, setSleepTimer, getSleepState } = useMusic()
const { statusBarHeight } = useStatusBar()

// 播放倍速标签
const rateLabel = computed(() => {
  const r = getMusicRate()
  return String(r).replace(/\.?0+$/, '') + 'x'
})

// 睡眠定时器
const sleepOpts = [0, 15, 30, 45, 60, -1]
const sleepLabel = computed(() => {
  const s = getSleepState()
  if (s.mode === 'after-song') return '本曲后'
  if (s.mode === 'timer') return s.remaining + 'min'
  return ''
})
function onSleepTap() {
  uni.showActionSheet({
    itemList: sleepOpts
      .filter(o => o !== 0)
      .map(o => o === -1 ? '播完本曲' : `${o} 分钟`),
    success: (r) => {
      const opt = sleepOpts.filter(o => o !== 0)[r.tapIndex]
      setSleepTimer(opt)
    },
  })
}
function onSleepLongPress() {
  setSleepTimer(0)
  uni.showToast({ title: '已取消', icon: 'none' })
}

// ── 歌词翻译：解析翻译 LRC，按时间戳匹配 ──
const translationLines = computed(() => parseLyrics(musicStore.lyricTranslation))
const hasTranslation = computed(() => translationLines.value.length > 0)
const translationMap = computed(() => {
  const m = new Map<number, string>()
  for (const line of translationLines.value) {
    m.set(Math.round(line.time), line.text)
  }
  return m
})
function getTranslation(time: number): string | undefined {
  const exact = translationMap.value.get(Math.round(time))
  if (exact) return exact
  // 容差 1 秒：翻译时间轴可能和原版有微小偏差
  for (const line of translationLines.value) {
    if (Math.abs(line.time - time) <= 1) return line.text
  }
  return undefined
}

// ── 歌词字号：CSS 变量驱动 ──
const lyricFsStyle = computed(() => ({
  '--lyric-fs': musicStore.lyricFontSize + 'px',
}))

const swiperCurrent = shallowRef(0)

/**
 * 拖动进度条时本地接管 slider 显示：
 * audio.onTimeUpdate 会持续覆盖 store.currentTime，
 * 导致拖动过程中滑块视觉上被"拽回"原位置。
 * 松手后 isDragging=false，slider 重新跟随 store.currentTime。
 */
const isDragging = ref(false)
const dragValue = ref(0)
const sliderValue = computed(() => isDragging.value ? dragValue.value : musicStore.currentTime)

function onSwiperChange(e: any) {
  swiperCurrent.value = e.detail.current
}

const coverStyle = computed(() => {
  const cover = musicStore.currentSong?.cover
  return cover ? { backgroundImage: `url(${cover})` } : {}
})

const parsedLyrics = computed(() => parseLyrics(musicStore.lyricText))

/** 全屏打开时歌词为空 → 自动多源获取（走 10 分钟缓存；手动点击才 force） */
const lyricLoading = ref(false)
onShow(() => {
  if (!parsedLyrics.value.length && musicStore.currentSong) {
    lyricLoading.value = true
    refreshLyrics().finally(() => { lyricLoading.value = false })
  }
})

function onRetryLyrics() {
  if (lyricLoading.value) return
  refreshLyrics(true)
}

const activeLyricIdx = computed(() => findActiveLyricIndex(parsedLyrics.value, musicStore.currentTime + musicStore.lyricOffset))

const activeLyricId = computed(() => activeLyricIdx.value < 0 ? '' : `lyric-${activeLyricIdx.value}`)

const swipeHintText = computed(() => swiperCurrent.value === 0 ? '左滑查看歌词' : '右滑返回封面')

/** 当前播放模式对应的图标名（wot 无 repeat/shuffle，用近义图标代指，配 toast 文字消除歧义） */
const PLAY_MODE_ICON: Record<PlayMode, string> = {
  'sequence': 'list',
  'repeat-one': 'refresh',
  'shuffle': 'transfer',
}
const playModeIcon = computed(() => PLAY_MODE_ICON[musicStore.playMode])

function onSliderChanging(e: any) {
  isDragging.value = true
  dragValue.value = e.detail.value
}

function onSliderChange(e: any) {
  isDragging.value = false
  seekTo(e.detail.value)
}

function onLyricTap(idx: number) {
  const line = parsedLyrics.value[idx]
  if (line) seekTo(line.time)
}

function playNext() {
  const song = musicStore.pickNext({ auto: false })
  if (song) playSong(song)
}

function playPrev() {
  const song = musicStore.prev()
  if (song) playSong(song)
}

function goBack() {
  uni.navigateBack({ delta: 1 })
}
</script>

<template>
  <view class="player-page" :style="[lyricFsStyle, { paddingTop: `${statusBarHeight}px` }]">
   <!-- Header -->
   <view class="player-header">
     <view class="back-btn" @tap="goBack">
       <wd-icon name="arrow-down" size="22px" color="var(--zy-text)" />
     </view>
     <view class="header-center">
       <text class="header-title">{{ musicStore.currentSong?.title || '未播放' }}</text>
       <text class="header-artist">{{ musicStore.currentSong?.artist || '' }}</text>
     </view>
     <view class="mode-btn" @tap="cyclePlayMode">
       <wd-icon :name="playModeIcon" size="22px" color="var(--zy-text)" />
     </view>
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
          <view class="disc-wrapper">
            <view class="tonearm" :class="{ playing: musicStore.playing }">
              <view class="tonearm-pivot" />
              <view class="tonearm-arm" />
              <view class="tonearm-head" />
            </view>
            <view class="cover-disc" :class="{ spinning: musicStore.playing }">
              <view class="cover-inner" :style="coverStyle" />
              <view class="disc-groove disc-groove-1" />
              <view class="disc-groove disc-groove-2" />
              <view class="disc-groove disc-groove-3" />
              <view class="disc-label" />
              <view class="disc-chase-light" :class="{ spinning: musicStore.playing }" />
            </view>
          </view>
        </view>
      </swiper-item>

      <!-- Slide 2: Lyrics -->
      <swiper-item>
        <scroll-view scroll-y class="lyrics-scroll" :scroll-into-view="activeLyricId" scroll-with-animation>
          <view class="lyrics-pad-top" />
          <view v-if="!parsedLyrics.length" class="lyrics-empty" @tap="onRetryLyrics">
            <text class="lyrics-empty-text">{{ lyricLoading ? '正在获取歌词…' : '暂无歌词' }}</text>
            <text v-if="!lyricLoading" class="lyrics-retry-text">点击重新获取</text>
          </view>
          <view
            v-for="(line, idx) in parsedLyrics"
            :key="idx"
            :id="`lyric-${idx}`"
            class="lyric-line"
            :class="{ active: idx === activeLyricIdx }"
           @tap="onLyricTap(idx)"
         >
           <text class="lyric-text">{{ line.text }}</text>
            <text v-if="hasTranslation && getTranslation(line.time)" class="lyric-translation">{{ getTranslation(line.time) }}</text>
         </view>
          <view class="lyrics-pad-bottom" />
        </scroll-view>
      </swiper-item>
    </swiper>

   <!-- Swipe hint -->
   <view class="swipe-hint">
     <text class="swipe-hint-text">{{ swipeHintText }}</text>
   </view>

    <!-- Lyric controls (font size + time offset, only on lyrics view) -->
    <view v-if="swiperCurrent === 1" class="lyric-controls">
      <view class="lyric-ctrl-group">
        <text class="lyric-ctrl-label">字号</text>
        <view class="lyric-ctrl-btn" @tap="musicStore.setLyricFontSize(musicStore.lyricFontSize - 1)"><text class="lyric-ctrl-btn-text">A-</text></view>
        <view class="lyric-ctrl-btn" @tap="musicStore.setLyricFontSize(musicStore.lyricFontSize + 1)"><text class="lyric-ctrl-btn-text">A+</text></view>
      </view>
      <view class="lyric-ctrl-group">
        <text class="lyric-ctrl-label">偏移</text>
        <view class="lyric-ctrl-btn" @tap="musicStore.setLyricOffset(musicStore.lyricOffset - 0.5)"><text class="lyric-ctrl-btn-text">-</text></view>
        <text class="lyric-offset-val" :class="{ show: musicStore.lyricOffset !== 0 }">{{ musicStore.lyricOffset > 0 ? '+' : '' }}{{ musicStore.lyricOffset }}s</text>
        <view class="lyric-ctrl-btn" @tap="musicStore.setLyricOffset(musicStore.lyricOffset + 0.5)"><text class="lyric-ctrl-btn-text">+</text></view>
      </view>
    </view>

   <!-- Progress -->
    <view class="progress-area">
      <text class="time-label">{{ formatTime(musicStore.currentTime) }}</text>
      <slider
        class="progress-slider"
        :value="sliderValue"
        :max="musicStore.duration || 1"
        :block-size="14"
        active-color="var(--zy-accent)"
        background-color="var(--zy-border)"
        @changing="onSliderChanging"
        @change="onSliderChange"
      />
      <text class="time-label">{{ formatTime(musicStore.duration) }}</text>
    </view>

   <!-- Controls -->
   <view class="controls-area">
      <view class="ctrl-side-btn" @tap="cycleMusicRate">
        <text class="ctrl-side-text" :class="{ active: getMusicRate() !== 1 }">{{ rateLabel }}</text>
      </view>
      <view class="ctrl-btn" @tap="playPrev">
        <wd-icon name="previous" size="26px" color="var(--zy-text)" />
      </view>
      <view class="ctrl-btn play-main" @tap="togglePlay">
        <wd-icon :name="musicStore.playing ? 'pause' : 'play'" size="34px" color="#fff" />
      </view>
      <view class="ctrl-btn" @tap="playNext">
        <wd-icon name="next" size="26px" color="var(--zy-text)" />
      </view>
      <view class="ctrl-side-btn" @tap="onSleepTap" @longpress="onSleepLongPress">
        <text class="ctrl-side-text" :class="{ active: sleepLabel }">{{ sleepLabel || '定时' }}</text>
      </view>
   </view>
  </view>
</template>

<style lang="scss" scoped>
.player-page {
  height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

.player-header {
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

.mode-btn {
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

.swipe-area {
  flex: 1;
  min-height: 0;
}

.cover-area {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.disc-wrapper {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
}

.tonearm {
  position: absolute;
  top: -20rpx;
  right: 40rpx;
  z-index: 2;
  transform: rotate(-30deg);
  transform-origin: 24rpx 24rpx;
  transition: transform 0.6s cubic-bezier(0.4, 0, 0.2, 1);

  &.playing {
    transform: rotate(0deg);
  }
}

.tonearm-pivot {
  width: 48rpx;
  height: 48rpx;
  border-radius: 50%;
  background: #555;
  border: 4rpx solid #444;
  box-shadow: 0 2rpx 8rpx rgba(0, 0, 0, 0.3);
}

.tonearm-arm {
  position: absolute;
  top: 40rpx;
  left: 50%;
  width: 8rpx;
  height: 160rpx;
  margin-left: -4rpx;
  background: linear-gradient(to right, #888, #aaa, #888);
  border-radius: 4rpx;
}

.tonearm-head {
  position: absolute;
  top: 194rpx;
  left: 50%;
  width: 16rpx;
  height: 24rpx;
  margin-left: -8rpx;
  background: #666;
  border-radius: 2rpx;
}

.cover-disc {
  width: 400rpx;
  height: 400rpx;
  border-radius: 50%;
  background: radial-gradient(circle, #1a1a1a 0%, #111 30%, #0d0d0d 60%, #080808 100%);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 8rpx 32rpx rgba(0, 0, 0, 0.25);
  position: relative;
  animation: spin 20s linear infinite;
  animation-play-state: paused;

  &.spinning {
    animation-play-state: running;
  }
}

.cover-inner {
  width: 240rpx;
  height: 240rpx;
  border-radius: 50%;
  background-size: cover;
  background-position: center;
  background-color: #333;
  box-shadow: inset 0 0 16rpx rgba(0, 0, 0, 0.5);
  z-index: 1;
}

.disc-groove {
  position: absolute;
  border-radius: 50%;
  border: 1rpx solid rgba(255, 255, 255, 0.04);
  pointer-events: none;
}

.disc-groove-1 {
  width: 300rpx;
  height: 300rpx;
  top: 50%;
  left: 50%;
  margin-top: -150rpx;
  margin-left: -150rpx;
}

.disc-groove-2 {
  width: 340rpx;
  height: 340rpx;
  top: 50%;
  left: 50%;
  margin-top: -170rpx;
  margin-left: -170rpx;
}

.disc-groove-3 {
  width: 370rpx;
  height: 370rpx;
  top: 50%;
  left: 50%;
  margin-top: -185rpx;
  margin-left: -185rpx;
}

.disc-label {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 24rpx;
  height: 24rpx;
  margin-top: -12rpx;
  margin-left: -12rpx;
  border-radius: 50%;
  background: #2a2a2a;
  border: 2rpx solid #444;
  z-index: 2;
}

.disc-chase-light {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: conic-gradient(
    from 0deg,
    transparent 0deg,
    transparent 200deg,
    rgba(255, 255, 255, 0.06) 240deg,
    rgba(255, 255, 255, 0.18) 300deg,
    rgba(255, 255, 255, 0.06) 340deg,
    transparent 360deg
  );
  animation: chase-spin 8s linear infinite;
  animation-play-state: paused;
  z-index: 3;
  pointer-events: none;

  &.spinning {
    animation-play-state: running;
  }
}

@keyframes chase-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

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

.lyrics-retry-text {
  display: block;
  font-size: 24rpx;
  color: var(--zy-accent);
  margin-top: 12rpx;
  opacity: 0.8;
}

.lyric-line {
  padding: 14rpx 64rpx;
  text-align: center;
  opacity: 0.3;
  transition: opacity 0.3s;

  &.active {
    opacity: 1;
  }
}

.lyric-text {
  font-size: calc(var(--lyric-fs, 16px) * 1.75);
  color: var(--zy-text);
  line-height: 1.6;
}

.lyric-translation {
  display: block;
  font-size: calc(var(--lyric-fs, 16px) * 1.25);
  color: var(--zy-text-secondary);
  margin-top: 6rpx;
  opacity: 0.85;
}

.lyric-line.active .lyric-text {
  color: var(--zy-accent);
  font-size: calc(var(--lyric-fs, 16px) * 2);
  font-weight: 600;
}

.lyric-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 32rpx;
  padding: 4rpx 32rpx;
}

.lyric-ctrl-group {
  display: flex;
  align-items: center;
  gap: 8rpx;
}

.lyric-ctrl-label {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  margin-right: 4rpx;
}

.lyric-ctrl-btn {
  width: 52rpx;
  height: 52rpx;
  border-radius: 50%;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  display: flex;
  align-items: center;
  justify-content: center;

  &:active { opacity: 0.6; }
}

.lyric-ctrl-btn-text {
  font-size: 22rpx;
  color: var(--zy-text);
}

.lyric-offset-val {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  min-width: 60rpx;
  text-align: center;
  opacity: 0;
  transition: opacity 0.2s;

  &.show { opacity: 1; }
}

.swipe-hint {
  text-align: center;
  padding: 8rpx 0 4rpx;
}

.swipe-hint-text {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  opacity: 0.6;
}

.progress-area {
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

.controls-area {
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

.ctrl-side-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.ctrl-side-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;

  &.active {
    color: var(--zy-accent);
    font-weight: 600;
  }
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
