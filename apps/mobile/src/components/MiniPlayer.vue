<script setup lang="ts">
import { useMiniPlayerStore } from '@zplayer/shared/music'
import { rpx2px } from '@/utils/tablet'

const { musicStore, togglePlay, stopMusic } = useMusic()
const miniPlayerStore = useMiniPlayerStore()

const currentRoute = shallowRef('')

const TABBAR_ROUTES = ['pages/index/index', 'pages/favorites/index', 'pages/live/index', 'pages/my/index']

const visible = computed(() =>
  !!musicStore.currentSong && currentRoute.value !== 'pages-sub/music-player/index',
)

// ---- Per-page drag bounds (px) ----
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
  return {
    minX: 0,
    maxX: screenW - ballPx,
    minY: statusBarH,
    // bottom(pageBottomInset)已含 safeBottom,不再重复扣减 —— 重复扣会让带
    // home-indicator 设备的球下界偏高 ~34px(2026-09 审计 4.4)
    maxY: screenH - ballPx - bottom,
  }
})

// ---- Position (px) derived from store ----
const posX = ref(0)
const posY = ref(0)
const isDragging = ref(false)

function applyPersistedPosition() {
  const b = dragBounds.value
  posX.value = miniPlayerStore.side === 'right' ? b.maxX : b.minX
  const range = (b.maxY - b.minY) || 1
  posY.value = b.minY + miniPlayerStore.yRatio * range
}

// Recompute position when route changes (bounds differ per page)
watch(currentRoute, () => nextTick(applyPersistedPosition), { immediate: false })

const edgeGap = 4 // px gap when tucked behind edge

const miniPlayerStyle = computed(() => {
  // When tucked, shift ball 50% out of the screen edge + fade
  let x = posX.value
  let opacity = 1
  if (miniPlayerStore.tucked && !isDragging.value) {
    const b = dragBounds.value
    x = miniPlayerStore.side === 'right' ? b.maxX + ballPx / 2 - edgeGap : b.minX - ballPx / 2 + edgeGap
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

const coverStyle = computed(() => {
  const cover = musicStore.currentSong?.cover
  return cover ? { backgroundImage: `url(${cover})` } : {}
})

// ---- Drag vs tap ----
let touchStartX = 0
let touchStartY = 0
let startPosX = 0
let startPosY = 0
let hasMoved = false
const MOVE_THRESHOLD = 8 // px

function onDragStart(e: TouchEvent) {
  const t = e.touches[0]
  touchStartX = t.clientX
  touchStartY = t.clientY
  startPosX = posX.value
  startPosY = posY.value
  hasMoved = false
  isDragging.value = true
  // 注意：这里不动 isTucked，让半藏态在 tap 时先弹回（onTap 处理）；
  // 只有真正拖动时才在 onDragMove 里解除半藏，保证半藏时「点一下弹回」的语义
}

function onDragMove(e: TouchEvent) {
  if (!isDragging.value) return
  const t = e.touches[0]
  const dx = t.clientX - touchStartX
  const dy = t.clientY - touchStartY
  if (!hasMoved && (Math.abs(dx) > MOVE_THRESHOLD || Math.abs(dy) > MOVE_THRESHOLD)) {
    hasMoved = true
    miniPlayerStore.setTucked(false) // 真在拖了，解除半藏让球跟手
    resetIdleTimer()
  }

  const b = dragBounds.value
  posX.value = Math.max(b.minX, Math.min(b.maxX, startPosX + dx))
  posY.value = Math.max(b.minY, Math.min(b.maxY, startPosY + dy))
}

function onDragEnd() {
  if (!isDragging.value) return
  isDragging.value = false
  if (hasMoved) {
    // Snap X to nearest edge
    const b = dragBounds.value
    const mid = (b.minX + b.maxX) / 2
    const newSide = posX.value < mid ? 'left' : 'right'
    const newX = newSide === 'left' ? b.minX : b.maxX
    posX.value = newX
    // Persist Y as ratio
    const range = (b.maxY - b.minY) || 1
    const newYRatio = (posY.value - b.minY) / range
    miniPlayerStore.setPosition(newSide, newYRatio)
    resetIdleTimer()
  }
}

// ---- Idle tuck ----
let idleTimer: ReturnType<typeof setTimeout> | null = null

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (!isDragging.value) miniPlayerStore.setTucked(true)
  }, 3000)
}

onUnmounted(() => {
  if (idleTimer) clearTimeout(idleTimer)
})

// ---- Tap handling (navigate / restore-tucked / debounce) ----
let lastNavAt = 0
function onTap() {
  // If tucked, first tap only restores (no nav)
  if (miniPlayerStore.tucked) {
    miniPlayerStore.setTucked(false)
    resetIdleTimer()
    return
  }
  if (hasMoved) return
  const now = Date.now()
  if (now - lastNavAt < 500) return
  lastNavAt = now
  uni.navigateTo({ url: '/pages-sub/music-player/index' })
}

function onClose() {
  stopMusic()
}
</script>

<template>
  <view
    v-if="visible"
    class="mini-player"
    :class="{ tucked: miniPlayerStore.tucked && !isDragging }"
    :style="miniPlayerStyle"
  >
    <view
      class="mini-collapsed"
      @touchstart="onDragStart"
      @touchmove.stop.prevent="onDragMove"
      @touchend="onDragEnd"
      @touchcancel="onDragEnd"
      @tap="onTap"
    >
      <view class="mini-collapsed-cover" :style="coverStyle" :class="{ spinning: musicStore.playing }" />
    </view>
    <!-- Close badge: only when fully visible (not tucked, not dragging) -->
    <view v-if="!miniPlayerStore.tucked && !isDragging" class="mini-close" @tap.stop="onClose">
      <wd-icon name="close" size="12px" color="var(--zy-text-secondary)" />
    </view>
  </view>
</template>

<style lang="scss" scoped>
.mini-player {
  position: fixed;
  z-index: 500;
  background: var(--zy-bg-card);
  border-radius: 50%;
  box-shadow: 0 4rpx 20rpx rgba(0, 0, 0, 0.15);
  overflow: visible;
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

/* Close badge */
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
