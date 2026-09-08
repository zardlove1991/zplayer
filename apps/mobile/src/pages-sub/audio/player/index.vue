<script setup lang="ts">
/**
 * 音频播放页 —— 对齐桌面端 AudioPlayer.vue：
 * - 封面 / 节目名 / 单集标题 / 作者
 * - 进度条拖动（拖动中本地接管 slider 显示，防止被 onTimeUpdate 拽回）
 * - 上一集 / 播放暂停 / 下一集、倍速循环、睡眠定时（15/30/60 分钟）
 * - 桌面端的音量条 mobile 不做（移动端音量跟系统）
 * 播放引擎 = useAudioPlayer 单例（uni InnerAudioContext），未在播时展示空态引导去节目库。
 */
definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const player = useAudioPlayer()
const { statusBarHeight } = useStatusBar()

const hasEpisode = computed(() => !!player.currentEpisode.value && !!player.currentShow.value)
const cover = computed(() => player.currentShow.value?.cover || '')
const title = computed(() => player.currentEpisode.value?.title || '')
const showTitle = computed(() => player.currentShow.value?.title || '')
const author = computed(() => player.currentShow.value?.author || '')
const isPlaying = computed(() => player.isPlaying.value)
const isLoading = computed(() => player.isLoading.value)

const rateLabel = computed(() => {
  const r = player.currentRate.value
  const s = String(r).replace(/\.?0+$/, '')
  return `${s || '1'  }x`
})

const sleepLabel = computed(() => {
  const { active, remaining } = player.getSleepState()
  return active ? `${remaining}min` : ''
})

/**
 * 拖动进度条时本地接管 slider 显示：onTimeUpdate 持续覆盖 currentTime，
 * 拖动中滑块会被"拽回"原位置；松手后重新跟随。
 */
const isDragging = ref(false)
const dragValue = ref(0)
const sliderValue = computed(() => (isDragging.value ? dragValue.value : player.currentTime.value))

function onSliderChanging(e: any) {
  isDragging.value = true
  dragValue.value = e.detail.value
}

function onSliderChange(e: any) {
  isDragging.value = false
  player.seekTo(e.detail.value)
}

const hasNext = computed(() =>
  player.playlistIndex.value >= 0
  && player.playlistIndex.value < player.playlist.value.length - 1,
)
const hasPrev = computed(() => player.playlistIndex.value > 0)

// 睡眠定时（对齐桌面 AudioPlayer SLEEP_OPTIONS）
const SLEEP_OPTIONS = [15, 30, 60]

function onSleepTap() {
  uni.showActionSheet({
    itemList: [...SLEEP_OPTIONS.map(m => `${m} 分钟`), '关闭定时'],
    success: (r) => {
      if (r.tapIndex < SLEEP_OPTIONS.length) player.setSleepTimer(SLEEP_OPTIONS[r.tapIndex])
      else player.setSleepTimer(0)
    },
  })
}

function onSleepLongPress() {
  player.setSleepTimer(0)
}

function playPrev() {
  if (hasPrev.value) player.prev()
}

function playNext() {
  if (hasNext.value) player.next()
}

function goLibrary() {
  uni.redirectTo({ url: '/pages-sub/audio/index' })
}

function goBack() { uni.navigateBack({ delta: 1 }) }

/** 时长格式化（支持 h:mm:ss） */
function fmtTime(s: number): string {
  if (!s || !Number.isFinite(s) || s < 0) return '0:00'
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  return `${m}:${String(sec).padStart(2, '0')}`
}
</script>

