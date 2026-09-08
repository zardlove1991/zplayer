<script setup lang="ts">
import { useHistoryStore, usePlayerStore } from '@zplayer/shared/video'
import { useVideoMiniPlayerStore } from '@/stores/video-mini-player'
import YbVideo from '@/uni_modules/yingbing-video/components/yb-video/yb-video.vue'
import { buildPLoaderString } from '@/utils/m3u8-ad-strip/ploader-string'
import { handoffPlayUrls } from '@/utils/player-handoff'
import { rpx2px } from '@/utils/tablet'

const FULLSCREEN_ROUTES = ['pages-sub/player/index', 'pages-sub/live-player/index']
const TABBAR_ROUTES = ['pages/index/index', 'pages/favorites/index', 'pages/live/index', 'pages/my/index']

const videoMiniStore = useVideoMiniPlayerStore()
const historyStore = useHistoryStore()
const playerStore = usePlayerStore()

const session = computed(() => videoMiniStore.session)

/**
 * 本实例所在页面的路由。layout 是按页面实例化的，栈里隐藏页面里的小窗 iframe 仍会出声，
 * 所以必须同时满足「本页 == 全局当前路由」才真正渲染视频，避免双音。
 */
const myRoute = ref('')

function syncRoute() {
  const pages = getCurrentPages()
  const route = pages[pages.length - 1]?.route || ''
  myRoute.value = route
  videoMiniStore.setRoute(route)
}

const visible = computed(() =>
  videoMiniStore.active
  && !!session.value?.src
  && myRoute.value !== ''
  && myRoute.value === videoMiniStore.currentRoute
  && !FULLSCREEN_ROUTES.includes(videoMiniStore.currentRoute),
)

// ---- 播放状态（每个可见周期重置） ----
const muted = ref(true)
const playing = ref(true)
const lastTime = ref(0)
const lastDuration = ref(0)
const videoRef = ref<any>(null)
let unmuteTimer: ReturnType<typeof setTimeout> | null = null

watch(visible, (v) => {
  if (v) {
    muted.value = true // 先静音保证 autoplay 策略放行，加载后 500ms 取消
    playing.value = true
    lastTime.value = videoMiniStore.session?.currentTime || 0
    lastDuration.value = videoMiniStore.session?.duration || 0
  }
  else {
    if (unmuteTimer) {
      clearTimeout(unmuteTimer)
      unmuteTimer = null
    }
  }
}, { immediate: true })

onMounted(() => {
  syncRoute()
})

onShow(() => {
  syncRoute()
})

onHide(() => {
  // 本实例所在页面已隐藏：立即卸载本地 yb-video，避免栈里隐藏页面的 iframe 继续出声
  videoRef.value?.unload?.()
  if (unmuteTimer) {
    clearTimeout(unmuteTimer)
    unmuteTimer = null
  }
})

onUnmounted(() => {
  if (unmuteTimer) {
    clearTimeout(unmuteTimer)
    unmuteTimer = null
  }
})

// ---- hls 配置：与播放器页一致，注入广告过滤 pLoader ----
// 广告过滤开关: 用户在设置页控制 (playerStore.adStripEnabled), 默认 false。
// false → pLoader 只做 URI 重写, 跳过 strip, 避免 ffzy strip 后 hls.js 跨边界偶发画面冻结。
const hlsConfig = computed(() => {
  // #ifdef APP-VUE
  return { pLoader: buildPLoaderString('', playerStore.adStripEnabled) }
  // #endif
  // #ifndef APP-VUE
  return { pLoader: buildPLoaderString('/__proxy/', playerStore.adStripEnabled) }
  // #endif
})

const playbackRate = computed(() => playerStore.defaultPlaybackRate)

// ---- 位置：右下角，tabbar 页要避开 tabbar；铺满形态下 right 直接锚定视口右缘 ----
const sys = uni.getSystemInfoSync()
const safeBottom = sys.safeAreaInsets?.bottom || 0
const rightOffset = rpx2px(16) // 16rpx 缩进，手机上 = CSS 16rpx 的渲染值

function pageBottomInset(): number {
  const route = videoMiniStore.currentRoute
  if (TABBAR_ROUTES.includes(route)) return 50 + safeBottom + 12
  return safeBottom + 12
}

const rootStyle = computed(() => ({
  bottom: `${pageBottomInset()}px`,
  right: `${rightOffset}px`,
}))

// ---- 播放器事件 ----
function onLoadedMetadata(e: any) {
  lastDuration.value = typeof e === 'object' && e ? e.duration || 0 : 0
  if (muted.value) {
    unmuteTimer = setTimeout(() => {
      muted.value = false
      unmuteTimer = null
    }, 500)
  }
}

function onTimeUpdate(e: any) {
  const time = typeof e === 'number' ? e : e?.currentTime || 0
  if (time <= 0) return
  lastTime.value = time
  videoMiniStore.updateProgress(time, lastDuration.value)
  saveHistoryThrottled(time)
}

function onEnded() {
  playing.value = false
  saveHistory(lastTime.value)
}

// ---- 历史进度（5s 节流，与大播放器页一致） ----
let lastSaveAt = 0
function saveHistoryThrottled(time: number) {
  const now = Date.now()
  if (now - lastSaveAt < 5000) return
  lastSaveAt = now
  saveHistory(time)
}

