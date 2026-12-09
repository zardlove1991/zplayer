<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { DPlayerOptions } from 'dplayer'
import md5 from 'md5'
import {
  NBreadcrumb,
  NBreadcrumbItem,
  NButton,
  NCollapse,
  NCollapseItem,
  NDescriptions,
  NDescriptionsItem,
  NIcon,
  NRadioButton,
  NRadioGroup,
  NScrollbar,
  NSwitch,
  NTag,
  useMessage,
} from 'naive-ui'
import {
  Home,
  Videocam,
  FilmOutline,
  Heart,
  HeartOutline,
  ListOutline,
  ShareSocialOutline,
  CloudDownloadOutline,
  SwapVerticalOutline,
  PlayOutline,
  InformationCircleOutline,
  ChevronBack,
  ChevronForward,
} from '@vicons/ionicons5'
import { useHistoryStore } from '@zplayer/shared/video'
import { usePlayerStore } from '@zplayer/shared/video'
import { qualityLabel, useVideoQualityStore } from '@zplayer/shared/video'
import { getAppPlatform, getAppPlatformFeatures } from '@zplayer/app-core/platform/context'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { useIntroSkip } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { useFavoriteStore } from '@zplayer/shared/video'
import { isSourceSearchDisabled } from '@zplayer/shared/video'
import { useSiteHealthStore } from '@/stores/site-health'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { scheduleDataSync } from '@/utils/webdav'
import { proxyUrl, proxyResourceUrl } from '@/api/http'
import { getDesktopPlatform } from '@/platform/current'
import { useFilm, useSourceSwitch, type SourceSwitchCandidate, type CandidateMeasure } from '@zplayer/shared/video'
import type { WatermarkRegion } from '@zplayer/shared/video'
import { parseEpisodeUrl, usePlaybackSourceResolver } from '@/composables/usePlaybackSource'
import { useVideoMiniPlayerStore } from '@/stores/video-mini-player'
import { createAdStripLoader } from '@zplayer/app-core/utils/ad-strip-loader'
import { embyReportProgress, endEmbyPlayback } from '@zplayer/shared/emby'
import { createDPlayerLoader, looksLikeHls } from '@zplayer/app-core/utils/createDPlayerLoader'
import { usePlaybackRecovery } from '@zplayer/app-core/composables/usePlaybackRecovery'
import { bindPlaybackQuality } from '@/utils/quality-probe'
import { CANCELLED_REASON, deriveEpisodeKey, useVideoCache, useVideoCacheStore } from '@zplayer/shared/video-cache'
import { usePlaySync } from '@/composables/usePlaySync'
import { applyDanmakuShield, createDanmakuClient, mergeDuplicateDanmakus } from '@zplayer/shared/danmaku'
import type { DanmakuItem } from '@zplayer/shared/danmaku'
import { extractDanmakuTracks, extractVariantUrls } from '@zplayer/shared/m3u8'
import { parseBilibiliDanmakuXml } from '@zplayer/shared/m3u8/bilibili-xml'
import { makeDPlayerBackend } from '@/utils/danmaku-backend'
import type { PlayState } from '@zplayer/shared/watch-room'
import { useSubtitle } from '@/subtitle/useSubtitle'
import { usePlaybackTimeline } from '@/composables/usePlaybackTimeline'
import SubtitleSearchModal from '@/components/SubtitleSearchModal.vue'
import TorrentAddModal from '@/components/TorrentAddModal.vue'
import SourceSwitchModal from '@/components/SourceSwitchModal.vue'
import { useTorrentPlayer } from '@/composables/useTorrentPlayer'
import { usePlayerCapture, type ShareRemoteCommand } from '@/composables/usePlayerCapture'
import { useFrameIdentify, identifySearchQuery } from '@/composables/useFrameIdentify'
import { usePlayerWatermark } from '@/composables/usePlayerWatermark'

// 广告过滤 loader：hls.js 请求 playlist 时即时 strip + URI 重写（见 ad-strip-loader.ts）。
// 播放器走 DPlayer customType（自定义 HLS 驱动），不再走 DPlayer pluginOptions：
// DPlayer 1.27.1 对 pluginOptions.hls 浅合并会丢弃 pLoader，导致广告过滤完全失效。
const adStripLoader = createAdStripLoader()

// 能力开关（全量构建全部 true；极简构建注入 false 隐藏对应入口）
const features = getAppPlatformFeatures()

const route = useRoute()
const router = useRouter()
const historyStore = useHistoryStore()
const playerStore = usePlayerStore()
const siteStore = useSiteStore()
const favoriteStore = useFavoriteStore()
const videoMiniStore = useVideoMiniPlayerStore()
const { getPlayUrl } = useFilm()
const { loadSwitchTarget, searchAlternatives } = useSourceSwitch()
// 批次 E：自动换源链的搜索健康接线（siteFilter + recordHealth）
const healthStore = useSiteHealthStore()
const { recordSearchOutcomes } = useSiteHealth()
const resolvePlaybackSource = usePlaybackSourceResolver()
const message = useMessage()
const cache = useVideoCache()
const cacheStore = useVideoCacheStore()
const introSkip = useIntroSkip()

// === torrent 模式（route.query.torrent 存在时）===
const isTorrent = ref(false)
const showTorrentAdd = ref(false)
let torrentDetach: (() => void) | null = null
async function onTorrentPlay(payload: { infoHash: string, filePath: string }) {
  showTorrentAdd.value = false
  isTorrent.value = true
  loading.value = true
  error.value = ''
  // 种子播放不属于任何 CMS 条目：清 filmId 防 persistProgress/弹幕 id 写进 CMS 历史；
  // 作废 CMS 解析会话 + 清集列表（同深链分支）
  filmId.value = ''
  resolveSession++
  skipSession++
  playUrls.value = []
  playUrlNames.value = []
  currentIndex.value = 0
  const torrentPlayer = useTorrentPlayer()
  torrentDetach = () => torrentPlayer.detach()
  try {
    const url = await torrentPlayer.attach(payload.infoHash, payload.filePath)
    loading.value = false
    await initPlayer(url, 0)
  } catch (e: any) {
    loading.value = false
    error.value = e?.message || '磁力任务不可用'
  }
}

// === 外挂字幕（desktop 专属，设计：FEATURE-SUBTITLE-TORRENT-DESKTOP-DESIGN.md §一）===
const subtitle = useSubtitle({
  getPlayerContainer: () => playerContainer.value,
  notify: (msg) => message.info(msg),
})
const showSubtitleSearch = ref(false)
const showSubtitleMenu = ref(false)
function onSubtitleLoad(files: { name: string, bytes: Uint8Array }[]) {
  subtitle.loadDownloaded(files)
  showSubtitleSearch.value = false
}
// 字幕延迟统一入口（快捷键与弹出菜单共用）
function adjustSubtitleDelay(delta: number) {
  const next = Math.max(-30000, Math.min(30000, playerStore.subtitleDelayMs + delta))
  playerStore.subtitleDelayMs = next
  message.info(`字幕延迟 ${next >= 0 ? '+' : ''}${next}ms`)
}
// 字幕延迟快捷键：[ 延后 -500ms，] 延后 +500ms（写入 store 持久化）。
// 播放页快捷键层（2026-09-29 第二档小件）：Space 播放/暂停、←/→ ±10s、
// ↑/↓ 音量 ±10%、F 全屏、S 截图（canvas 下载）、P 画中画。
function onSubtitleHotkey(e: KeyboardEvent) {
  // Esc 收起 DPlayer 弹幕输入条：DPlayer 原生退出途径只有「发送成功」和「点视频遮罩」两种，
  // 输入条打开期间常规控件（播放/暂停/进度条等）被 .dplayer-controller-comment 整体隐藏
  if (e.key === 'Escape' && isDanmakuInputOpen()) {
    closeDanmakuInput()
    return
  }
  if (e.key !== '[' && e.key !== ']') {
    handlePlayerHotkey(e)
    return
  }
  // 输入框（弹幕发送框/搜索框）内打字不触发
  const t = e.target as HTMLElement | null
  if (e.isComposing || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable))) return
  adjustSubtitleDelay(e.key === ']' ? 500 : -500)
}

function hotkeyGuard(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  return e.isComposing || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) || !videoEl.value
}

// ─── AB 循环 / OP·片尾计划 / timeupdate 七段管线：见 composables/usePlaybackTimeline.ts ───

// ─── 逐帧步进（, 后退 / . 前进，按 30fps 假设 1/30s）───
function stepFrame(dir: 1 | -1) {
  const video = videoEl.value
  if (!video) return
  if (!video.paused) video.pause()
  video.currentTime = Math.min(video.duration || Infinity, Math.max(0, video.currentTime + dir / 30))
}

function handlePlayerHotkey(e: KeyboardEvent) {
  if (hotkeyGuard(e)) return
  const video = videoEl.value!
  switch (e.key) {
    case ' ':
      e.preventDefault()
      video.paused ? void video.play() : video.pause()
      break
    case 'ArrowLeft':
      e.preventDefault()
      video.currentTime = Math.max(0, video.currentTime - 10)
      break
    case 'ArrowRight':
      e.preventDefault()
      video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 10)
      break
    case 'ArrowUp':
      e.preventDefault()
      video.volume = Math.min(1, video.volume + 0.1)
      break
    case 'ArrowDown':
      e.preventDefault()
      video.volume = Math.max(0, video.volume - 0.1)
      break
    case 'f':
    case 'F': {
      e.preventDefault()
      if (document.fullscreenElement) void document.exitFullscreen()
      else void playerContainer.value?.requestFullscreen?.()
      break
    }
    case 's':
    case 'S':
      e.preventDefault()
      screenshotVideo()
      break
    case 'p':
    case 'P':
      e.preventDefault()
      void togglePiP()
      break
    case 'a':
    case 'A':
      e.preventDefault()
      abLoopToggle()
      break
    case 'g':
    case 'G':
      e.preventDefault()
      toggleGifRecord()
      break
    case 'r':
    case 'R':
      e.preventDefault()
      toggleVideoRecord()
      break
    case ',':
      e.preventDefault()
      stepFrame(-1)
      break
    case '.':
      e.preventDefault()
      stepFrame(1)
      break
    default:
      break
  }
}

// ─── 截图/GIF/录屏/分享面板/海报：唯一编排在 composables/usePlayerCapture.ts ───

// ─── 缓存此集按钮（DPlayer 控制栏）：图标随缓存状态切换，气泡文案带下载进度 ───
const CACHE_ICONS = {
  // 下载（箭头 + 底托）
  download: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M11 4h2v8.2l3.6-3.6L18 10l-6 6-6-6 1.4-1.4L11 12.2V4z"/><path d="M5 18h14v2H5z"/></svg>',
  // 暂停（下载中，点击=暂停）
  pause: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M8 5h3v14H8zM13 5h3v14h-3z"/></svg>',
  // 对勾（已缓存 / 本地缓存播放）
  check: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>',
}
let cacheBtnEl: HTMLElement | null = null

function injectCacheButton(camare: HTMLElement) {
  if (!features.cache) return
  // torrent 模式无 CMS 源不适用缓存；播放器每次 initPlayer 重建时随接管流程重新注入
  if (isTorrent.value || !camare.parentElement) return
  const btn = camare.cloneNode(true) as HTMLElement
  btn.classList.add('dplayer-cache-icon')
  btn.setAttribute('data-balloon', '缓存此集')
  const content = btn.querySelector('.dplayer-icon-content')
  if (content) content.innerHTML = CACHE_ICONS.download
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onCacheCurrent()
  })
  camare.parentElement.insertBefore(btn, camare.nextSibling)
  cacheBtnEl = btn
  syncCacheButton()
}

/** 缓存状态 → 图标与气泡文案（下载中气泡带百分比） */
function syncCacheButton() {
  const btn = cacheBtnEl
  if (!btn) return
  const e = cacheCurrent.value
  const p = cacheProgress.value
  let icon = CACHE_ICONS.download
  let tip = '缓存此集'
  if (currentSource.value === 'cache') {
    icon = CACHE_ICONS.check
    tip = '本地缓存播放'
  }
  else if (e?.status === 'downloading') {
    icon = CACHE_ICONS.pause
    tip = p ? `下载中 ${p.percent}%，点击暂停` : '下载中，点击暂停'
  }
  else if (e?.status === 'queued') {
    // queued 时点击走 download() 重入队（clearCancellation 后继续），不是暂停——文案对齐行为
    icon = CACHE_ICONS.download
    tip = '排队中，等待下载'
  }
  else if (e?.status === 'completed') {
    icon = CACHE_ICONS.check
    tip = '已缓存'
  }
  else if (e?.status === 'partial') {
    tip = '未完成，点击继续'
  }
  btn.setAttribute('data-balloon', tip)
  const content = btn.querySelector('.dplayer-icon-content')
  if (content && content.innerHTML !== icon) content.innerHTML = icon
}

/** 画中画切换（浏览器 PiP；不支持的环境静默提示） */
async function togglePiP() {
  const video = videoEl.value
  if (!video) return
  try {
    if ((document as any).pictureInPictureElement) {
      await (document as any).exitPictureInPicture()
    } else if (video.requestPictureInPicture) {
      await video.requestPictureInPicture()
    } else {
      message.info('当前环境不支持画中画')
    }
  } catch (e: any) {
    message.info(`画中画不可用：${e?.message || '未知原因'}`)
  }
}

// ─── DLNA 投屏（v1：公网直链可投；本地代理流 127.0.0.1 电视拉不到，按钮禁用）───
const showCastMenu = ref(false)
const castDevices = ref<{ location: string, controlURL: string, friendlyName: string }[]>([])
const castSearching = ref(false)
const castActiveControl = ref('') // 投中设备的 controlURL（投屏中）
const castError = ref('')

// ─── 右上工具组收起/展开（默认收起，只留最右小圆标，减少对画面的遮挡）───
const toolsExpanded = ref(false)

// ─── 一键去水印（烧录在帧里的台标/二维码/字幕组文字：框选区域擦除或模糊遮盖，按站点记忆）───
// 无站点上下文（磁力/直链播放 currentSiteId 为空）共用 _default 档，读写同 key
const watermarkSiteKey = computed(() => siteStore.currentSiteId || '_default')
const watermarkRegions = computed(() => playerStore.watermarkRegionsBySite[watermarkSiteKey.value] ?? [])

function setWatermarkRegions(regions: WatermarkRegion[]) {
  playerStore.watermarkRegionsBySite[watermarkSiteKey.value] = regions
}

function removeWatermarkRegion(index: number) {
  setWatermarkRegions(watermarkRegions.value.filter((_, i) => i !== index))
}

/** 区域列表的人类描述（位置九宫格词 + 宽高占比），弹层里区分多个区域用 */
function describeRegion(region: WatermarkRegion): string {
  const cx = region.x + region.w / 2
  const cy = region.y + region.h / 2
  const hPos = cx < 1 / 3 ? '左' : cx > 2 / 3 ? '右' : '中'
  const vPos = cy < 1 / 3 ? '上' : cy > 2 / 3 ? '下' : '中'
  return `${hPos}${vPos} · 宽${Math.round(region.w * 100)}% 高${Math.round(region.h * 100)}%`
}

const showWatermarkMenu = ref(false)
function toggleWatermarkMenu() {
  showWatermarkMenu.value = !showWatermarkMenu.value
  if (showWatermarkMenu.value) {
    showSubtitleMenu.value = false
    showCastMenu.value = false
  }
}

function startWatermarkSelect() {
  showWatermarkMenu.value = false
  wm.startSelect()
}

function toggleToolsExpanded() {
  toolsExpanded.value = !toolsExpanded.value
  // 收起时连带关掉打开中的弹层，避免菜单悬在收起态的锚点上
  if (!toolsExpanded.value) {
    showSubtitleMenu.value = false
    showCastMenu.value = false
    showWatermarkMenu.value = false
    wm.exitSelect()
  }
}

const castable = computed(() => {
  const url = currentPlayUrl.value
  return !!url && /^https?:\/\//i.test(url) && !url.includes('127.0.0.1') && !url.includes('localhost')
})

