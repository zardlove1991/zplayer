<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Hls from 'hls.js'
import { NIcon, useMessage } from 'naive-ui'
import { ArrowBack } from '@vicons/ionicons5'
import type { Channel, ChannelRoute, EpgProgram } from '@zplayer/shared/live'
import { useChannelStore } from '@zplayer/shared/live'
import { useEpgStore } from '@zplayer/shared/live'
import { usePlayerStore } from '@zplayer/shared/video'
import { useLiveSync } from '@/composables/useLiveSync'
import type { LiveState } from '@zplayer/shared/watch-room'

const route = useRoute()
const router = useRouter()
const playerStore = usePlayerStore()
const channelStore = useChannelStore()
const epgStore = useEpgStore()
const message = useMessage()

const channelName = ref('')
const channelId = ref('')
const channelTvgId = ref('')
const channelGroup = ref('')
const routes = ref<ChannelRoute[]>([])
const routeIndex = ref(0)
const activeTab = ref<'epg' | 'channels'>('epg')

// 播放器状态
const playUrl = ref('')
const videoType = ref<'hls' | 'flv' | 'video'>('hls')
const loading = ref(true)
const error = ref('')
const videoEl = ref<HTMLVideoElement | null>(null)
let hls: Hls | null = null
const loadToken = shallowRef(0)
const attemptedRouteUrls = new Set<string>()

// 每 60s 触发一次响应式更新（节目切换 / 进度前进）
const nowTick = ref(Date.now())
let playerTick: ReturnType<typeof setInterval> | null = null

const programList = computed(() => {
  if (!channelTvgId.value) return []
  void nowTick.value // 显式读 nowTick 触发响应式
  return epgStore.programsOf(channelTvgId.value)
})

const currentProgramInList = computed(() => {
  void nowTick.value
  return programList.value.find(p => p.start <= Date.now() && p.end > Date.now())
})

const channelsInGroup = computed(() => {
  if (!channelGroup.value) return []
  return channelStore.getChannelsByGroup(channelGroup.value)
})

function formatTime(ts: number): string {
  const d = new Date(ts)
  const h = d.getHours().toString().padStart(2, '0')
  const m = d.getMinutes().toString().padStart(2, '0')
  return `${h}:${m}`
}

function nextAvailableRouteIndex(): number {
  for (let offset = 1; offset < routes.value.length; offset++) {
    const index = (routeIndex.value + offset) % routes.value.length
    const url = routes.value[index]?.url
    if (url && !attemptedRouteUrls.has(url)) return index
  }
  return -1
}

function startPlay(resetAttemptedRoutes = true) {
  if (resetAttemptedRoutes) attemptedRouteUrls.clear()
  const route_ = routes.value[routeIndex.value]
  if (!route_?.url) {
    error.value = '无可用线路'
    loading.value = false
    return
  }
  loadStream(route_.url)
}

/**
 * 切源核心：根据 URL 判定 videoType + 初始静音策略，再重建 hls.js / 原生 video。
 * 每次切换都销毁旧实例重新拉流，避免同 URL 不触发加载。
 */
function loadStream(url: string, options: { resetAttemptedRoutes?: boolean } = {}) {
  if (options.resetAttemptedRoutes) attemptedRouteUrls.clear()
  attemptedRouteUrls.add(url)
  loading.value = true
  error.value = ''
  playUrl.value = url
  loadToken.value++

  if (url.includes('.m3u8') || url.includes('.m3u')) {
    videoType.value = 'hls'
  }
  else if (url.includes('.flv')) {
    videoType.value = 'flv'
  }
  else if (/\.(?:mp4|webm|mkv)/.test(url)) {
    videoType.value = 'video'
  }
  else {
    videoType.value = 'hls'
  }

  nextTick(() => initPlayer(url, 0, loadToken.value))
}

function initPlayer(url: string, retry: number, token: number) {
  if (token !== loadToken.value) return

  const video = videoEl.value
  if (!video) {
    // 容器尚未挂载；最多重试 3 次
    if (retry < 3) setTimeout(() => initPlayer(url, retry + 1, token), 50)
    else {
      error.value = '播放器初始化失败'
      loading.value = false
    }
    return
  }
  destroyPlayer()
  if (videoType.value === 'hls') {
    if (!Hls.isSupported()) {
      error.value = '当前环境不支持 HLS 播放'
      loading.value = false
      return
    }
    const instance = new Hls({
      autoStartLoad: true,
      // Electron 完整 Chromium 允许自动播放：先静音启动，装好流后再出声
      // （参考 H5 yb-video 的 hlsMuted 策略，规避自动播放限制）
    })
    hls = instance
    instance.on(Hls.Events.MANIFEST_PARSED, () => {
      if (token !== loadToken.value) return
      loading.value = false
      video.muted = true
      video.playbackRate = playerStore.defaultPlaybackRate
      video.play().catch(() => {})
      setTimeout(() => {
        if (token === loadToken.value) video.muted = false
      }, 500)
    })
    instance.on(Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) {
        // 只销毁触发错误的实例，避免旧事件误伤新一轮播放器。
        instance.destroy()
        if (hls === instance) hls = null
        handlePlaybackFailure('播放出错', token)
      }
    })
    instance.loadSource(url)
    instance.attachMedia(video)
  }
  else {
    // 直链（mp4 / webm / mkv / flv）：原生播放
    video.onloadedmetadata = () => {
      if (token !== loadToken.value) return
      loading.value = false
      video.playbackRate = playerStore.defaultPlaybackRate
    }
    video.onerror = () => {
      handlePlaybackFailure('播放出错', token)
    }
    video.src = url
    video.muted = true
    video.play().catch(() => {})
    setTimeout(() => {
      if (token === loadToken.value) video.muted = false
    }, 500)
  }
}

