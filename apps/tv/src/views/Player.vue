<script setup lang="ts">
import { ref, computed, reactive, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NBreadcrumb, NBreadcrumbItem, NIcon } from 'naive-ui'
import { Home, Videocam } from '@vicons/ionicons5'
import { useFavoriteStore, useHistoryStore } from '@zplayer/shared/video'
import { getPlaybackSkipPlan, usePlayerStore } from '@zplayer/shared/video'
import { useSiteStore, useSourceSwitch, type SourceSwitchCandidate } from '@zplayer/shared/video'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { proxyUrl } from '@/api/http'
import { parseEpisodeUrl, usePlaybackSourceResolver } from '@/composables/usePlaybackSource'
import SourceSwitchModal from '@/components/SourceSwitchModal.vue'
import { createAdStripLoader } from '@zplayer/app-core/utils/ad-strip-loader'
import { createDPlayerLoader } from '@zplayer/app-core/utils/createDPlayerLoader'
import { usePlaybackRecovery } from '@zplayer/app-core/composables/usePlaybackRecovery'
import { useRemoteSeekController } from '../composables/useRemoteSeekController'
import { suspendTvNavigation, resumeTvNavigation, focusFirst, clearTvFocus, focusTvElement } from '@/composables/useTvFocus'
import { resolveImageSrc } from '@/composables/useFetchImage'

// 从 desktop Player.vue 裁剪的 TV 版：
// - 砍掉：视频缓存（zplayer-cache:* IPC）、迷你播放器交接、观影室同步、弹幕（本地弹幕后端）
// - 新增：TV 遥控器按键层 —— Enter 播放/暂停、←/→ seek ±10s、↑/↓ 音量、
//   菜单键(ContextMenu) 或返回键呼出选集/快捷操作（打开后恢复空间导航）
// 广告过滤 loader：hls.js 请求 playlist 时即时 strip + URI 重写（见 ad-strip-loader.ts）。
// 播放器走 DPlayer customType（自定义 HLS 驱动）：DPlayer 1.27.1 对 pluginOptions.hls
// 浅合并会丢弃 pLoader，导致广告过滤完全失效。
const adStripLoader = createAdStripLoader()

const route = useRoute()
const router = useRouter()
const historyStore = useHistoryStore()
const playerStore = usePlayerStore()
const siteStore = useSiteStore()
const favoriteStore = useFavoriteStore()
const resolvePlaybackSource = usePlaybackSourceResolver()
const { loadSwitchTarget } = useSourceSwitch()

// === 路由参数 ===
const filmId = ref('')
const filmName = ref('')
const filmPic = ref('')
const playFlag = ref('')
const playUrls = ref<string[]>([])
const playUrlNames = ref<string[]>([])
interface PlaybackRoute {
  flag: string
  urls: string[]
}
const playbackRoutes = ref<PlaybackRoute[]>([])
const activeRouteIndex = ref(0)
const currentIndex = ref(0)
const seekTime = ref(0)
const currentPlayUrl = ref('')
const hasResumed = ref(false)
const hasSkippedOutro = ref(false)

// === 收藏（详情页同款口径：按 (id, siteId) 切换；tv 无 WebDAV 同步，本地落库即可）===
const isFav = computed(() => filmId.value ? favoriteStore.isFavorite(filmId.value, siteStore.currentSiteId) : false)
function toggleFavorite() {
  if (!filmId.value) return
  favoriteStore.toggleFavorite({
    id: filmId.value,
    name: filmName.value,
    pic: filmPic.value,
    siteId: siteStore.currentSiteId,
    addedAt: Date.now(),
  })
}

// === 播放器状态 ===
const loading = ref(true)
const error = ref('')
const playing = ref(false)
const buffering = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const retrySeekTime = ref(0)
const autoSwitchMessage = ref('')
const showEpisodes = ref(false)
const showControls = ref(false)
const selectEpisodeButtonRef = ref<HTMLButtonElement | null>(null)
const retryButtonRef = ref<HTMLButtonElement | null>(null)
const detailButtonRef = ref<HTMLButtonElement | null>(null)
const episodesRendered = ref(false)
const epListRef = ref<HTMLDivElement | null>(null)
const episodeScrollTargetIndex = ref(-1)
const playerContainer = ref<HTMLDivElement | null>(null)
const videoEl = ref<HTMLVideoElement | null>(null)
let playerLoader: Awaited<ReturnType<typeof createDPlayerLoader>> | null = null
const attemptedRouteIndexes = new Set<number>()
let skipSession = 0
let resolveSession = 0
// 当前加载器对应的集号：切集解析失败时旧播放器未销毁，videoEl.currentTime 仍是上一集的，
// retry/换源取「已看位置」前必须校验一致（否则连播失败会把新集 seek 到上一集片尾 → 连环跳集）
let playerEpisodeIndex = -1
// 期 3:onMetadata 写入,onTimeUpdate + autoSkipOutro 读取,提到端外层共享
let outroStartTime: number | null = null
let isPageActive = true

// === 派生 ===
const episodes = computed(() => playUrls.value.map((raw, i) => {
  return { index: i, ...parseEpisodeUrl(raw, i) }
}))