async function castSearch() {
  if (castSearching.value) return
  castSearching.value = true
  castError.value = ''
  try {
    const res = await getDesktopPlatform().legacy.invoke<any>('zplayer:dlna:search')
    castDevices.value = res?.devices ?? []
    if (!castDevices.value.length) castError.value = '未发现局域网 DLNA 设备（确认电视/盒子在同一网络且 DLNA 开启）'
  }
  catch (err) {
    // 平台未开放 DLNA（Tauri P2）等桥错误：弹层给明确文案而非静默无反应（审核 I-P0）
    castError.value = err instanceof Error ? err.message : String(err)
  }
  finally {
    castSearching.value = false
  }
}

async function castTo(device: { controlURL: string, friendlyName: string }) {
  castError.value = ''
  try {
    const res = await getDesktopPlatform().legacy.invoke<any>('zplayer:dlna:cast', {
      controlURL: device.controlURL,
      url: currentPlayUrl.value,
      title: decodeURIComponent(filmName.value || 'zplayer'),
    })
    if (res?.ok) {
      castActiveControl.value = device.controlURL
      message.success(`已投屏到「${device.friendlyName}」`)
    } else {
      castError.value = res?.error || '投屏失败'
    }
  } catch (e: any) {
    castError.value = e?.message || '投屏失败'
  }
}

async function castControl(action: 'Play' | 'Pause' | 'Stop') {
  if (!castActiveControl.value) return
  const video = videoEl.value
  const res = await getDesktopPlatform().legacy.invoke<any>('zplayer:dlna:control', {
    controlURL: castActiveControl.value,
    action,
    positionSeconds: video?.currentTime ?? 0,
  })
  if (res?.ok) {
    if (action === 'Stop') { castActiveControl.value = ''; message.info('已停止投屏') }
  } else {
    message.error(res?.error || '指令失败')
  }
}

function toggleCastMenu() {
  showCastMenu.value = !showCastMenu.value
  if (showCastMenu.value) void castSearch()
}

/** 弹幕输入条是否打开（打开时控制器带 .dplayer-controller-comment，常规控件被隐藏） */
function isDanmakuInputOpen(): boolean {
  return !!playerContainer.value?.querySelector('.dplayer-controller-comment')
}

function closeDanmakuInput() {
  // comment 模块挂在 DPlayer 实例上但官方类型未声明（this.comment = new Comment(this)）
  ;(playerLoader?.player as unknown as { comment?: { hide?: () => void } } | undefined)?.comment?.hide?.()
}

async function onSubtitleDrop(e: DragEvent) {
  const file = e.dataTransfer?.files?.[0]
  if (!file) return
  await subtitle.loadFromFile(file)
}
const currentSource = ref<'cache' | 'online'>('online')
const cacheBusy = ref(false)

// === 路由参数 ===
const filmId = ref('')
const filmName = ref('')
const filmPic = ref('')
/** 片年份（?year= query）：换源面板打分用，翻拍同名区分 */
const filmYear = ref('')
const playFlag = ref('')
const playUrls = ref<string[]>([])
const playUrlNames = ref<string[]>([])
const currentIndex = ref(0)
const currentPlayUrl = ref('')
const currentPlaybackUrl = ref('')

// === 收藏（详情页同款口径：按 (id, siteId) 切换；torrent 模式清了 filmId 自然隐藏）===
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
  scheduleDataSync()
}

// === 播放器状态 ===
const loading = ref(true)
const error = ref('')
const showEpisodes = ref(false)
const episodesRendered = ref(false)
const epListRef = ref<HTMLDivElement | null>(null)
/** 播放列表面板根（窄屏「选集 / 全部」滚到面板用；epListRef 是行区滚动容器，不是面板） */
const epPanelRef = ref<HTMLElement | null>(null)
const episodeScrollTargetIndex = ref(-1)
const playerContainer = ref<HTMLDivElement | null>(null)
const videoEl = ref<HTMLVideoElement | null>(null)
let playerLoader: Awaited<ReturnType<typeof createDPlayerLoader>> | null = null
// 当前加载器对应的集号：切集解析失败时旧播放器未销毁，videoEl.currentTime 仍是上一集的，
// retry/换源取「已看位置」前必须校验一致（否则连播失败会把新集 seek 到上一集片尾 → 连环跳集）
let playerEpisodeIndex = -1
let skipSession = 0
let resolveSession = 0
let isPageActive = true
const playerReady = ref(true)

// === 音量记忆（批次 A4）===
// 音量变更来源：方向键上下、DPlayer 音量条、手机遥控 volume 命令、系统媒体键——
// 全部落到 video.volume。节流写回 store（拖动音量条会连发 volumechange）。
//
// DPlayer 1.27.1 的恢复机制坑（min.js 实证）：构造时 Settings.init 读
// localStorage['dplayer-volume']，**存在即覆盖 options.volume**——只注入 option
// 在有存量 key 时根本不生效；且方向键/遥控改的是 video.volume，不经过 DPlayer 的
// volume() 持久化路径。因此 store 为唯一事实源，DPlayer 的 key 当作它的恢复机制
// 来播种/镜像（MiniVideoPlayer 也读这个 key，见其 :86 注释）。
let volumePersistTimer: ReturnType<typeof setTimeout> | null = null
const volumeBound = new WeakSet<HTMLVideoElement>()

// 画质实测回写（批次 C）：videoHeight 经 loadedmetadata/resize 上报 video-quality store
// （from:'play'，merge 取 max 防 ABR 起播低档低估）；换源后 currentSiteId 已切，ctx 动态取
let qualityDetach: (() => void) | null = null

/** 播种/迁移：老安装 DPlayer key 有值 → 采纳进 store（一次性迁移）；无值 → 用 store 值播种。 */
function seedDPlayerVolume(): void {
  let stored: number | null = null
  try {
    const raw = localStorage.getItem('dplayer-volume')
    if (raw != null) {
      const v = Number.parseFloat(raw)
      if (Number.isFinite(v)) stored = Math.min(1, Math.max(0, v))
    }
  }
  catch { /* localStorage 不可用（罕见），按无值处理 */ }
  if (stored != null && Math.abs(stored - playerStore.volume) > 0.001) {
    playerStore.volume = stored
  }
  else if (stored == null) {
    try { localStorage.setItem('dplayer-volume', String(playerStore.volume)) }
    catch { /* noop */ }
  }
}

/** 立即落盘一次音量（store + DPlayer key 镜像）；防抖未决与 flush 共用同一写法。 */
function writeVolumeNow(video: HTMLVideoElement): void {
  if (!Number.isFinite(video.volume)) return
  const next = Math.min(1, Math.max(0, video.volume))
  if (Math.abs(next - playerStore.volume) > 0.001) playerStore.volume = next
  // 镜像到 DPlayer 的 key：换集/切小窗时它读这个值恢复（不镜像则方向键调的音量丢失）
  try { localStorage.setItem('dplayer-volume', String(next)) }
  catch { /* noop */ }
}

/** flush 待写的音量（destroyPlayer 首行调用）：用户调音量后 400ms 内切集/换集时，
 *  防抖还没落盘——不 flush 的话 seedDPlayerVolume 读到旧值，本集按旧音量播。 */
function flushVolumePersist(): void {
  if (!volumePersistTimer) return
  clearTimeout(volumePersistTimer)
  volumePersistTimer = null
  const video = videoEl.value
  if (video) writeVolumeNow(video)
}

function bindVolumePersistence(video: HTMLVideoElement) {
  if (volumeBound.has(video)) return
  volumeBound.add(video)
  video.addEventListener('volumechange', () => {
    if (volumePersistTimer) clearTimeout(volumePersistTimer)
    volumePersistTimer = setTimeout(() => {
      volumePersistTimer = null
      writeVolumeNow(video)
    }, 400)
  })
}

// === 时间轴管线（AB 循环/OP·片尾计划/七段 timeupdate，候选 7 出壳）===
// seekTime 单例由 composable 持有；resolveAndPlay 写（resetForEpisode）、
// handleRemoteChange 写（远程同步）、retry/换源读、onMetadata 写 startAt。
const timeline = usePlaybackTimeline({
  getVideo: () => videoEl.value,
  getPlayer: () => playerLoader?.player ?? null,
  playerStore,
  introSkip,
  session: () => skipSession,
  filmName: () => filmName.value,
  playerNotice: (msg) => playerLoader?.player.notice(msg),
  // 字幕惰性挂载页面适配：overlay 未挂载则 attach(playerContainer) 再 tick
  ensureSubtitle: (time) => {
    if (!subtitle.overlay.isAttached) {
      const c = playerContainer.value
      if (c) subtitle.overlay.attach(c)
    }
    subtitle.overlay.tick(time)
  },
  persistProgress,
  isTorrent: () => isTorrent.value,
  roomFollower: () => isInRoom.value && !isOwner.value,
  hasNextEpisode: () => currentIndex.value < playUrls.value.length - 1,
  gotoNextEpisode: () => switchEpisode(currentIndex.value + 1),
  notify: (msg, kind) => message[kind](msg),
})
const {
  abLoop,
  seekTime,
  showQuickSkip,
  showOutroSkip,
  abLoopToggle,
  markIntroFromCurrent,
  markOutroFromCurrent,
  quickSkip,
  skipOutro,
} = timeline