function handlePlaybackFailure(reason: string, token: number) {
  if (token !== loadToken.value) return
  if (syncDisableControls.value) {
    error.value = `${reason}，等待房主切换`
    loading.value = false
    return
  }

  const nextRouteIndex = nextAvailableRouteIndex()
  if (nextRouteIndex >= 0) {
    message.warning(`${reason}，自动切换线路 ${nextRouteIndex + 1}`)
    routeIndex.value = nextRouteIndex
    startPlay(false)
    return
  }

  error.value = `${reason}，已尝试所有线路`
  loading.value = false
}

function destroyPlayer() {
  if (hls) {
    try { hls.destroy() } catch { /* 忽略 */ }
    hls = null
  }
  const video = videoEl.value
  if (video) {
    video.removeAttribute('src')
    video.load()
    video.onloadedmetadata = null
    video.onerror = null
  }
}


/**
 * 点节目单 item 跳播：
 * - 当前节目（p.start <= now < p.end）：回到直播流
 * - 未来节目（p.start > now）：toast 提示未开播
 * - 过去节目（p.end <= now）：不支持时移，toast 提示（与 mobile 端一致）
 *
 * 历史背景：migu_video 等上游 URL 签名是时间绑定的（timestamp / SecurityKey /
 * client_ip），把过去的 playbackbegin/playbackend 拼到为当前直播签的 URL 上，
 * 上游会用旧签名校验新时间窗口 → 403（详见 AGENTS.md「节目单 tap-jump 跳到
 * 过去节目不生效」）。zyfun / LunaTV 等参考实现都不做客户端拼 catchup URL，
 * 这里与 mobile 端保持同一行为：过去节目点击仅提示，不发起请求。
 *
 * 全部走 loadStream() 强制重载（无论 URL 是否变化）。
 */
function playProgramAt(p: EpgProgram) {
  if (syncDisableControls.value) {
    message.info('房员播放由房主控制')
    return
  }
  const now = Date.now()
  const route_ = routes.value[routeIndex.value]
  if (!route_?.url) {
    message.warning('无可用线路')
    return
  }

  if (p.start <= now && p.end > now) {
    // 当前节目：回到直播流
    console.log('[EPG] back to live:', route_.url)
    message.info('正在播放')
    loadStream(route_.url, { resetAttemptedRoutes: true })
    return
  }
  if (p.start > now) {
    message.info('节目未开播，到点再看')
    return
  }
  // 过去节目：migu_video 等上游 URL 签名时间绑定，旧签名拼新时间窗口会被上游
  // 403 拒绝（详见 AGENTS.md「节目单 tap-jump 跳到过去节目不生效」）。桌面端
  // 不做时移，与 zyfun / LunaTV 等参考实现一致：过去节目置灰展示，点击提示不支持。
  message.info('暂不支持时移，仅支持当前/未来节目')
}

function switchRoute(index: number) {
  if (index === routeIndex.value) return
  routeIndex.value = index
  startPlay()
}

function switchChannel(ch: Channel) {
  if (ch.id === channelId.value) return

  channelName.value = ch.name
  channelId.value = ch.id
  channelGroup.value = ch.group
  routes.value = ch.routes
  routeIndex.value = 0
  channelTvgId.value = ch.tvgId || ''
  startPlay()
}

// === 观影室远程切台（房员跟随房主） ===
function handleRemoteChannelChange(state: LiveState) {
  if (!state.channelUrl) return
  message.info(`房主切台：${state.channelName || '频道'}`)
  // 本机有该频道时同步元信息（选中态 / 组 / EPG）
  const ch = channelsInGroup.value.find((x: Channel) => x.id === state.channelId)
  if (ch) {
    channelName.value = ch.name
    channelId.value = ch.id
    channelGroup.value = ch.group
    routes.value = ch.routes
    routeIndex.value = 0
    channelTvgId.value = ch.tvgId || ''
  }
  loadStream(state.channelUrl, { resetAttemptedRoutes: true })
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push({ name: 'Live' })
}