function saveHistory(time: number) {
  const s = session.value
  if (!s || time <= 0) return
  historyStore.upsert({
    id: s.filmId,
    name: s.filmName,
    pic: s.filmPic,
    siteId: s.siteId,
    playFlag: s.playFlag,
    episodeIndex: s.episodeIndex,
    episodeName: s.episodeName,
    playUrls: s.playUrls,
    progress: time,
    duration: lastDuration.value,
    updatedAt: Date.now(),
  })
}

// ---- 交互 ----
function onTogglePlay() {
  if (!session.value) return
  if (playing.value) videoRef.value?.pause?.()
  else videoRef.value?.play?.()
  playing.value = !playing.value
}

let navLock = false
function onExpand() {
  const s = session.value
  if (!s || navLock) return
  navLock = true
  // 先暂停再跳转，避免与播放器页短暂双音
  videoRef.value?.pause?.()
  saveHistory(lastTime.value)
  // 剧集列表走 handoff 直通(2026-09 审计 4.8)
  handoffPlayUrls(s.playUrls)
  const params = [
    `id=${  s.filmId}`,
    `name=${  encodeURIComponent(s.filmName)}`,
    `pic=${  encodeURIComponent(s.filmPic)}`,
    `flag=${  encodeURIComponent(s.playFlag)}`,
    `siteId=${  encodeURIComponent(s.siteId)}`,
    `index=${  s.episodeIndex}`,
  ].join('&')
  uni.navigateTo({
    url: `/pages-sub/player/index?${  params}`,
    complete: () => {
      navLock = false
    },
  })
}

function onClose() {
  saveHistory(lastTime.value)
  videoMiniStore.stop()
}
</script>

<template>
  <view v-if="visible" class="video-mini-player" :style="rootStyle">
    <view class="vmp-video">
      <!-- #ifdef H5 -->
      <yb-video
        ref="videoRef"
        :src="session?.src || ''"
        :type="session?.videoType || 'video'"
        :initial-time="session?.currentTime || 0"
        height="inherit"
        render-type="web"
        autoplay
        :muted="muted"
        :hls-config="hlsConfig"
        :playback-rate="playbackRate"
        @loadedmetadata="onLoadedMetadata"
        @timeupdate="onTimeUpdate"
        @ended="onEnded"
      />
      <!-- #endif -->
      <!-- #ifdef APP-VUE -->
      <yb-video
        ref="videoRef"
        :src="session?.src || ''"
        :type="session?.videoType || 'video'"
        :initial-time="session?.currentTime || 0"
        height="inherit"
        render-type="renderjs"
        autoplay
        :muted="muted"
        :hls-config="hlsConfig"
        :playback-rate="playbackRate"
        @loadedmetadata="onLoadedMetadata"
        @timeupdate="onTimeUpdate"
        @ended="onEnded"
      />
      <!-- #endif -->
    </view>

    <!-- 遮罩：点击除按钮外任意处 → 回大播放器（iframe 会吞掉触摸，必须盖一层） -->
    <view class="vmp-scrim" @tap="onExpand" />

    <!-- 底部信息条（在遮罩之下，仅展示） -->
    <view class="vmp-info">
      <text class="vmp-name">
        {{ session?.filmName }}
      </text>
      <text class="vmp-ep">
        {{ session?.episodeName }}
      </text>
    </view>

    <!-- 播放/暂停 -->
    <view class="vmp-play" @tap.stop="onTogglePlay">
      <wd-icon :name="playing ? 'pause' : 'play'" size="18px" color="#fff" />
    </view>

    <!-- 关闭 -->
    <view class="vmp-close" @tap.stop="onClose">
      <wd-icon name="close" size="12px" color="#fff" />
    </view>
  </view>
</template>

<style lang="scss" scoped>
.video-mini-player {
  position: fixed;
  /* right 由 rootStyle 内联注入（限宽壳右边缘 + 16rpx 缩进，见 script） */
  width: 400rpx;
  height: 225rpx;
  border-radius: 12rpx;
  overflow: hidden;
  background: #000;
  border: 1rpx solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 8rpx 32rpx rgba(0, 0, 0, 0.35);
  z-index: 600;
  pointer-events: auto;
}

.vmp-video {
  position: absolute;
  inset: 0;
}

.vmp-scrim {
  position: absolute;
  inset: 0;
  z-index: 2;
}

.vmp-info {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 1;
  padding: 24rpx 12rpx 8rpx;
  background: linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.65) 100%);
  display: flex;
  flex-direction: column;
  gap: 2rpx;
}

.vmp-name,
.vmp-ep {
  color: #fff;
  font-size: 20rpx;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vmp-ep {
  font-size: 18rpx;
  opacity: 0.8;
}

.vmp-play {
  position: absolute;
  right: 12rpx;
  bottom: 12rpx;
  z-index: 3;
  width: 52rpx;
  height: 52rpx;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
}

.vmp-close {
  position: absolute;
  top: 8rpx;
  right: 8rpx;
  z-index: 3;
  width: 40rpx;
  height: 40rpx;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