// === capture 簇（截图/GIF/录屏/分享面板/海报 + DPlayer 工具栏注入，候选 7 出壳）===
// 缓存按钮（video-cache 域）留页面，经 extendToolbar 钩子挂进同一条 clone 链（cache 先 poster 后）。
// 一键去水印：显示层擦除（默认）/模糊覆盖（换集 DPlayer 整树重建后由 initPlayer 重新 attach）
const wm = usePlayerWatermark({
  regions: () => watermarkRegions.value,
  setRegions: setWatermarkRegions,
  patchMode: () => playerStore.watermarkPatchMode,
  notify: msg => message.info(msg),
})
const wmSelecting = wm.selecting
const capture = usePlayerCapture({
  getVideo: () => videoEl.value,
  getPlayer: () => playerLoader?.player ?? null,
  session: () => skipSession,
  filmId: () => filmId.value,
  filmName: () => filmName.value,
  filmPic: () => filmPic.value,
  episodeIndex: () => currentIndex.value,
  episodeCount: () => playUrls.value.length,
  playUrl: () => currentPlayUrl.value,
  siteName: () => siteStore.currentSite?.name || '',
  // 集数 url 必须经 parseEpisodeUrl 拆「第N集$url」复合串（CMS MAC 格式集名在 $ 前）——
  // 直接用 playUrls 原始串做 http 过滤会把全部集数滤成空，主进程收到空列表拒绝分享
  // index = playUrls 原始位次，供 usePlayerCapture 把 currentIndex 映射到过滤后列表
  shareEpisodes: () => playUrls.value
    .map((raw, i) => ({ name: getEpisodeName(i), url: parseEpisodeUrl(raw, i).url, index: i }))
    .filter(ep => /^https?:\/\//i.test(ep.url)), // 非 http 集（本地/磁力混播）直接不进分享
  // 手机点播解析闭包上下文：resolver 按 epIndex 直取本页集列表并走 resolvePlaybackSource 链
  // （海报墙分享桥全局监听 onShareResolve，按 shareId 分派；本页不再自订 onShareResolve）
  shareResolveContext: () => ({
    siteId: siteStore.currentSiteId || '',
    videoId: filmId.value,
    playFlag: playFlag.value,
  }),
  // 手机遥控命令执行器（/remote 页 → /api/remote → 分享桥分发到这里）：状态快照/传输/音量/
  // 换集/进度回写/投 DLNA 全部操作本页播放器实例；进度写回复用 persistProgress。
  // 位次映射：手机侧 ep 是过滤后列表（仅 http 集）的位次，本页 playUrls 是原始列表——
  // 换集/回写必须经 shareEpisodes 映射回原始位次（混播列表错位同 currentIndex 规约）
  shareCommandHandler: async (cmd: ShareRemoteCommand) => {
    const video = videoEl.value
    const shareEps = shareEpisodesRaw()
    const origIndexOf = (filteredIdx: number) => shareEps[filteredIdx]?.index
    const filteredNow = shareEps.findIndex(e => e.index === currentIndex.value) // 桌面当前集 → 过滤位次（回执口径）
    if (!video) return { playing: false, currentTime: 0, duration: 0, volume: 1, episodeIndex: filteredNow, episodeCount: shareEps.length, episodeName: getEpisodeName(currentIndex.value) }
    if (cmd.type === 'state') {
      // 空转：只回状态
    }
    else if (cmd.type === 'toggle') {
      if (video.paused) await video.play().catch(() => {})
      else video.pause()
    }
    else if (cmd.type === 'seek' && Number.isFinite(video.duration)) {
      video.currentTime = Math.min(Math.max(cmd.value || 0, 0), video.duration)
    }
    else if (cmd.type === 'seekBy') {
      video.currentTime = Math.max(0, video.currentTime + (cmd.value || 0))
    }
    else if (cmd.type === 'volume') {
      video.volume = Math.min(Math.max(cmd.value ?? 1, 0), 1)
    }
    else if (cmd.type === 'episode') {
      const filtered = cmd.value || 0
      const target = origIndexOf(filtered)
      if (target === undefined || target === currentIndex.value) {
        // 越界或就是当前集：直接回当前状态
      }
      else if (target >= 0 && target < playUrls.value.length) {
        switchEpisode(target)
        // 换集是异步解析链，状态轮询几拍后自然对齐；此处先回切换后上下文
        return {
          playing: true, currentTime: 0, duration: 0, volume: video.volume,
          episodeIndex: filtered, episodeCount: shareEps.length, episodeName: getEpisodeName(target),
        }
      }
    }
    else if (cmd.type === 'progress') {
      // 手机观看进度写回桌面播放历史（与本地观看同一张历史表）：
      // ep 必须映射回原始位次——按桌面 currentIndex 写会污染桌面正在看的集
      const orig = origIndexOf(cmd.ep || 0)
      if (filmId.value && orig !== undefined && (cmd.t || 0) > 0) {
        persistProgressAt(orig, cmd.t || 0, cmd.dur || 0)
      }
      return // fire-and-forget：回执被服务端丢弃
    }
    else if (cmd.type === 'dlna-search') {
      const res = (await getDesktopPlatform().legacy.invoke('zplayer:dlna:search')) as { ok: boolean, devices?: Array<{ friendlyName?: string, controlURL: string }> }
      return {
        playing: !video.paused, currentTime: video.currentTime, duration: video.duration, volume: video.volume,
        episodeIndex: filteredNow, episodeCount: shareEps.length, episodeName: getEpisodeName(currentIndex.value),
        devices: (res.devices || []).map(d => ({ name: d.friendlyName || 'DLNA 设备', controlURL: d.controlURL })),
      }
    }
    else if (cmd.type === 'dlna-cast') {
      // 手机选中的是列表位次：从最近一次 search 缓存取 controlURL 投当前集在线地址
      const res = (await getDesktopPlatform().legacy.invoke('zplayer:dlna:search')) as { ok: boolean, devices?: Array<{ friendlyName?: string, controlURL: string }> }
      const dev = (res.devices || [])[cmd.value || 0]
      if (!dev?.controlURL) throw new Error('设备不存在，请重新搜索')
      const cast = (await getDesktopPlatform().legacy.invoke('zplayer:dlna:cast', {
        controlURL: dev.controlURL,
        url: currentPlayUrl.value,
        title: `${filmName.value} · ${getEpisodeName(currentIndex.value)}`,
      })) as { ok: boolean, error?: string }
      if (!cast?.ok) throw new Error(cast?.error || '投屏失败')
      message.success('已投到电视')
    }
    return {
      playing: !video.paused, currentTime: video.currentTime, duration: video.duration, volume: video.volume,
      episodeIndex: filteredNow, episodeCount: shareEps.length, episodeName: getEpisodeName(currentIndex.value),
    }
  },
  notify: (kind, msg) => message[kind](msg),
  notifyLoading: msg => message.loading(msg, { duration: 0 }),
  extendToolbar: camare => injectCacheButton(camare),
  // 截图/GIF 同步去水印（与显示层同一份归一化区域 + 同一处理方式；录制成片保持原始画面）
  watermarkRegions: () => watermarkRegions.value,
  watermarkPatchMode: () => playerStore.watermarkPatchMode,
})
const {
  gifStatus,
  recStatus,
  sharePanel,
  screenshotVideo,
  toggleGifRecord,
  toggleVideoRecord,
  openPosterShare,
  sharePanelToWeixin,
  saveShareFile,
  closeSharePanel,
  panelShareBytes,
} = capture

// === 截图识片（批次 G）：编排唯一在 useFrameIdentify，此处只接面板 ===
const identify = useFrameIdentify()
async function identifyPanelImage(): Promise<void> {
  const panel = sharePanel.value
  if (!panel) return
  const bytes = await panelShareBytes(panel)
  await identify.identify(bytes)
}
function identifySearch(title: string): void {
  identify.reset()
  closeSharePanel()
  router.push({ path: '/search', query: { q: identifySearchQuery(title) } })
}
watch(sharePanel, p => !p && identify.reset())

// === 派生 ===
const episodes = computed(() => playUrls.value.map((raw, i) => {
  return { index: i, ...parseEpisodeUrl(raw, i) }
}))

// 「已看」角标数据源：该集有 ≥30s 或 ≥80% 完成度的进度记录（阈值在 history store）
const watchedEpIndexes = computed(() => {
  if (!filmId.value) return new Set<number>()
  return historyStore.watchedEpisodeIndexes(filmId.value, siteStore.currentSiteId, playFlag.value)
})

function getEpisodeName(index: number): string {
  return playUrlNames.value[index] || episodes.value[index]?.name || `第${index + 1}集`
}

// 设计稿「已看 68%」：当前集进度百分比（无记录/无时长/已看完不显示）
const currentEpisodePct = computed(() => {
  if (!filmId.value) return null
  const item = historyStore.history.find(h => h.id === filmId.value && h.siteId === siteStore.currentSiteId && h.playFlag === playFlag.value)
  const rec = item?.episodeProgressMap?.[currentIndex.value]
  if (!rec?.duration || rec.duration <= 0) return null
  const pct = Math.round((rec.progress / rec.duration) * 100)
  return pct > 0 && pct < 100 ? pct : null
})

// 选集面板区间分段（与详情页同规则：>50 集按 50 一段；侧栏 300px 内 chips ≤8 / 步进器 >8）
const EP_RANGE_SIZE = 50
const episodeRanges = computed(() => {
  const len = episodes.value.length
  if (len <= EP_RANGE_SIZE) return [] as Array<{ start: number, end: number }>
  const ranges: Array<{ start: number, end: number }> = []
  for (let i = 0; i < len; i += EP_RANGE_SIZE) {
    ranges.push({ start: i, end: Math.min(i + EP_RANGE_SIZE, len) - 1 })
  }
  return ranges
})
const activeRangeIndex = ref(0)
watch(() => episodeRanges.value.length, (n) => {
  if (activeRangeIndex.value >= n) activeRangeIndex.value = 0
})
const useRangeStepper = computed(() => episodeRanges.value.length > 8)
const currentRangeLabel = computed(() => {
  const r = episodeRanges.value[activeRangeIndex.value]
  return r ? `${r.start + 1}–${r.end + 1}` : ''
})

// 播放列表面板筛选 / 排序（设计稿 Panel Tabs + 排序按钮）：长剧里「已看 / 未看」是最高频的两种诉求
type EpisodeFilter = 'all' | 'watched' | 'unwatched'
const episodeTabs: ReadonlyArray<{ key: EpisodeFilter, label: string }> = [
  { key: 'all', label: '选集' },
  { key: 'watched', label: '已看' },
  { key: 'unwatched', label: '未看' },
]
const episodeFilter = ref<EpisodeFilter>('all')
const episodeSortDesc = ref(false)
const filteredEpisodes = computed(() => {
  const base = episodes.value
  if (episodeFilter.value === 'watched') return base.filter(ep => episodeWatched(ep.index))
  if (episodeFilter.value === 'unwatched') return base.filter(ep => !episodeWatched(ep.index))
  return base
})
// 区间分段只对「全部」生效：筛选后下标集变了，按原区间切片会切出错位的结果
const displayedEpisodes = computed(() => {
  const list = filteredEpisodes.value
  const range = episodeFilter.value === 'all' ? episodeRanges.value[activeRangeIndex.value] : undefined
  const slice = range ? list.slice(range.start, range.end + 1) : list
  return episodeSortDesc.value ? slice.slice().reverse() : slice
})
/** 当前集所在区间对齐：切集/连播跨段时列表自动跟着翻段 */
function setRangeFor(index: number) {
  if (!episodeRanges.value.length) return
  const idx = episodeRanges.value.findIndex(r => index >= r.start && index <= r.end)
  if (idx >= 0) activeRangeIndex.value = idx
}

// 用户主动切区间 / tab / 排序：行区沿用旧的 scrollTop 会落在新内容的中间（一段 50 行 ≈ 2700px），
// 一律回到顶部。（跟集切段走 setRangeFor + scrollCurrentEpisodeIntoView，不复位）
function resetEpisodePanelScroll() {
  nextTick(() => epListRef.value?.scrollTo({ top: 0 }))
}
/** 分段筛选（n-radio-group 受控）：只认白名单里的三个值，避免组件回传 string 污染窄类型 */
function onEpisodeFilterUpdate(value: unknown) {
  if (value !== 'all' && value !== 'watched' && value !== 'unwatched') return
  if (episodeFilter.value === value) return
  episodeFilter.value = value
  resetEpisodePanelScroll()
}
function selectRange(index: number) {
  if (index < 0 || index >= episodeRanges.value.length || index === activeRangeIndex.value) return
  activeRangeIndex.value = index
  resetEpisodePanelScroll()
}
function toggleEpisodeSort() {
  episodeSortDesc.value = !episodeSortDesc.value
  resetEpisodePanelScroll()
}

// 顶栏面包屑（topBarNavigation 缝）：首页 / 片名(→详情) / 第N集
watch([filmName, currentIndex, filmId], () => {
  setPageNav({
    title: getEpisodeName(currentIndex.value),
    midTitle: filmName.value,
    midTarget: filmId.value ? `/detail/${filmId.value}` : '',
  })
}, { immediate: true })
onUnmounted(() => clearPageNav())

// === 视频缓存（当前集） ===
function currentEpKey(): string {
  return deriveEpisodeKey({ epIndex: currentIndex.value, playFlag: playFlag.value })
}

function cacheSiteId(): string {
  return siteStore.currentSiteId || ''
}

function cacheCurrentEntry() {
  return cacheStore.lookup(cacheSiteId(), filmId.value, currentEpKey())
}

const cacheCurrent = computed(() => cacheCurrentEntry())

const cacheProgress = computed(() => {
  const e = cacheCurrent.value
  if (!e || e.status !== 'downloading') return null
  const total = e.segmentCount || 0
  const done = e.downloadedSegments || 0
  if (total === 0) return null
  return {
    percent: Math.min(100, Math.floor((done / total) * 100)),
    done,
    total,
    bytes: e.cachedBytes,
  }
})

// 缓存状态变化同步到控制栏图标按钮（图标/气泡文案），必须在 cacheProgress 声明之后注册
watch([cacheCurrent, cacheProgress, currentSource], syncCacheButton)

async function onCacheCurrent() {
  const rawUrl = playUrls.value[currentIndex.value]
  if (!rawUrl || cacheBusy.value) return
  const entry = cacheCurrent.value
  if (entry?.status === 'downloading') {
    cache.cancel(cacheSiteId(), filmId.value, currentEpKey())
    message.info('已暂停下载，可稍后继续')
    return
  }
  if (entry?.status === 'completed') {
    message.info('该集已缓存')
    return
  }

  cacheBusy.value = true
  try {
    const { url: urlPart } = parseEpisodeUrl(rawUrl)
    let finalPlayUrl = urlPart
    if (!/\.(?:m3u8|mp4|flv|mkv|webm)/.test(urlPart) && siteStore.currentSite) {
      const results = await getPlayUrl(playFlag.value, urlPart)
      if (results.length) finalPlayUrl = results[0].url
    }
    const result = await cache.download({
      siteId: cacheSiteId(),
      videoId: filmId.value,
      videoName: filmName.value,
      epIndex: currentIndex.value,
      epName: getEpisodeName(currentIndex.value),
      epKey: currentEpKey(),
      playFlag: playFlag.value,
      playUrl: finalPlayUrl,
      pic: filmPic.value,
    })
    if (result.ok) message.success('已加入下载')
    else if (result.reason !== CANCELLED_REASON) message.error(result.reason)
  }
  finally {
    cacheBusy.value = false
  }
}

// === 初始化 ===
onMounted(() => {
  // 解析路由参数
  filmId.value = (route.query.id as string) || (route.params.id as string) || ''
  filmName.value = decodeURIComponent((route.query.name as string) || '')
  filmPic.value = decodeURIComponent((route.query.pic as string) || '')
  // 年份：换源面板同名翻拍区分用（scoreVideoMatch +15）；历史页/小窗等入口没带时缺省不加分
  filmYear.value = decodeURIComponent((route.query.year as string) || '')
  playFlag.value = decodeURIComponent((route.query.flag as string) || '')
  currentIndex.value = Number(route.query.index || 0)

  const rawUrls = (route.query.urls as string) || ''
  try {
    const raw = JSON.parse(decodeURIComponent(rawUrls || '[]'))
    playUrls.value = raw
    playUrlNames.value = raw.map((u: string) => {
      const parts = u.split('$')
      return parts.length > 1 ? parts[0] : ''
    })
  } catch { playUrls.value = [] }

  if (playUrls.value.length) {
    const saved = historyStore.getProgress(filmId.value, siteStore.currentSiteId, playFlag.value, currentIndex.value)
    resolveAndPlay(currentIndex.value, saved > 5 ? saved : 0)
  } else {
    error.value = '没有播放地址'
    loading.value = false
  }
})

onMounted(() => {
  window.addEventListener('keydown', onSubtitleHotkey)
  // 退出兜底：Cmd+Q/关机时主进程只清子进程服务（before-quit/will-quit），WebContents 直接
  // 销毁，Vue 组件树不拆卸——onUnmounted 的 saveProgress 不执行，进度只能靠 5s 节流
  // （丢最近 ≤5s）。beforeunload 在文档卸载期仍可跑同步代码，localStorage.setItem 同步落盘，
  // 把退出丢进度压到 ≈0（kill -9 除外）。
  window.addEventListener('beforeunload', saveProgress)

  // === torrent 分支（route.query.torrent + file）：跳过 CMS 解析链，直连本地流服务 ===
  const torrentHash = route.query.torrent as string | undefined
  // vue-router 已对 query 值解码一次，这里不要再 decodeURIComponent（文件名含 % 会炸/串文件）
  const torrentFile = (route.query.file as string) || ''
  if (torrentHash) {
    isTorrent.value = true
    loading.value = true
    error.value = '' // 深链模式第一个 onMounted 必设「没有播放地址」，torrent 分支要清掉
    // 作废进行中的 CMS 解析会话 + 清 CMS 集列表（防迟到解析顶掉磁力流 / ended 拉回 CMS 下一集）
    resolveSession++
    skipSession++
    playUrls.value = []
    playUrlNames.value = []
    currentIndex.value = 0
    const torrentPlayer = useTorrentPlayer()
    torrentDetach = () => torrentPlayer.detach()
    torrentPlayer.attach(torrentHash, torrentFile)
      .then((url) => {
        loading.value = false
        return initPlayer(url, 0)
      })
      .catch((e) => {
        loading.value = false
        error.value = e?.message || '磁力任务不可用'
      })
  }
})

onUnmounted(() => {
  isPageActive = false
  resolveSession++
  // 作废在飞的 createDPlayerLoader：卸载后返回的实例走 initPlayer 的 await 窗口守卫就地销毁，
  // 不再向游离 DOM 挂 DPlayer
  skipSession++
  saveProgress()
  // Emby 源：结束回报（Stopped + 清会话，服务端标记「已看/继续观看」）
  endEmbyPlayback(videoEl.value?.currentTime)
  scheduleDataSync()
  handoffToMiniPlayer()
  window.removeEventListener('keydown', onSubtitleHotkey)
  window.removeEventListener('beforeunload', saveProgress)
  destroyPlayer({ silent: true })
  torrentDetach?.()
})

/**
 * 卸载时把当前播放会话交接给全局小窗（MiniVideoPlayer），实现切页不中断。
 * 只在视频真正就绪时交接（已加载出播放地址、无错误），避免秒进秒退也弹小窗。
 */
function handoffToMiniPlayer() {
  const video = videoEl.value
  if (!video || !currentPlayUrl.value || error.value || loading.value) return
  const playbackUrl = currentPlaybackUrl.value || currentPlayUrl.value
  // HLS 判定跟随 createDPlayerLoader 的最终决策（isHls）：无扩展名地址会被盲试 HLS，
  // 仅按 URL 后缀猜会把正在播的 HLS 流以 video 类型交接给小窗（切页后小窗黑屏）
  const isHlsPlayback = playerLoader?.isHls ?? looksLikeHls(playbackUrl)
  videoMiniStore.start({
    filmId: filmId.value,
    filmName: filmName.value,
    filmPic: filmPic.value,
    playFlag: playFlag.value,
    siteId: siteStore.currentSiteId,
    episodeIndex: currentIndex.value,
    episodeName: getEpisodeName(currentIndex.value),
    playUrls: playUrls.value,
    src: playbackUrl,
    videoType: isHlsPlayback ? 'hls' : 'video',
    currentTime: video.currentTime || 0,
    duration: video.duration || 0,
  })
}

// === 解析播放地址 ===
async function resolveAndPlay(index: number, seek = 0) {
  loading.value = true
  error.value = ''
  timeline.resetForEpisode(seek)

  const ep = episodes.value[index]
  if (!ep) { loading.value = false; return }

  const requestSession = ++resolveSession
  try {
    const source = await resolvePlaybackSource({
      siteId: cacheSiteId(),
      videoId: filmId.value,
      epIndex: index,
      playFlag: playFlag.value,
      rawUrl: ep.url,
    })
    if (!isPageActive || requestSession !== resolveSession || currentIndex.value !== index) return

    // 观影室广播用在线 URL；本机播放可命中缓存 URL。
    currentPlayUrl.value = source.onlineUrl
    currentPlaybackUrl.value = source.playbackUrl
    currentSource.value = source.source
    if (source.source === 'cache') {
      console.log('[cache-play] 命中本地缓存:', source.playbackUrl)
    }
    // 等容器渲染完成（含首帧 onMounted 时的首次渲染）
    await nextTick()
    if (!isPageActive || requestSession !== resolveSession || currentIndex.value !== index) return
    initPlayer(source.playbackUrl, seek)
  } catch (e: any) {
    if (!isPageActive || requestSession !== resolveSession) return
    error.value = e.message || '解析失败'
    loading.value = false
    // 解析失败时旧实例还在播：错误遮罩下漏声，且污染窗口（见 persistProgress 错集守卫）
    // 会持续到用户操作为止——暂停旧实例把窗口关掉；重试链会 destroy 后重建，不受影响
    videoEl.value?.pause()
  }
}

// === 初始化播放（DPlayer + customType 接管 HLS，pLoader 即时过滤广告） ===
// 期 3 抽离：跨端骨架（HLS / customType / options 基础 / 事件分发）下沉到
// createDPlayerLoader；端独有通过 extendOptions / onMetadata / onTimeUpdate /
// onFatalError / onEndedAutoPlayNext / onPlay(onloadedmetadata 第一步已设 playbackRate) 注入。
function currentDanmakuId(): string {
  return md5(`${filmId.value}|${siteStore.currentSiteId || ''}|${playFlag.value}`)
}

/**
 * 弹幕治理管道（批次 B）：屏蔽 → 合并。顺序=被屏蔽内容不计入合并计数（屏蔽优先于展示）。
 * read() 在播放页构造时调用一次——规则/开关在此刻读取，变更对下一次 read（换集/下次进页）
 * 生效，当前正在播的一集不回溯（DPlayer 无重灌弹幕 API，实时回溯属深水区不做）。
 */
function danmakuGovernancePipeline(items: DanmakuItem[]): DanmakuItem[] {
  let out = applyDanmakuShield(items, playerStore.danmakuShieldRules)
  const shielded = items.length - out.length
  if (playerStore.danmakuMergeEnabled) {
    const before = out.length
    out = mergeDuplicateDanmakus(out, { windowSeconds: playerStore.danmakuMergeWindowSeconds })
    if (shielded || out.length !== before) {
      console.log(`[danmaku] 治理管道: 拉取 ${items.length} → 屏蔽 ${shielded} → 合并 ${before} → ${out.length}`)
    }
  }
  else if (shielded) {
    console.log(`[danmaku] 治理管道: 拉取 ${items.length} → 屏蔽 ${shielded}`)
  }
  return out
}

/**
 * 内嵌弹幕拉取 —— 递归跟进 master → variant playlist,最多 3 层,扫出弹幕轨道
 *
 * playlist 结构(ffzy / ly166 等)都是 master → variant 两层:
 *   master.m3u8    →  #EXT-X-STREAM-INF → 2000k/hls/mixed.m3u8 (variant)
 *   variant.m3u8   →  #EXTINF + segment
 * 弹幕 tag 通常在 variant 层,所以必须递归。
 *
 * signal:外层 AbortController 的 signal,超时 / destroy 时 abort,
 *        防止 fetch 卡死阻塞 extendOptions → new DPlayer 构造(视频永远不播)
 */
async function fetchEmbeddedDanmaku(
  playlistUrl: string,
  signal: AbortSignal,
  depth = 0,
): Promise<import('@zplayer/shared/danmaku').DanmakuItem[]> {
  const MAX_DEPTH = 3
  if (depth > MAX_DEPTH) return []

  const res = await fetch(proxyUrl(playlistUrl), { signal })
  if (!res.ok) return []
  const text = await res.text()

  // 1) 先看当前层有没有弹幕轨道
  const danmakuUrls = extractDanmakuTracks(text, playlistUrl)
  if (danmakuUrls.length) {
    const xmlTexts = await Promise.all(
      danmakuUrls.map(u =>
        fetch(proxyUrl(u), { signal })
          .then(r => r.ok ? r.text() : '')
          .catch(() => ''),
      ),
    )
    const entries = xmlTexts.filter(Boolean).flatMap(t => parseBilibiliDanmakuXml(t))
    if (entries.length) return entries
  }

  // 2) 当前层无弹幕 → 看是否 master playlist,跟进 variant 递归
  const variantUrls = extractVariantUrls(text, playlistUrl)
  if (variantUrls.length) {
    for (const variantUrl of variantUrls) {
      const variantEntries = await fetchEmbeddedDanmaku(variantUrl, signal, depth + 1)
      if (variantEntries.length) return variantEntries
    }
  }

  return []
}

async function initPlayer(url: string, seek = 0, retry = 0) {
  const container = playerContainer.value
  if (!container) {
    // 容器尚未挂载（理论上不会，因为模板无条件渲染了）；最多重试 3 次
    if (retry < 3) {
      setTimeout(() => initPlayer(url, seek, retry + 1), 50)
    } else {
      error.value = '播放器初始化失败'
      loading.value = false
    }
    return
  }
  destroyPlayer()
  console.log('[player] initPlayer url=', url.slice(0, 120))
  const session = ++skipSession
  playerEpisodeIndex = currentIndex.value
  timeline.beginEpisode()

  // loader 不直接赋 playerLoader：赋值必须发生在下方 session 守卫之后——
  // 否则挂起更久的迟到实例（如内嵌弹幕 fetch 秒级挂起）返回时会覆盖 B 的活实例
  // 引用并自毁，playerLoader 永久指向残骸，活实例无人销毁。
  let loader: Awaited<ReturnType<typeof createDPlayerLoader>> | null = null
  try {
    loader = await createDPlayerLoader({
      container,
      url,
      seek,
      // desktop:Electron 完整 Chromium 直连,不需要代理
      proxyUrl: u => u,
      adStripLoader,
      // 快捷键层（onSubtitleHotkey → handlePlayerHotkey）已全权接管 Space/方向键,
      // DPlayer 内置 hotkey 必须关:点过播放器后 player.focus=true,两层同按一次空格
      // 会「DPlayer 暂停 → 本层又 play」互相抵消,表现为空格暂停失效
      hotkey: false,
      // desktop 独有:弹幕 + 右键标记片头/片尾
      extendOptions: async (options) => {
        // 音量记忆：先播种 DPlayer 的 localStorage key（它构造时会读并覆盖 options.volume），
        // 再显式注入 option 兜无 key 场景（见 seedDPlayerVolume 注释）
        seedDPlayerVolume()
        options.volume = Math.min(1, Math.max(0, playerStore.volume))
        // DPlayer 内置截图按钮（接管逻辑见 usePlayerCapture.takeoverToolbar）
        options.screenshot = true
        // LunaTV 式标记:右键把当前位置记为片头结束点/片尾开始点(全番生效)
        options.contextmenu = [
          { text: '加载本地字幕…', click: () => subtitle.loadLocal() },
          { text: '在线搜索字幕…', click: () => { showSubtitleSearch.value = true } },
          // 无条件出现（extendOptions 求值时 loadedName 恒空，三元会生成死菜单项）；click 内守卫
          { text: '关闭字幕', click: () => { if (subtitle.loadedName.value) subtitle.dispose() } },
          { text: '标记片头（当前位置）', click: () => markIntroFromCurrent() },
          { text: '标记片尾（当前位置）', click: () => markOutroFromCurrent() },
          // DPlayer 菜单 DOM 只构建一次，文字改不了；录制状态看播放器左上角角标
          { text: '录制 GIF（保存最近 12 秒）', click: () => toggleGifRecord() },
          { text: '录制视频（R 键开关）', click: () => toggleVideoRecord() },
          { text: '去水印…', click: () => { toolsExpanded.value = true; toggleWatermarkMenu() } },
          { text: '分享海报到微信', click: () => openPosterShare() },
        ]
        if (playerStore.danmakuEnabled && !isTorrent.value) {
          const api = playerStore.danmakuApi.trim().replace(/\/v3\/?$/i, '').replace(/\/+$/, '')
          options.danmaku = {
            id: currentDanmakuId(),
            api: api ? `${api}/` : '',
            token: '',
            // maximum 跟 shared/danmaku 的 MAX_PARSE_ENTRIES / MAX_ITEMS_PER_VIDEO 对齐(5000)
            maximum: 5000,
            user: playerStore.danmakuUserId.trim() || '观众',
          }

          // 三级 fallback:内嵌(资源站自带) → 远程(弹弹 play 协议) → 本地(localStorage)
          let danmakuClient: ReturnType<typeof createDanmakuClient> | null = null
          const videoMatchId = currentDanmakuId()

          // 1) 内嵌弹幕(免外部依赖,本机资源站直接有弹幕)
          //    master playlist → variant playlist 递归(最多 3 层),带 5s 超时防卡死 DPlayer 构造
          if (!api) {
            const controller = new AbortController()
            const timeout = setTimeout(() => controller.abort(), 5000)
            try {
              const entries = await fetchEmbeddedDanmaku(url, controller.signal)
              if (entries.length) {
                danmakuClient = createDanmakuClient({
                  kind: 'embedded',
                  matchId: videoMatchId,
                  entries,
                })
                console.log(`[danmaku] embedded: ${entries.length} entries from ${url.slice(0, 60)}...`)
              }
              else {
                console.log('[danmaku] embedded: no tracks found in playlist (master+variant scanned)')
              }
            }
            catch (e) {
              const reason = e instanceof Error && e.name === 'AbortError' ? 'timeout(5s)' : 'error'
              console.warn(`[danmaku] embedded fetch failed (${reason}):`, e)
            }
            finally {
              clearTimeout(timeout)
            }
          }

          // 2) 远程 / 本地(原路径)
          if (!danmakuClient) {
            danmakuClient = createDanmakuClient({
              kind: api ? 'public' : 'local',
              baseUrl: api || undefined,
              storage: window.localStorage,
              fetchImpl: window.fetch.bind(window),
            })
            // 远程:先 match 拿 matchId(纯名称匹配);失败 → fallback 本地用 filmName 作 key
            if (api) {
              const episodeName = getEpisodeName(currentIndex.value)
              const fileName = `${filmName.value} ${episodeName}`.trim()
              const id = await danmakuClient.matchByName(fileName)
              const remoteMatchId = id ?? filmName.value
              options.apiBackend = makeDPlayerBackend(danmakuClient, remoteMatchId, danmakuGovernancePipeline)
            }
            else {
              // 本地:直接用 currentDanmakuId() 作 storage key
              options.apiBackend = makeDPlayerBackend(danmakuClient, videoMatchId, danmakuGovernancePipeline)
            }
            return options
          }

          // 3) 内嵌走完:直接用 matchId = currentDanmakuId()(与 localStorage 体系对齐)
          options.apiBackend = makeDPlayerBackend(danmakuClient, videoMatchId, danmakuGovernancePipeline)
        }
        return options
      },
      // onloadedmetadata(composable 已设 playbackRate)：loading 复位是页面态，plan 装载在时间轴 composable
      onMetadata: ({ video, player }) => {
        loading.value = false
        // 播放页 chrome 的片长 / 画质兜底（torrent 与无 siteId 场景画质 store 不写键）
        videoDuration.value = video.duration || 0
        videoMetaHeight.value = video.videoHeight || 0
        timeline.onMetadata({ video, player, seek })
        // 音量记忆：监听本实例的音量变化（含方向键/遥控/系统媒体键）
        bindVolumePersistence(video)
        // 画质实测：loadedmetadata 时 videoHeight 已就绪，ABR 升档经 resize 追报
        qualityDetach?.()
        qualityDetach = bindPlaybackQuality(video, () => ({ siteId: siteStore.currentSiteId || '', vodId: filmId.value }))
      },
      // ontimeupdate:端独有全部时间相关逻辑（七段管线收编进 usePlaybackTimeline）
      onTimeUpdate: ({ video, player }) => {
        timeline.onTimeUpdate({ video, player })
      },
      onFatalError: (msg) => {
        error.value = msg
        loading.value = false
      },
      // 批次 D 恢复链注入：hls fatal 全部走结构化回调（退避重试/媒体恢复/自动换源决策
      // 在 usePlaybackRecovery），onFatalError 继续服务非 hls 路径（格式不支持/构造失败）
      onHlsError: recovery.onHlsError,
      onHealthy: recovery.onHealthy,
      onPlay: recovery.onPlay,
      // onended 无条件先行:最后一集 / autoPlayNext 关闭时这是进度最后落盘机会
      onEnded: saveProgress,
      onEndedAutoPlayNext: () => {
        // 房间内非房员:不切下一集,让房员继续跟随房主
        if (isInRoom.value && !isOwner.value) return false
        if (isTorrent.value) return false // 种子单文件,无 CMS 下一集可接
        if (playerStore.autoPlayNext && currentIndex.value < playUrls.value.length - 1) {
          switchEpisode(currentIndex.value + 1)
          return true
        }
        return false
      },
      sessionToken: session,
      defaultPlaybackRate: playerStore.defaultPlaybackRate,
    })
  }
  catch (e: unknown) {
    // createDPlayerLoader 在 HLS 不支持 / 格式不支持时 throw,onFatalError 已设 error.value
    // 此处兜底:某些环境 isSupported 检查前已 throw(罕见),防止崩溃
    console.warn('[player] createDPlayerLoader failed:', e)
    return
  }

  // await 窗口守卫:createDPlayerLoader 现在首行动态 import hls/dplayer（必经 await）,
  // 窗口内用户可能已切集/换线路/卸载页面——过期的「本次实例」就地销毁,
  // 防止两个 DPlayer 挂同一 container（DOM 叠加 + 双音频）。
  if (!loader || session !== skipSession) {
    try { loader?.destroy() } catch {}
    return
  }
  playerLoader = loader
  videoEl.value = loader.video
  // 恢复链新会话：旧退避定时器作废、失败计数归零（换集/换源重建 loader 即重置）
  recovery.bindSession()
  // 音量持久化提前绑：onMetadata 之前用户按方向键调的音量会因无监听而丢
  //（bindVolumePersistence 幂等，onMetadata 里的再次绑定被守卫拦掉）
  bindVolumePersistence(loader.video)
  // 去水印覆盖层重放：换集 DPlayer destroy 整树重建，覆盖层已随旧树丢失
  wm.attach(loader.video)
  // 内置相机按钮接本地截图（clone 换节点摘掉 DPlayer 默认「下载 DPlayer.png」回调）
  capture.takeoverToolbar()
}

function destroyPlayer(opts: { silent?: boolean } = {}) {
  // 音量防抖 flush 必须在 videoEl 被清空前（本函数尾部置 null）：换集/换源/卸载
  // 三条路径都经这里，用户刚调的音量不能丢
  flushVolumePersist()
  // 舞台 chrome 的片长/画质读数随播放器会话失效（切集后新会话 metadata 再回填）
  videoDuration.value = 0
  videoMetaHeight.value = 0
  // 画质实测监听同步摘除（video 元素随 DPlayer destroy 一起走，双保险）
  qualityDetach?.()
  qualityDetach = null
  // 恢复链退避定时器作废（下一次 initPlayer 成功后 bindSession 重建）
  recovery.dispose()
  // 换集语义：字幕卸载但偏好保留（设计 §1.5）；页面卸载时 silent 不 toast
  if (subtitle.loadedName.value && !opts.silent) {
    subtitle.dispose()
    message.info('字幕已因切换视频卸载，可重新加载')
  } else {
    subtitle.dispose()
  }
  // 期 3:hls + dp + video handler 统一由 playerLoader.destroy() 接管
  if (playerLoader) {
    playerLoader.destroy()
    playerLoader = null
  }
  // 截图/GIF/录屏:换集丢弃未完成的录制与分享面板（GIF/视频 blob 一并回收，走 closeSharePanel 路径）
  capture.reset()
  wm.dispose()
  cacheBtnEl = null
  videoEl.value = null
  playerEpisodeIndex = -1
}

// === 进度保存 ===
function persistProgress(time: number, duration: number) {
  // 错集守卫：切集后 currentIndex 已指向新集而旧 video 尚未销毁（解析窗口，解析失败时
  // 窗口无限期），此刻旧集 timeupdate 的节流保存会把旧集位置写进新集条目——若在开播前
  // 退出则永久污染，下次续播跳到旧集的某个位置。playerEpisodeIndex 是当前 video 实际
  // 属于的集（initPlayer 赋值），两者不一致 = video 与集号错位，不写。
  // 切集兜底 saveProgress 在 currentIndex 变更前调用，不受影响；手机遥控回写走
  // persistProgressAt（调用方显式给集号）也不经过这里。
  if (playerEpisodeIndex !== currentIndex.value) return
  persistProgressAt(currentIndex.value, time, duration)
}

/** 指定集写入（手机遥控 progress 回写用：ep 是过滤后位次经映射后的原始位次） */
function persistProgressAt(epIndex: number, time: number, duration: number) {
  if (!filmId.value) return
  historyStore.upsert({
    id: filmId.value,
    name: filmName.value,
    pic: filmPic.value,
    siteId: siteStore.currentSiteId,
    playFlag: playFlag.value,
    episodeIndex: epIndex,
    episodeName: getEpisodeName(epIndex),
    playUrls: playUrls.value,
    progress: time,
    duration,
    updatedAt: Date.now(),
  })
}

/** 手机侧过滤位次 → playUrls 原始位次（shareCommandHandler 的换集/回写映射用） */
function shareEpisodesRaw(): Array<{ index: number, url: string }> {
  return playUrls.value
    .map((raw, i) => ({ index: i, url: parseEpisodeUrl(raw, i).url }))
    .filter(ep => /^https?:\/\//i.test(ep.url))
}

function saveProgress() {
  const video = videoEl.value
  if (!video) return
  const time = video.currentTime || 0
  const duration = video.duration || 0
  if (time > 0) persistProgress(time, duration)
  // Emby 源：服务端进度回报（内置 10s 节流；非 emby 源无会话，函数内自会跳过）
  if (siteStore.currentSite?.type === 'emby' && time > 0) embyReportProgress(time)
}

// === 切集 ===
function switchEpisode(index: number) {
  if (index === currentIndex.value) return
  saveProgress()
  abLoop.value = null // AB 循环不跨集
  currentIndex.value = index
  // 恢复目标集已存进度（与初次挂载一致），否则切回看过的集会从头播
  const saved = historyStore.getProgress(filmId.value, siteStore.currentSiteId, playFlag.value, index)
  resolveAndPlay(index, saved > 5 ? saved : 0)
}


// === 换源（当前源资源播不出来时，切到其他启用站点的同款资源） ===
const showSourceSwitch = ref(false)
const switchingSource = ref(false)

/** 换源区块共用的「当前集已看位置」：播放器加载的不是当前集（切集解析失败残留）时视为无位置。 */
function currentWatchedTime(): number {
  if (!videoEl.value || playerEpisodeIndex !== currentIndex.value) return 0
  return videoEl.value.currentTime || 0
}

/** 错误遮罩里的重试：优先续播已看到的位置（解析失败时 videoEl 为空则退回本次请求的 seek）。 */
function retryPlayback() {
  resolveAndPlay(currentIndex.value, Math.max(currentWatchedTime(), seekTime.value || 0))
}

/**
 * 换源失败的收尾：作废旧解析会话后 loading 可能悬空，无存活播放器（本就在错误态 /
 * 切集解析中）时必须复位 loading 并恢复错误遮罩，让「重试」可达；
 * 播放健康时的主动换源失败只 toast，不用错误遮罩盖住在播视频。
 */
function recoverFromSwitchFailure(msg: string) {
  message.error(msg)
  const hasLivePlayer = playerEpisodeIndex === currentIndex.value && !!videoEl.value && !error.value
  if (!hasLivePlayer) {
    loading.value = false
    error.value = msg
  }
}

// === 播放错误自动恢复链（批次 D）：决策在 shared PlaybackRecovery，执行编排在这 ===
// 提示两级：过程性 hint（DPlayer notice）走恢复动作；终态才用 error 遮罩。
// 自动换源只一次（防风暴），阻断态（观影室跟随/DLNA 投屏）提示后回终态。
/**
 * 等在途手动切换收尾，返回站点是否被切走。不等会在 searchAlternatives / 切换窗口里
 * 撞 handleSwitchSource 的 switchingSource 保护而误报「自动换源失败」（TOCTOU——
 * 自动链等了 10s 候选，用户恰在此窗口点了手动换源）；用户切走了 = 接力成功。
 */
function waitManualSwitchDone(): Promise<boolean> {
  const fromSiteId = siteStore.currentSiteId
  return new Promise((resolve) => {
    const stop = watch(switchingSource, (v) => {
      if (v) return
      stop()
      resolve(siteStore.currentSiteId !== fromSiteId)
    })
    // 调用方刚检查过 true，这里兜底注册前已收尾的竞态（防御，同步代码本无窗口）
    if (!switchingSource.value) {
      stop()
      resolve(false)
    }
  })
}

async function autoSwitchSource(reason: string): Promise<boolean> {
  // handleSwitchSource 内部也有观影室守卫；这里前置返回 false 让编排层给出正确终态
  if (isTorrent.value) return false
  if ((isInRoom.value && !isOwner.value) || castActiveControl.value) return false
  try {
    if (switchingSource.value && await waitManualSwitchDone()) return true
    const candidates = await searchAlternatives({
      title: filmName.value,
      year: filmYear.value || undefined,
      excludeSiteId: siteStore.currentSiteId || undefined,
      limit: 5,
      // 批次 E：自动换源链与搜索页/换源面板同口径——跳过自动停用源 + 轮次收尾落健康
      //（死源最该被阶梯拦住的就是这条自动恢复路径）
      siteFilter: site => !isSourceSearchDisabled(healthStore.results[site.id]),
      recordHealth: outcomes => { recordSearchOutcomes(outcomes) },
    })
    if (!candidates.length) {
      message.warning(`没有其他可用源（${reason}）`)
      return false
    }
    // search 窗口里用户也可能点了手动切换：同样等收尾，别撞保护误报失败
    if (switchingSource.value && await waitManualSwitchDone()) return true
    // 匹配分第一候选（批次 C 的测速结果随面板生命周期，自动链等不起一轮测速）
    await handleSwitchSource(candidates[0])
    // handleSwitchSource 失败不 throw（内部 recoverFromSwitchFailure），按站点是否真切换判定
    return siteStore.currentSiteId === candidates[0].siteId
  }
  catch {
    return false
  }
}

const recovery = usePlaybackRecovery({
  hint: msg => playerLoader?.player.notice(msg),
  setTerminalError: (msg) => {
    error.value = msg
    loading.value = false
  },
  autoSwitchSource,
  isAutoSwitchBlocked: () => (isInRoom.value && !isOwner.value) || !!castActiveControl.value,
  blockReason: () => (isInRoom.value && !isOwner.value ? '观影室跟随房主中' : '投屏播放中'),
})

async function handleSwitchSource(candidate: SourceSwitchCandidate, measure?: CandidateMeasure) {
  if (switchingSource.value || isTorrent.value) return
  if (isInRoom.value && !isOwner.value) {
    message.info('观影室跟随房主中，不能换源')
    return
  }
  switchingSource.value = true
  // 作废旧源 in-flight 解析（切集失败重试期间点换源等），防止 await 详情期间旧 URL 抢先 initPlayer
  resolveSession++
  // 旧源已播进度先落旧 (id, siteId) 历史键，再切站点语义；新源进度后续自然落新键。
  // 播放器加载的不是当前集（切集解析失败残留）时不落：旧集位置会写成新集的持久化进度
  if (playerEpisodeIndex === currentIndex.value) saveProgress()
  const seek = Math.max(currentWatchedTime(), seekTime.value || 0)
  try {
    // 面板测速已拉过的详情直接透传，省一轮重复 getVideoDetail（慢源 1-5s）
    const target = await loadSwitchTarget(candidate, {
      name: getEpisodeName(currentIndex.value),
      index: currentIndex.value,
    }, measure?.detail)
    if (!target) {
      recoverFromSwitchFailure(`「${candidate.siteName}」详情加载失败，换源未生效`)
      return
    }

    siteStore.setCurrentSite(candidate.siteId)
    filmId.value = target.detail.id
    filmName.value = target.detail.name || filmName.value
    filmPic.value = target.detail.pic || ''
    filmYear.value = target.detail.year || ''
    playFlag.value = target.detail.playFlags?.[target.flagIndex] || ''
    playUrls.value = target.detail.playUrls[target.flagIndex] || []
    playUrlNames.value = playUrls.value.map((raw) => {
      const parts = raw.split('$')
      return parts.length > 1 ? parts[0] : ''
    })
    currentIndex.value = target.episodeIndex
    // 同步路由参数（query 契约与 main.js goPlayer 一致）：刷新 / 迷你窗交接 / 回详情都拿到新源
    router.replace({
      path: '/player',
      query: {
        id: target.detail.id,
        // name/pic/flag/urls 与 Detail.goPlayer 同契约：生产方编码一次，onMounted 会显式 decode 一次
        name: encodeURIComponent(filmName.value),
        pic: encodeURIComponent(filmPic.value),
        year: encodeURIComponent(filmYear.value),
        index: String(target.episodeIndex),
        flag: encodeURIComponent(playFlag.value),
        urls: encodeURIComponent(JSON.stringify(playUrls.value)),
      },
    })
    showSourceSwitch.value = false
    error.value = ''
    message.success(`已换源：${candidate.siteName} · ${target.episodeName}`)
    await resolveAndPlay(target.episodeIndex, seek)
  }
  catch {
    recoverFromSwitchFailure('换源失败，请重试其他源')
  }
  finally {
    switchingSource.value = false
  }
}

function isFullscreen() {
  return typeof document !== 'undefined' && !!document.fullscreenElement
}

// 全屏播放时列表不可见：跳过滚动只做标记，退出全屏后一次性瞬时回正——
// 避免全屏期间连播反复白滚 + 退出瞬间视口/列表位置跳变（窗口全屏时宽度突变还会触发布局翻转）
let pendingEpisodeRecenter = false
function scrollCurrentEpisodeIntoView(behavior: ScrollBehavior = 'smooth') {
  // 区间分段：先把当前集所在区间切出来（切集/连播跨段时列表自动翻段），下方 nextTick/rAF 等重渲染
  setRangeFor(currentIndex.value)
  if (isFullscreen()) {
    pendingEpisodeRecenter = true
    return
  }
  pendingEpisodeRecenter = false
  episodeScrollTargetIndex.value = currentIndex.value
  nextTick(() => {
    // 双 rAF：等布局/窗口尺寸过渡落定再测量——进出全屏瞬间 100vh 还在变，
    // 用过渡中间态量出的 rect 会算出超限 scrollTop，被浏览器钳到列表底部
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const list = epListRef.value
      if (!list || list.clientWidth === 0 || list.clientHeight === 0) return // v-show 隐藏中
      const item = list.querySelector<HTMLElement>(`[data-episode-index="${currentIndex.value}"]`)
      if (!item) return

      // 用 offset 布局坐标而非视口 rect：.ep-list 设 position:relative/sticky 成为 offsetParent，
      // offsetTop 即列表内容坐标，不受页面滚动 / sticky 吸顶 / 窗口过渡影响；
      // 当前集在可视范围内就不滚——宽屏/最大化窗口下面板很高，逐集连播几乎总在视野内
      const visible = item.offsetTop >= list.scrollTop
        && item.offsetTop + item.offsetHeight <= list.scrollTop + list.clientHeight
      if (visible) return

      const targetTop = item.offsetTop - (list.clientHeight - item.offsetHeight) / 2
      list.scrollTo({ top: Math.max(0, targetTop), behavior })
    }))
  })
}