// === 观影室直播同步（房主广播 / 房员跟随） ===
const { shouldDisableControls: syncDisableControls } = useLiveSync({
  channelId,
  channelName,
  channelUrl: playUrl,
  onChannelChange: (state) => handleRemoteChannelChange(state),
})

onMounted(() => {
  const q = route.query
  channelName.value = String(q.name || '')
  channelId.value = String(q.channelId || '')
  channelGroup.value = String(q.group || '')
  try {
    routes.value = JSON.parse(String(q.routes || '[]'))
  }
  catch {
    routes.value = []
  }
  if (!routes.value.length) {
    routes.value = [{ url: String(q.url || '') }]
  }
  routeIndex.value = 0
  channelTvgId.value = String(q.tvgId || '')

  // 直接访问 /live/player 且无任何频道参数时，兜底返回直播列表
  if (!channelId.value && !routes.value[0]?.url) {
    router.replace({ name: 'Live' })
    return
  }
  startPlay()

  // 60s 触发节目单响应式更新（进度前进 / 节目切换）
  playerTick = setInterval(() => {
    nowTick.value = Date.now()
  }, 60_000)
})

onUnmounted(() => {
  if (playerTick) {
    clearInterval(playerTick)
    playerTick = null
  }
  destroyPlayer()
})

// 播放速率同步
watch(
  () => playerStore.defaultPlaybackRate,
  (rate) => {
    if (videoEl.value) videoEl.value.playbackRate = rate
  },
  { immediate: true },
)
</script>

<template>
  <div class="live-player-page">
    <!-- Video Area -->
    <div class="player-area">
      <div class="video-wrap">
        <video ref="videoEl" class="video-el" controls autoplay playsinline></video>

        <div v-if="loading" class="loading-mask">
          <div class="loading-spinner" />
          <span class="loading-text">加载中...</span>
        </div>

        <div v-else-if="error" class="error-mask">
          <span class="error-text">{{ error }}</span>
        </div>

        <div class="player-topbar">
          <button class="back-btn" title="返回" @click="goBack">
            <n-icon><ArrowBack /></n-icon>
          </button>
          <span class="player-title">{{ channelName }}</span>
        </div>
      </div>
    </div>

    <!-- Info bar -->
    <div class="info-bar">
      <span class="live-badge"><span class="live-dot"></span>直播</span>
      <span class="info-name">{{ channelName }}</span>
      <span v-if="routeIndex > 0" class="info-route">线路{{ routeIndex + 1 }}</span>
      <span class="info-spacer" />
      <span v-if="channelGroup" class="info-group">{{ channelGroup }}</span>
    </div>

    <!-- Route switcher (multi-route) -->
    <div v-if="routes.length > 1" class="route-bar">
      <button
        v-for="(r, i) in routes"
        :key="i"
        class="route-chip"
        :class="{ active: i === routeIndex, disabled: syncDisableControls }" :disabled="syncDisableControls"
        @click="switchRoute(i)"
      >
        线路{{ i + 1 }}
      </button>
    </div>

    <!-- Tabs -->
    <div class="epg-tabs">
      <button class="epg-tab" :class="{ active: activeTab === 'epg' }" @click="activeTab = 'epg'">
        节目单
      </button>
      <button class="epg-tab" :class="{ active: activeTab === 'channels' }" @click="activeTab = 'channels'">
        频道列表
      </button>
    </div>

    <!-- EPG Panel -->
    <div v-if="activeTab === 'epg'" class="epg-panel">
      <div v-if="programList.length === 0" class="epg-empty">
        {{ channelTvgId ? '暂无节目数据' : '当前频道无 EPG' }}
      </div>
      <div
        v-for="p in programList"
        :key="p.start + '-' + p.end"
        class="epg-item"
        :class="{
          current: currentProgramInList && p.start === currentProgramInList.start,
          past: p.end <= Date.now() && !(currentProgramInList && p.start === currentProgramInList.start),
          future: p.start > Date.now(),
        }"
        @click="playProgramAt(p)"
      >
        <div class="epg-time">
          {{ formatTime(p.start) }} - {{ formatTime(p.end) }}
        </div>
        <div class="epg-title-wrap">
          <span class="epg-title">{{ p.title }}</span>
          <div
            v-if="currentProgramInList && p.start === currentProgramInList.start"
            class="epg-progress"
          >
            <div
              class="epg-progress-bar"
              :style="{ width: (epgStore.progress(p) * 100) + '%' }"
            />
          </div>
        </div>
        <span
          v-if="currentProgramInList && p.start === currentProgramInList.start"
          class="epg-now-badge"
        >▶ 直播中</span>
      </div>
    </div>

    <!-- Channel List Panel -->
    <div v-else class="channel-panel">
      <div
        v-for="ch in channelsInGroup"
        :key="ch.id"
        class="channel-item"
        :class="{ active: ch.id === channelId, disabled: syncDisableControls }"
        @click="switchChannel(ch)"
      >
        <span v-if="ch.id === channelId" class="playing-dot" />
        <span class="channel-item-name">{{ ch.name }}</span>
        <span v-if="ch.id === channelId" class="channel-item-now">播放中</span>
      </div>
      <div v-if="!channelsInGroup.length" class="epg-empty">暂无频道</div>
    </div>
  </div>
