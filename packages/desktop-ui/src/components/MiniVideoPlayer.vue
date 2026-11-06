<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Hls from 'hls.js'
import { getPlaybackSkipPlan, useHistoryStore, usePlayerStore } from '@zplayer/shared/video'
import { useMusicStore } from '@zplayer/shared/music'
import { useNovelTtsGlobal } from '@zplayer/shared/novel'
import { useMessage } from 'naive-ui'
import { useVideoMiniPlayerStore } from '@/stores/video-mini-player'
import { createAdStripLoader } from '@zplayer/app-core/utils/ad-strip-loader'
import { looksLikeHls } from '@zplayer/app-core/utils/createDPlayerLoader'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { parseEpisodeUrl, usePlaybackSourceResolver, type PlaybackSourceResult } from '@/composables/usePlaybackSource'
import { MorphIcon } from 'morphicons/vue'

/**
 * 全局视频小窗（PC 端）。
 *
 * 大播放器页（/player）卸载时把播放会话交接给 video-mini-player store，
 * 本组件挂在 App.vue（独立于路由），以右下角浮窗继续播放，实现切页不中断；
 * 点浮窗回大播放器页时交还（重新解析 + seek 续播）。
 *
 * 与 Player.vue 保持一致的播放策略：Hls.js + adStripLoader 广告过滤、
 * 先静音启动 500ms 后出声、5s 节流写历史进度。
 */
const route = useRoute()
const router = useRouter()
const videoMiniStore = useVideoMiniPlayerStore()
const historyStore = useHistoryStore()
const playerStore = usePlayerStore()
const musicStore = useMusicStore()
const tts = useNovelTtsGlobal()
const message = useMessage()
const resolvePlaybackSource = usePlaybackSourceResolver()

const adStripLoader = createAdStripLoader()

const videoEl = ref<HTMLVideoElement | null>(null)
let hls: Hls | null = null
let unmuteTimer: ReturnType<typeof setTimeout> | null = null
let lastSaveAt = 0
let skipSession = 0

const session = computed(() => videoMiniStore.session)
const hasSkippedOutro = ref(false)

const visible = computed(() =>
  videoMiniStore.active && !!session.value?.src && route.name !== 'Player',
)

// 底部音乐播放栏可见时，小窗抬高到其上方（与 App.vue showPlayerBar 同一判定）
const footerVisible = computed(() =>
  route.name !== 'Home' || !!musicStore.currentSong || tts.isActive.value || tts.hasSession.value,
)

const playing = ref(true)

// 切进大播放器页时立即停掉小窗，避免双音
watch(() => route.name, (name) => {
  if (name === 'Player') videoMiniStore.stop()
})

watch(visible, (v) => {
  if (v) {
    playing.value = true
    const s = session.value
    if (s?.src) nextTick(() => initPlayer(s.src, s.currentTime || 0))
  }
  else {
    destroyPlayer()
  }
}, { immediate: true })

function scheduleUnmute() {
  if (unmuteTimer) clearTimeout(unmuteTimer)
  unmuteTimer = setTimeout(() => {
    unmuteTimer = null
    const video = videoEl.value
    if (video) video.muted = false
  }, 500)
}