function onDocFullscreenChange() {
  if (document.fullscreenElement || !pendingEpisodeRecenter) return
  if (showEpisodes.value || isWideLayout.value) scrollCurrentEpisodeIntoView('auto')
}

watch(currentIndex, () => {
  // 宽屏下面板常驻但 showEpisodes 可能为 false，连播时也要跟随当前集
  if (showEpisodes.value || isWideLayout.value) scrollCurrentEpisodeIntoView()
})
// 集列表异步到达后补一次定位：宽屏布局通常早于 CMS 解析返回，首次 scroll 时行还不存在
// （守卫 return），而 episodeScrollTargetIndex 已被标成当前集 → 之后无人重试，
// 长剧会停在区间首行（如播放 0390 却停在 0351）
watch(() => episodes.value.length, (len) => {
  if (!len) return
  if (showEpisodes.value || isWideLayout.value) scrollCurrentEpisodeIntoView('auto')
})

// === 宽屏左右布局：页面可用宽 ≥1024px 时选集面板常驻右侧（sticky），窄窗口自动退回上下堆叠 ===
// 判定用页面元素实际宽度（ResizeObserver）而非屏幕分辨率——窗口可任意缩放，侧栏收展也会改变内容区宽度
const WIDE_LAYOUT_MIN_WIDTH = 1024
const pageRef = ref<HTMLElement | null>(null)
const isWideLayout = ref(false)
let layoutResizeObserver: ResizeObserver | null = null
watch(isWideLayout, (wide) => {
  if (!wide) return
  // 进入宽屏：选集面板常驻可见（v-show 已覆盖），确保已渲染并滚到当前集；不强改 showEpisodes，保留用户收展意图
  episodesRendered.value = true
  if (episodeScrollTargetIndex.value !== currentIndex.value) scrollCurrentEpisodeIntoView()
})
onMounted(() => {
  document.addEventListener('fullscreenchange', onDocFullscreenChange)
  layoutResizeObserver = new ResizeObserver((entries) => {
    const wide = entries[0].contentRect.width >= WIDE_LAYOUT_MIN_WIDTH
    if (wide === isWideLayout.value) return
    isWideLayout.value = wide
    // 窄↔宽切换会改变横条轨道宽度，当前集要按新宽度重新居中
    nextTick(() => scrollStripToEpisode(currentIndex.value))
  })
  if (pageRef.value) layoutResizeObserver.observe(pageRef.value)
  // 横条首帧布局完成后把当前集滚到中间
  nextTick(() => {
    syncStripScrollState()
    scrollStripToEpisode(currentIndex.value)
  })
})
onUnmounted(() => {
  document.removeEventListener('fullscreenchange', onDocFullscreenChange)
  layoutResizeObserver?.disconnect()
  timeline.dispose()
  capture.dispose()
  wm.dispose()
})