<template>
  <view class="player-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header-bar">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">
        {{ sleepLabel ? `睡眠 ${sleepLabel}` : '正在播放' }}
      </text>
      <view class="nav-btn" @tap="onSleepTap" @longpress="onSleepLongPress">
        <wd-icon name="time" size="20px" :color="sleepLabel ? 'var(--zy-accent)' : 'var(--zy-text)'" />
      </view>
    </view>

    <!-- 空态 -->
    <view v-if="!hasEpisode" class="empty-state">
      <wd-icon name="sound" size="56px" color="var(--zy-text-dim)" />
      <text class="empty-title">
        没有正在播放的内容
      </text>
      <text class="empty-sub">
        从节目库选一集开始播放
      </text>
      <view class="empty-btn" @tap="goLibrary">
        <text class="empty-btn-text">
          前往节目库
        </text>
      </view>
    </view>

    <!-- 播放中 -->
    <view v-else class="player-body">
      <view class="cover-wrap">
        <view class="cover" :style="cover ? { backgroundImage: `url(${cover})` } : {}">
          <wd-icon v-if="!cover" name="sound" size="72px" color="var(--zy-text-dim)" />
          <view v-if="isLoading" class="loading-mask">
            <wd-loading :size="36" color="#ffffff" />
          </view>
        </view>
      </view>

      <view class="meta">
        <text class="show-name">
          {{ showTitle }}
        </text>
        <text class="ep-name">
          {{ title }}
        </text>
        <text v-if="author" class="author-name">
          {{ author }}
        </text>
      </view>

      <!-- 进度 -->
      <view class="progress-area">
        <text class="time-label">
          {{ fmtTime(player.currentTime.value) }}
        </text>
        <slider
          class="progress-slider"
          :value="sliderValue"
          :max="player.duration.value || 1"
          :block-size="14"
          active-color="var(--zy-accent)"
          background-color="var(--zy-border)"
          @changing="onSliderChanging"
          @change="onSliderChange"
        />
        <text class="time-label">
          {{ fmtTime(player.duration.value) }}
        </text>
      </view>

      <!-- 控制 -->
      <view class="controls-area">
        <view class="ctrl-side-btn" @tap="player.cycleRate()">
          <text class="ctrl-side-text" :class="{ active: player.currentRate.value !== 1 }">
            {{ rateLabel }}
          </text>
        </view>
        <view class="ctrl-btn" :class="{ disabled: !hasPrev }" @tap="playPrev">
          <wd-icon name="backward" size="26px" :color="hasPrev ? 'var(--zy-text)' : 'var(--zy-text-dim)'" />
        </view>
        <view class="ctrl-btn play-main" @tap="player.togglePlay()">
          <wd-icon :name="isPlaying ? 'pause' : 'play'" size="34px" color="#fff" />
        </view>
        <view class="ctrl-btn" :class="{ disabled: !hasNext }" @tap="playNext">
          <wd-icon name="forward" size="26px" :color="hasNext ? 'var(--zy-text)' : 'var(--zy-text-dim)'" />
        </view>
        <view class="ctrl-side-btn" @tap="onSleepTap" @longpress="onSleepLongPress">
          <text class="ctrl-side-text" :class="{ active: sleepLabel }">
            {{ sleepLabel || '定时' }}
          </text>
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.player-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background:
    radial-gradient(circle at 20% 15%, rgba(232, 168, 56, 0.08), transparent 55%),
    var(--zy-bg);
  overflow: hidden;
}

.header-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 24rpx 0;
}

.header-title {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text-secondary);
}

.nav-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

/* 空态 */
.empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16rpx;
  padding: 0 64rpx 120rpx;
}

.empty-title {
  margin-top: 12rpx;
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.empty-sub {
  font-size: 25rpx;
  color: var(--zy-text-dim);
}

.empty-btn {
  margin-top: 24rpx;
  padding: 18rpx 56rpx;
  background: var(--zy-accent);
  border-radius: 999rpx;

  &:active { opacity: 0.85; }
}

.empty-btn-text {
  font-size: 27rpx;
  font-weight: 600;
  color: #fff;
}

/* 播放主体 */
.player-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 40rpx;
  padding: 0 56rpx 80rpx;
}

.cover-wrap {
  display: flex;
  justify-content: center;
}

.cover {
  width: 420rpx;
  height: 420rpx;
  border-radius: 24rpx;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg-card);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 12rpx 48rpx rgba(0, 0, 0, 0.18);
  position: relative;
  overflow: hidden;
}

.loading-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.3);
}

.meta {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8rpx;
  width: 100%;
  min-width: 0;
}

.show-name {
  max-width: 100%;
  font-size: 23rpx;
  font-weight: 600;
  color: var(--zy-accent);
  letter-spacing: 1rpx;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ep-name {
  max-width: 100%;
  font-size: 34rpx;
  font-weight: 700;
  color: var(--zy-text);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-align: center;
}

.author-name {
  font-size: 23rpx;
  color: var(--zy-text-dim);
}

/* 进度 */
.progress-area {
  display: flex;
  align-items: center;
  gap: 16rpx;
  width: 100%;
}

.time-label {
  font-size: 21rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
  min-width: 88rpx;
  text-align: center;
}

.progress-slider {
  flex: 1;
  min-width: 0;
  margin: 0;
}

/* 控制 */
.controls-area {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 36rpx;
  width: 100%;
}

.ctrl-side-btn {
  min-width: 88rpx;
  display: flex;
  align-items: center;
  justify-content: center;

  &:active { opacity: 0.6; }
}

.ctrl-side-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);

  &.active { color: var(--zy-accent); font-weight: 600; }
}

.ctrl-btn {
  width: 88rpx;
  height: 88rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.7; }

  &.disabled { opacity: 0.4; }
}

.play-main {
  width: 120rpx;
  height: 120rpx;
  background: var(--zy-accent);
  box-shadow: 0 8rpx 28rpx rgba(232, 168, 56, 0.35);
}
</style>
