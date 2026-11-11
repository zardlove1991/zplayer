<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Hls from 'hls.js'
import { NIcon, useMessage } from 'naive-ui'
import { ArrowBack } from '@vicons/ionicons5'
import type { Channel, ChannelRoute, EpgProgram } from '@zplayer/shared/live'
import {
  epgTitleToSearchKeyword,
  isCatchupSupported,
  renderCatchupUrl,
  useChannelStore,
  useEpgStore,
  useLiveFavoriteStore,
} from '@zplayer/shared/live'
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
const liveFavoriteStore = useLiveFavoriteStore()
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

// 时移回看（catchup）：仅当源声明了 catchup 模板（Channel.playback）时可用，
// 模板渲染 + 上游校验见 startReplay。无模板的源协议层不支持时移，过去节目维持置灰不可点。
const replayProgram = ref<EpgProgram | null>(null)
const replayChecking = ref(false)
const playbackTemplate = computed(() => channelStore.getChannelById(channelId.value)?.playback || '')
const canReplay = computed(() => isCatchupSupported(playbackTemplate.value))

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

function isPastProgram(p: EpgProgram): boolean {
  void nowTick.value
  return p.end <= Date.now() && !(currentProgramInList.value && p.start === currentProgramInList.value.start)
}

function isReplayTarget(p: EpgProgram): boolean {
  return !!replayProgram.value && replayProgram.value.start === p.start
}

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
  // 立即撤掉上一条频道的 DVR 提示，别让它在下一次 1s 采样前残留
  dvr.value = { ...dvr.value, available: false }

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
  // TV dev 走 /__proxy/，desktop 原样返回（详见 main.js livePlayer.proxyUrl）；
  // P3 媒体资源桥（forceNetworkBridge 壳）再改写到 zplayerstream 代取协议——
  // Electron/TV 缺省无 mediaStreamUrl 原样返回（TV 已走自身 /__proxy/）。
  const mediaStreamUrl = getAppPlatform().mediaStreamUrl
  const base = proxyUrlFn(url)
  const playbackUrl = mediaStreamUrl && /^https?:\/\//i.test(base) ? mediaStreamUrl(base) : base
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
    loadCurrentTarget(false)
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
 * - 过去节目 → 源声明了 catchup 模板才回看（renderCatchupUrl 渲染模板 → 请求上游拿
 *   新签名 m3u8 → 校验后热切换）；无模板的源维持"暂不支持时移"——旧签名拼新时间
 *   窗口会被上游 403（AGENTS.md「节目单 tap-jump」），不做客户端硬拼。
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
    replayProgram.value = null
    loadStream(route_.url, { resetAttemptedRoutes: true })
    return
  }
  if (p.start > now) {
    message.info('节目未开播，到点再看')
    return
  }
  if (!canReplay.value) {
    message.info('当前源未声明时移回看（catchup），仅支持当前/未来节目')
    return
  }
  void startReplay(p)
}

/**
 * 回看指定节目：渲染 catchup 模板生成回放 URL，先请求一次校验上游真的返回了
 * 合法 m3u8 清单（403 HTML 之类不喂给 hls.js，避免触发无意义的线路轮换），
 * 通过后热切换。
 */
async function startReplay(p: EpgProgram, resetAttemptedRoutes = true) {
  if (replayChecking.value) return
  const template = playbackTemplate.value
  const route_ = routes.value[routeIndex.value]
  if (!template || !route_?.url) {
    message.info('当前源不支持时移回看')
    // 回看中模板被源重同步清掉时会走到这（loadCurrentTarget 路径，loading 已亮）：
    // 回退直播，别把加载遮罩留在屏上
    if (replayProgram.value) {
      replayProgram.value = null
      startPlay(resetAttemptedRoutes)
    }
    return
  }
  const rendered = renderCatchupUrl(template, p.start, p.end, route_.url)
  if (!rendered) {
    message.info('该源回看模板暂不支持，仅支持当前/未来节目')
    if (replayProgram.value) {
      replayProgram.value = null
      startPlay(resetAttemptedRoutes)
    }
    return
  }
  replayChecking.value = true
  loading.value = true
  // 校验期间用户可能已切台/回直播（loadToken 变化）：过期的回看结果整体丢弃，
  // loading 与界面归新的目标流管
  const token = loadToken.value
  // 上游 IPTV 域不可控，fetch 必须带超时，否则挂起会永远停在加载遮罩
  const abort = new AbortController()
  const timeout = setTimeout(() => abort.abort(), 10_000)
  try {
    const res = await fetch(proxyUrlFn(rendered), { signal: abort.signal })
    const text = await res.text()
    if (token !== loadToken.value) return
    if (!text.trimStart().startsWith('#EXTM3U')) {
      loading.value = false
      message.info('上游未返回有效回看流，该时段可能不支持时移')
      // 回看中校验失败（线路轮换路径会走到这）：回退直播，别把回放徽标留在冻结画面上
      if (replayProgram.value) {
        replayProgram.value = null
        startPlay(resetAttemptedRoutes)
      }
      return
    }
    replayProgram.value = p
    loadStream(rendered, { resetAttemptedRoutes })
    // 底层线路 URL 也记入已尝试集合：回放 URL 是线路 URL 拼模板产物，与线路 URL
    // 不相等，不记的话 handlePlaybackFailure 的线路轮换守卫认不出失败过的线路。
    // add 必须放在 loadStream 之后 —— reset=true 会先清空集合
    attemptedRouteUrls.add(route_.url)
  }
  catch {
    if (token !== loadToken.value) return
    loading.value = false
    message.info('回看请求失败，暂不支持时移')
    // 回看中请求失败：回退直播（loadCurrentTarget 路径 loading 已亮），点击路径维持原地
    if (replayProgram.value) {
      replayProgram.value = null
      startPlay(resetAttemptedRoutes)
    }
  }
  finally {
    clearTimeout(timeout)
    replayChecking.value = false
  }
}