function initPlayer(url: string, seek = 0) {
  destroyPlayer()
  const video = videoEl.value
  if (!video) return
  // 与大播放器（DPlayer）对齐音量：DPlayer 启动时读 localStorage['dplayer-volume']（无存储
  // 用默认 0.7，见其 User 类 default 表）套到 video 元素上；小窗是全新 <video>，不读它的话
  // volume 保持浏览器默认 1.0，切小窗音量会比大窗突然变大（无论用户是否调过音量条）
  const storedVolume = parseFloat(localStorage.getItem('dplayer-volume') ?? '')
  video.volume = Number.isFinite(storedVolume) ? Math.min(Math.max(storedVolume, 0), 1) : 0.7
  const playbackSession = ++skipSession
  hasSkippedOutro.value = false
  lastSaveAt = 0

  // 与 createDPlayerLoader 决策一致：显式 HLS 后缀，或无扩展名地址（loader 会盲试 HLS）；
  // 只有明确直链媒体（.mp4 等）才走原生 video.src
  const isDirect = /\.(?:mp4|webm|mkv|ogg|flv)/i.test(url)
  const isHls = looksLikeHls(url) || (!isDirect && Hls.isSupported())
  // P3 媒体资源桥（forceNetworkBridge 壳）：http(s) 媒体 URL 改写到 zplayerstream 代取。
  // Electron/TV 缺省原样返回；zplayer-cache:// 等本地协议不匹配正则天然放行。
  const mediaStreamUrl = getAppPlatform().mediaStreamUrl
  const playbackUrl = mediaStreamUrl && /^https?:\/\//i.test(url) ? mediaStreamUrl(url) : url

  let outroStartTime: number | null = null
  video.onloadedmetadata = () => {
    video.playbackRate = playerStore.defaultPlaybackRate
    const plan = getPlaybackSkipPlan({
      enabled: playerStore.autoSkipIntroOutro,
      resumeAt: seek,
      skipHeadSeconds: playerStore.skipHeadSeconds,
      skipEndSeconds: playerStore.skipEndSeconds,
      duration: video.duration,
    })
    outroStartTime = plan.outroStartTime
    hasSkippedOutro.value = plan.outroStartTime != null && plan.startAt >= plan.outroStartTime
    if (plan.startAt > 0 && Number.isFinite(video.duration)) video.currentTime = plan.startAt
  }
  video.ontimeupdate = () => {
    const time = video.currentTime
    if (time <= 0) return
    if (autoSkipOutro(video, outroStartTime, playbackSession)) return
    videoMiniStore.updateProgress(time, video.duration || 0)
    const now = Date.now()
    if (now - lastSaveAt < 5000) return
    lastSaveAt = now
    persistProgress(time, video.duration || 0)
  }
  video.onended = () => {
    playing.value = false
    persistProgress(video.currentTime || 0, video.duration || 0)
    playNextEpisode()
  }

  if (isHls) {
    if (!Hls.isSupported()) return
    const instance = new Hls({ pLoader: adStripLoader, autoStartLoad: true })
    hls = instance
    instance.on(Hls.Events.MANIFEST_PARSED, () => {
      video.muted = true
      video.play().catch(() => {})
      scheduleUnmute()
    })
    instance.on(Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) playing.value = false
    })
    instance.loadSource(playbackUrl)
    instance.attachMedia(video)
  }
  else {
    video.src = playbackUrl
    video.muted = true
    video.play().catch(() => {})
    scheduleUnmute()
  }
}

function autoSkipOutro(video: HTMLVideoElement, outroStartTime: number | null, playbackSession: number): boolean {
  if (
    playbackSession !== skipSession
    || hasSkippedOutro.value
    || outroStartTime == null
    || !playerStore.autoSkipIntroOutro
    || video.currentTime < outroStartTime
    || !Number.isFinite(video.duration)
  ) return false

  hasSkippedOutro.value = true
  playing.value = false
  video.pause()
  videoMiniStore.updateProgress(outroStartTime, video.duration)
  persistProgress(outroStartTime, video.duration)
  playNextEpisode()
  return true
}

function playNextEpisode(): boolean {
  const s = session.value
  if (!playerStore.autoPlayNext || !s || s.episodeIndex >= s.playUrls.length - 1) return false
  void switchEpisode(s.episodeIndex + 1)
  return true
}

async function switchEpisode(index: number) {
  const current = session.value
  const rawUrl = current?.playUrls[index]
  if (!current || !rawUrl) return
  const requestSession = skipSession

  const next = parseEpisodeUrl(rawUrl, index)
  const source = await resolvePlaybackSource({
    siteId: current.siteId,
    videoId: current.filmId,
    epIndex: index,
    playFlag: current.playFlag,
    rawUrl: next.url,
  }).catch((e: unknown): PlaybackSourceResult | null => {
      playing.value = false
      message.error(e instanceof Error ? `下一集${e.message}` : '下一集播放地址解析失败')
      return null
    })
  if (!source || requestSession !== skipSession || session.value !== current || !videoMiniStore.active) return

  playing.value = true
  videoMiniStore.start({
    ...current,
    episodeIndex: index,
    episodeName: next.name,
    src: source.playbackUrl,
    videoType: source.playbackUrl.includes('.m3u8') || source.playbackUrl.includes('.mpd') ? 'hls' : 'video',
    currentTime: 0,
    duration: 0,
  })
  await nextTick()
  initPlayer(source.playbackUrl)
}