// === 观影室远程切集（房员跟随房主） ===
function handleRemoteChange(state: PlayState) {
  if (!state.url) return
  // 远程切集可能只换 URL 不换集数；作废本地解析请求，避免旧请求稍后覆盖房主状态。
  resolveSession++
  const label = state.videoName || filmName.value || '视频'
  const epLabel = state.episode ? ` 第${state.episode}集` : ''
  message.info(`房主切到：${label}${epLabel}`)
  // 直接播放房主 URL，不跳路由 / 不走本地 playUrls
  // seekTime 同步：retry/换源取「已看位置」兜底时不能退回到上一集残留的 seek
  seekTime.value = state.currentTime || 0
  initPlayer(state.url, state.currentTime || 0)
  // 尝试更新选集显示（URL 匹配本地列表时）
  const idx = episodes.value.findIndex(e => e.url === state.url)
  if (idx >= 0) currentIndex.value = idx
  else if (state.episode && state.episode >= 1) {
    currentIndex.value = Math.min(state.episode - 1, Math.max(playUrls.value.length - 1, 0))
  }
}

// === 播放速率同步 ===
watch(() => playerStore.defaultPlaybackRate, (rate) => {
  if (videoEl.value) videoEl.value.playbackRate = rate
})

// === 观影室同步（房主广播 / 房员跟随） ===
const {
  shouldDisableControls: syncDisableControls,
  isInRoom,
  isOwner,
} = usePlaySync({
  videoEl,
  videoId: filmId,
  videoName: filmName,
  currentEpisode: currentIndex,
  currentSource,
  videoUrl: currentPlayUrl,
  playerReady,
  onRemoteChange: (state) => handleRemoteChange(state),
})

// === 播放页 chrome（设计稿「播放中 - 视频播放器」） ===
// 播放器本体仍是 DPlayer（控件 / 全屏 / 音量一概不动），这一层只补舞台外壳：
// 舞台顶栏（返回 + 片名/集名）、正在播放元信息条、剧集横条、
// 右侧播放列表面板（筛选 / 排序 / 视频信息 / 自动连播 / 字幕）。
const videoQualityStore = useVideoQualityStore()
// 实测高度兜底：torrent 或没有 siteId 时画质 store 不写键，直接读解码出来的 videoHeight
const videoMetaHeight = ref(0)
const videoDuration = ref(0)

const qualityBadge = computed(() => {
  const entry = siteStore.currentSiteId && filmId.value
    ? videoQualityStore.get(siteStore.currentSiteId, filmId.value)
    : undefined
  return qualityLabel(entry?.height || videoMetaHeight.value || undefined)
})

const durationText = computed(() => {
  const d = videoDuration.value
  if (!Number.isFinite(d) || d <= 0) return ''
  const total = Math.round(d)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  return h > 0
    ? `${h} 小时 ${String(m).padStart(2, '0')} 分`
    : `${m} 分 ${String(total % 60).padStart(2, '0')} 秒`
})

// 每集观看进度一张 Map：面板行副标题 / 剧集横条角标共用。
// 逐行去历史里 find 在千集剧下是 O(n²)，必须一次性摊平
const episodeProgressMap = computed(() => {
  const map = new Map<number, number>()
  if (!filmId.value) return map
  const item = historyStore.history.find(h => h.id === filmId.value && h.siteId === siteStore.currentSiteId && h.playFlag === playFlag.value)
  const rec = item?.episodeProgressMap
  if (!rec) return map
  for (const [key, value] of Object.entries(rec)) {
    if (!value?.duration || value.duration <= 0) continue
    const pct = Math.round((value.progress / value.duration) * 100)
    if (pct > 0) map.set(Number(key), Math.min(100, pct))
  }
  return map
})

/** 「看过」= 有进度记录或有已看角标（与面板「已看」筛选、行副标题同一口径） */
function episodeWatched(index: number): boolean {
  return watchedEpIndexes.value.has(index) || episodeProgressMap.value.has(index)
}

function episodeSubLabel(index: number): string {
  if (index === currentIndex.value) return '正在播放'
  return episodeStatusLabel(index)
}

/** 观看状态（剧集横条副标题用；不含「正在播放」，那把徽标已经在卡上） */
function episodeStatusLabel(index: number): string {
  const pct = episodeProgressMap.value.get(index)
  if (pct != null) return pct >= 100 ? '已看完' : `已看 ${pct}%`
  return watchedEpIndexes.value.has(index) ? '已看完' : '未观看'
}

// 剧集横条（Chapters Section）：全量剧集的横向轮播轨道（n-scrollbar + 左右箭头 + 当前集自动居中）
// 千集长剧一次渲染上千张卡，靠两件事兜住性能：
//   1) v-memo：播放进度每 5 秒写一次历史，没有 memo 的话整条横条跟着重画
//   2) content-visibility: auto：离屏卡片跳过绘制（CSS 层，见 .strip-card）
const stripScrollRef = ref<InstanceType<typeof NScrollbar> | null>(null)
const stripWrapRef = ref<HTMLElement | null>(null)
const stripScrollLeft = ref(0)
const stripScrollMax = ref(0)