/** 加载当前应播的目标流：回看中用当前线路重新渲染同一节目，否则播直播流 */
function loadCurrentTarget(resetAttemptedRoutes: boolean) {
  if (replayProgram.value) void startReplay(replayProgram.value, resetAttemptedRoutes)
  else startPlay(resetAttemptedRoutes)
}

function backToLive() {
  replayProgram.value = null
  startPlay()
}

/** 无 catchup 的过去节目兜底：去点播源搜这期（标题剥掉日期/期号后缀提高命中） */
function searchProgramOnDemand(p: EpgProgram) {
  const keyword = epgTitleToSearchKeyword(p.title) || p.title
  void router.push({ path: '/search', query: { q: keyword } })
}

// === DVR 直播窗口回看提示（桌面） ===
// hls.js 直播流的 seekable 覆盖滑动窗口，原生控制条本来就能往回拖；
// 这里补可发现性：明示「可回看多久」，落后直播时一键回到直播。
// TV 无原生控制条，不显示（避免 range 焦点导航复杂化）。
const dvr = ref({ available: false, start: 0, end: 0, current: 0 })
let dvrTimer: ReturnType<typeof setInterval> | null = null

function updateDvr() {
  const v = videoEl.value
  if (!v || replayProgram.value || videoType.value !== 'hls') {
    dvr.value = { ...dvr.value, available: false }
    return
  }
  try {
    if (v.seekable.length > 0) {
      const start = v.seekable.start(0)
      const end = v.seekable.end(v.seekable.length - 1)
      // 窗口太短没有回看价值
      if (end - start >= 30) {
        dvr.value = { available: true, start, end, current: v.currentTime }
        return
      }
    }
  }
  catch { /* seekable 读取异常按不可用处理 */ }
  dvr.value = { ...dvr.value, available: false }
}

function seekDvrToLive() {
  const v = videoEl.value
  if (!v) return
  // hls.js 的 liveSyncPosition 是官方推荐的「直播边缘」位置，直接贴 edge 可能 stall
  const edge = hls?.liveSyncPosition ?? dvr.value.end
  v.currentTime = Math.max(dvr.value.start, edge - 1)
  if (v.paused) void v.play().catch(() => {})
}

const dvrBehindSeconds = computed(() => Math.max(0, Math.round(dvr.value.end - dvr.value.current)))
const dvrMinutes = computed(() => Math.max(1, Math.round((dvr.value.end - dvr.value.start) / 60)))
const showDvrRow = computed(() => !!hooks.nativeControls && dvr.value.available && !replayProgram.value)

function dvrBehindText(): string {
  const s = dvrBehindSeconds.value
  return s >= 60 ? `${Math.round(s / 60)} 分钟` : `${s} 秒`
}

function switchRoute(index: number) {
  if (index === routeIndex.value) return
  routeIndex.value = index
  loadCurrentTarget(true)
}

function switchChannel(ch: Channel) {
  if (ch.id === channelId.value) return
  prevChannel = snapshotCurrentChannel() ?? prevChannel
  channelName.value = ch.name
  channelId.value = ch.id
  channelGroup.value = ch.group
  routes.value = ch.routes
  routeIndex.value = 0
  channelTvgId.value = ch.tvgId || ''
  replayProgram.value = null
  startPlay()
  showOsd(ch.name)
  pushRecentOfCurrent()
}

