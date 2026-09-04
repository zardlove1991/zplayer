<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Hls from 'hls.js'
import { NIcon, useMessage } from 'naive-ui'
import { ArrowBack } from '@vicons/ionicons5'
import type { Channel, ChannelRoute, EpgProgram } from '@zplayer/shared/live'
import { useChannelStore } from '@zplayer/shared/live'
import { useEpgStore } from '@zplayer/shared/live'
import { usePlayerStore } from '@zplayer/shared/video'
import {
  getAppPlatform,
  LIVE_REMOTE_DISABLE_EVENT,
  subscribeLiveRemote,
} from '@zplayer/app-core/platform/context'

// 直播播放器（desktop 与 tv 共用，期 3 下沉）。
// 端差异经 AppPlatformConfig.livePlayer 注入（main.js）：
// - proxyUrl：URL 转换（TV dev 走 /__proxy/，desktop 缺省原样返回）
// - nativeControls：video 原生控制条（desktop 注入 true；TV 用 #player-actions + 焦点导航，不注入）
//
// 观影室集成走事件总线（useLiveSync 桥接）：
// - subscribeLiveRemote + emitLiveRemote：观影室远程切台（desktop 注入；TV 不调）
// - LIVE_REMOTE_DISABLE_EVENT / emitLiveRemoteDisable：观影室下禁用本地控件
//
// TV 专属控件（暂停/重载按钮 + 菜单键 hint）走 slot #player-actions / #topbar-hint。
// 焦点用 data-tv-focus 属性标记（desktop 无副作用）。

defineOptions({ name: 'LivePlayer' })

const route = useRoute()
const router = useRouter()
const playerStore = usePlayerStore()
const channelStore = useChannelStore()
const epgStore = useEpgStore()
const message = useMessage()

const hooks = getAppPlatform().livePlayer ?? {}
const proxyUrlFn = hooks.proxyUrl ?? ((u: string) => u)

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
const playing = ref(false)
const videoEl = ref<HTMLVideoElement | null>(null)
let hls: Hls | null = null
const loadToken = shallowRef(0)
const attemptedRouteUrls = new Set<string>()

// 60s 触发响应式更新（节目切换 / 进度前进）
const nowTick = ref(Date.now())
let playerTick: ReturnType<typeof setInterval> | null = null

// 观影室远程禁用控件（desktop useLiveSync 推送）
const syncDisableControls = ref(false)
function onDisableChanged(e: Event) {
  syncDisableControls.value = !!(e as CustomEvent<boolean>).detail
}

const programList = computed(() => {
  if (!channelTvgId.value) return []
  void nowTick.value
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
    if (retry < 3) setTimeout(() => initPlayer(url, retry + 1, token), 50)
    else {
      error.value = '播放器初始化失败'
      loading.value = false
    }
    return
  }
  destroyPlayer()
  // 挂 play/pause 监听 → 反映 playing ref（端外层通过 isPlayingGetter 拿响应式状态）
  video.onplay = () => { if (token === loadToken.value) playing.value = true }
  video.onpause = () => { if (token === loadToken.value) playing.value = false }
  // TV dev 走 /__proxy/，desktop 原样返回（详见 main.js livePlayer.proxyUrl）
  const playbackUrl = proxyUrlFn(url)
  if (videoType.value === 'hls') {
    if (!Hls.isSupported()) {
      error.value = '当前环境不支持 HLS 播放'
      loading.value = false
      return
    }
    const instance = new Hls({ autoStartLoad: true })
    hls = instance
    instance.on(Hls.Events.MANIFEST_PARSED, () => {
      if (token !== loadToken.value) return
      loading.value = false
      // 自动播放策略：先静音起播，500ms 后出声（与视频 Player 同款）
      video.muted = true
      // 直播流固定 1x（直播不跟点播倍速, 否则会疯狂缓冲）
      video.playbackRate = 1
      video.play().catch(() => {})
      setTimeout(() => {
        if (token === loadToken.value) video.muted = false
      }, 500)
    })
    instance.on(Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) {
        instance.destroy()
        if (hls === instance) hls = null
        handlePlaybackFailure('播放出错', token)
      }
    })
    instance.loadSource(playbackUrl)
    instance.attachMedia(video)
  }
  else {
    // 直链（mp4 / webm / mkv / flv）：原生播放
    video.onloadedmetadata = () => {
      if (token !== loadToken.value) return
      loading.value = false
      video.playbackRate = 1
    }
    video.onerror = () => {
      handlePlaybackFailure('播放出错', token)
    }
    video.src = playbackUrl
    video.muted = true
    video.play().catch(() => {})
    setTimeout(() => {
      if (token === loadToken.value) video.muted = false
    }, 500)
  }
}

function handlePlaybackFailure(reason: string, token: number) {
  if (token !== loadToken.value) return
  // 房员在观影室:换线由房主驱动,本地只报错等待(对齐下沉前 desktop 行为)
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
    video.onplay = null
    video.onpause = null
  }
}

