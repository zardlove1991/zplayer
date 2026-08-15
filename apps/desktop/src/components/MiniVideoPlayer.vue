<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Hls from 'hls.js'
import { useHistoryStore, usePlayerStore } from '@zplayer/shared/video'
import { useMusicStore } from '@zplayer/shared/music'
import { useNovelTtsGlobal } from '@zplayer/shared/novel'
import { useVideoMiniPlayerStore } from '@/stores/video-mini-player'
import { createAdStripLoader } from '@/utils/m3u8-ad-strip/ad-strip-loader'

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

const adStripLoader = createAdStripLoader()

const videoEl = ref<HTMLVideoElement | null>(null)
let hls: Hls | null = null
let unmuteTimer: ReturnType<typeof setTimeout> | null = null
let lastSaveAt = 0

const session = computed(() => videoMiniStore.session)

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

  const isHls = url.includes('.m3u8') || url.includes('.mpd')

  video.onloadedmetadata = () => {
    video.playbackRate = playerStore.defaultPlaybackRate
    if (seek > 0 && Number.isFinite(video.duration)) video.currentTime = seek
  }
  video.ontimeupdate = () => {
    const time = video.currentTime
    if (time <= 0) return
    videoMiniStore.updateProgress(time, video.duration || 0)
    const now = Date.now()
    if (now - lastSaveAt < 5000) return
    lastSaveAt = now
    persistProgress(time, video.duration || 0)
  }
  video.onended = () => {
    playing.value = false
    persistProgress(video.currentTime || 0, video.duration || 0)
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
    instance.loadSource(url)
    instance.attachMedia(video)
  }
  else {
    video.src = url
    video.muted = true
    video.play().catch(() => {})
    scheduleUnmute()
  }
}

function destroyPlayer() {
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
      <svg v-if="playing" width="14" height="14" viewBox="0 0 24 24" fill="#fff"><path d="M6 4h4v16H6zm8 0h4v16h-4z" /></svg>
      <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z" /></svg>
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