// ─── 批次 F：切台 OSD + Backspace 上一台 + 最近观看 ───

/** 切台 OSD（LibreTV 同款 2.5s 自动消失） */
const osdText = ref('')
let osdTimer: ReturnType<typeof setTimeout> | null = null
function showOsd(text: string) {
  osdText.value = text
  if (osdTimer) clearTimeout(osdTimer)
  osdTimer = setTimeout(() => { osdText.value = '' }, 2500)
}

interface PrevChannelSnapshot {
  id: string
  name: string
  group: string
  tvgId: string
  routes: ChannelRoute[]
  routeIndex: number
}

/** 单槽上一台记忆（LibreTV Backspace 同款）：切台压栈当前台，Backspace 互换一次 */
let prevChannel: PrevChannelSnapshot | null = null

function snapshotCurrentChannel(): PrevChannelSnapshot | null {
  if (!channelId.value || !routes.value.length) return null
  return {
    id: channelId.value,
    name: channelName.value,
    group: channelGroup.value,
    tvgId: channelTvgId.value,
    routes: [...routes.value],
    routeIndex: routeIndex.value,
  }
}

function applyChannelSnapshot(s: PrevChannelSnapshot) {
  channelName.value = s.name
  channelId.value = s.id
  channelGroup.value = s.group
  routes.value = s.routes
  routeIndex.value = s.routeIndex
  channelTvgId.value = s.tvgId
  replayProgram.value = null
}

/** 最近观看落库（URL 去重、上限 20，Live 页「最近」视图消费） */
function pushRecentOfCurrent() {
  const url = routes.value[routeIndex.value]?.url || routes.value[0]?.url
  if (!url || !channelId.value) return
  const iptvSourceId = channelStore.getChannelById(channelId.value)?.iptvSourceId || ''
  liveFavoriteStore.pushRecent({ url, name: channelName.value, group: channelGroup.value, iptvSourceId })
}

function goPrevChannel() {
  if (!prevChannel) return
  const target = prevChannel
  prevChannel = snapshotCurrentChannel() // 互换：再按一次 Backspace 可切回
  applyChannelSnapshot(target)
  startPlay()
  showOsd(target.name)
  pushRecentOfCurrent()
}

/** Backspace 上一台（desktop nativeControls 态限定——TV Back 键走返回导航，语义冲突）
 *  + S3 数字选台（MarcoMovie 借鉴，LiveController.liveKey 语义）：0-9/Numpad 累积、
 *  按频道总数位数达限即提交、1200ms 无输入提交；屏上 OSD「P12」。
 *  数字选台守卫面**刻意与 Backspace 分离**（自审 P1 修正）：不要求 nativeControls
 *  （TV 壳未注入该能力，继承会让 TV 端死；数字键与 TV 返回导航无冲突），只保留
 *  观影室跟随态 + 输入态守卫，desktop/TV 两端生效。 */
function onKeydown(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
  // Backspace 上一台：维持 desktop nativeControls 专属守卫（批次 F 原设计）
  if (e.key === 'Backspace') {
    if (!hooks.nativeControls || syncDisableControls.value || typing) return
    e.preventDefault()
    goPrevChannel()
    return
  }
  // S3 数字选台：观影室跟随态 + 输入态不劫持（nativeControls 不参与）
  if (syncDisableControls.value || typing) return
  if (/^(?:Numpad)?[0-9]$/.test(e.key)) {
    e.preventDefault()
    pushDigit(e.key.replace('Numpad', ''))
  }
}

// ── S3 数字选台 ──
const digitOsd = ref('')
let digitTimer: ReturnType<typeof setTimeout> | null = null
const DIGIT_COMMIT_MS = 1200

function pushDigit(d: string) {
  const channels = channelStore.channels
  // maxDigits = 最大频道号位数 = length 的位数（频道号 n ↔ channels[n-1]，n 最大恰为
  // channels.length——用 length-1 会在恰 100/1000 台时少一位，自审 P2 修正）
  const maxDigits = Math.max(1, String(channels.length).length)
  digitOsd.value = (digitOsd.value + d).slice(0, maxDigits)
  showOsd(`P${digitOsd.value}`)
  if (digitOsd.value.length >= maxDigits) {
    commitDigitChannel()
    return
  }
  if (digitTimer) clearTimeout(digitTimer)
  digitTimer = setTimeout(commitDigitChannel, DIGIT_COMMIT_MS)
}