/**
 * 点节目单 item：
 * - 当前节目 → 回到直播流
 * - 未来节目 → toast 提示未开播
 * - 过去节目 → migu_video 等上游 URL 签名时间绑定,旧签名拼新窗口会被上游 403 拒绝
 *   （与 zyfun / LunaTV 等参考实现一致,客户端不做时移）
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
    message.info('正在播放')
    loadStream(route_.url, { resetAttemptedRoutes: true })
    return
  }
  if (p.start > now) {
    message.info('节目未开播，到点再看')
    return
  }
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

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push({ name: 'Live' })
}

// === 观影室远程切台（房员跟随房主） ===
function handleRemoteChannelChange(state: import('@zplayer/shared/watch-room').LiveState) {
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

let unsubscribeRemote: (() => void) | null = null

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

  // 直接访问 /live/player 且无任何频道参数时,兜底返回直播列表
  if (!channelId.value && !routes.value[0]?.url) {
    router.replace({ name: 'Live' })
    return
  }
  startPlay()

  // 60s 触发节目单响应式更新（进度前进 / 节目切换）
  playerTick = setInterval(() => {
    nowTick.value = Date.now()
  }, 60_000)

  // 观影室集成：subscribeLiveRemote 把"远程切台"事件转发到 handleRemoteChannelChange
  unsubscribeRemote = subscribeLiveRemote(handleRemoteChannelChange)
  // syncDisableControls 状态由 useLiveSync 推送
  window.addEventListener(LIVE_REMOTE_DISABLE_EVENT, onDisableChanged)
})

onUnmounted(() => {
  if (playerTick) {
    clearInterval(playerTick)
    playerTick = null
  }
  destroyPlayer()
  unsubscribeRemote?.()
  unsubscribeRemote = null
  window.removeEventListener(LIVE_REMOTE_DISABLE_EVENT, onDisableChanged)
})

// 暴露 channel refs / playUrl 给端外层桥接（desktop 用 useLiveSync 监听）
// Vue 不会自动解包普通对象的 ref,父组件需 .value 取值
defineExpose({
  channelId,
  channelName,
  channelTvgId,
  channelGroup,
  routes,
  routeIndex,
  playUrl,
  activeTab,
  // videoEl / isPlaying 以 getter 形式暴露:父组件 computed 包装后保留响应式
  // （defineExpose 直接 expose ref 会自动 unwrap 成值,父组件 watch 不到）
  videoElGetter: () => videoEl.value,
  isPlayingGetter: () => playing.value,
  togglePlay() {
    const v = videoEl.value
    if (!v) return
    if (v.paused) void v.play()
    else v.pause()
  },
  loadStream: (url: string) => loadStream(url, { resetAttemptedRoutes: true }),
  toggleTab: () => {
    activeTab.value = activeTab.value === 'epg' ? 'channels' : 'epg'
  },
})
</script>

<template>
  <div class="live-player-page">
    <!-- 视频区 -->
    <div class="player-area">
      <div class="video-wrap">
        <video ref="videoEl" class="video-el" autoplay playsinline muted :controls="!!hooks.nativeControls"></video>

        <div v-if="loading" class="loading-mask">
          <div class="loading-spinner" />
          <span class="loading-text">加载中...</span>
        </div>

        <div v-else-if="error" class="error-mask">
          <span class="error-text">{{ error }}</span>
        </div>

        <div class="player-topbar">
          <button class="back-btn" data-tv-focus title="返回" @click="goBack">
            <n-icon><ArrowBack /></n-icon>
          </button>
          <span class="player-title">{{ channelName }}</span>
          <!-- 平台专属控件(TV:暂停/重载,desktop 无) -->
          <slot name="player-actions" :toggle-play="() => undefined" :reload="() => undefined" />
          <slot name="topbar-hint" />
        </div>
      </div>
    </div>

    <!-- 信息条 -->
    <div class="info-bar">
      <span class="live-badge"><span class="live-dot"></span>直播</span>
      <span class="info-name">{{ channelName }}</span>
      <span v-if="routeIndex > 0" class="info-route">线路{{ routeIndex + 1 }}</span>
      <span class="info-spacer" />
      <span v-if="channelGroup" class="info-group">{{ channelGroup }}</span>
    </div>

    <!-- 多线路切换 -->
    <div v-if="routes.length > 1" class="route-bar">
      <button
        v-for="(r, i) in routes"
        :key="i"
        class="route-chip"
        data-tv-focus
        :class="{ active: i === routeIndex, disabled: syncDisableControls }"
        :disabled="syncDisableControls"
        @click="switchRoute(i)"
      >
        线路{{ i + 1 }}
      </button>
    </div>

    <!-- Tabs -->
    <div class="epg-tabs">
      <button class="epg-tab" data-tv-focus :class="{ active: activeTab === 'epg' }" @click="activeTab = 'epg'">
        节目单
      </button>
      <button class="epg-tab" data-tv-focus :class="{ active: activeTab === 'channels' }" @click="activeTab = 'channels'">
        频道列表
      </button>
    </div>

    <!-- 节目单面板 -->
    <div v-if="activeTab === 'epg'" class="epg-panel">
      <div v-if="programList.length === 0" class="epg-empty">
        {{ channelTvgId ? '暂无节目数据' : '当前频道无 EPG' }}
      </div>
      <div
        v-for="p in programList"
        :key="p.start + '-' + p.end"
        class="epg-item"
        data-tv-focus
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

    <!-- 频道列表面板 -->
    <div v-else class="channel-panel">
      <div
        v-for="ch in channelsInGroup"
        :key="ch.id"
        class="channel-item"
        data-tv-focus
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
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.player-area {
  display: flex;
  justify-content: center;
}
.video-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: #000;
  box-shadow: var(--shadow-lg);
}
.video-el {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.loading-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  background: rgba(0, 0, 0, 0.85);
  z-index: 10;
}
.loading-spinner {
  width: 40px;
  height: 40px;
  border: 3px solid rgba(255, 255, 255, 0.15);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
.loading-text { font-size: 13px; color: rgba(255, 255, 255, 0.6); }

.error-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.85);
  z-index: 10;
}
.error-text { font-size: 14px; color: var(--danger); }

.player-topbar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  background: linear-gradient(to bottom, rgba(0, 0, 0, 0.65), transparent);
  z-index: 5;
}
.back-btn {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
  border: 1px solid var(--border);
  color: #fff;
  cursor: pointer;
}
.back-btn:hover, .back-btn.tv-focused { border-color: var(--accent); }
.player-title {
  font-size: 16px;
  font-weight: 700;
  color: #fff;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.info-bar {
  display: flex;
  align-items: center;
  gap: 10px;
}
.live-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(239, 68, 68, 0.15);
  color: #ef4444;
  font-size: 11px;
  font-weight: 700;
}
.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #ef4444;
  animation: pulse 1.5s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
.info-name { font-size: 15px; font-weight: 700; color: var(--text-primary); }
.info-route {
  font-size: 11px;
  color: var(--accent);
  background: var(--accent-bg);
  padding: 2px 8px;
  border-radius: 999px;
}
.info-spacer { flex: 1; }
.info-group { font-size: 12px; color: var(--text-muted); }

.route-bar { display: flex; gap: 8px; flex-wrap: wrap; }
.route-chip {
  padding: 6px 16px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}
.route-chip:hover, .route-chip.tv-focused { border-color: var(--accent); color: var(--accent); }
.route-chip.active {
  background: var(--accent-bg);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}
.route-chip.disabled { opacity: 0.4; pointer-events: none; }

.epg-tabs {
  display: flex;
  gap: 8px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 8px;
}
.epg-tab {
  border: none;
  background: none;
  padding: 6px 14px;
  font-size: 14px;
  color: var(--text-primary);
  border-radius: 8px;
  cursor: pointer;
  opacity: 0.75;
}
.epg-tab.active {
  opacity: 1;
  color: var(--accent);
  background: var(--bg-hover);
}

.epg-panel {
  max-height: 380px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.epg-item {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 14px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background 0.12s;
}
.epg-item:hover, .epg-item.tv-focused { background: var(--bg-hover); }
.epg-item.current {
  background: var(--accent-bg);
}
/* 过去节目：置灰 + 不可聚焦（焦点引擎过滤 pointerEvents:none）+ 点击不响应 */
.epg-item.past {
  opacity: 0.45;
  pointer-events: none;
}
.epg-item.future { opacity: 0.85; }
.epg-time {
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
  width: 110px;
}
.epg-item.current .epg-time { color: var(--accent); }
.epg-title-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.epg-title {
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.epg-item.current .epg-title { color: var(--accent); font-weight: 600; }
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
}
.epg-now-badge {
  font-size: 10px;
  font-weight: 700;
  color: #ef4444;
  flex-shrink: 0;
}
.epg-empty {
  padding: 28px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}

.channel-panel {
  max-height: 380px;
  overflow-y: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 6px;
}
.channel-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  cursor: pointer;
  transition: all 0.12s;
}
.channel-item:hover, .channel-item.tv-focused { border-color: var(--accent); }
.channel-item.active {
  background: var(--accent-bg);
  border-color: var(--accent);
}
.channel-item.disabled { opacity: 0.4; pointer-events: none; }
.channel-item-name {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.channel-item.active .channel-item-name { color: var(--accent); font-weight: 600; }
.channel-item-now { font-size: 10px; color: var(--accent); flex-shrink: 0; }
.playing-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ef4444;
  flex-shrink: 0;
  animation: pulse 1.5s ease-in-out infinite;
}
</style>