</template>

<style scoped>
.live-player-page {
  padding: 24px 28px 32px;
  max-width: 1180px;
  margin: 0 auto;
}

/* === 视频区 === */
.player-area { margin-bottom: 14px; }
.video-wrap {
  position: relative;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: #000;
  box-shadow: var(--shadow-lg);
}
.video-el {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #000;
}

/* 顶部栏：返回 + 台名 */
.player-topbar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.6), transparent);
  z-index: 5;
}
.back-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: none;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-size: 16px;
  cursor: pointer;
  transition: background 0.15s;
}
.back-btn:hover { background: rgba(0, 0, 0, 0.7); }
.player-title {
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 加载 / 错误覆盖层 */
.loading-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  background: rgba(0, 0, 0, 0.75);
  z-index: 4;
}
.loading-spinner {
  width: 40px;
  height: 40px;
  border: 3px solid rgba(255, 255, 255, 0.15);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.loading-text { font-size: 13px; color: rgba(255, 255, 255, 0.7); }

.error-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.75);
  z-index: 4;
  cursor: pointer;
}
.error-text { font-size: 14px; color: var(--danger); }

/* === 信息栏 === */
.info-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 2px;
}
.live-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
}
.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
}
.info-name { font-size: 15px; font-weight: 700; color: var(--text-primary); }
.info-route {
  font-size: 12px;
  color: var(--accent);
  background: var(--accent-bg);
  padding: 2px 10px;
  border-radius: 999px;
  font-weight: 600;
}
.info-spacer { flex: 1; }
.info-group { font-size: 12px; color: var(--text-muted); }

/* === 线路切换 === */
.route-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 0 2px 14px;
}
.route-chip {
  padding: 6px 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.15s;
}
.route-chip.disabled { opacity: 0.4; pointer-events: none; }
.route-chip:hover { border-color: var(--border-hover); color: var(--text-primary); }
.route-chip.active {
  background: var(--accent-bg);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}

/* === Tabs === */
.epg-tabs {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 14px;
}
.epg-tab {
  padding: 10px 16px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 14px;
  font-family: inherit;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: color 0.15s;
}
.epg-tab:hover { color: var(--text-primary); }
.epg-tab.active {
  color: var(--accent);
  border-bottom-color: var(--accent);
  font-weight: 600;
}

/* === EPG 节目单 === */
.epg-panel {
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  overflow: hidden;
}
.epg-empty {
  padding: 40px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}
.epg-item {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  transition: background 0.12s;
}
.epg-item:last-child { border-bottom: none; }
.epg-item:hover { background: var(--bg-hover); }
.epg-item.current { background: var(--accent-bg); }
.epg-item.past { cursor: not-allowed; }
.epg-item.past:hover { background: transparent; }
.epg-item.past .epg-title { color: var(--text-muted); }
.epg-time {
  flex-shrink: 0;
  width: 130px;
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.epg-item.current .epg-time { color: var(--accent); font-weight: 600; }
.epg-title-wrap { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.epg-title {
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.epg-item.current .epg-title { font-weight: 600; }
.epg-progress {
  width: 100%;
  height: 3px;
  background: var(--bg-elevated);
  border-radius: 2px;
  overflow: hidden;
}
.epg-progress-bar {
  height: 100%;
  background: var(--accent);
  transition: width 0.6s linear;
}
.epg-now-badge {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 700;
  color: var(--accent);
  background: var(--accent-bg);
  padding: 3px 10px;
  border-radius: 999px;
}

/* === 频道列表 === */
.channel-panel {
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  overflow: hidden;
}
.channel-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  transition: background 0.12s;
}
.channel-item:last-child { border-bottom: none; }
.channel-item.disabled { opacity: 0.4; pointer-events: none; }
.channel-item:hover { background: var(--bg-hover); }
.channel-item.active { background: var(--accent-bg); }
.playing-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger);
  flex-shrink: 0;
  animation: pulse 1.5s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.8); }
}
.channel-item-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.channel-item.active .channel-item-name { font-weight: 600; color: var(--accent); }
.channel-item-now {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--accent);
  font-weight: 600;
}
</style>