function commitDigitChannel() {
  if (digitTimer) {
    clearTimeout(digitTimer)
    digitTimer = null
  }
  const buffer = digitOsd.value
  if (!buffer) return
  digitOsd.value = ''
  const n = Number(buffer)
  const target = channelStore.channels[n - 1]
  if (target) {
    switchChannel(target)
  } else {
    showOsd(`P${buffer} 无此频道`)
  }
}

// ── S4 频道步进（MarcoMovie 借鉴，CHANNEL_UP/DOWN 硬件键消费；UP=下一台 / DOWN=上一台）──
function stepChannel(dir: 1 | -1) {
  const channels = channelStore.channels
  if (!channels.length) return
  const idx = channels.findIndex(c => c.id === channelId.value)
  // 当前台不在序列（收藏/最近进入后主列表已换源等）：UP 从第一台起 / DOWN 从末台起
  // （自审 P2 修正：原 `idx<0 ? 0 : idx+dir` 在 dir=1 时会跳过第一台）
  const base = idx < 0 ? (dir === 1 ? -1 : 0) : idx + dir
  const next = channels[(base + channels.length) % channels.length]
  switchChannel(next)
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
    prevChannel = snapshotCurrentChannel() ?? prevChannel
    channelName.value = ch.name
    channelId.value = ch.id
    channelGroup.value = ch.group
    routes.value = ch.routes
    routeIndex.value = 0
    channelTvgId.value = ch.tvgId || ''
  }
  replayProgram.value = null
  // 已知限制：房员收到的是房主渲染好的回放 URL，但本端无 replayProgram，徽标仍显示「直播」。
  // 语义同步需扩展 LiveState schema，暂不做——房员本就禁用本地控件，失败走「等待房主切换」。
  loadStream(state.channelUrl, { resetAttemptedRoutes: true })
  showOsd(state.channelName || ch?.name || '频道')
  // 最近观看按房主广播的 state 落库——ch 未命中本地频道表时本机 refs 还是上一台，
  // 走 pushRecentOfCurrent 会把旧台记成新观看（审查 #1）
  if (state.channelUrl && state.channelName) {
    const known = ch ?? channelStore.channels.find(c => c.routes.some(rt => rt.url === state.channelUrl))
    liveFavoriteStore.pushRecent({
      url: state.channelUrl,
      name: state.channelName,
      group: known?.group || channelGroup.value,
      iptvSourceId: known?.iptvSourceId || '',
    })
  }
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
  pushRecentOfCurrent()

  // 60s 触发节目单响应式更新（进度前进 / 节目切换）
  playerTick = setInterval(() => {
    nowTick.value = Date.now()
  }, 60_000)

  // DVR 窗口状态 1s 采样（seekable 滑动窗口随播放前进）；仅桌面显示，TV 不采样
  if (hooks.nativeControls) {
    dvrTimer = setInterval(updateDvr, 1000)
  }

  // 观影室集成：subscribeLiveRemote 把"远程切台"事件转发到 handleRemoteChannelChange
  unsubscribeRemote = subscribeLiveRemote(handleRemoteChannelChange)
  // syncDisableControls 状态由 useLiveSync 推送
  window.addEventListener(LIVE_REMOTE_DISABLE_EVENT, onDisableChanged)
  // Backspace 上一台（批次 F，desktop nativeControls 态）
  window.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  if (playerTick) {
    clearInterval(playerTick)
    playerTick = null
  }
  if (dvrTimer) {
    clearInterval(dvrTimer)
    dvrTimer = null
  }
  if (osdTimer) {
    clearTimeout(osdTimer)
    osdTimer = null
  }
  destroyPlayer()
  unsubscribeRemote?.()
  unsubscribeRemote = null
  window.removeEventListener(LIVE_REMOTE_DISABLE_EVENT, onDisableChanged)
  window.removeEventListener('keydown', onKeydown)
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
  // 回看感知的重载：回放中重载 = 用当前线路重新渲染同一节目，否则重载直播流
  reloadCurrent: () => loadCurrentTarget(true),
  toggleTab: () => {
    activeTab.value = activeTab.value === 'epg' ? 'channels' : 'epg'
  },
  // S4：CHANNEL_UP/DOWN 硬件键步进换台（TV 壳层消费；UP=下一台，DOWN=上一台）
  stepChannel: (dir: 1 | -1) => stepChannel(dir),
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

        <!-- 切台 OSD（批次 F）：2.5s 自动消失 -->
        <transition name="osd-fade">
          <div v-if="osdText" class="channel-osd">{{ osdText }}</div>
        </transition>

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

    <!-- DVR 直播窗口回看提示（桌面专属：原生控制条可拖，这里补可发现性 + 一键回直播） -->
    <div v-if="showDvrRow" class="dvr-row">
      <span class="dvr-hint" :class="{ behind: dvrBehindSeconds > 15 }">
        <template v-if="dvrBehindSeconds > 15">落后直播 {{ dvrBehindText() }} · 控制条可往回拖</template>
        <template v-else>直播中 · 窗口可回看约 {{ dvrMinutes }} 分钟（视频控制条拖动）</template>
      </span>
      <button v-if="dvrBehindSeconds > 15" class="back-live-btn" data-tv-focus @click="seekDvrToLive">
        回到直播
      </button>
    </div>

    <!-- 信息条 -->
    <div class="info-bar">
      <span v-if="replayProgram" class="live-badge replay-badge"><span class="live-dot"></span>回放</span>
      <span v-else class="live-badge"><span class="live-dot"></span>直播</span>
      <span class="info-name">{{ channelName }}</span>
      <span v-if="replayProgram" class="info-replay-title">
        {{ replayProgram.title }}（{{ formatTime(replayProgram.start) }}-{{ formatTime(replayProgram.end) }}）
      </span>
      <span v-if="routeIndex > 0" class="info-route">线路{{ routeIndex + 1 }}</span>
      <span class="info-spacer" />
      <button
        v-if="replayProgram && !syncDisableControls"
        class="back-live-btn"
        data-tv-focus
        @click="backToLive"
      >
        回到直播
      </button>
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
          past: isPastProgram(p),
          'past-locked': isPastProgram(p) && !canReplay,
          replayable: isPastProgram(p) && canReplay,
          replaying: isReplayTarget(p),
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
        <span v-else-if="isReplayTarget(p)" class="epg-now-badge replaying-badge">⟲ 回放中</span>
        <span v-else-if="isPastProgram(p) && canReplay" class="epg-replay-badge">⟲ 回看</span>
        <span
          v-else-if="isPastProgram(p)"
          class="epg-vod-badge"
          title="在点播源搜索这期节目"
          data-tv-focus
          @click.stop="searchProgramOnDemand(p)"
        >搜点播</span>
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