/**
 * n-scrollbar 真正的滚动容器：scrollLeft / scrollWidth 只能从它身上取。
 * 注意别用组件实例的 $el——naive-ui public Scrollbar 的根是 fragment，$el 拿到的是
 * 锚点节点（没有 querySelector），这里统一从外层 wrapper 里定位容器。
 */
function stripContainer(): HTMLElement | null {
  const wrap = stripWrapRef.value
  if (!wrap) return null
  const direct = wrap.querySelector<HTMLElement>('.n-scrollbar-container')
  if (direct) return direct
  // 兜底：wrapper 内唯一横向可滚动的元素
  return Array.from(wrap.querySelectorAll<HTMLElement>('*'))
    .find(el => {
      const overflowX = getComputedStyle(el).overflowX
      return overflowX === 'scroll' || overflowX === 'auto'
    }) ?? null
}

/** 统一的横向滚动出口：优先走组件暴露的 scrollTo（导轨同步由组件负责） */
function scrollStripTo(left: number, behavior: ScrollBehavior = 'smooth') {
  const box = stripContainer()
  if (!box) return
  const max = Math.max(0, box.scrollWidth - box.clientWidth)
  const target = Math.min(Math.max(0, left), max)
  const inst = stripScrollRef.value
  if (inst && typeof inst.scrollTo === 'function') inst.scrollTo({ left: target, behavior })
  else box.scrollTo({ left: target, behavior })
}

function syncStripScrollState(el?: HTMLElement | null) {
  const box = el ?? stripContainer()
  if (!box) return
  stripScrollLeft.value = box.scrollLeft
  stripScrollMax.value = Math.max(0, box.scrollWidth - box.clientWidth)
}

function onStripScroll(e: Event) {
  syncStripScrollState(e.target as HTMLElement)
}

/** 左右箭头：按一屏翻页（留 48px 重叠，能看出是连续内容） */
function scrollStrip(dir: 1 | -1) {
  const box = stripContainer()
  if (!box) return
  const step = Math.max(240, box.clientWidth - 48)
  scrollStripTo(box.scrollLeft + dir * step)
}

/** 当前集自动居中（切集 / 连播 / 剧集列表到达后各调一次） */
function scrollStripToEpisode(index: number) {
  const box = stripContainer()
  if (!box || box.clientWidth === 0) return
  const card = box.querySelector<HTMLElement>(`[data-strip-index="${index}"]`)
  if (!card) return
  // 用 offsetLeft（内容坐标）而不是 getBoundingClientRect（视口坐标）：
  // 平滑滚动进行中视口坐标一直在动，两次读数不同会把目标算偏几千像素
  // （实测一次就偏了 30 多集）。
  const target = card.offsetLeft - (box.clientWidth - card.offsetWidth) / 2
  scrollStripTo(target)
}

// 横条跟随当前集：切集 / 连播 / 剧集列表到达后重算位置
watch([currentIndex, () => episodes.value.length], () => {
  nextTick(() => {
    syncStripScrollState()
    scrollStripToEpisode(currentIndex.value)
  })
})

const panelNote = computed(() => {
  const entry = cacheCurrent.value
  if (entry?.status === 'completed') return '本集已缓存，可离线播放'
  if (entry?.status === 'downloading' && cacheProgress.value) return `本集缓存中 ${cacheProgress.value.percent}%`
  return '空格 播放/暂停 · ←/→ ±10 秒 · F 全屏'
})

const currentProgressLabel = computed(() => {
  if (currentEpisodePct.value != null) return `${currentEpisodePct.value}%`
  return watchedEpIndexes.value.has(currentIndex.value) ? '已看完' : '未观看'
})

const videoInfoRows = computed(() => [
  { key: '线路', value: playFlag.value || '默认线路' },
  { key: '画质', value: qualityBadge.value || '未知' },
  { key: '片长', value: durationText.value || '—' },
  { key: '进度', value: currentProgressLabel.value },
])

const posterStyle = computed(() => (filmPic.value ? { backgroundImage: `url(${proxyResourceUrl(filmPic.value)})` } : {}))

function setAutoPlayNext(value: boolean) {
  playerStore.autoPlayNext = value
}

// 舞台返回：有站内来路就回上一页，深链进入则退回详情（没有详情退首页）
function backFromStage() {
  if (window.history.state?.back) router.back()
  else router.push(filmId.value ? `/detail/${filmId.value}` : '/')
}

