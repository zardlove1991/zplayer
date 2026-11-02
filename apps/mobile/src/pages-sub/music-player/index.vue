<script setup lang="ts">
import type { MusicSong, PlayMode } from '@zplayer/shared/music'
import { findActiveLyricIndex, buildWordLines, getAllMusicPlatforms, getMusicAdapter, isSameSong } from '@zplayer/shared/music'
import type { WordLyricLine } from '@zplayer/shared/music'
import { MUSIC_RATES } from '@/composables/useMusic'
import { formatTime } from '@/utils/format-time'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const { musicStore, togglePlay, playSong, stopMusic, seekTo, cyclePlayMode, refreshLyrics, setMusicRate, getMusicRate, setSleepTimer, getSleepState, switchToSource } = useMusic()
const { statusBarHeight } = useStatusBar()

// 播放倍速标签
const rateLabel = computed(() => {
  const r = getMusicRate()
  return `${String(r).replace(/\.?0+$/, '')  }x`
})

// 睡眠定时器
const sleepOpts = [0, 15, 30, 45, 60, -1]
const sleepValueText = computed(() => {
  const s = getSleepState()
  if (s.mode === 'after-song') return '播完本曲'
  if (s.mode === 'timer') return `${s.remaining} 分钟后`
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

// ── 逐字歌词：YRC 优先，行级推算降级；翻译已并入 wordLines（line.translation） ──
const wordLines = computed(() =>
  buildWordLines(musicStore.lyricText, musicStore.lyricTranslation, musicStore.wordLyricYrc))

/** 该行第 wi 个词在 t 时刻是否已唱（行级推算词同样适用） */
function isWordSung(line: WordLyricLine, wi: number, t: number): boolean {
  if (wi < line.words.length - 1)
    return t >= line.words[wi].start
  return t >= line.words[wi].start || t >= line.end // 末词以行推进兜底
}

// ── 歌词字号：CSS 变量驱动 ──
const lyricFsStyle = computed(() => ({
  '--lyric-fs': `${musicStore.lyricFontSize  }px`,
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

function switchSlide(idx: number) {
  swiperCurrent.value = idx
}

const coverStyle = computed(() => {
  const cover = musicStore.currentSong?.cover
  return cover ? { backgroundImage: `url(${cover})` } : {}
})

/** 全屏打开时歌词为空 → 自动多源获取（走 10 分钟缓存；手动点击才 force） */
const lyricLoading = ref(false)
onShow(() => {
  if (!wordLines.value.length && musicStore.currentSong) {
    lyricLoading.value = true
    refreshLyrics().finally(() => { lyricLoading.value = false })
  }
})

function onRetryLyrics() {
  if (lyricLoading.value) return
  refreshLyrics(true)
}

const activeLyricIdx = computed(() => findActiveLyricIndex(wordLines.value, musicStore.currentTime + musicStore.lyricOffset))

const activeLyricId = computed(() => activeLyricIdx.value < 0 ? '' : `lyric-${activeLyricIdx.value}`)

/** 歌词偏移显示值（更多面板 stepper） */
const lyricOffsetText = computed(() => {
  const v = musicStore.lyricOffset
  if (v > 0) return `+${v}s`
  if (v < 0) return `${v}s`
  return '0s'
})

function resetLyricOffset() {
  if (musicStore.lyricOffset === 0) return
  musicStore.setLyricOffset(0)
  uni.showToast({ title: '偏移已重置', icon: 'none' })
}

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
  const line = wordLines.value[idx]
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

// ── 看 MV / 手动换源 ──
const hasMv = computed(() => !!musicStore.currentSong?.mvId && !musicStore.currentSong?.isCollection)

function goMv() {
  const song = musicStore.currentSong
  if (!song?.mvId) return
  uni.navigateTo({
    url: `/pages-sub/music-mv/index?mvId=${encodeURIComponent(song.mvId)}&title=${encodeURIComponent(song.title)}&artist=${encodeURIComponent(song.artist)}&cover=${encodeURIComponent(song.cover)}&source=${encodeURIComponent(song.source)}`,
  })
}

const swapping = ref(false)

// ── 播放队列抽屉 ──
const showQueue = ref(false)

function playFromQueue(idx: number) {
  const song = musicStore.playlist[idx]
  if (!song) return
  showQueue.value = false
  void playSong(song, musicStore.playlist)
}

/** 删的是正在播的歌时自动接播原位置的新歌，队列空则停止（与桌面端语义一致） */
function removeFromQueue(idx: number) {
  const song = musicStore.playlist[idx]
  if (!song) return
  const cur = musicStore.currentSong
  const isCurrent = !!cur && isSameSong(cur, song)
  musicStore.removeAt(idx)
  if (!isCurrent) return
  const nextSong = musicStore.playlist[Math.min(idx, musicStore.playlist.length - 1)]
  if (nextSong) void playSong(nextSong, musicStore.playlist)
  else stopMusic()
}

/** 队列条目当前曲高亮（身份键统一走 isSameSong） */
function isActiveSong(song: MusicSong): boolean {
  const cur = musicStore.currentSong
  return !!cur && isSameSong(cur, song)
}

function clearQueueAll() {
  musicStore.clearQueue()
  uni.showToast({ title: '队列已清空', icon: 'none' })
}

function onSwapSourceTap() {
  const cur = musicStore.currentSong
  if (!cur || swapping.value) return
  const candidates = getAllMusicPlatforms().filter(p => p.source !== cur.source)
  const names = candidates.map(p => getMusicAdapter(p.source)?.getDisplayName() || p.source)
  uni.showActionSheet({
    itemList: names,
    success: async (r) => {
      const target = candidates[r.tapIndex]?.source
      if (!target) return
      swapping.value = true
      uni.showLoading({ title: '正在换源…' })
      try {
        const res = await switchToSource(target)
        uni.hideLoading()
        const name = getMusicAdapter(target)?.getDisplayName() || target
        if (res === 'ok') uni.showToast({ title: `已切换到${name}`, icon: 'none' })
        else if (res === 'nomatch') uni.showToast({ title: `${name} 未找到同名歌曲`, icon: 'none' })
        else if (res === 'same') uni.showToast({ title: '当前就是该源', icon: 'none' })
        else uni.showToast({ title: '换源失败', icon: 'none' })
      }
      catch {
        uni.hideLoading()
        uni.showToast({ title: '换源失败', icon: 'none' })
      }
      finally {
        swapping.value = false
      }
    },
  })
}

// ── 更多面板（头部 ···）：看MV / 换源 / 倍速 / 定时 ──
const showMore = ref(false)

/** 倍速或定时生效中 → 头部 ··· 亮小红点提示 */
const showMoreDot = computed(() => getMusicRate() !== 1 || !!sleepValueText.value)

const curSourceName = computed(() => {
  const src = musicStore.currentSong?.source
  return src ? (getMusicAdapter(src)?.getDisplayName() || src) : ''
})

function onMoreMv() {
  showMore.value = false
  goMv()
}

function onMoreSwap() {
  showMore.value = false
  onSwapSourceTap()
}

function onMoreRate() {
  showMore.value = false
  const cur = getMusicRate()
  uni.showActionSheet({
    itemList: MUSIC_RATES.map(r => `${r}x${r === cur ? ' · 当前' : ''}`),
    success: (r) => setMusicRate(MUSIC_RATES[r.tapIndex]),
  })
}

function onMoreSleep() {
  showMore.value = false
  onSleepTap()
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
        <text class="header-title">
          {{ musicStore.currentSong?.title || '未播放' }}
        </text>
        <text class="header-artist">
          {{ musicStore.currentSong?.artist || '' }}
        </text>
      </view>
      <view class="more-btn" @tap="showMore = true">
        <wd-icon name="more" size="22px" color="var(--zy-text)" />
        <view v-if="showMoreDot" class="more-dot" />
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
          <view v-if="!wordLines.length" class="lyrics-empty" @tap="onRetryLyrics">
            <text class="lyrics-empty-text">
              {{ lyricLoading ? '正在获取歌词…' : '暂无歌词' }}
            </text>
            <text v-if="!lyricLoading" class="lyrics-retry-text">
              点击重新获取
            </text>
          </view>
          <view
            v-for="(line, idx) in wordLines"
            :id="`lyric-${idx}`"
            :key="idx"
            class="lyric-line"
            :class="{ active: idx === activeLyricIdx }"
            @tap="onLyricTap(idx)"
          >
            <!-- active±1 行：词级渲染（逐字点亮只发生在这里）；其余行整行单节点（节点数与行级持平） -->
            <view v-if="Math.abs(idx - activeLyricIdx) <= 1" class="lyric-words">
              <text
                v-for="(w, wi) in line.words"
                :key="wi"
                class="lyric-word"
                :class="{ sung: idx < activeLyricIdx || (idx === activeLyricIdx && isWordSung(line, wi, musicStore.currentTime + musicStore.lyricOffset)) }"
              >{{ w.text }}</text>
            </view>
            <text v-else class="lyric-text">{{ line.text }}</text>
            <text v-if="line.translation" class="lyric-translation">
              {{ line.translation }}
            </text>
          </view>
          <view class="lyrics-pad-bottom" />
        </scroll-view>
      </swiper-item>
    </swiper>

    <!-- Slide tabs：点按切换封面/歌词，滑动手势保留 -->
    <view class="slide-tabs">
      <text class="slide-tab" :class="{ active: swiperCurrent === 0 }" @tap="switchSlide(0)">
        封面
      </text>
      <text class="slide-tab" :class="{ active: swiperCurrent === 1 }" @tap="switchSlide(1)">
        歌词
      </text>
    </view>

    <!-- Progress -->
    <view class="progress-area">
      <text class="time-label">
        {{ formatTime(musicStore.currentTime) }}
      </text>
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
      <text class="time-label">
        {{ formatTime(musicStore.duration) }}
      </text>
    </view>

    <!-- Controls：播放模式 | 上一曲 | 播放 | 下一曲 | 播放队列 -->
    <view class="controls-area">
      <view class="ctrl-side-btn" @tap="cyclePlayMode">
        <wd-icon :name="playModeIcon" size="24px" color="var(--zy-text)" />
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
      <view class="ctrl-side-btn" @tap="showQueue = true">
        <wd-icon name="queue" size="24px" color="var(--zy-text)" />
      </view>
    </view>

    <!-- 更多面板：看MV / 换源 / 倍速 / 定时 -->
    <view v-if="showMore" class="sheet-mask" @tap="showMore = false">
      <view class="more-sheet app-shell-dock" @tap.stop>
        <view v-if="hasMv" class="more-item tap" @tap="onMoreMv">
          <wd-icon name="video" size="20px" color="var(--zy-text-secondary)" />
          <text class="more-item-label">
            看MV
          </text>
        </view>
        <view class="more-item tap" @tap="onMoreSwap">
          <wd-icon name="swap" size="20px" color="var(--zy-text-secondary)" />
          <text class="more-item-label">
            换源
          </text>
          <text v-if="curSourceName" class="more-item-value">
            {{ curSourceName }}
          </text>
        </view>
        <view class="more-item tap" @tap="onMoreRate">
          <wd-icon name="dashboard" size="20px" color="var(--zy-text-secondary)" />
          <text class="more-item-label">
            倍速播放
          </text>
          <text class="more-item-value" :class="{ active: getMusicRate() !== 1 }">
            {{ rateLabel }}
          </text>
        </view>
        <view class="more-item tap" @tap="onMoreSleep" @longpress="onSleepLongPress">
          <wd-icon name="time" size="20px" color="var(--zy-text-secondary)" />
          <text class="more-item-label">
            定时关闭
          </text>
          <text class="more-item-value" :class="{ active: !!sleepValueText }">
            {{ sleepValueText || '未开启' }}
          </text>
        </view>
        <view class="more-item">
          <wd-icon name="edit" size="20px" color="var(--zy-text-secondary)" />
          <text class="more-item-label">
            歌词字号
          </text>
          <view class="stepper">
            <view class="stepper-btn" @tap="musicStore.setLyricFontSize(musicStore.lyricFontSize - 1)">
              <text class="stepper-btn-text">
                -
              </text>
            </view>
            <text class="stepper-val">
              {{ musicStore.lyricFontSize }}px
            </text>
            <view class="stepper-btn" @tap="musicStore.setLyricFontSize(musicStore.lyricFontSize + 1)">
              <text class="stepper-btn-text">
                +
              </text>
            </view>
          </view>
        </view>
        <view class="more-item">
          <wd-icon name="rollback" size="20px" color="var(--zy-text-secondary)" />
          <text class="more-item-label">
            歌词偏移
          </text>
          <view class="stepper">
            <view class="stepper-btn" @tap="musicStore.setLyricOffset(musicStore.lyricOffset - 0.5)">
              <text class="stepper-btn-text">
                -
              </text>
            </view>
            <text class="stepper-val" :class="{ nonzero: musicStore.lyricOffset !== 0 }" @tap="resetLyricOffset">
              {{ lyricOffsetText }}
            </text>
            <view class="stepper-btn" @tap="musicStore.setLyricOffset(musicStore.lyricOffset + 0.5)">
              <text class="stepper-btn-text">
                +
              </text>
            </view>
          </view>
        </view>
      </view>
    </view>

    <!-- 播放队列抽屉 -->
    <view v-if="showQueue" class="sheet-mask" @tap="showQueue = false">
      <view class="queue-sheet app-shell-dock" @tap.stop>
        <view class="queue-header">
          <text class="queue-title">
            播放队列 · {{ musicStore.playlist.length }} 首
          </text>
          <text v-if="musicStore.playlist.length" class="queue-clear" @tap="clearQueueAll">
            清空
          </text>
        </view>
        <scroll-view scroll-y class="queue-list">
          <view
            v-for="(song, idx) in musicStore.playlist"
            :key="`${song.source}:${song.id}`"
            class="queue-item"
            :class="{ active: isActiveSong(song) }"
            @tap="playFromQueue(idx)"
          >
            <text class="queue-idx">
              {{ idx + 1 }}
            </text>
            <view class="queue-meta">
              <text class="queue-name">
                {{ song.title }}
              </text>
              <text class="queue-artist">
                {{ song.artist }}
              </text>
            </view>
            <view class="queue-remove" @tap.stop="removeFromQueue(idx)">
              <wd-icon name="close" size="14px" color="var(--zy-text-dim)" />
            </view>
          </view>
          <view v-if="!musicStore.playlist.length" class="queue-empty">
            <text class="queue-empty-text">
              队列为空
            </text>
          </view>
        </scroll-view>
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

.more-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
}

.more-dot {
  position: absolute;
  top: 14rpx;
  right: 14rpx;
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  background: var(--zy-accent);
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

/* 逐字歌词：active±1 行词级渲染，已唱词渐亮 */
.lyric-words {
  display: inline;
}

.lyric-word {
  font-size: calc(var(--lyric-fs, 16px) * 1.75);
  color: var(--zy-text);
  transition: color 0.18s ease;
}

.lyric-line.active .lyric-word {
  font-size: calc(var(--lyric-fs, 16px) * 2);
}

.lyric-line.active .lyric-word.sung {
  color: var(--zy-accent);
  font-weight: 600;
}

/* 更多面板行内步进器（歌词字号/偏移） */
.stepper {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.stepper-btn {
  width: 52rpx;
  height: 52rpx;
  border-radius: 50%;
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  display: flex;
  align-items: center;
  justify-content: center;

  &:active { opacity: 0.6; }
}

.stepper-btn-text {
  font-size: 26rpx;
  color: var(--zy-text);
  line-height: 1;
}

.stepper-val {
  min-width: 88rpx;
  text-align: center;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;

  &.nonzero { color: var(--zy-accent); }
}

.slide-tabs {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 40rpx;
  padding: 8rpx 0 4rpx;
}

.slide-tab {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  padding: 4rpx 12rpx;
  opacity: 0.85;

  &.active {
    color: var(--zy-accent);
    font-weight: 600;
    opacity: 1;
  }

  &:active { opacity: 0.5; }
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
  padding: 24rpx 0 calc(48rpx + env(safe-area-inset-bottom));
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

  &:active { opacity: 0.6; }
}

/* 更多面板（底部弹层）：看MV / 换源 / 倍速 / 定时 */
.more-sheet {
  background: var(--zy-bg-card);
  border-radius: 24rpx 24rpx 0 0;
  padding: 16rpx 32rpx calc(16rpx + env(safe-area-inset-bottom));
}

.more-item {
  display: flex;
  align-items: center;
  gap: 24rpx;
  padding: 30rpx 8rpx;

  &:not(:last-child) { border-bottom: 1rpx solid var(--zy-border); }
}

/* 仅整行可点的行给按压反馈（stepper 行的反馈在各按钮上） */
.more-item.tap:active { opacity: 0.6; }

.more-item-label {
  flex: 1;
  min-width: 0;
  font-size: 28rpx;
  color: var(--zy-text);
}

.more-item-value {
  font-size: 24rpx;
  color: var(--zy-text-dim);

  &.active { color: var(--zy-accent); }
}

/* 播放队列抽屉 */
.sheet-mask {
  position: fixed;
  inset: 0;
  z-index: 999;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  background: rgba(0, 0, 0, 0.45);
}

.queue-sheet {
  display: flex;
  flex-direction: column;
  max-height: 72vh;
  background: var(--zy-bg-card);
  border-radius: 24rpx 24rpx 0 0;
  padding: 24rpx 32rpx calc(24rpx + env(safe-area-inset-bottom));
}

.queue-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16rpx;
}

.queue-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.queue-clear {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  padding: 4rpx 12rpx;

  &:active { opacity: 0.6; }
}

.queue-list {
  max-height: 56vh;
}

.queue-item {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 8rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:active { background: var(--zy-bg-card-hover); }

  &.active .queue-name { color: var(--zy-accent); }
}

.queue-idx {
  width: 48rpx;
  text-align: center;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.queue-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.queue-name {
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.queue-artist {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.queue-remove {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;

  &:active { opacity: 0.6; }
}

.queue-empty {
  padding: 48rpx 0;
  text-align: center;
}

.queue-empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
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