/* 切台 OSD（批次 F）：右上角浮现 2.5s，pointer-events 穿透不挡控制条 */
.channel-osd {
  position: absolute;
  top: 56px;
  right: 18px;
  z-index: 12;
  max-width: 60%;
  padding: 6px 14px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.72);
  color: rgba(255, 255, 255, 0.92);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  backdrop-filter: blur(6px);
  pointer-events: none;
}
.osd-fade-enter-active, .osd-fade-leave-active { transition: opacity 0.25s, transform 0.25s; }
.osd-fade-enter-from, .osd-fade-leave-to { opacity: 0; transform: translateY(-6px); }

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
.info-name {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.info-route {
  font-size: 11px;
  color: var(--accent);
  background: var(--accent-bg);
  padding: 2px 8px;
  border-radius: 999px;
}
.info-spacer { flex: 1; }
.info-group { font-size: 12px; color: var(--text-muted); }
.replay-badge {
  background: rgba(245, 158, 11, 0.15);
  color: #f59e0b;
}
.replay-badge .live-dot {
  background: #f59e0b;
  animation: none;
}
.info-replay-title {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 360px;
}
.back-live-btn {
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}
.back-live-btn:hover, .back-live-btn.tv-focused {
  border-color: var(--accent);
  color: var(--accent);
}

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
/* 过去节目：置灰。源声明了 catchup（replayable）保留点击/焦点做回看；
   否则 past-locked 锁定（焦点引擎过滤 pointerEvents:none）+ 点击不响应 */
.epg-item.past {
  opacity: 0.45;
}
.epg-item.past.past-locked {
  pointer-events: none;
}
.epg-item.past.replayable {
  opacity: 0.75;
}
.epg-item.replaying {
  background: var(--accent-bg);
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
.replaying-badge { color: #f59e0b; }
.epg-replay-badge {
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  flex-shrink: 0;
}
/* 搜点播：past-locked 的父级 pointer-events:none 不影响显式恢复的子级，
   焦点引擎也因此跳过锁定父级、仍可聚焦本徽标 */
.epg-vod-badge {
  font-size: 10px;
  color: var(--text-secondary);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 2px 8px;
  flex-shrink: 0;
  cursor: pointer;
  pointer-events: auto;
  transition: all 0.12s;
}
.epg-vod-badge:hover, .epg-vod-badge.tv-focused {
  color: var(--accent);
  border-color: var(--accent);
}

.dvr-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 2px;
}
.dvr-hint {
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.dvr-hint.behind { color: #f59e0b; }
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