<script setup lang="ts">
/**
 * 音频节目库迷你浮球 —— 对齐音乐 MiniPlayer.vue 的交互（拖动/贴边/半藏/tap 展开），
 * 差异：位置用 uni storage 直接持久化（不依赖 shared/music 的 MiniPlayerStore），
 * 显示条件绑定 useAudioPlayer 的播放状态。audio 与 music 互斥（起播互停），
 * 两颗球不会同时出现。
 */
import { rpx2px } from '@/utils/tablet'

const { currentShow, currentEpisode, isPlaying, stop } = useAudioPlayer()

const currentRoute = shallowRef('')
const PLAYER_ROUTE = 'pages-sub/audio/player/index'
const TABBAR_ROUTES = ['pages/index/index', 'pages/favorites/index', 'pages/live/index', 'pages/my/index']

const visible = computed(() =>
  !!currentShow.value && !!currentEpisode.value && currentRoute.value !== PLAYER_ROUTE,
)

// ---- 拖动边界（px）----
const sys = uni.getSystemInfoSync()
const screenW = sys.windowWidth || sys.screenWidth || 375
const screenH = sys.windowHeight || sys.screenHeight || 812
const statusBarH = sys.statusBarHeight || 0
// 球 88rpx 按封顶基准换算（平板上 CSS 渲染 88/750*480 ≈ 56px），
// 拖动边界用全屏宽 —— 铺满形态下球漫游整个视口
const ballPx = rpx2px(88)

function pageBottomInset(): number {
  if (!TABBAR_ROUTES.includes(currentRoute.value)) return 0
  const safeBottom = sys.safeAreaInsets?.bottom || 0
  return 50 + safeBottom
}

const dragBounds = computed(() => {
  const bottom = pageBottomInset()
  const safeBottom = sys.safeAreaInsets?.bottom || 0
  return {
    minX: 0,
    maxX: screenW - ballPx,
    minY: statusBarH,
    maxY: screenH - ballPx - bottom - safeBottom,
  }
})

// ---- 位置（px）----
const POS_KEY = 'audio-mini-player-pos'
const posX = ref(0)
const posY = ref(0)
const isDragging = ref(false)
const tucked = ref(false)

function loadPersisted(): { side: 'left' | 'right', yRatio: number } {
  try {
    const raw = uni.getStorageSync(POS_KEY)
    if (raw && (raw.side === 'left' || raw.side === 'right') && typeof raw.yRatio === 'number') {
      return raw
    }
  }
  catch { /* 读不到用默认 */ }
  return { side: 'right', yRatio: 0.4 }
}

function applyPersistedPosition() {
  const b = dragBounds.value
  const saved = loadPersisted()
  posX.value = saved.side === 'right' ? b.maxX : b.minX
  const range = (b.maxY - b.minY) || 1
  posY.value = b.minY + saved.yRatio * range
}

function persistPosition() {
  const b = dragBounds.value
  const range = (b.maxY - b.minY) || 1
  try {
    uni.setStorageSync(POS_KEY, {
      side: posX.value < (b.minX + b.maxX) / 2 ? 'left' : 'right',
      yRatio: (posY.value - b.minY) / range,
    })
  }
  catch { /* 持久化失败不影响交互 */ }
}

watch(currentRoute, () => nextTick(applyPersistedPosition))

const edgeGap = 4

const miniStyle = computed(() => {
  let x = posX.value
  let opacity = 1
  if (tucked.value && !isDragging.value) {
    const b = dragBounds.value
    const side = posX.value < (b.minX + b.maxX) / 2 ? 'left' : 'right'
    x = side === 'right' ? b.maxX + ballPx / 2 - edgeGap : b.minX - ballPx / 2 + edgeGap
    opacity = 0.5
  }
  return {
    left: `${x}px`,
    top: `${posY.value}px`,
    opacity,
    transition: isDragging.value ? 'none' : 'all 0.3s ease',
  }
})

function syncRoute() {
  const pages = getCurrentPages()
  currentRoute.value = pages[pages.length - 1]?.route || ''
}

onMounted(() => {
  syncRoute()
  nextTick(applyPersistedPosition)
})
onShow(() => {
  syncRoute()
  nextTick(applyPersistedPosition)
})

// ---- 拖动 vs 点按 ----
let touchStartX = 0
let touchStartY = 0
let startPosX = 0
let startPosY = 0
let hasMoved = false
const MOVE_THRESHOLD = 8