function destroyPlayer() {
  skipSession++
  if (unmuteTimer) {
    clearTimeout(unmuteTimer)
    unmuteTimer = null
  }
  if (hls) {
    try { hls.destroy() } catch {}
    hls = null
  }
  const video = videoEl.value
  if (video) {
    video.pause()
    video.removeAttribute('src')
    video.load()
    video.onloadedmetadata = null
    video.ontimeupdate = null
    video.onended = null
  }
}

// ---- 历史进度（5s 节流，与大播放器页一致） ----
function persistProgress(time: number, duration: number) {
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
    duration,
    updatedAt: Date.now(),
  })
}

function saveProgressNow() {
  const video = videoEl.value
  if (!video) return
  const time = video.currentTime || 0
  if (time > 0) persistProgress(time, video.duration || 0)
}

// ---- 交互 ----
// 与全项目其他 ▶ ↔ ⏸ 按钮同款（lucide stroke 风格），保持视觉一致
const PLAY_ICON_D = 'M6 4l14 8-14 8V4z'
const PAUSE_ICON_D = 'M6 4h4v16H6zM14 4h4v16h-4z'

function onTogglePlay() {
  const video = videoEl.value
  if (!video) return
  if (video.paused) {
    video.play().catch(() => {})
    playing.value = true
  }
  else {
    video.pause()
    playing.value = false
  }
}

function onClose() {
  saveProgressNow()
  videoMiniStore.stop()
}

function onExpand() {
  const s = session.value
  if (!s) return
  saveProgressNow()
  videoMiniStore.stop()
  router.push({
    path: '/player',
    query: {
      id: s.filmId,
      name: encodeURIComponent(s.filmName),
      pic: encodeURIComponent(s.filmPic),
      flag: encodeURIComponent(s.playFlag),
      index: String(s.episodeIndex),
      urls: encodeURIComponent(JSON.stringify(s.playUrls)),
    },
  })
}

onUnmounted(() => {
  destroyPlayer()
})
</script>

<template>
  <div v-if="visible" class="mini-video-player" :style="{ bottom: footerVisible ? '80px' : '16px' }">
    <div class="mvp-stage" @click="onExpand">
      <video ref="videoEl" class="mvp-video" playsinline></video>
      <div class="mvp-scrim"></div>
      <div class="mvp-info">
        <div class="mvp-name">{{ session?.filmName || '' }}</div>
        <div class="mvp-ep">{{ session?.episodeName || '' }}</div>
      </div>
    </div>

    <button class="mvp-btn mvp-play" title="播放/暂停" @click.stop="onTogglePlay">
      <MorphIcon
        :icon="playing ? PAUSE_ICON_D : PLAY_ICON_D"
        :size="14"
        color="#fff"
        :stroke-width="2"
        spring="snappy"
        reduced-motion="user"
      />
    </button>
    <button class="mvp-btn mvp-close" title="关闭小窗" @click.stop="onClose">
      <svg width="10" height="10" viewBox="0 0 24 24" fill="#fff"><path d="M18.3 5.71 12 12l6.3 6.29-1.41 1.42L10.59 13.4 4.3 19.7l-1.41-1.42L9.18 12 2.89 5.71 4.3 4.29 10.59 10.58 16.89 4.3z" /></svg>
    </button>
  </div>
</template>

<style scoped>
.mini-video-player {
  position: fixed;
  right: 24px;
  width: 320px;
  height: 180px;
  border-radius: 12px;
  overflow: hidden;
  background: #000;
  border: 1px solid var(--border);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.35);
  z-index: 9990;
  user-select: none;
}
.mvp-stage {
  position: absolute;
  inset: 0;
  cursor: pointer;
}
.mvp-video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
  display: block;
}
.mvp-scrim {
  position: absolute;
  inset: 0;
}
.mvp-info {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 2;
  padding: 24px 12px 8px;
  background: linear-gradient(180deg, transparent, rgba(0, 0, 0, 0.65));
  pointer-events: none;
}
.mvp-name,
.mvp-ep {
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mvp-name { font-size: 13px; font-weight: 600; }
.mvp-ep { font-size: 11px; opacity: 0.8; margin-top: 2px; }
.mvp-btn {
  position: absolute;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  cursor: pointer;
  color: #fff;
  background: rgba(0, 0, 0, 0.45);
  padding: 0;
}
.mvp-btn:hover { background: rgba(0, 0, 0, 0.65); }
.mvp-play { right: 10px; bottom: 10px; width: 36px; height: 36px; border-radius: 50%; }
.mvp-close { top: 6px; right: 6px; width: 26px; height: 26px; border-radius: 50%; }
</style>