function getEpisodeName(index: number): string {
  return playUrlNames.value[index] || episodes.value[index]?.name || `第${index + 1}集`
}

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2]
const filmPosterStyle = computed(() => filmPic.value ? { backgroundImage: `url(${resolveImageSrc(filmPic.value)})` } : {})

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`
}

function parsePlaybackRoutes(): PlaybackRoute[] {
  try {
    const rawRoutes = JSON.parse(decodeURIComponent(String(route.query.routes || '[]')))
    if (!Array.isArray(rawRoutes)) return []
    const routes = rawRoutes
      .map((item: any) => ({
        flag: String(item?.flag || ''),
        urls: Array.isArray(item?.urls) ? item.urls.map(String) : [],
      }))
      .filter((item: PlaybackRoute) => item.flag && item.urls.length)
    if (routes.length) return routes
  }
  catch { /* 兼容收藏/历史带来的旧 urls 参数 */ }

  try {
    const urls = JSON.parse(decodeURIComponent(String(route.query.urls || '[]')))
    if (!Array.isArray(urls) || !urls.length) return []
    return [{ flag: playFlag.value || '默认', urls: urls.map(String) }]
  }
  catch {
    return []
  }
}

function applyPlaybackRoute(index: number): boolean {
  const routeItem = playbackRoutes.value[index]
  if (!routeItem) return false
  activeRouteIndex.value = index
  playFlag.value = routeItem.flag
  playUrls.value = [...routeItem.urls]
  playUrlNames.value = routeItem.urls.map((raw) => {
    const separatorIndex = raw.indexOf('$')
    return separatorIndex > 0 ? raw.slice(0, separatorIndex) : ''
  })
  return true
}

function resetRouteAttempts() {
  attemptedRouteIndexes.clear()
  attemptedRouteIndexes.add(activeRouteIndex.value)
}

function nextRouteIndex(): number {
  for (let offset = 1; offset < playbackRoutes.value.length; offset++) {
    const index = (activeRouteIndex.value + offset) % playbackRoutes.value.length
    if (!attemptedRouteIndexes.has(index) && playbackRoutes.value[index]?.urls[currentIndex.value]) return index
  }
  return -1
}

// === 初始化 ===
onMounted(() => {
  // 解析路由参数
  filmId.value = (route.query.id as string) || (route.params.id as string) || ''
  filmName.value = decodeURIComponent((route.query.name as string) || '')
  filmPic.value = decodeURIComponent((route.query.pic as string) || '')
  playFlag.value = decodeURIComponent((route.query.flag as string) || '')
  playbackRoutes.value = parsePlaybackRoutes()
  const initialRouteIndex = Math.max(0, playbackRoutes.value.findIndex(item => item.flag === playFlag.value))

  // 播放页接管方向键（seek/音量），挂起全局空间导航；选集面板打开时再恢复。
  // 同时清掉路由切换自动聚焦留下的焦点环 —— 方向键已不移动焦点，环挂在「上一集」上只会误导。
  suspendTvNavigation()
  clearTvFocus()
  window.addEventListener('keydown', onTvKey, true)
  // Task A 双保险：keyup 提交 + blur/后台丢 keyup 场景（焦点被系统抢走/遥控器断连）
  window.addEventListener('keyup', onTvKeyUp, true)
  window.addEventListener('blur', onWindowBlurOrHide)
  document.addEventListener('visibilitychange', onVisibilityChange)
  // 退出兜底：App 退到后台被杀 / WebView 销毁时 Vue 组件树不拆卸，onUnmounted 的
  // saveProgress 不执行，进度只能靠 5s 节流。beforeunload 在文档卸载期仍可跑同步代码，
  // localStorage.setItem 同步落盘，把退出丢进度压到 ≈0（强杀除外）。
  window.addEventListener('beforeunload', saveProgress)

  if (!applyPlaybackRoute(initialRouteIndex)) {
    showPlaybackError('没有播放地址')
    return
  }
  currentIndex.value = Math.min(
    Math.max(0, Number(route.query.index || 0)),
    playUrls.value.length - 1,
  )
  resetRouteAttempts()
  const saved = historyStore.getProgress(filmId.value, siteStore.currentSiteId, playFlag.value, currentIndex.value)
  resolveAndPlay(currentIndex.value, saved > 5 ? saved : 0)
})

onUnmounted(() => {
  isPageActive = false
  resolveSession++
  // 作废在飞的 createDPlayerLoader：卸载后返回的实例走 initPlayer 的 await 窗口守卫就地销毁，
  // 不再向游离 DOM 挂 DPlayer
  skipSession++
  saveProgress()
  destroyPlayer()
  window.removeEventListener('keydown', onTvKey, true)
  window.removeEventListener('keyup', onTvKeyUp, true)
  window.removeEventListener('blur', onWindowBlurOrHide)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  seekController.destroy()
  window.removeEventListener('beforeunload', saveProgress)
  resumeTvNavigation()
})

// === TV 遥控器按键层 ===
// Task A 长按快进（MarcoMovie 借鉴）：rAF 预览 + 松开一次性 seek，绝对时间积分
// 对 repeat 率不敏感；方向切换 = 旧段位移落袋 + 新方向重新计时（SPEC 1.2.3 + 精度补丁）。
const seekHud = reactive({ visible: false, direction: 1 as 1 | -1, speed: 0 })
const seekHudLabel = computed(() => (seekHud.speed < 1 ? '15 秒' : `加速 ${Math.round(seekHud.speed)} 秒/秒`))
const seekController = useRemoteSeekController({
  canStart: () => {
    const v = videoEl.value
    return !!v && Number.isFinite(v.duration)
  },
  onPreview(direction, speed) {
    seekHud.visible = true
    seekHud.direction = direction
    seekHud.speed = speed
  },
  onCommit(totalDelta) {
    const v = videoEl.value
    if (!v || !Number.isFinite(v.duration)) return
    const target = Math.min(v.duration, Math.max(0, v.currentTime + totalDelta))
    playerLoader?.player.seek(target)
  },
})
/** 统一收口：控制器 end + HUD 隐藏（keyup/blur/visibility/Escape/非横向键全走这里） */
function endSeek(commit = true) {
  seekController.end(commit)
  seekHud.visible = false
}
function onTvKeyUp(e: KeyboardEvent) {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') endSeek(true)
}
function onWindowBlurOrHide() {
  endSeek(true)
}
function onVisibilityChange() {
  if (document.hidden) endSeek(true)
}

function onTvKey(e: KeyboardEvent) {
  // 选集面板打开时全局空间导航已恢复（方向键移动焦点），这里只处理面板关闭态的播放控制
  if (showEpisodes.value || showControls.value) return
  const video = videoEl.value
  switch (e.key) {
    case 'Escape':
    case 'GoBack':
      endSeek(true) // 长按 active 时先提交再唤控制条（自审回退后的 commit 语义）
      e.preventDefault()
      e.stopImmediatePropagation()
      showControls.value = true
      resumeTvNavigation()
      nextTick(() => focusTvElement(selectEpisodeButtonRef.value))
      break
    case 'Enter': {
      endSeek(true) // 长按 active 时先提交（SPEC 补丁：任意非横向键先提交）
      e.preventDefault()
      playerLoader?.player.toggle()
      break
    }
    case 'ArrowLeft':
    case 'ArrowRight': {
      // Task A：长按积分快进（短按 <500ms 释放 = ±15s）；e.repeat 只吞不处理
      e.preventDefault()
      if (!e.repeat) seekController.start(e.key === 'ArrowLeft' ? -1 : 1)
      break
    }
    case 'ArrowUp': {
      endSeek(true)
      if (video) { e.preventDefault(); setVolume(Math.min(1, video.volume + 0.1)) }
      break
    }
    case 'ArrowDown': {
      endSeek(true)
      if (video) { e.preventDefault(); setVolume(Math.max(0, video.volume - 0.1)) }
      break
    }
    case 'ContextMenu':
    case 'm':
    case 'M':
      endSeek(true)
      e.preventDefault()
      toggleEpisodes()
      break
    case 'MediaPlayPause':
      endSeek(true)
      e.preventDefault()
      playerLoader?.player.toggle()
      break
    case 'MediaPlay':
      endSeek(true)
      e.preventDefault()
      if (videoEl.value?.paused) void videoEl.value.play()
      break
    case 'MediaPause':
      endSeek(true)
      e.preventDefault()
      videoEl.value?.pause()
      break
  }
}

function setVolume(v: number) {
  try { playerLoader?.player.volume(v, true) } catch { /* DPlayer 未就绪时忽略 */ }
}

function togglePlayback() {
  if (playerLoader) {
    playerLoader.player.toggle()
    return
  }
  if (videoEl.value?.paused) void videoEl.value.play()
  else videoEl.value?.pause()
}

function setPlaybackRate(rate: number) {
  playerStore.defaultPlaybackRate = rate
  if (videoEl.value) videoEl.value.playbackRate = rate
}

function showPlaybackError(message: string) {
  retrySeekTime.value = Math.max(0, videoEl.value?.currentTime || currentTime.value)
  error.value = message
  loading.value = false
  buffering.value = false
  playing.value = false
  // 所有线路都失败后的终态：暂停旧实例（错误遮罩下不该漏声，旧集 timeupdate 的节流
  // 保存也会把进度错写进 currentIndex 已指向的集，见 persistProgress 错集守卫）。
  // 自动换线过程中不暂停——switchPlaybackRoute 还要用 currentTime 续播新线路。
  videoEl.value?.pause()
  showControls.value = true
  resumeTvNavigation()
  nextTick(() => focusTvElement((playUrls.value.length ? retryButtonRef : detailButtonRef).value))
}

/** 致命错误兜底：切下一条可用线路；返回是否切走（无线路可切落错误遮罩收 false）。 */
function handlePlaybackFailure(message: string): boolean {
  if (!isPageActive) return false
  attemptedRouteIndexes.add(activeRouteIndex.value)
  const next = nextRouteIndex()
  if (next >= 0) {
    const routeName = playbackRoutes.value[next]?.flag || `线路${next + 1}`
    autoSwitchMessage.value = `${message}，切换到 ${routeName}`
    loading.value = true
    error.value = ''
    buffering.value = true
    playing.value = false
    switchPlaybackRoute(next, Math.max(0, videoEl.value?.currentTime || currentTime.value), true)
    return true
  }
  showPlaybackError(playbackRoutes.value.length > 1 ? `${message}，已尝试所有线路` : message)
  return false
}

function retryPlayback() {
  showEpisodes.value = false
  showControls.value = false
  error.value = ''
  suspendTvNavigation()
  clearTvFocus()
  resetRouteAttempts()
  autoSwitchMessage.value = ''
  void resolveAndPlay(currentIndex.value, retrySeekTime.value)
}

function goVideoDetail() {
  if (!filmId.value) return
  router.push({ path: `/detail/${filmId.value}`, query: { site: siteStore.currentSiteId } })
}

// === 换源（当前源资源播不出来时，切到其他启用站点的同款资源） ===
const showSourceSwitch = ref(false)
const switchingSource = ref(false)
const errorSwitchButtonRef = ref<HTMLButtonElement | null>(null)
const osdSwitchButtonRef = ref<HTMLButtonElement | null>(null)

/** 换源区块共用的「当前集已看位置」：播放器加载的不是当前集（切集解析失败残留）时视为无位置。 */
function currentWatchedTime(): number {
  if (!videoEl.value || playerEpisodeIndex !== currentIndex.value) return 0
  return videoEl.value.currentTime || 0
}

function openSourceSwitch() {
  showSourceSwitch.value = true
  // 弹层焦点交给全局引擎（n-modal 打开期间候选自动圈定在弹窗内）
  resumeTvNavigation()
}

function closeSourceSwitch() {
  showSourceSwitch.value = false
  // 焦点还回去：错误态回重试按钮；OSD 态回换源按钮；播放态重新接管按键
  if (error.value) {
    nextTick(() => focusTvElement(errorSwitchButtonRef.value))
  }
  else if (showControls.value) {
    nextTick(() => focusTvElement(osdSwitchButtonRef.value))
  }
  else {
    suspendTvNavigation()
    clearTvFocus()
  }
}

/**
 * 换源失败的收尾：作废旧解析会话后 loading 可能悬空，无存活播放器（本就在错误态 /
 * 切集解析中）时用 showPlaybackError 复位并恢复「重试」；播放健康时的主动换源失败只
 * toast，不打断在播。
 */
function recoverFromSwitchFailure(msg: string) {
  showToast({ title: msg })
  const hasLivePlayer = playerEpisodeIndex === currentIndex.value && !!videoEl.value && !error.value
  if (!hasLivePlayer) showPlaybackError(msg)
}

async function handleSwitchSource(candidate: SourceSwitchCandidate) {
  if (switchingSource.value) return
  switchingSource.value = true
  // 作废旧源 in-flight 解析，防止 await 详情期间旧 URL 抢先 initPlayer
  resolveSession++
  // 旧源已播进度先落旧 (id, siteId) 历史键，再切站点语义；新源进度后续自然落新键。
  // 播放器加载的不是当前集（切集解析失败残留）时不落：旧集位置会写成新集的持久化进度
  if (playerEpisodeIndex === currentIndex.value) saveProgress()
  const seek = Math.max(currentWatchedTime(), seekTime.value || 0)
  try {
    const target = await loadSwitchTarget(candidate, {
      name: getEpisodeName(currentIndex.value),
      index: currentIndex.value,
    })
    if (!target) {
      recoverFromSwitchFailure(`「${candidate.siteName}」详情加载失败，换源未生效`)
      return
    }

    // 先校验并重建线路集（新站详情的每条线路都成为 OSD 可切换线路，TV routes 契约），
    // 校验过了才切站点语义——避免「站点已切、播放状态还是旧源」的不一致中间态
    const nextRoutes = (target.detail.playFlags || [])
      .map((flag, index) => ({ flag, urls: target.detail.playUrls[index] || [] }))
      .filter(item => item.flag && item.urls.length)
    if (!nextRoutes.length) {
      recoverFromSwitchFailure(`「${candidate.siteName}」没有可用线路，换源未生效`)
      return
    }

    siteStore.setCurrentSite(candidate.siteId)
    filmId.value = target.detail.id
    filmName.value = target.detail.name || filmName.value
    filmPic.value = target.detail.pic || ''
    playbackRoutes.value = nextRoutes
    // A2 对齐：loadSwitchTarget 的集数对齐线路（优先 m3u8 直链，批次 A2 起可能不是第 0 条）
    // 按 flag 名定位同一条线路再播——否则「集数对齐的线路 ≠ 实际播放的线路」，多线路源
    // （量子/非凡，恰是 A2 目标源）会错集或缺集。miss（该线路被空过滤掉）回退第 0 条，
    // 且集号按实际线路长度钳位。
    const wantedFlag = target.detail.playFlags?.[target.flagIndex] || ''
    const routeIdx = Math.max(0, nextRoutes.findIndex(r => r.flag === wantedFlag))
    applyPlaybackRoute(routeIdx)
    currentIndex.value = Math.max(0, Math.min(target.episodeIndex, playUrls.value.length - 1))
    resetRouteAttempts()
    autoSwitchMessage.value = ''
    // 同步路由参数（query 契约与 Detail.goPlay 缺省分支一致）。
    // 注意：TV App.vue 按 fullPath key RouterView，replace 会重挂载本页——实际续播位置
    // 走的是「旧实例 onUnmounted 的 saveProgress() 落新 (id, siteId, flag, ep) 历史键 →
    // 新实例 onMounted getProgress 读回」这条隐性链（下方 resolveAndPlay 会被卸载守卫作废，
    // 只作 replace 未生效时的兜底）。因此 onUnmounted 里 saveProgress 必须先于 destroyPlayer，
    // 重排会让换源续播静默退化成从头播。
    router.replace({
      path: '/player',
      query: {
        id: target.detail.id,
        // name/pic/flag/routes 与 Detail.goPlay 同契约：生产方编码一次，onMounted 会显式 decode 一次
        name: encodeURIComponent(filmName.value),
        pic: encodeURIComponent(filmPic.value),
        index: String(target.episodeIndex),
        flag: encodeURIComponent(playFlag.value),
        routes: encodeURIComponent(JSON.stringify(playbackRoutes.value)),
      },
    })
    // 退出弹层/OSD，回播放模式（同 retryPlayback）
    showSourceSwitch.value = false
    showControls.value = false
    showEpisodes.value = false
    error.value = ''
    suspendTvNavigation()
    clearTvFocus()
    showToast({ title: `已换源：${candidate.siteName} · ${target.episodeName}` })
    await resolveAndPlay(currentIndex.value, seek)
  }
  catch {
    recoverFromSwitchFailure('换源失败，请重试其他源')
  }
  finally {
    switchingSource.value = false
  }
}

// === 解析播放地址 ===
async function resolveAndPlay(index: number, seek = 0) {
  loading.value = true
  error.value = ''
  buffering.value = true
  playing.value = false
  currentTime.value = seek
  duration.value = 0
  hasResumed.value = false
  seekTime.value = seek

  const ep = episodes.value[index]
  if (!ep) {
    handlePlaybackFailure('当前线路缺少这一集')
    return
  }

  const requestSession = ++resolveSession
  attemptedRouteIndexes.add(activeRouteIndex.value)
  try {
    const source = await resolvePlaybackSource({
      siteId: siteStore.currentSiteId,
      videoId: filmId.value,
      epIndex: index,
      playFlag: playFlag.value,
      rawUrl: ep.url,
    })
    if (!isPageActive || requestSession !== resolveSession || currentIndex.value !== index) return

    currentPlayUrl.value = source.onlineUrl
    // 等容器渲染完成（含首帧 onMounted 时的首次渲染）
    await nextTick()
    if (!isPageActive || requestSession !== resolveSession || currentIndex.value !== index) return
    initPlayer(source.playbackUrl, seek)
  } catch (e: any) {
    if (!isPageActive || requestSession !== resolveSession) return
    handlePlaybackFailure(e.message || '解析失败')
  }
}

// === 初始化播放（DPlayer + customType 接管 HLS，pLoader 即时过滤广告） ===
// 期 3 抽离：跨端骨架下沉到 createDPlayerLoader；tv 独有通过 onMetadata / onTimeUpdate /
// onFatalError / onEndedAutoPlayNext / 5 个 video 缓冲事件 hook 注入。
async function initPlayer(url: string, seek = 0, retry = 0) {
  const container = playerContainer.value
  if (!container) {
    // 容器尚未挂载（理论上不会，因为模板无条件渲染了）；最多重试 3 次
    if (retry < 3) {
      setTimeout(() => initPlayer(url, seek, retry + 1), 50)
    } else {
      handlePlaybackFailure('播放器初始化失败')
    }
    return
  }
  destroyPlayer()
  const session = ++skipSession
  playerEpisodeIndex = currentIndex.value
  hasSkippedOutro.value = false
  // loader 不直接赋 playerLoader：赋值必须发生在下方 session 守卫之后——
  // 否则挂起更久的迟到实例返回时会覆盖新会话的活实例引用并自毁，
  // playerLoader 永久指向残骸，活实例无人销毁。
  let loader: Awaited<ReturnType<typeof createDPlayerLoader>> | null = null

  // 播放 URL 过代理：B 站等 CDN 强校验 Referer（desktop 靠 Electron session 注入，TV 没有）。
  // 浏览器 dev → /__proxy/（vite 中间件补 Referer + m3u8 广告过滤改写）；
  // Capacitor 原生态 proxyUrl 原样返回（<video>/hls.js 直连，Referer 校验源列为已知限制）。
  console.log('[tv-player] initPlayer url=', url.slice(0, 100), '→ via proxyUrl')

  // attempted 集大小快照:createDPlayerLoader 内部「HLS/格式不支持」路径会先同步调
  // onFatalError(→ handlePlaybackFailure,已切线路)再 throw;catch 里据此区分是否需要补失败处理
  const attemptedBefore = attemptedRouteIndexes.size
  try {
    loader = await createDPlayerLoader({
      container,
      url,
      seek,
      // TV dev 走 /__proxy/,Capacitor 原生态 proxyUrl 原样返回
      proxyUrl,
      adStripLoader,
      // onTvKey 已接管 Enter/方向键（window capture 阶段），DPlayer 内置 hotkey 必须关：
      // 两层同按会叠加（方向键 ±10s + DPlayer ±5s、音量双份 ±10%）
      hotkey: false,
      onMetadata: ({ video, player }) => {
        loading.value = false
        autoSwitchMessage.value = ''
        buffering.value = false
        duration.value = video.duration || 0
        const plan = getPlaybackSkipPlan({
          enabled: playerStore.autoSkipIntroOutro,
          resumeAt: seek,
          skipHeadSeconds: playerStore.skipHeadSeconds,
          skipEndSeconds: playerStore.skipEndSeconds,
          duration: video.duration,
        })
        outroStartTime = plan.outroStartTime
        seekTime.value = plan.startAt
        // 已续播到片尾时不再立刻切集，让用户把这一段看完。
        hasSkippedOutro.value = plan.outroStartTime != null && plan.startAt >= plan.outroStartTime
        if (plan.startAt > 0 && Number.isFinite(video.duration)) {
          player.seek(plan.startAt)
        }
        // composable 已设 playbackRate,不需要重复设
      },
      onTimeUpdate: ({ video }) => {
        const time = video.currentTime
        currentTime.value = time
        duration.value = video.duration || duration.value
        if (time <= 0) return
        // 等待 seek 完成
        if (seekTime.value > 0 && !hasResumed.value) {
          if (time >= seekTime.value * 0.5) hasResumed.value = true
          return
        }
        if (autoSkipOutro(video, outroStartTime, skipSession)) return
        // 每 5s 保存进度
        const now = Date.now()
        if (now - lastSaveTime < 5000) return
        lastSaveTime = now
        persistProgress(time, video.duration || 0)
      },
      onFatalError: handlePlaybackFailure,
    // 批次 D 恢复链：hls fatal 走退避重试/媒体恢复（决策器 shared PlaybackRecovery），
    // switch-source 决策在 TV 落到 handlePlaybackFailure（自动切线路 = TV 的「换源」形态）。
    // onPlay 不接（TV 已用 onPlay 维持 playing 态；playbackStarted 由 frag-buffered 置位）
    onHlsError: recovery.onHlsError,
    onHealthy: recovery.onHealthy,
      // onended 无条件先行:进度最后落盘 + 复位缓冲态(对齐下沉前 tv 行为)
      onEnded: () => {
        saveProgress()
        playing.value = false
        buffering.value = false
      },
      onEndedAutoPlayNext: () => {
        if (playerStore.autoPlayNext && currentIndex.value < playUrls.value.length - 1) {
          switchEpisode(currentIndex.value + 1)
          return true
        }
        return false
      },
      sessionToken: session,
      defaultPlaybackRate: playerStore.defaultPlaybackRate,
      // tv 缓冲事件 hook:维护 playing/buffering state
      onPlay: () => {
        playing.value = true
        buffering.value = false
      },
      onPause: () => {
        playing.value = false
      },
      onWaiting: () => {
        buffering.value = true
      },
      onPlaying: () => {
        playing.value = true
        buffering.value = false
      },
      onCanPlay: () => {
        buffering.value = false
      },
    })
  }
  catch (e: unknown) {
    console.warn('[tv-player] createDPlayerLoader failed:', e)
    // 只补 onFatalError 未覆盖的路径(DPlayer 构造抛错等):若 onFatalError 已处理过,
    // 这里再调会把刚切到、还没真正尝试的线路标成 attempted 并再次跳线(2026-09 审查 P1-3)
    if (attemptedRouteIndexes.size === attemptedBefore) {
      handlePlaybackFailure('播放器初始化失败')
    }
    return
  }

  // await 窗口守卫:createDPlayerLoader 现在首行动态 import hls/dplayer（必经 await）,
  // 窗口内用户可能已切集/切线路——过期的「本次实例」就地销毁,
  // 防止两个 DPlayer 挂同一 container（DOM 叠加 + 双音频）。
  if (!loader || session !== skipSession) {
    try { loader?.destroy() } catch {}
    return
  }
  playerLoader = loader
  videoEl.value = loader.video
  // 恢复链新会话（批次 D）：旧退避定时器作废、失败计数归零
  recovery.bindSession()
}

// === 播放错误自动恢复链（批次 D）===
// TV 只接 retry / recover-media；switch-source 的「换源」形态 = 切线路：autoSwitchSource
// 直接走 handlePlaybackFailure 的切线链——有下一条线路就算接力成功返回 true，无线路
// 返回 false 回终态。（此前 `async () => false` 桩会先弹「正在自动换源…」再立刻报
// 「自动换源失败请手动」，跟切线链实际切走的事实互相打架。）
// onPlay 不接（TV 已用 onPlay 维持 playing 态；playbackStarted 由 frag-buffered 置位）
const recovery = usePlaybackRecovery({
  hint: msg => showToast({ title: msg }),
  setTerminalError: (msg) => { handlePlaybackFailure(msg) },
  autoSwitchSource: (reason) => Promise.resolve(handlePlaybackFailure(reason)),
  isAutoSwitchBlocked: () => false,
  blockReason: () => '',
})

function autoSkipOutro(video: HTMLVideoElement, outroStartTime: number | null, session: number): boolean {
  if (
    session !== skipSession
    || hasSkippedOutro.value
    || outroStartTime == null
    || !playerStore.autoSkipIntroOutro
  ) return false
  if (video.currentTime < outroStartTime || !Number.isFinite(video.duration)) return false

  hasSkippedOutro.value = true
  video.pause()
  persistProgress(outroStartTime, video.duration)
  if (playerStore.autoPlayNext && currentIndex.value < playUrls.value.length - 1) {
    switchEpisode(currentIndex.value + 1)
  }
  return true
}

function destroyPlayer() {
  // 期 3:hls + dp + video handler(含 tv 缓冲事件)统一由 playerLoader.destroy() 接管
  if (playerLoader) {
    playerLoader.destroy()
    playerLoader = null
  }
  // 恢复链退避定时器作废（下一次 initPlayer 成功后 bindSession 重建）
  recovery.dispose()
  videoEl.value = null
  playerEpisodeIndex = -1
}

// === 进度保存 ===
let lastSaveTime = 0

function persistProgress(time: number, duration: number) {
  // 错集守卫（对齐 desktop）：切集后 currentIndex 已指向新集而旧 video 尚未销毁（解析
  // 窗口，解析失败时窗口无限期），旧集 timeupdate 的节流保存会把旧集位置写进新集条目，
  // 开播前退出则永久污染。playerEpisodeIndex 是当前 video 实际属于的集（initPlayer 赋值）。
  if (playerEpisodeIndex !== currentIndex.value) return
  if (!filmId.value) return
  historyStore.upsert({
    id: filmId.value,
    name: filmName.value,
    pic: filmPic.value,
    siteId: siteStore.currentSiteId,
    playFlag: playFlag.value,
    episodeIndex: currentIndex.value,
    episodeName: getEpisodeName(currentIndex.value),
    playUrls: playUrls.value,
    progress: time,
    duration,
    updatedAt: Date.now(),
  })
}

function saveProgress() {
  const video = videoEl.value
  if (!video) return
  const time = video.currentTime || 0
  const duration = video.duration || 0
  if (time > 0) persistProgress(time, duration)
}

// === 切集 ===
function switchEpisode(index: number) {
  if (index === currentIndex.value) return
  saveProgress()
  currentIndex.value = index
  resetRouteAttempts()
  autoSwitchMessage.value = ''
  resolveAndPlay(index)
}

function prevEpisode() { if (currentIndex.value > 0) switchEpisode(currentIndex.value - 1) }
function nextEpisode() { if (currentIndex.value < playUrls.value.length - 1) switchEpisode(currentIndex.value + 1) }

function switchPlaybackRoute(routeIndex: number, seek?: number, auto = false) {
  if (routeIndex === activeRouteIndex.value && !auto) return
  if (!playbackRoutes.value[routeIndex]?.urls[currentIndex.value]) return

  const resumeAt = seek ?? Math.max(0, videoEl.value?.currentTime || currentTime.value)
  saveProgress()
  if (!auto) resetRouteAttempts()
  if (!applyPlaybackRoute(routeIndex)) return
  attemptedRouteIndexes.add(routeIndex)
  if (!auto) autoSwitchMessage.value = ''
  void resolveAndPlay(currentIndex.value, resumeAt)
}

function toggleEpisodes() {
  showEpisodes.value = !showEpisodes.value
  if (showEpisodes.value) {
    episodesRendered.value = true
    showControls.value = true
    // 面板打开：恢复空间导航（方向键在剧集间移动），并聚焦当前集
    resumeTvNavigation()
    nextTick(() => {
      focusFirst(0)
      if (episodeScrollTargetIndex.value !== currentIndex.value) scrollCurrentEpisodeIntoView()
    })
  }
  else {
    // 面板关闭：重新接管方向键做 seek/音量
    showControls.value = false
    suspendTvNavigation()
    clearTvFocus()
  }
}

function returnToPlayerMode() {
  showControls.value = false
  showEpisodes.value = false
  suspendTvNavigation()
  clearTvFocus()
}

function scrollCurrentEpisodeIntoView() {
  episodeScrollTargetIndex.value = currentIndex.value
  nextTick(() => {
    const list = epListRef.value
    if (!list) return
    const item = list.querySelector<HTMLElement>(`[data-episode-index="${currentIndex.value}"]`)
    if (!item) return

    const listRect = list.getBoundingClientRect()
    const itemRect = item.getBoundingClientRect()
    const nextScrollTop = list.scrollTop + itemRect.top - listRect.top - (list.clientHeight - itemRect.height) / 2
    list.scrollTo({ top: Math.max(0, nextScrollTop), behavior: 'smooth' })
  })
}

watch(currentIndex, () => {
  if (showEpisodes.value) scrollCurrentEpisodeIntoView()
})

// === 播放速率同步 ===
watch(() => playerStore.defaultPlaybackRate, (rate) => {
  if (videoEl.value) videoEl.value.playbackRate = rate
})
</script>

<template>
  <div class="player-page">
    <div class="player-layout">
      <!-- 面包屑：首页 / 片名（回详情）/ 当前集 -->
      <n-breadcrumb class="breadcrumb">
        <n-breadcrumb-item @click="router.push('/')">
          <n-icon :component="Home" /> 首页
        </n-breadcrumb-item>
        <n-breadcrumb-item v-if="filmId" @click="router.push(`/detail/${filmId}`)">
          <n-icon :component="Videocam" /> {{ filmName || '详情' }}
        </n-breadcrumb-item>
        <n-breadcrumb-item>{{ getEpisodeName(currentIndex) }}</n-breadcrumb-item>
      </n-breadcrumb>

      <!-- 播放器：容器始终渲染（v-if 会延迟挂载导致 initPlayer 找不到 ref → 死锁转圈） -->
      <div class="dp-wrap">
        <div ref="playerContainer" class="dplayer-host"></div>

        <!-- Task A 长按快进 HUD：按住方向键期间显示，松开跳转（SPEC 1.2.3 第 4 条） -->
        <div v-if="seekHud.visible" class="seek-hud">
          {{ seekHud.direction > 0 ? '快进' : '快退' }} · {{ seekHudLabel }} · 松开跳转
        </div>

        <!-- 加载覆盖层 -->
        <div v-if="loading" class="loading-mask">
          <div class="loading-spinner"></div>
          <div class="loading-text">{{ autoSwitchMessage || '加载中...' }}</div>
        </div>

        <!-- 错误覆盖层 -->
        <div v-else-if="error" class="error-mask">
          <div class="error-text">{{ error }}</div>
          <div class="error-actions">
            <button v-if="playUrls.length" ref="retryButtonRef" class="error-action" v-tv-focus @click="retryPlayback">重试</button>
            <button v-if="filmId" ref="errorSwitchButtonRef" class="error-action" v-tv-focus @click="openSourceSwitch">换源播放</button>
            <button v-if="filmId" ref="detailButtonRef" class="error-action" v-tv-focus @click="goVideoDetail">回详情换线路</button>
          </div>
        </div>

        <!-- TV 快捷控制层：返回键打开，焦点引擎接管方向键 -->
        <div v-else-if="showControls" class="playback-osd">
          <div class="osd-status">
            <span class="osd-title">{{ filmName || '视频' }} · {{ getEpisodeName(currentIndex) }}</span>
            <span class="osd-time">{{ formatTime(currentTime) }} / {{ duration ? formatTime(duration) : '--:--' }}</span>
            <span v-if="buffering" class="osd-state">缓冲中</span>
          </div>
          <div class="osd-actions">
            <button class="osd-action" v-tv-focus @click="togglePlayback">{{ playing ? '暂停' : '播放' }}</button>
            <button
              v-for="rate in PLAYBACK_RATES"
              :key="rate"
              class="osd-action rate"
              v-tv-focus
              :class="{ active: playerStore.defaultPlaybackRate === rate }"
              @click="setPlaybackRate(rate)"
            >{{ rate }}x</button>
            <button ref="osdSwitchButtonRef" class="osd-action" v-tv-focus title="切换到其他站点的同款资源" @click="openSourceSwitch">换源</button>
          </div>
          <div v-if="playbackRoutes.length > 1" class="osd-routes">
            <button
              v-for="(routeItem, index) in playbackRoutes"
              :key="`${routeItem.flag}-${index}`"
              class="osd-route"
              v-tv-focus
              :class="{ active: index === activeRouteIndex }"
              @click="switchPlaybackRoute(index)"
            >{{ routeItem.flag }}</button>
          </div>
        </div>
      </div>

      <!-- 信息卡 -->
      <div class="info-card">
        <div class="info-poster" :style="filmPosterStyle">
          <div v-if="!filmPic" class="info-poster-empty">🎬</div>
        </div>
        <div class="info-body">
          <div class="info-title font-display">{{ filmName || '加载中...' }}</div>
          <div class="info-ep">{{ getEpisodeName(currentIndex) }}</div>
        </div>
        <button
          v-if="filmId"
          v-tv-focus
          class="fav-btn"
          :class="{ 'is-fav': isFav }"
          :title="isFav ? '取消收藏' : '收藏'"
          @click="toggleFavorite"
        >
          <span v-if="isFav">★</span>
          <span v-else>☆</span>
        </button>
        <div class="tv-key-hint">OK 播放/暂停 · ←→ 快退/快进 · ↑↓ 音量 · 返回键 显示快捷操作</div>
      </div>

      <!-- 快捷导航（选集面板打开时可聚焦；面板关闭时由 TV 按键层接管） -->
      <div class="quick-nav">
        <button class="nav-item prev" v-tv-focus :class="{ disabled: currentIndex === 0 }" @click="prevEpisode">
          <svg width="16" height="16" viewBox="0 0 16 16"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
          <span>上一集</span>
        </button>
        <button ref="selectEpisodeButtonRef" class="nav-item center" v-tv-focus @click="toggleEpisodes">
          <span class="nav-label-main">{{ showEpisodes ? '收起' : '选集' }}</span>
          <span class="nav-count">{{ currentIndex + 1 }}/{{ playUrls.length }}</span>
        </button>
        <button class="nav-item next" v-tv-focus :class="{ disabled: currentIndex >= playUrls.length - 1 }" @click="nextEpisode">
          <span>下一集</span>
          <svg width="16" height="16" viewBox="0 0 16 16"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
        </button>
        <button v-if="showControls" class="nav-item" v-tv-focus @click="returnToPlayerMode">返回播放</button>
      </div>

      <!-- 选集列表 -->
      <div v-if="episodesRendered" v-show="showEpisodes" ref="epListRef" class="ep-list">
        <div class="ep-grid">
          <button
            v-for="ep in episodes"
            :key="ep.index"
            :data-episode-index="ep.index"
            class="ep"
            v-tv-focus
            :class="{ active: ep.index === currentIndex }"
            :title="ep.name"
            @click="switchEpisode(ep.index)"
          >
            {{ ep.name || `第${ep.index + 1}集` }}
          </button>
        </div>
      </div>
    </div>

    <!-- 换源弹层：n-modal 由 useTvFocus 引擎接管焦点（Esc 只关弹层不退路由） -->
    <SourceSwitchModal
      v-if="showSourceSwitch"
      :show="showSourceSwitch"
      :film-name="filmName"
      :current-site-id="siteStore.currentSiteId"
      :current-site-name="siteStore.currentSite?.name"
      :switching="switchingSource"
      @close="closeSourceSwitch"
      @select="handleSwitchSource"
    />
  </div>
</template>

<style scoped>
.player-page { padding: 24px; }
.player-layout { max-width: 1100px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }

/* 面包屑 */
.breadcrumb { margin-bottom: 0; }
.breadcrumb :deep(.n-breadcrumb-item__link) { cursor: pointer; }

/* 播放器容器：相对定位 + 覆盖层绝对定位 */
.dp-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: #000;
  box-shadow: var(--shadow-lg);
}

/* Task A 长按快进 HUD（SPEC 1.2.3 第 4 条）：居中胶囊，半透明底，压过覆盖层 */
.seek-hud {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  padding: 10px 22px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.72);
  color: #fff;
  font-size: 15px;
  z-index: 30;
  pointer-events: none;
}
.dplayer-host {
  width: 100%;
  height: 100%;
}
.dp-wrap :deep(.dplayer) {
  width: 100%;
  height: 100%;
}
.dp-wrap :deep(.dplayer-video-wrap),
.dp-wrap :deep(.dplayer-video) {
  width: 100%;
  height: 100%;
}
.dp-wrap :deep(.dplayer-video-current) {
  background: #000;
}

/* 加载覆盖层 */
.loading-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  background: rgba(0, 0, 0, 0.85);
  z-index: 10;
}
.loading-spinner {
  width: 40px;
  height: 40px;
  border: 3px solid rgba(255,255,255,0.15);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
.loading-text { font-size: 13px; color: rgba(255,255,255,0.6); }

/* 错误覆盖层 */
.error-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  background: rgba(0, 0, 0, 0.85);
  z-index: 10;
}
.error-text { font-size: 14px; color: var(--danger); }
.error-actions { display: flex; align-items: center; gap: 12px; }
.error-action {
  padding: 9px 18px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 13px;
  cursor: pointer;
}
.error-action:hover, .error-action.tv-focused { border-color: var(--accent); color: var(--accent); }

/* TV 播放 OSD */
.playback-osd {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 14px;
  padding: 18px 22px;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.82), rgba(0, 0, 0, 0.25) 55%, transparent);
  z-index: 5;
}
.osd-status {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  color: #fff;
}
.osd-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 700;
}
.osd-time {
  flex-shrink: 0;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.78);
  font-variant-numeric: tabular-nums;
}
.osd-state {
  flex-shrink: 0;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
  font-size: 11px;
}
.osd-actions { display: flex; align-items: center; gap: 8px; overflow-x: auto; }
.osd-routes { display: flex; align-items: center; gap: 8px; overflow-x: auto; }
.osd-action {
  height: 36px;
  min-width: 64px;
  padding: 0 14px;
  flex-shrink: 0;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-size: 12.5px;
  cursor: pointer;
}
.osd-action:hover, .osd-action.tv-focused { border-color: var(--accent); color: var(--accent); }
.osd-action.rate.active {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 18%, transparent);
}
.osd-route {
  height: 30px;
  padding: 0 12px;
  flex-shrink: 0;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(0, 0, 0, 0.35);
  color: rgba(255, 255, 255, 0.72);
  font-size: 12px;
  cursor: pointer;
}
.osd-route:hover, .osd-route.tv-focused { border-color: var(--accent); color: var(--accent); }
.osd-route.active {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 16%, transparent);
}

/* 信息卡 */
.info-card {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.info-poster {
  width: 60px;
  height: 84px;
  border-radius: var(--radius-sm);
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.info-poster-empty { font-size: 22px; opacity: 0.15; }
.info-body { display: flex; flex-direction: column; justify-content: center; gap: 4px; }
.info-title { font-size: 16px; font-weight: 700; color: var(--text-primary); letter-spacing: -0.01em; }
.info-ep { font-size: 12px; color: var(--accent); font-weight: 500; }
.fav-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s;
  flex-shrink: 0;
}
.fav-btn:hover, .fav-btn.tv-focused { border-color: var(--accent); color: var(--accent); }
.fav-btn.is-fav {
  background: var(--accent);
  border-color: transparent;
  color: #fff;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.15), 0 4px 12px color-mix(in oklab, var(--accent) 30%, transparent);
}
.tv-key-hint {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-muted);
  text-align: right;
  max-width: 320px;
}

/* 快捷导航 */
.quick-nav { display: flex; gap: 10px; }
.nav-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
}
.nav-item:hover:not(.disabled), .nav-item.tv-focused:not(.disabled) { border-color: var(--accent); color: var(--accent); }
.nav-item.disabled { opacity: 0.35; pointer-events: none; }
.nav-item.center { flex: 1; flex-direction: column; gap: 2px; }
.nav-label-main { font-size: 14px; font-weight: 600; color: var(--text-primary); }
.nav-count { font-size: 11px; color: var(--text-muted); }

/* 选集列表 */
.ep-list { max-height: 320px; overflow-y: auto; }
.ep-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 8px;
}
.ep {
  padding: 10px 8px;
  text-align: center;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ep:hover, .ep.tv-focused { border-color: var(--accent); color: var(--accent); }
.ep.active {
  background: var(--accent-bg);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}
</style>