function onDragStart(e: TouchEvent) {
  const t = e.touches[0]
  touchStartX = t.clientX
  touchStartY = t.clientY
  startPosX = posX.value
  startPosY = posY.value
  hasMoved = false
  isDragging.value = true
}

function onDragMove(e: TouchEvent) {
  if (!isDragging.value) return
  const t = e.touches[0]
  const dx = t.clientX - touchStartX
  const dy = t.clientY - touchStartY
  if (hasMoved || Math.abs(dx) > MOVE_THRESHOLD || Math.abs(dy) > MOVE_THRESHOLD) {
    hasMoved = true
    tucked.value = false
    resetIdleTimer()
  }
  else {
    return
  }

  const b = dragBounds.value
  posX.value = Math.max(b.minX, Math.min(b.maxX, startPosX + dx))
  posY.value = Math.max(b.minY, Math.min(b.maxY, startPosY + dy))
}

function onDragEnd() {
  if (!isDragging.value) return
  isDragging.value = false
  if (hasMoved) {
    // 吸附最近边
    const b = dragBounds.value
    const mid = (b.minX + b.maxX) / 2
    posX.value = posX.value < mid ? b.minX : b.maxX
    persistPosition()
    resetIdleTimer()
  }
}

// ---- 空闲半藏 ----
let idleTimer: ReturnType<typeof setTimeout> | null = null

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (!isDragging.value) tucked.value = true
  }, 3000)
}

onUnmounted(() => {
  if (idleTimer) clearTimeout(idleTimer)
})

// ---- 点按：半藏先弹回，未半藏跳播放页 ----
let lastNavAt = 0
function onTap() {
  if (tucked.value) {
    tucked.value = false
    resetIdleTimer()
    return
  }
  if (hasMoved) return
  const now = Date.now()
  if (now - lastNavAt < 500) return
  lastNavAt = now
  uni.navigateTo({ url: `/${PLAYER_ROUTE}` })
}

function onClose() {
  stop()
}

const coverStyle = computed(() => {
  const cover = currentShow.value?.cover
  return cover ? { backgroundImage: `url(${cover})` } : {}
})
</script>

<template>
  <view
    v-if="visible"
    class="audio-mini"
    :class="{ tucked: tucked && !isDragging }"
    :style="miniStyle"
  >
    <view
      class="mini-ball"
      @touchstart="onDragStart"
      @touchmove.stop.prevent="onDragMove"
      @touchend="onDragEnd"
      @touchcancel="onDragEnd"
      @tap="onTap"
    >
      <view class="mini-cover" :style="coverStyle" :class="{ spinning: isPlaying }" />
      <view v-if="isPlaying" class="mini-eq">
        <view class="eq-bar" />
        <view class="eq-bar" />
        <view class="eq-bar" />
      </view>
    </view>
    <view v-if="!tucked && !isDragging" class="mini-close" @tap.stop="onClose">
      <wd-icon name="close" size="12px" color="var(--zy-text-secondary)" />
    </view>
  </view>
</template>

<style lang="scss" scoped>
.audio-mini {
  position: fixed;
  z-index: 500;
  background: var(--zy-bg-card);
  border-radius: 50%;
  box-shadow: 0 4rpx 20rpx rgba(0, 0, 0, 0.15);
  overflow: visible;
}

.mini-ball {
  width: 88rpx;
  height: 88rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
}

.mini-cover {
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

.mini-eq {
  position: absolute;
  bottom: 2rpx;
  right: 2rpx;
  width: 28rpx;
  height: 20rpx;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 4rpx;
  background: var(--zy-bg-card);
  border-radius: 6rpx;
  padding: 4rpx 2rpx;
}

.eq-bar {
  width: 4rpx;
  background: var(--zy-accent);
  border-radius: 2rpx;
  animation: eq 0.9s ease-in-out infinite;

  &:nth-child(2) { animation-delay: 0.2s; }
  &:nth-child(3) { animation-delay: 0.4s; }
}

@keyframes eq {
  0%, 100% { height: 30%; }
  50% { height: 100%; }
}

.mini-close {
  position: absolute;
  top: -6rpx;
  right: -6rpx;
  width: 36rpx;
  height: 36rpx;
  border-radius: 50%;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2rpx 8rpx rgba(0, 0, 0, 0.12);

  &:active {
    opacity: 0.6;
  }
}
</style>