// 「选集」动作：宽屏面板常驻只滚动定位；窄屏先展开面板再滚到它
function focusEpisodePanel() {
  if (!isWideLayout.value && !showEpisodes.value) {
    showEpisodes.value = true
    episodesRendered.value = true
  }
  nextTick(() => {
    if (isWideLayout.value) scrollCurrentEpisodeIntoView()
    else epPanelRef.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
}
</script>

<template>
  <div ref="pageRef" class="player-page -no-drag">
    <div class="player-layout" :class="{ 'is-wide': isWideLayout && !isTorrent }">
      <!-- 左列：舞台（播放器 + 元信息 + 剧集横条）；右列 = 播放列表面板 -->
      <div class="stage-col">
      <!-- 面包屑：desktop 上收顶栏（topBarNavigation 缝）；TV/未注入端保留页内 -->
      <n-breadcrumb v-if="!getAppPlatform().topBarNavigation" class="breadcrumb">
        <n-breadcrumb-item @click="router.push('/')">
          <n-icon :component="Home" /> 首页
        </n-breadcrumb-item>
        <n-breadcrumb-item v-if="filmId" @click="router.push(`/detail/${filmId}`)">
          <n-icon :component="Videocam" /> {{ filmName || '详情' }}
        </n-breadcrumb-item>
        <n-breadcrumb-item>{{ getEpisodeName(currentIndex) }}</n-breadcrumb-item>
      </n-breadcrumb>

      <!-- 播放器：容器始终渲染（v-if 会延迟挂载导致 initPlayer 找不到 ref → 死锁转圈） -->
      <div
        class="dp-wrap"
        @dragover.prevent
        @drop.prevent="onSubtitleDrop"
      >
        <div ref="playerContainer" class="dplayer-host"></div>

        <!-- 舞台顶栏（设计稿 Stage Top Bar）：返回 + 片名/集名，压在顶部渐变遮罩上。
             pointer-events 只给内容，遮罩本身不吃视频点击 -->
        <div class="stage-top">
          <div class="stage-top-left">
            <button class="stage-back" title="返回" @click="backFromStage">
              <svg width="14" height="14" viewBox="0 0 16 16"><path d="M10 2L4 8l6 6" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
            <div class="stage-title-group">
              <span class="stage-title">{{ filmName || '正在播放' }}</span>
              <span class="stage-sub">{{ getEpisodeName(currentIndex) }}<template v-if="playFlag"> · {{ playFlag }}</template></span>
            </div>
          </div>
        </div>

        <!-- 加载覆盖层 -->
        <div v-if="loading" class="loading-mask">
          <div class="loading-spinner"></div>
          <div class="loading-text">加载中...</div>
        </div>

        <!-- 错误覆盖层：重试 + 换源（资源播不出来的两条出路） -->
        <div v-else-if="error" class="error-mask">
          <div class="error-text">{{ error }}</div>
          <div v-if="!isTorrent" class="error-actions">
            <button class="error-btn" @click="retryPlayback">重试</button>
            <button class="error-btn primary" @click="showSourceSwitch = true">换源播放</button>
          </div>
        </div>

        <!-- 快速跳过按钮（片头区域浮动） -->
        <button
          v-if="showQuickSkip"
          class="quick-skip-btn"
          @click="quickSkip"
        >
          <svg width="16" height="16" viewBox="0 0 16 16"><path d="M3 2l6 6-6 6V2z" fill="currentColor"/><path d="M9 2l6 6-6 6V2z" fill="currentColor"/></svg>
          跳过片头 {{ playerStore.quickSkipSeconds }}s
        </button>

        <!-- GIF/视频录制状态角标（菜单文案改不了，录制状态全靠这里） -->
        <div v-if="gifStatus" class="gif-status-badge">
          <template v-if="gifStatus.phase === 'recording'">
            <span class="gif-rec-dot"></span>
            GIF 录制中 {{ (gifStatus.elapsedMs / 1000).toFixed(1) }}s（保存最近 12 秒）
          </template>
          <template v-else>生成 GIF 中 {{ Math.round(gifStatus.progress * 100) }}%</template>
        </div>
        <div v-if="recStatus" class="gif-status-badge">
          <span class="gif-rec-dot"></span>
          视频录制中 {{ (recStatus.elapsedMs / 1000).toFixed(0) }}s（最长 10 分钟，再按 R 结束）
        </div>

        <!-- 截图/GIF/录屏 分享面板：微信 PC 无第三方发送 API，一键分享 = 进剪贴板 + 拉起微信 + Ctrl+V -->
        <div v-if="sharePanel" class="share-mask" @click.self="closeSharePanel">
          <div class="share-card">
            <div class="share-title">{{ sharePanel.kind === 'image' ? '截图完成' : sharePanel.kind === 'gif' ? 'GIF 已生成' : '录制完成' }}</div>
            <div class="share-preview">
              <video v-if="sharePanel.kind === 'video'" :src="sharePanel.blobUrl" controls></video>
              <img v-else :src="sharePanel.kind === 'image' ? sharePanel.dataUrl : sharePanel.blobUrl" alt="预览">
            </div>
            <div class="share-filename">{{ sharePanel.filename }}</div>
            <div class="share-actions">
              <button v-if="sharePanel.kind === 'image' && features.identify" class="share-btn" :disabled="identify.identifying.value" @click="identifyPanelImage">
                {{ identify.identifying.value ? '识别中…' : '识图' }}
              </button>
              <button class="share-btn primary" :disabled="sharePanel.busy" @click="sharePanelToWeixin">
                {{ sharePanel.busy ? '处理中…' : '分享到微信' }}
              </button>
              <button
                v-if="sharePanel.kind !== 'image'"
                class="share-btn"
                :disabled="sharePanel.busy"
                @click="saveShareFile"
              >保存{{ sharePanel.kind === 'gif' ? ' GIF' : '视频' }}</button>
              <button class="share-btn" @click="closeSharePanel">关闭</button>
            </div>
            <div class="share-hint">
              {{ sharePanel.kind === 'image'
                ? '截图已自动进剪贴板：现在就可以去微信聊天窗口 Ctrl+V 发送；「分享到微信」会再帮你打开微信'
                : `分享 = ${sharePanel.kind === 'gif' ? 'GIF 文件' : '视频文件'}进剪贴板并自动打开微信，在聊天窗口 Ctrl+V 粘贴发送` }}
            </div>
            <!-- 识图结果（批次 G）：分组展示，标题可搜索/链接可打开 -->
            <div v-if="identify.groups.value.length || identify.identifyError.value" class="identify-box">
              <div v-for="g in identify.groups.value" :key="g.provider" class="identify-group">
                <div class="identify-group-label">{{ g.label }}<span v-if="g.error" class="identify-err"> {{ g.error }}</span></div>
                <div v-for="(r, i) in g.results" :key="i" class="identify-row">
                  <img v-if="r.imageUrl" class="identify-thumb" :src="r.imageUrl" alt="" referrerpolicy="no-referrer">
                  <div class="identify-info">
                    <div class="identify-title">{{ r.title }}</div>
                    <div v-if="r.subtitle" class="identify-sub">{{ r.subtitle }}</div>
                  </div>
                  <button class="share-btn" @click="identifySearch(r.title)">搜索</button>
                  <a v-if="r.webUrl" class="share-btn identify-link" :href="r.webUrl" target="_blank" rel="noopener">打开</a>
                </div>
                <div v-if="!g.results.length && !g.error" class="identify-sub">无结果</div>
              </div>
              <div v-if="identify.identifyError.value" class="identify-sub">{{ identify.identifyError.value }}</div>
            </div>
          </div>
        </div>

        <!-- 右上工具组：默认整组收起，点最右侧小圆标展开（换源/字幕/磁力/投屏/去水印/字幕选项） -->
        <div v-if="showSubtitleMenu || showCastMenu || showWatermarkMenu" class="tools-backdrop" @click="showSubtitleMenu = false; showCastMenu = false; showWatermarkMenu = false"></div>
        <div class="media-tools" :class="{ collapsed: !toolsExpanded }">
          <!-- 画质徽标（设计稿 HDR Chip）：实测/探测到的档位，未知时不占位 -->
          <span v-if="qualityBadge" class="stage-chip" :title="`${qualityBadge} · 播放实测`">{{ qualityBadge }}</span>
          <button
            v-if="!isTorrent"
            class="tool-btn"
            title="切换到其他站点的同款资源"
            @click="showSourceSwitch = true"
          >
            换源
          </button>
          <button class="tool-btn" title="在线搜索字幕" @click="showSubtitleSearch = true">
            字幕
          </button>
          <button v-if="features.torrent" class="tool-btn" title="磁力 / 种子播放" @click="showTorrentAdd = true">
            磁力
          </button>
          <button
            v-if="features.cast"
            class="tool-btn"
            :class="{ active: castActiveControl }"
            :title="castable ? 'DLNA 投屏到局域网设备' : '本地/代理流暂不支持投屏（仅公网直链）'"
            :disabled="!castable"
            @click.stop="toggleCastMenu"
          >
            {{ castActiveControl ? '投屏中' : '投屏' }}
          </button>
          <button
            class="tool-btn"
            :class="{ active: watermarkRegions.length > 0 }"
            title="框选并擦除/遮盖烧录在画面里的台标/二维码/广告水印（按站点记忆）"
            @click.stop="toggleWatermarkMenu"
          >
            {{ watermarkRegions.length ? `去水印 ${watermarkRegions.length}` : '去水印' }}
          </button>
          <button
            class="tool-btn tool-chevron"
            :class="{ open: showSubtitleMenu }"
            title="字幕选项"
            @click.stop="showSubtitleMenu = !showSubtitleMenu"
          >
            <svg width="10" height="10" viewBox="0 0 16 16"><path d="M3 6l5 5 5-5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>
          </button>
          <button
            class="tool-btn tool-toggle"
            :title="toolsExpanded ? '收起工具' : '展开工具'"
            @click.stop="toggleToolsExpanded"
          >
            <svg width="10" height="10" viewBox="0 0 16 16"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>
          </button>
          <div v-if="showSubtitleMenu" class="tools-menu">
            <button class="menu-item" @click="subtitle.loadLocal(); showSubtitleMenu = false">
              加载本地字幕…
            </button>
            <button class="menu-item" @click="showSubtitleSearch = true; showSubtitleMenu = false">
              在线搜索字幕…
            </button>
            <button
              class="menu-item"
              :disabled="!subtitle.loadedName.value"
              @click="subtitle.dispose(); showSubtitleMenu = false"
            >
              关闭字幕{{ subtitle.loadedName.value ? `（${subtitle.loadedName.value}）` : '' }}
            </button>
            <div class="menu-sep"></div>
            <button class="menu-item" @click="adjustSubtitleDelay(-500)">
              字幕提前 0.5s
            </button>
            <button class="menu-item" @click="adjustSubtitleDelay(500)">
              字幕延后 0.5s（当前 {{ playerStore.subtitleDelayMs >= 0 ? '+' : '' }}{{ playerStore.subtitleDelayMs }}ms）
            </button>
          </div>

          <!-- 一键去水印弹层：框选区域按处理方式（擦除/模糊）处理烧录在画面里的台标/二维码/广告水印 -->
          <div v-if="showWatermarkMenu" class="tools-menu wm-menu" @click.stop>
            <div class="wm-head">
              <span>去水印</span>
              <span class="wm-count">{{ watermarkRegions.length ? `${watermarkRegions.length} 个区域` : '未设置' }}</span>
            </div>
            <div class="wm-mode-row">
              <span class="wm-mode-label">处理方式</span>
              <div class="wm-mode-opts">
                <button class="wm-mode-btn" :class="{ on: playerStore.watermarkPatchMode === 'inpaint' }" @click="playerStore.watermarkPatchMode = 'inpaint'">擦除</button>
                <button class="wm-mode-btn" :class="{ on: playerStore.watermarkPatchMode === 'blur' }" @click="playerStore.watermarkPatchMode = 'blur'">模糊</button>
              </div>
            </div>
            <button class="menu-item wm-primary" :disabled="wmSelecting" @click="startWatermarkSelect">
              框选水印区域
            </button>
            <div v-for="(region, i) in watermarkRegions" :key="i" class="wm-region-row">
              <span class="wm-region-label">区域 {{ i + 1 }}（{{ describeRegion(region) }}）</span>
              <button class="wm-region-del" @click="removeWatermarkRegion(i)">删除</button>
            </div>
            <div class="wm-actions">
              <button class="menu-item" :disabled="!watermarkRegions.length" @click="setWatermarkRegions([])">全部清除</button>
              <button class="menu-item" @click="showWatermarkMenu = false">完成</button>
            </div>
            <div class="wm-note">
              擦除 = 按区域周边画面重建（背景平缓时文字近乎无痕）；模糊 = 高斯糊住（复杂背景兜底）。截图 / GIF 同步处理；录制成片为原始画面。区域按站点记忆，处理方式全局记忆。大区域逐帧擦除较吃性能，尽量框小。
            </div>
          </div>

          <!-- DLNA 投屏弹层 -->
          <div v-if="showCastMenu" class="tools-menu cast-menu" @click.stop>
            <button class="menu-item" :disabled="castSearching" @click.stop="castSearch()">
              {{ castSearching ? '搜索局域网设备中…' : '刷新设备' }}
            </button>
            <div v-if="castError" class="menu-item cast-error">{{ castError }}</div>
            <button
              v-for="d in castDevices"
              :key="d.controlURL"
              class="menu-item"
              :class="{ 'cast-active': castActiveControl === d.controlURL }"
              @click.stop="castTo(d)"
            >
              📺 {{ d.friendlyName }}{{ castActiveControl === d.controlURL ? '（投屏中）' : '' }}
            </button>
            <template v-if="castActiveControl">
              <div class="menu-sep"></div>
              <button class="menu-item" @click.stop="castControl('Pause')">暂停电视播放</button>
              <button class="menu-item" @click.stop="castControl('Play')">继续电视播放</button>
              <button class="menu-item" @click.stop="castControl('Stop')">停止投屏</button>
            </template>
          </div>
        </div>

        <SubtitleSearchModal
          v-if="showSubtitleSearch"
          :film-name="filmName"
          :episode-number="currentIndex + 1"
          @close="showSubtitleSearch = false"
          @load="onSubtitleLoad"
        />

        <TorrentAddModal
          v-if="showTorrentAdd"
          :show="true"
          @close="showTorrentAdd = false"
          @play="onTorrentPlay"
        />

        <SourceSwitchModal
          v-if="showSourceSwitch"
          :film-name="filmName"
          :year="filmYear"
          :current-site-id="siteStore.currentSiteId"
          :current-site-name="siteStore.currentSite?.name"
          :episode-label="getEpisodeName(currentIndex)"
          :switching="switchingSource"
          @close="showSourceSwitch = false"
          @select="handleSwitchSource"
        />

        <!-- 片尾跳过提示 -->
        <button
          v-if="showOutroSkip"
          class="outro-skip-btn"
          @click="skipOutro"
        >
          {{ playerStore.autoPlayNext && currentIndex < playUrls.length - 1 ? '跳过片尾 下一集' : '跳过片尾' }}
          <svg width="14" height="14" viewBox="0 0 16 16"><path d="M6 2l6 6-6 6V2z" fill="currentColor"/></svg>
        </button>
      </div>

      <!-- 正在播放元信息条（设计稿 Now Playing Meta）：片名 + 集数徽标 / 年份·线路·画质·片长 / 操作组 -->
      <div class="now-meta">
        <div class="now-left">
          <div class="now-title-row">
            <span class="now-title font-display">{{ filmName || '正在播放' }}</span>
            <span v-if="!isTorrent" class="now-badge">{{ getEpisodeName(currentIndex) }}</span>
            <span v-else class="now-badge">磁力</span>
          </div>
          <div class="now-sub">
            <span v-if="filmYear" class="now-sub-item">{{ filmYear }}</span>
            <span class="now-sub-item">{{ playFlag || (isTorrent ? '本地流' : '默认线路') }}</span>
            <span v-if="qualityBadge" class="now-sub-item">{{ qualityBadge }}</span>
            <span v-if="durationText" class="now-sub-item">{{ durationText }}</span>
            <span v-if="!isTorrent" class="now-sub-item">共 {{ playUrls.length }} 集</span>
            <span v-if="currentEpisodePct != null" class="now-sub-item now-sub-progress">已看 {{ currentEpisodePct }}%</span>
          </div>
        </div>
        <div class="now-actions">
          <button
            v-if="filmId && !isTorrent"
            class="now-btn"
            :class="{ 'is-fav': isFav }"
            :title="isFav ? '取消收藏' : '收藏'"
            @click="toggleFavorite"
          >
            <n-icon :component="isFav ? Heart : HeartOutline" />
            <span>{{ isFav ? '已收藏' : '收藏' }}</span>
          </button>
          <button v-if="!isTorrent" class="now-btn" title="展开播放列表" @click="focusEpisodePanel">
            <n-icon :component="ListOutline" />
            <span>选集</span>
          </button>
          <button v-if="filmPic" class="now-btn" title="生成分享海报" @click="openPosterShare()">
            <n-icon :component="ShareSocialOutline" />
            <span>分享</span>
          </button>
          <button
            v-if="!isTorrent && features.cache"
            class="now-icon-btn"
            :title="cacheCurrent?.status === 'completed' ? '本集已缓存' : '缓存本集'"
            :class="{ 'is-on': cacheCurrent?.status === 'completed' }"
            @click="onCacheCurrent"
          >
            <n-icon :component="CloudDownloadOutline" />
          </button>
        </div>
      </div>

      <!-- 剧集横条（Chapters Section）：全量剧集的横向轮播，左右箭头翻页、当前集自动居中 -->
      <section v-if="!isTorrent && episodes.length" class="ep-strip">
        <div class="strip-head">
          <div class="strip-head-left">
            <span class="strip-title">剧集</span>
            <n-tag size="small" round :bordered="false" class="strip-count">{{ playUrls.length }} 集</n-tag>
            <span class="strip-hint">左右滚动浏览全部剧集</span>
          </div>
          <div class="strip-head-right">
            <n-button v-if="!isWideLayout" size="tiny" quaternary @click="focusEpisodePanel">全部</n-button>
            <n-button
              size="tiny"
              circle
              quaternary
              :disabled="stripScrollLeft <= 1"
              aria-label="向前滚动剧集"
              @click="scrollStrip(-1)"
            >
              <template #icon>
                <n-icon :component="ChevronBack" />
              </template>
            </n-button>
            <n-button
              size="tiny"
              circle
              quaternary
              :disabled="stripScrollLeft >= stripScrollMax - 1"
              aria-label="向后滚动剧集"
              @click="scrollStrip(1)"
            >
              <template #icon>
                <n-icon :component="ChevronForward" />
              </template>
            </n-button>
          </div>
        </div>
        <div ref="stripWrapRef" class="strip-scroll-wrap">
          <n-scrollbar
            ref="stripScrollRef"
            x-scrollable
            class="strip-scroll"
            :content-style="{ width: 'max-content' }"
            @scroll="onStripScroll"
          >
              <div class="strip-track">
                <button
                  v-for="ep in episodes"
                  :key="ep.index"
                  v-memo="[ep.index === currentIndex, episodeProgressMap.get(ep.index) ?? -1, episodeWatched(ep.index), filmPic, playUrlNames]"
                  class="strip-card"
                  :class="{ active: ep.index === currentIndex }"
                  :data-strip-index="ep.index"
                  :title="getEpisodeName(ep.index)"
                  @click="switchEpisode(ep.index)"
                >
                  <span class="strip-thumb" :style="posterStyle">
                    <n-icon v-if="!filmPic" :component="FilmOutline" />
                  </span>
                  <span class="strip-scrim"></span>
                  <span v-if="ep.index === currentIndex" class="strip-now">
                    <svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 1.5l7 4.5-7 4.5V1.5z" fill="currentColor"/></svg>
                    正在播放
                  </span>
                  <span class="strip-name">{{ getEpisodeName(ep.index) }}</span>
                  <span class="strip-sub">{{ episodeStatusLabel(ep.index) }}</span>
                </button>
              </div>
          </n-scrollbar>
        </div>
      </section>
      </div>

      <!-- 播放列表面板（设计稿 Player Side Panel：宽屏常驻右侧，窄屏点「选集」展开在下方） -->
      <aside v-if="!isTorrent && episodesRendered" v-show="showEpisodes || isWideLayout" ref="epPanelRef" class="side-panel side-col">
        <div class="sp-head">
          <div class="sp-head-left">
            <span class="sp-title">播放列表</span>
            <n-tag size="small" round :bordered="false" class="sp-count">{{ filteredEpisodes.length }} 集</n-tag>
          </div>
          <n-button
            class="sp-sort"
            size="tiny"
            circle
            quaternary
            :class="{ desc: episodeSortDesc }"
            :title="episodeSortDesc ? '当前倒序，点击切正序' : '当前正序，点击切倒序'"
            @click="toggleEpisodeSort"
          >
            <template #icon>
              <n-icon :component="SwapVerticalOutline" />
            </template>
          </n-button>
        </div>

        <!-- 选集 / 已看 / 未看：naive-ui 分段控件，三档等分铺满一行 -->
        <n-radio-group
          class="sp-filter"
          size="small"
          :value="episodeFilter"
          @update:value="onEpisodeFilterUpdate"
        >
          <n-radio-button v-for="t in episodeTabs" :key="t.key" :value="t.key">
            {{ t.label }}
          </n-radio-button>
        </n-radio-group>

        <!-- 区间分段（>50 集；筛选/排序时不显示，避免下标错位） -->
        <div v-if="episodeRanges.length && episodeFilter === 'all'" class="sp-ranges">
          <template v-if="!useRangeStepper">
            <n-button
              v-for="(r, i) in episodeRanges"
              :key="i"
              size="tiny"
              quaternary
              class="ep-range"
              :type="i === activeRangeIndex ? 'primary' : 'default'"
              @click="selectRange(i)"
            >{{ r.start + 1 }}–{{ r.end + 1 }}</n-button>
          </template>
          <template v-else>
            <n-button size="tiny" circle quaternary :disabled="activeRangeIndex === 0" aria-label="上一段" @click="selectRange(activeRangeIndex - 1)">
              <template #icon>
                <n-icon :component="ChevronBack" />
              </template>
            </n-button>
            <span class="stepper-label">{{ currentRangeLabel }}</span>
            <n-button size="tiny" circle quaternary :disabled="activeRangeIndex === episodeRanges.length - 1" aria-label="下一段" @click="selectRange(activeRangeIndex + 1)">
              <template #icon>
                <n-icon :component="ChevronForward" />
              </template>
            </n-button>
          </template>
        </div>

        <div ref="epListRef" class="sp-rows">
          <button
            v-for="ep in displayedEpisodes"
            :key="ep.index"
            :data-episode-index="ep.index"
            class="sp-row"
            :class="{ active: ep.index === currentIndex, disabled: syncDisableControls }"
            :disabled="syncDisableControls"
            :title="getEpisodeName(ep.index)"
            @click="switchEpisode(ep.index)"
          >
            <span class="sp-thumb" :style="posterStyle">
              <n-icon v-if="!filmPic" :component="FilmOutline" />
            </span>
            <span class="sp-row-meta">
              <span class="sp-row-name">{{ getEpisodeName(ep.index) }}</span>
              <span class="sp-row-sub" :class="{ watched: episodeWatched(ep.index) }">{{ episodeSubLabel(ep.index) }}</span>
            </span>
            <n-icon v-if="ep.index === currentIndex" :component="PlayOutline" class="sp-row-playing" />
          </button>
          <div v-if="!displayedEpisodes.length" class="sp-empty">没有符合条件的剧集</div>
        </div>

        <div class="sp-spacer"></div>

        <!-- 次要信息收进折叠区：默认收起，竖向空间让给选集列表 -->
        <n-collapse class="sp-collapse" arrow-placement="right">
          <n-collapse-item name="info" title="视频信息">
            <n-descriptions :column="1" label-placement="left" size="small" class="sp-info">
              <n-descriptions-item v-for="row in videoInfoRows" :key="row.key" :label="row.key">
                {{ row.value }}
              </n-descriptions-item>
            </n-descriptions>
          </n-collapse-item>
          <n-collapse-item name="tip" title="播放提示">
            <div class="sp-note">
              <n-icon :component="InformationCircleOutline" />
              <span>{{ panelNote }}</span>
            </div>
          </n-collapse-item>
        </n-collapse>

        <div class="sp-footer">
          <div class="sp-divider"></div>
          <div class="sp-footer-row">
            <span>自动播放下一集</span>
            <n-switch :value="playerStore.autoPlayNext" size="small" @update:value="setAutoPlayNext" />
          </div>
          <button class="sp-footer-row" title="搜索/加载外挂字幕" @click="showSubtitleSearch = true">
            <span>字幕</span>
            <span class="sp-footer-value">{{ subtitle.loadedName.value || '未加载' }}</span>
          </button>
        </div>
      </aside>
    </div>

    <!-- 海报分享弹层已收编为全局 SharePosterModal（App.vue 挂载，useSharePoster 单例驱动）；
         本页 openPosterShare（右键菜单/工具栏按钮）经 usePlayerCapture 委托进同一弹窗 -->
  </div>
</template>

<style scoped>
/* 上下 32 / 左右 20：重设计时收成 16px 上下过挤，24 仍显贴边，按用户反馈再放宽 */
.player-page { padding: 32px 20px; }
/* 窄窗口：单列上下堆叠；宽窗口（.is-wide，由 ResizeObserver 按页面可用宽判定，非屏幕分辨率）：
   左列 = 舞台（面包屑 / 播放器 / 元信息 / 剧集横条），右列 = 播放列表面板常驻 sticky */
.player-layout {
  max-width: 1100px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.player-layout.is-wide {
  max-width: 1600px;
  /* 右栏 320px → 380px：320px 里同时塞头部/筛选/区间/行列表/视频信息/开关，
     字号只能压到 10px 才不换行，行列表的正文区也只剩 50px——"挤"的根因在这里 */
  grid-template-columns: minmax(0, 1fr) 380px;
}
.stage-col {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
/* 面板独占右侧：sticky 且自身可伸缩（头部/脚注固定，行区滚动） */
.player-layout.is-wide > .side-col {
  grid-column: 2;
  position: sticky;
  top: 0;
  /* 高度 = 视口 - 顶栏 48 - 底部播放条 64 - 页面上下留白 64 */
  height: calc(100vh - 176px);
  max-height: calc(100vh - 176px);
}

/* 面包屑 */
.breadcrumb { margin-bottom: 0; }
.breadcrumb :deep(.n-breadcrumb-item__link) { cursor: pointer; }

/* 播放器容器：相对定位 + 覆盖层绝对定位 */
.dp-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 16px;
  overflow: hidden;
  background: #070A10;
  border: 1px solid rgba(255, 255, 255, 0.06);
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

/* 舞台顶栏（设计稿 Stage Top Bar + Top Scrim）：返回 + 片名/集名，
   压在 110px 顶部渐变上；遮罩不吃指针事件，只有内容可点 */
.stage-top {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 110px;
  padding: 0 16px;
  background: linear-gradient(180deg, rgba(5, 6, 10, 0.92) 0%, rgba(5, 6, 10, 0) 100%);
  pointer-events: none;
  z-index: 40;
}
.stage-top-left {
  height: 54px;
  display: flex;
  align-items: center;
  gap: 10px;
  pointer-events: auto;
  min-width: 0;
  /* 右侧给工具组留出安全区（工具组绝对定位在右上） */
  max-width: 45%;
}
.stage-back {
  width: 28px;
  height: 28px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.12);
  color: #e8eaf0;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), transform var(--duration-fast) var(--ease-out);
}
.stage-back:hover { background: rgba(255, 255, 255, 0.22); transform: scale(1.06); }
.stage-back:active { transform: scale(0.95); }
.stage-title-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.stage-title {
  font-size: 13px;
  font-weight: 600;
  color: #f3f5f9;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stage-sub {
  font-size: 10.5px;
  color: #b9becb;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 画质徽标（设计稿 HDR Chip） */
.stage-chip {
  height: 22px;
  display: inline-flex;
  align-items: center;
  padding: 0 7px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.12);
  color: #d7dbe4;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
  flex: none;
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
@keyframes spin { to { transform: rotate(360deg); } }
.loading-text { font-size: 13px; color: rgba(255,255,255,0.6); }

/* 错误覆盖层 */
.error-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  background: rgba(0, 0, 0, 0.85);
  z-index: 10;
}
.error-text { font-size: 14px; color: var(--danger); }
.error-actions { display: flex; gap: 10px; }
.error-btn {
  padding: 8px 18px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, transform 0.1s;
}
.error-btn:hover { background: rgba(255, 255, 255, 0.16); transform: scale(1.04); }
.error-btn:active { transform: scale(0.97); }
.error-btn.primary { background: var(--accent); border-color: var(--accent); }
.error-btn.primary:hover { background: var(--accent); filter: brightness(1.12); }

/* 快速跳过按钮（片头区域） */
.quick-skip-btn {
  position: absolute;
  right: 16px;
  bottom: 64px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: 999px;
  border: none;
  background: rgba(0, 0, 0, 0.65);
  backdrop-filter: blur(4px);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, transform 0.1s;
  z-index: 11;
}
.quick-skip-btn:hover { background: var(--accent); transform: scale(1.04); }
.quick-skip-btn:active { transform: scale(0.97); }

/* GIF 录制/生成角标（左上角，让开舞台顶栏的片名，避开 DPlayer 控件区） */
.gif-status-badge {
  position: absolute;
  top: 62px;
  left: 16px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.72);
  color: #fff;
  font-size: 12px;
  z-index: 12;
  pointer-events: none;
}
.gif-rec-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #ff4d4f;
  animation: gif-rec-blink 1s ease-in-out infinite;
}
@keyframes gif-rec-blink { 50% { opacity: 0.25; } }

/* 截图/GIF 分享面板 */
.share-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.7);
  z-index: 20;
}
.share-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(420px, 86%);
  max-height: 86%;
  padding: 18px;
  border-radius: 12px;
  background: #1f1f1f;
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
}
.share-title { font-size: 15px; font-weight: 700; color: #fff; }
.share-preview {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: #000;
  overflow: hidden;
}
.share-preview img {
  max-width: 100%;
  max-height: 46vh;
  object-fit: contain;
  display: block;
}
.share-preview video {
  max-width: 100%;
  max-height: 46vh;
  display: block;
}
.share-filename {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.5);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.share-actions { display: flex; gap: 10px; }
.share-btn {
  flex: 1;
  padding: 9px 0;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, transform 0.1s;
}
.share-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.16); transform: scale(1.03); }
.share-btn:disabled { opacity: 0.55; cursor: default; }
.share-btn.primary { background: var(--accent); border-color: transparent; }
.share-btn.primary:hover:not(:disabled) { background: var(--accent); filter: brightness(1.1); }
.share-hint { font-size: 11px; color: rgba(255, 255, 255, 0.4); line-height: 1.5; }
/* 识图结果（批次 G） */
.identify-box { margin-top: 10px; max-height: 180px; overflow-y: auto; text-align: left; }
.identify-group + .identify-group { margin-top: 8px; }
.identify-group-label { font-size: 11px; color: rgba(255, 255, 255, 0.55); margin-bottom: 4px; }
.identify-row { display: flex; align-items: center; gap: 8px; padding: 4px 0; }
.identify-thumb { width: 40px; height: 24px; object-fit: cover; border-radius: 3px; flex: none; }
.identify-info { flex: 1; min-width: 0; }
.identify-title { font-size: 12px; color: rgba(255, 255, 255, 0.9); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.identify-sub { font-size: 10px; color: rgba(255, 255, 255, 0.45); }
.identify-err { color: #e5484d; }
.identify-link { text-decoration: none; display: inline-flex; align-items: center; }

/* 右上工具组：字幕 / 磁力 / 弹出菜单 */
.media-tools {
  position: absolute;
  top: 13px;
  right: 16px;
  z-index: 60;
  display: flex;
  align-items: center;
  gap: 8px;
}
.tools-backdrop {
  position: fixed;
  inset: 0;
  z-index: 55;
}
.tool-btn {
  height: 26px;
  padding: 0 11px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  color: #e8eaf0;
  font-size: 11.5px;
  font-weight: 500;
  backdrop-filter: blur(6px);
  cursor: pointer;
  transition: background 0.2s, color 0.2s, transform 0.15s;
}
.tool-btn:hover { background: var(--accent); color: #fff; transform: scale(1.04); }
.tool-btn:active { transform: scale(0.97); }
.tool-chevron { padding: 0 7px; }
.tool-chevron.open { background: var(--accent); color: #fff; }
.tool-chevron svg { transition: transform 0.2s; }
.tool-chevron.open svg { transform: rotate(180deg); }

/* 收起/展开：默认整组收起只留最右小圆标；胶囊淡出+右移（右缘锚定，小圆标位置不动） */
.tool-toggle { height: 26px; padding: 0 8px; }
.tool-toggle svg { transition: transform 0.2s; }
.media-tools:not(.collapsed) .tool-toggle svg { transform: rotate(180deg); }
.media-tools .tool-btn {
  transition: background 0.2s, color 0.2s, transform 0.15s, opacity 0.18s ease, visibility 0.18s;
}
/* 收起时整组不占位（display:none）：否则隐藏胶囊的宽度把画质徽标推到舞台中间 */
.media-tools.collapsed .tool-btn:not(.tool-toggle) {
  display: none;
}

.tools-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  min-width: 230px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
  padding: 6px;
  display: flex;
  flex-direction: column;
}
.menu-item {
  text-align: left;
  padding: 8px 10px;
  border-radius: 6px;
  background: none;
  border: none;
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}
.menu-item:hover:not(:disabled) { background: var(--bg-elevated, rgba(255,255,255,0.06)); }
.menu-item:disabled { color: var(--text-muted); cursor: default; opacity: 0.55; }
.menu-sep { height: 1px; background: var(--border); margin: 4px 0; }

/* 一键去水印弹层 */
.wm-menu {
  min-width: 280px;
  padding: 12px 14px;
  gap: 10px;
}
.wm-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 13px;
  color: var(--text-primary);
}
.wm-count { color: var(--text-muted); }
.wm-mode-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.wm-mode-label { font-size: 12px; color: var(--text-secondary, var(--text-muted)); }
.wm-mode-opts { display: flex; gap: 4px; }
.wm-mode-btn {
  border: 1px solid var(--border);
  background: none;
  color: var(--text-muted);
  font-size: 12px;
  padding: 3px 12px;
  border-radius: 4px;
  cursor: pointer;
}
.wm-mode-btn.on {
  border-color: var(--accent, rgba(255,255,255,0.3));
  color: var(--accent, #fff);
}
.wm-primary {
  text-align: center;
  border: 1px solid var(--accent, rgba(255,255,255,0.2));
  color: var(--accent, #fff);
}
.wm-region-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary, var(--text-muted));
}
.wm-region-del {
  border: none;
  background: none;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  padding: 2px 4px;
}
.wm-region-del:hover { color: #e88080; }
.wm-actions { display: flex; gap: 6px; }
.wm-actions .menu-item { flex: 1; text-align: center; border: 1px solid var(--border); }
.wm-note { font-size: 11.5px; line-height: 1.6; color: var(--text-muted); }

/* 片尾跳过提示 */
.outro-skip-btn {
  position: absolute;
  right: 16px;
  bottom: 64px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: 999px;
  border: none;
  background: rgba(0, 0, 0, 0.65);
  backdrop-filter: blur(4px);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, transform 0.1s;
  z-index: 11;
  animation: outro-fade-in 0.3s ease;
}
.outro-skip-btn:hover { background: var(--accent); transform: scale(1.04); }
.outro-skip-btn:active { transform: scale(0.97); }
@keyframes outro-fade-in { from { opacity: 0; transform: translateX(12px); } to { opacity: 1; transform: translateX(0); } }

/* 正在播放元信息条（设计稿 Now Playing Meta） */
.now-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 56px;
}
.now-left {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.now-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.now-title {
  min-width: 0;
  font-size: 17px;
  font-weight: 600;
  color: var(--text-primary);
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.now-badge {
  flex: none;
  height: 20px;
  display: inline-flex;
  align-items: center;
  padding: 0 7px;
  border-radius: 5px;
  background: color-mix(in oklab, var(--accent) 16%, transparent);
  color: var(--accent-text);
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}
.now-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.now-sub-item + .now-sub-item::before {
  content: '·';
  margin-right: 8px;
  color: color-mix(in srgb, var(--text-muted) 55%, transparent);
}
.now-sub-progress { color: var(--success); }
.now-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.now-btn {
  height: 32px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out);
}
.now-btn .n-icon { font-size: 13px; color: var(--text-secondary); }
.now-btn:hover { background: var(--bg-hover); border-color: var(--border-hover); }
.now-btn.is-fav {
  border-color: color-mix(in oklab, var(--accent) 35%, transparent);
  background: color-mix(in oklab, var(--accent) 14%, transparent);
  color: var(--accent-text);
}
.now-btn.is-fav .n-icon { color: var(--accent-text); }
.now-icon-btn {
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 14px;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out);
}
.now-icon-btn:hover { background: var(--bg-hover); border-color: var(--border-hover); color: var(--text-primary); }
.now-icon-btn.is-on { color: var(--success); }

/* 剧集横条（设计稿 Chapters Section）：16:9 缩略卡 + 底部渐变 + 正在播放徽标 */
.ep-strip { display: flex; flex-direction: column; gap: 10px; }
.strip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.strip-head-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.strip-head-right { display: flex; align-items: center; gap: 4px; flex: none; }
.strip-title { font-size: 14px; font-weight: 600; color: var(--text-primary); }
.strip-count { font-variant-numeric: tabular-nums; }
.strip-hint { font-size: 11.5px; color: var(--text-muted); }
/* n-scrollbar 自身是 height:100%，轨道高度必须显式给（卡片 168x94.5 + 上下留白 + 悬停导轨） */
.strip-scroll-wrap { display: block; }
.strip-scroll { height: 112px; }
.strip-track {
  display: flex;
  gap: 12px;
  width: max-content;
  padding: 4px 2px 10px;
}
.strip-card {
  position: relative;
  display: block;
  flex: none;
  width: 168px;
  padding: 0;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: #eef1f7;
  text-align: left;
  cursor: pointer;
  /* 离屏卡片跳过绘制：上千张卡同时挂载时，只有 content-visibility 能把合成层压住 */
  content-visibility: auto;
  contain-intrinsic-size: 168px 95px;
  transition: border-color var(--duration-fast) var(--ease-out), transform var(--duration-fast) var(--ease-out);
}
.strip-card:hover { border-color: var(--border-hover); transform: translateY(-1px); }
.strip-card.active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent), var(--shadow-glow);
}
.strip-thumb {
  position: absolute;
  inset: 0;
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
  font-size: 22px;
  opacity: 0.9;
}
.strip-card.active .strip-thumb { opacity: 1; }
.strip-scrim {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 64%;
  background: linear-gradient(180deg, rgba(5, 6, 10, 0) 0%, rgba(5, 6, 10, 0.87) 100%);
}
.strip-now {
  position: absolute;
  top: 8px;
  left: 8px;
  height: 19px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border-radius: 4px;
  background: var(--accent);
  color: var(--on-primary, #fff);
  font-size: 9px;
  font-weight: 600;
}
.strip-name {
  position: absolute;
  left: 9px;
  right: 9px;
  bottom: 20px;
  font-size: 12.5px;
  font-weight: 600;
  color: #f2f4f8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.strip-sub {
  position: absolute;
  left: 9px;
  bottom: 7px;
  font-size: 10.5px;
  color: #c3c9d6;
  font-variant-numeric: tabular-nums;
}

/* 播放列表面板（设计稿 Player Side Panel）：头部 / tabs / 行区滚动 / 视频信息 / 脚注 */
.side-panel {
  display: flex;
  flex-direction: column;
  /* 设计稿 Panel 垂直间距 10 */
  gap: 10px;
  min-height: 0;
  padding: 16px;
  overflow: hidden;
  /* 窄屏「全部」滚动定位时让开全局顶栏（48px + 页面留白 32） */
  scroll-margin-top: 80px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.sp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 26px;
}
.sp-head-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
.sp-title { font-size: 15px; font-weight: 600; color: var(--text-primary); }
.sp-count { font-variant-numeric: tabular-nums; }
.sp-sort { color: var(--text-muted); }
.sp-sort:hover { color: var(--text-primary); background: var(--bg-hover); }
.sp-sort.desc { color: var(--accent-text); }
/* 选集 / 已看 / 未看：naive-ui 分段控件，三档等分铺满一行 */
.sp-filter { display: flex; width: 100%; }
.sp-filter :deep(.n-radio-button) { flex: 1; text-align: center; }
.sp-filter :deep(.n-radio-button__label) { font-size: 12.5px; padding-left: 8px; padding-right: 8px; }
.sp-ranges {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow-x: auto;
}
.ep-range {
  flex: none;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.stepper-btn {
  width: 24px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.stepper-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.stepper-btn:disabled { opacity: 0.35; cursor: default; }
.stepper-label {
  min-width: 56px;
  text-align: center;
  font-size: 12px;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  white-space: nowrap;
}
/* position:relative 让行区成为按钮的 offsetParent，滚动定位走 offsetTop 布局坐标 */
/* 面板是定高 flex 列，行区（flex:1 1 auto）的内容基准高度可达数千 px（50 行/段，
   千集长剧 + 区间条），默认 flex-shrink:1 会按比例把其余行一起压缩——实测 >50 集时
   .sp-ranges 被压到 3.3px，区间步进器整行不可见，长剧就再也翻不出当前段。
   除行区外一律 flex:none，只让行区吸收负空间。 */
.sp-head,
.sp-filter,
.sp-ranges,
.sp-collapse,
.sp-footer { flex: 0 0 auto; }
.sp-rows {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 auto;
  min-height: 60px;
  overflow-y: auto;
}
.player-layout:not(.is-wide) .side-panel { max-height: calc(100vh - 232px); }
.player-layout:not(.is-wide) .sp-rows { max-height: 420px; }
.sp-row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 60px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}
.sp-row:hover:not(.disabled) { background: var(--bg-hover); }
.sp-row.active { background: color-mix(in oklab, var(--accent) 14%, transparent); }
.sp-row.disabled { opacity: 0.4; pointer-events: none; }
.sp-thumb {
  width: 84px;
  height: 47px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 5px;
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
  color: var(--text-muted);
  font-size: 14px;
}
.sp-row-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sp-row-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sp-row.active .sp-row-name { color: var(--text-primary); }
.sp-row-sub { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.sp-row-sub.watched { color: color-mix(in oklab, var(--success) 70%, var(--text-muted)); }
.sp-row-playing { flex: none; font-size: 14px; color: var(--accent-text); }
.sp-empty { padding: 18px 8px; text-align: center; font-size: 12.5px; color: var(--text-muted); }
/* 播放提示 / 视频信息：默认收进折叠区，把竖向空间让给选集列表 */
.sp-note {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--radius-xs);
  background: var(--bg-elevated);
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.5;
}
.sp-note .n-icon { flex: none; font-size: 12px; }
.sp-note span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sp-collapse { border: none; }
.sp-collapse :deep(.n-collapse-item) { border: none; }
.sp-collapse :deep(.n-collapse-item__header) { padding: 4px 0; }
.sp-collapse :deep(.n-collapse-item__header-main) { font-size: 12.5px; font-weight: 600; color: var(--text-secondary); }
.sp-collapse :deep(.n-collapse-item__content-inner) { padding: 4px 0 8px; }
.sp-info { font-size: 12px; }
.sp-info :deep(.n-descriptions-table-header) { color: var(--text-muted); font-weight: 500; }
.sp-info :deep(.n-descriptions-table-content) { color: var(--text-secondary); font-weight: 600; }
.sp-spacer { flex: 1 1 auto; min-height: 4px; }
.sp-footer { display: flex; flex-direction: column; gap: 10px; }
.sp-divider { height: 1px; background: var(--border); }
.sp-footer-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 26px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
}
.sp-footer-row:hover { color: var(--text-primary); }
.sp-footer-value {
  max-width: 60%;
  color: var(--text-secondary);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cast-menu { min-width: 260px; max-height: 320px; overflow-y: auto; }
.cast-error { color: var(--danger); cursor: default; }
.cast-active { color: var(--accent); font-weight: 600; }
</style>
