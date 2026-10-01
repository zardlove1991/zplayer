<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { DPlayerOptions } from 'dplayer'
import md5 from 'md5'
import { NBreadcrumb, NBreadcrumbItem, NIcon, NModal, useMessage } from 'naive-ui'
import { Home, Videocam, FilmOutline } from '@vicons/ionicons5'
import { useHistoryStore } from '@zplayer/shared/video'
import { usePlayerStore } from '@zplayer/shared/video'
import { useIntroSkip, type IntroSkipPlan } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { scheduleDataSync } from '@/utils/webdav'
import { proxyUrl, proxyResourceUrl } from '@/api/http'
import { useFilm, useSourceSwitch, type SourceSwitchCandidate } from '@zplayer/shared/video'
import { parseEpisodeUrl, usePlaybackSourceResolver } from '@/composables/usePlaybackSource'
import { useVideoMiniPlayerStore } from '@/stores/video-mini-player'
import { createAdStripLoader } from '@zplayer/app-core/utils/ad-strip-loader'
import { embyReportProgress, endEmbyPlayback } from '@zplayer/shared/emby'
import { createDPlayerLoader, looksLikeHls } from '@zplayer/app-core/utils/createDPlayerLoader'
import { useVideoCache, CANCELLED_REASON } from '@/composables/useVideoCache'
import { useVideoCacheStore } from '@/stores/video-cache'
import { deriveEpisodeKey } from '@/utils/video-cache'
import { usePlaySync } from '@/composables/usePlaySync'
import { createDanmakuClient } from '@zplayer/shared/danmaku'
import { extractDanmakuTracks, extractVariantUrls } from '@zplayer/shared/m3u8'
import { parseBilibiliDanmakuXml } from '@zplayer/shared/m3u8/bilibili-xml'
import { makeDPlayerBackend } from '@/utils/danmaku-backend'
import type { PlayState } from '@zplayer/shared/watch-room'
import { useSubtitle } from '@/subtitle/useSubtitle'
import SubtitleSearchModal from '@/components/SubtitleSearchModal.vue'
import TorrentAddModal from '@/components/TorrentAddModal.vue'
import SourceSwitchModal from '@/components/SourceSwitchModal.vue'
import { useTorrentPlayer } from '@/composables/useTorrentPlayer'
import { GifRecorder } from '@/utils/gif-recorder'
import { encodeGifInWorker } from '@/utils/gif-encode'
import { VideoRecorder } from '@/utils/video-recorder'
import { generateSharePoster } from '@/utils/share-poster'

// 广告过滤 loader：hls.js 请求 playlist 时即时 strip + URI 重写（见 ad-strip-loader.ts）。
// 播放器走 DPlayer customType（自定义 HLS 驱动），不再走 DPlayer pluginOptions：
// DPlayer 1.27.1 对 pluginOptions.hls 浅合并会丢弃 pLoader，导致广告过滤完全失效。
const adStripLoader = createAdStripLoader()

const route = useRoute()
const router = useRouter()
const historyStore = useHistoryStore()
const playerStore = usePlayerStore()
const siteStore = useSiteStore()
const videoMiniStore = useVideoMiniPlayerStore()
const { getPlayUrl } = useFilm()
const { loadSwitchTarget } = useSourceSwitch()
const resolvePlaybackSource = usePlaybackSourceResolver()
const message = useMessage()
const cache = useVideoCache()
const cacheStore = useVideoCacheStore()
const introSkip = useIntroSkip()
const showQuickSkip = ref(false)
const showOutroSkip = ref(false)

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

// ─── AB 循环（a 键三态：设 A → 设 B 循环 → 取消）───
const abLoop = ref<{ a: number, b: number | null } | null>(null)

function abLoopToggle() {
  const video = videoEl.value
  if (!video) return
  const time = video.currentTime
  if (!abLoop.value) {
    abLoop.value = { a: time, b: null }
    message.info(`AB 循环：已设 A 点 ${time.toFixed(1)}s（再按设 B 点）`)
  } else if (abLoop.value.b == null) {
    if (time <= abLoop.value.a) {
      message.warning('B 点需大于 A 点，请先拖到 A 点之后')
      return
    }
    abLoop.value = { a: abLoop.value.a, b: time }
    message.success(`AB 循环中：${abLoop.value.a.toFixed(1)}s ↔ ${time.toFixed(1)}s（再按取消）`)
  } else {
    abLoop.value = null
    message.info('AB 循环已取消')
  }
}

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

/** 截图：当前帧 → PNG 自动保存 + 弹出一键分享面板（canvas 自实现，不依赖播放器内部 API） */
function screenshotVideo() {
  const video = videoEl.value
  if (!video || !video.videoWidth) {
    message.warning('视频尚未就绪，无法截图')
    return
  }
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  canvas.getContext('2d')?.drawImage(video, 0, 0)
  let dataUrl: string
  try {
    dataUrl = canvas.toDataURL('image/png')
  }
  catch {
    // 跨域污染兜底：正常链路不会发生（DPlayer 恒设 crossorigin，能播即 CORS 已过）
    message.error('截图失败：视频源不允许画布读取')
    return
  }
  const filename = `${filmId.value || 'screenshot'}-${Math.round(video.currentTime)}s.png`
  openSharePanel({ kind: 'image', dataUrl, filename, busy: false })
  // 落盘走主进程直写下载目录：<a download> 在 Electron 里没人 setSavePath 时默认弹「另存为」对话框
  void window.electronAPI?.invoke('zplayer:share:save-file', { dataUrl, filename })
    .then((res: { ok: boolean, error?: string } | undefined) => {
      if (res?.ok) message.success('截图已保存到下载目录')
      else message.error(res?.error || '截图保存失败')
    })
    .catch(() => message.error('截图保存失败'))
  // 截图即进剪贴板（不依赖「分享到微信」按钮），失败才提示不打扰
  void window.electronAPI?.invoke('zplayer:share:copy-image', { dataUrl })
    .then((res: { ok: boolean, error?: string } | undefined) => {
      if (!res?.ok) message.error(res?.error || '剪贴板写入失败')
    })
    .catch(() => message.error('剪贴板写入失败'))
}

// ─── 截图/GIF/录屏 分享面板（微信 PC 无第三方发送 API，一键分享 = 进剪贴板 + 拉起微信 + Ctrl+V）───
type SharePanelState =
  | { kind: 'image', dataUrl: string, filename: string, busy: boolean }
  | { kind: 'gif', blobUrl: string, bytes: Uint8Array, filename: string, busy: boolean }
  | { kind: 'video', blobUrl: string, blob: Blob, filename: string, busy: boolean }
const sharePanel = ref<SharePanelState | null>(null)

/** 分享/保存用字节：GIF 编码完就有，视频在用户真点了按钮才从 Blob 提取（录屏文件大，别提前复制一份） */
async function panelShareBytes(panel: SharePanelState): Promise<Uint8Array | null> {
  if (panel.kind === 'image') return null
  if (panel.kind === 'gif') return panel.bytes
  return new Uint8Array(await panel.blob.arrayBuffer())
}

async function sharePanelToWeixin() {
  const panel = sharePanel.value
  if (!panel || panel.busy) return
  panel.busy = true
  try {
    const payload = panel.kind === 'image'
      ? { dataUrl: panel.dataUrl }
      : { bytes: await panelShareBytes(panel), filename: panel.filename }
    const res = await window.electronAPI?.invoke(
      panel.kind === 'image' ? 'zplayer:share:weixin-image' : 'zplayer:share:weixin-file',
      payload,
    ) as { ok: boolean, launched?: boolean, error?: string } | undefined
    if (res?.ok) {
      message.success(res.launched
        ? '已复制并打开微信，在聊天窗口按 Ctrl+V 粘贴发送'
        : '已复制到剪贴板（微信未自动打开），打开微信后按 Ctrl+V 粘贴发送')
      closeSharePanel()
    }
    else {
      message.error(res?.error || '分享失败')
      panel.busy = false
    }
  }
  catch (e: any) {
    message.error(`分享失败：${e?.message || '未知原因'}`)
    panel.busy = false
  }
}

async function saveShareFile() {
  const panel = sharePanel.value
  if (!panel || panel.kind === 'image' || panel.busy) return
  panel.busy = true
  try {
    const bytes = await panelShareBytes(panel)
    const res = (await window.electronAPI?.invoke('zplayer:share:save-file', { bytes, filename: panel.filename })) as { ok: boolean, error?: string } | undefined
    if (res?.ok) message.success(panel.kind === 'gif' ? 'GIF 已保存到下载目录' : '视频已保存到下载目录')
    else message.error(res?.error || (panel.kind === 'gif' ? 'GIF 保存失败' : '视频保存失败'))
  }
  catch (e: any) {
    message.error(`保存失败：${e?.message || '未知原因'}`)
  }
  finally {
    if (sharePanel.value === panel) panel.busy = false
  }
}

function closeSharePanel() {
  const p = sharePanel.value
  // gif/video 的 blobUrl 不回收会把整段录制内容钉在内存里（长录屏可达百 MB 级）
  if (p && (p.kind === 'gif' || p.kind === 'video')) URL.revokeObjectURL(p.blobUrl)
  sharePanel.value = null
}

/** 开新面板前先关旧的（防止直接赋值覆盖时泄漏上一个面板的 blobUrl） */
function openSharePanel(state: SharePanelState) {
  closeSharePanel()
  posterModal.value = null
  sharePanel.value = state
}

// ─── 海报分享（海报墙：封面装裱 + 扫码跳转当前剧集，复用 zplayer:share 链路）───
type PosterModalState = { dataUrl: string, filename: string }
const posterModal = ref<PosterModalState | null>(null)
const posterAction = ref<'' | 'weixin' | 'save' | 'copy'>('')
const posterGenerating = ref(false) // 生成中重入守卫：弹窗未开时连点按钮会叠出多个生成任务和 loading toast

function closePosterModal() {
  posterModal.value = null
}

async function openPosterShare() {
  if (!/^https?:\/\//i.test(currentPlayUrl.value)) {
    message.warning('当前播放源（本地/磁力）没有可扫码的播放地址')
    return
  }
  if (posterModal.value || posterGenerating.value) return
  closeSharePanel()
  // 海报弹层 teleport 到 body（全窗口），网页全屏(z-index 100000)与原生全屏下都不可见，先退出
  try {
    const dp = playerLoader?.player as { fullScreen?: { isFullScreen?: (t: string) => boolean, cancel?: (t: string) => void } } | undefined
    if (dp?.fullScreen?.isFullScreen?.('web')) dp.fullScreen.cancel?.('web')
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
  }
  catch { /* 全屏状态检测失败不阻塞分享 */ }
  posterAction.value = ''
  posterGenerating.value = true
  // 生成过程用轻量 loading toast 反馈，弹窗等成品就绪才打开（没有生成中的空卡片和布局跳动）
  const loadingMsg = message.loading('海报生成中…', { duration: 0 })
  const session = skipSession // 生成耗时数秒，期间换集/换源后旧海报不再弹出（skipSession 随 initPlayer 递增）
  try {
    const { dataUrl } = await generateSharePoster({
      title: filmName.value || 'zplayer',
      episodeLabel: `第 ${currentIndex.value + 1} 集 / 共 ${playUrls.value.length} 集`,
      sourceName: siteStore.currentSite?.name || '',
      coverUrl: filmPic.value,
      qrPayload: currentPlayUrl.value,
    })
    loadingMsg.destroy()
    if (session !== skipSession) return
    posterModal.value = { dataUrl, filename: `${filmName.value || 'zplayer'}-海报.png` }
  }
  catch (e: any) {
    loadingMsg.destroy()
    if (session === skipSession) message.error(`海报生成失败：${e?.message || '未知原因'}`)
  }
  finally {
    posterGenerating.value = false
  }
}

async function posterShareToWeixin() {
  const modal = posterModal.value
  if (!modal || posterAction.value) return
  posterAction.value = 'weixin'
  try {
    const res = (await window.electronAPI?.invoke('zplayer:share:weixin-image', { dataUrl: modal.dataUrl })) as { ok: boolean, launched?: boolean, error?: string } | undefined
    if (res?.ok) {
      message.success(res.launched
        ? '海报已复制并打开微信，在聊天窗口按 Ctrl+V 粘贴发送'
        : '海报已复制到剪贴板（微信未自动打开），打开微信后按 Ctrl+V 粘贴发送')
      closePosterModal()
    }
    else {
      message.error(res?.error || '分享失败')
      posterAction.value = ''
    }
  }
  catch (e: any) {
    message.error(`分享失败：${e?.message || '未知原因'}`)
    posterAction.value = ''
  }
}

async function posterSave() {
  const modal = posterModal.value
  if (!modal || posterAction.value) return
  posterAction.value = 'save'
  try {
    const res = (await window.electronAPI?.invoke('zplayer:share:save-file', { dataUrl: modal.dataUrl, filename: modal.filename })) as { ok: boolean, error?: string } | undefined
    if (res?.ok) message.success('海报已保存到下载目录')
    else message.error(res?.error || '海报保存失败')
  }
  catch (e: any) {
    message.error(`保存失败：${e?.message || '未知原因'}`)
  }
  finally {
    posterAction.value = ''
  }
}

async function posterCopy() {
  const modal = posterModal.value
  if (!modal || posterAction.value) return
  posterAction.value = 'copy'
  try {
    const res = (await window.electronAPI?.invoke('zplayer:share:copy-image', { dataUrl: modal.dataUrl })) as { ok: boolean, error?: string } | undefined
    if (res?.ok) message.success('海报已复制到剪贴板')
    else message.error(res?.error || '剪贴板写入失败')
  }
  catch (e: any) {
    message.error(`复制失败：${e?.message || '未知原因'}`)
  }
  finally {
    posterAction.value = ''
  }
}

// ─── GIF 录制（滚动缓冲保留"刚刚过去"的画面，右键菜单/G 键开关）───
const GIF_FPS = 10
const GIF_MAX_SECONDS = 12
const gifRecorder = new GifRecorder()
const gifStatus = ref<{ phase: 'recording', elapsedMs: number } | { phase: 'encoding', progress: number } | null>(null)

function toggleGifRecord() {
  if (gifStatus.value?.phase === 'recording') {
    void finishGifRecord()
    return
  }
  if (gifStatus.value) return // 编码中忽略重复触发
  if (recStatus.value) {
    message.warning('请先结束正在进行的视频录制')
    return
  }
  const video = videoEl.value
  if (!video || !video.videoWidth) {
    message.warning('视频尚未就绪，无法录制 GIF')
    return
  }
  gifRecorder.start(video, {
    fps: GIF_FPS,
    maxSeconds: GIF_MAX_SECONDS,
    onTick: (ms) => {
      if (gifStatus.value?.phase === 'recording') gifStatus.value.elapsedMs = ms
    },
  })
  gifStatus.value = { phase: 'recording', elapsedMs: 0 }
  message.info(`开始录制 GIF（保存最近最多 ${GIF_MAX_SECONDS} 秒），再次按 G 或右键菜单结束`)
}

async function finishGifRecord() {
  // 换集守卫：编码耗时数秒，期间切集后旧内容不再弹面板（skipSession 随 initPlayer 递增）
  const session = skipSession
  const captured = gifRecorder.stop()
  if (!captured?.frames.length) {
    gifStatus.value = null
    message.warning('没有录制到画面')
    return
  }
  gifStatus.value = { phase: 'encoding', progress: 0 }
  try {
    const bytes = await encodeGifInWorker(captured.frames, captured.fps, (p) => {
      if (gifStatus.value?.phase === 'encoding') gifStatus.value.progress = p
    })
    if (session !== skipSession) return
    const filename = `${filmId.value || 'gif'}-${Math.round(videoEl.value?.currentTime ?? 0)}s.gif`
    const blobUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/gif' }))
    gifStatus.value = null
    openSharePanel({ kind: 'gif', blobUrl, bytes, filename, busy: false })
  }
  catch (e: unknown) {
    gifStatus.value = null
    message.error(`GIF 生成失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

// ─── 视频录制（MediaRecorder 实时录制：右键菜单/R 键开始，再按结束）───
const VIDEO_MAX_SECONDS = 600
const videoRecorder = new VideoRecorder()
const recStatus = ref<{ elapsedMs: number, ext: string } | null>(null)

function toggleVideoRecord() {
  if (recStatus.value) {
    void finishVideoRecord()
    return
  }
  if (gifStatus.value) {
    message.warning('请先结束正在进行的 GIF 录制')
    return
  }
  const video = videoEl.value
  if (!video || !video.videoWidth) {
    message.warning('视频尚未就绪，无法录制')
    return
  }
  const ext = videoRecorder.start(video, {
    onTick: (ms) => {
      if (!recStatus.value) return
      recStatus.value.elapsedMs = ms
      if (ms >= VIDEO_MAX_SECONDS * 1000) void finishVideoRecord()
    },
  })
  if (!ext) {
    message.error('当前环境不支持视频录制')
    return
  }
  recStatus.value = { elapsedMs: 0, ext }
  message.info('开始录制视频，再次按 R 或右键菜单结束')
}

let finishingVideoRecord = false
async function finishVideoRecord() {
  if (finishingVideoRecord) return // 时长到点自动结束与手动按 R 的竞态守卫
  finishingVideoRecord = true
  try {
    const session = skipSession
    const result = await videoRecorder.stop()
    recStatus.value = null
    if (!result) {
      message.warning('没有录制到内容')
      return
    }
    if (session !== skipSession) return // 已换集，旧内容不再弹面板
    const filename = `${filmId.value || 'record'}-${Math.round(videoEl.value?.currentTime ?? 0)}s.${result.ext}`
    const blobUrl = URL.createObjectURL(result.blob)
    openSharePanel({ kind: 'video', blobUrl, blob: result.blob, filename, busy: false })
  }
  finally {
    finishingVideoRecord = false
  }
}

/** DPlayer 内置截图按钮接管：clone 换节点移除 DPlayer 自带的「下载 DPlayer.png」监听，
 * 换成本地截图（片名命名 + 自动保存 + 分享面板）。节点克隆保留图标/气泡样式，
 * 且必须在 DPlayer 构造完成后做（其监听在构造期注册在原节点上）。 */
function takeoverDPlayerScreenshotButton() {
  const btn = playerLoader?.player.template?.camareButton
  if (!btn) return
  const clone = btn.cloneNode(true) as HTMLElement
  btn.replaceWith(clone)
  clone.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    screenshotVideo()
  })
  injectCacheButton(clone)
  injectPosterShareButton(clone)
}

/** 海报分享按钮：clone 截图按钮插到它旁边（同组同款渲染，气泡/悬停/图标尺寸零成本对齐），
 * 只换分享图标与气泡文案。磁力模式无截图按钮时没有注入锚点，海报入口走右键菜单。 */
function injectPosterShareButton(camare: HTMLElement) {
  if (!camare.parentElement) return
  const btn = camare.cloneNode(true) as HTMLElement
  btn.classList.add('dplayer-poster-icon')
  btn.setAttribute('data-balloon', '分享海报')
  const content = btn.querySelector('.dplayer-icon-content')
  if (content) content.innerHTML = POSTER_SHARE_SVG
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    openPosterShare()
  })
  camare.parentElement.insertBefore(btn, camare.nextSibling)
}

// Material「share」节点图标：DPlayer 图标全是无 fill 属性的单 path（颜色由 .dplayer svg path{fill:#fff} 接管）
const POSTER_SHARE_SVG
  = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
    + '<path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11'
    + 'c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81'
    + 'C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16'
    + 'c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z"/>'
    + '</svg>'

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

function toggleToolsExpanded() {
  toolsExpanded.value = !toolsExpanded.value
  // 收起时连带关掉打开中的弹层，避免菜单悬在收起态的锚点上
  if (!toolsExpanded.value) {
    showSubtitleMenu.value = false
    showCastMenu.value = false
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
    const api = (window as any).electronAPI
    const res = await api?.invoke?.('zplayer:dlna:search')
    castDevices.value = res?.devices ?? []
    if (!castDevices.value.length) castError.value = '未发现局域网 DLNA 设备（确认电视/盒子在同一网络且 DLNA 开启）'
  } finally {
    castSearching.value = false
  }
}

async function castTo(device: { controlURL: string, friendlyName: string }) {
  castError.value = ''
  try {
    const api = (window as any).electronAPI
    const res = await api?.invoke?.('zplayer:dlna:cast', {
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
  const res = await (window as any).electronAPI?.invoke?.('zplayer:dlna:control', {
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

/** 当前生效的跳过区间（标记/切集时刷新，timeupdate 消费）。 */
const livePlan = ref<IntroSkipPlan | null>(null)

/** 本集片尾自动跳过起点（initPlayer / 标记动作共同读写）。 */
let outroStartTime: number | null = null

const fmtMark = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

function canAutoSkipNow() {
  return playerStore.autoSkipIntroOutro && (!isInRoom.value || isOwner.value)
}

/** 标记 / 切集后重算当前生效区间（两级降级：番级标记 > 全局默认）。 */
function applyPlanNow() {
  const video = videoEl.value
  if (!video) return
  const duration = video.duration
  const plan = introSkip.getPlan(filmName.value, Number.isFinite(duration) ? duration : 0)
  livePlan.value = plan
  outroStartTime = canAutoSkipNow() && plan.ed ? plan.ed.start : null
  showQuickSkip.value = !introSkip.hasPerFilmData(filmName.value) && playerStore.autoSkipIntroOutro
}

// LunaTV 式标记：当前位置 = 片头结束点 / 片尾开始点（记录到番，全剧集生效）
function markIntroFromCurrent() {
  const video = videoEl.value
  if (!video) return
  const time = video.currentTime
  if (!Number.isFinite(time) || time <= 0) return
  introSkip.recordBehavior(filmName.value, Math.round(time))
  applyPlanNow()
  playerLoader?.player.notice(`已标记片头结束点 ${fmtMark(time)}，本番所有剧集生效`)
}

function markOutroFromCurrent() {
  const video = videoEl.value
  if (!video) return
  const duration = video.duration
  const time = video.currentTime
  if (!Number.isFinite(duration) || !Number.isFinite(time) || time <= 0 || time >= duration) return
  const tail = Math.max(1, Math.round(duration - time))
  introSkip.recordBehavior(filmName.value, undefined, tail)
  // 当前已播到新片尾起点之内时，本集不因这次标记立即切集
  if (canAutoSkipNow() && time >= duration - tail) hasSkippedOutro.value = true
  applyPlanNow()
  playerLoader?.player.notice(`已标记片尾起点 -${fmtMark(tail)}，本番所有剧集生效`)
}
// === 路由参数 ===
const filmId = ref('')
const filmName = ref('')
const filmPic = ref('')
const playFlag = ref('')
const playUrls = ref<string[]>([])
const playUrlNames = ref<string[]>([])
const currentIndex = ref(0)
const seekTime = ref(0)
const currentPlayUrl = ref('')
const currentPlaybackUrl = ref('')
const hasResumed = ref(false)
const hasSkippedOutro = ref(false)

// === 播放器状态 ===
const loading = ref(true)
const error = ref('')
const showEpisodes = ref(false)
const episodesRendered = ref(false)
const epListRef = ref<HTMLDivElement | null>(null)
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

// === 派生 ===
const episodes = computed(() => playUrls.value.map((raw, i) => {
  return { index: i, ...parseEpisodeUrl(raw, i) }
}))

function getEpisodeName(index: number): string {
  return playUrlNames.value[index] || episodes.value[index]?.name || `第${index + 1}集`
}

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
  saveProgress()
  // Emby 源：结束回报（Stopped + 清会话，服务端标记「已看/继续观看」）
  endEmbyPlayback(videoEl.value?.currentTime)
  scheduleDataSync()
  handoffToMiniPlayer()
  window.removeEventListener('keydown', onSubtitleHotkey)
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
  hasResumed.value = false
  seekTime.value = seek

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
  hasSkippedOutro.value = false

  try {
    playerLoader = await createDPlayerLoader({
      container,
      url,
      seek,
      // desktop:Electron 完整 Chromium 直连,不需要代理
      proxyUrl: u => u,
      adStripLoader,
      // desktop 独有:弹幕 + 右键标记片头/片尾
      extendOptions: async (options) => {
        // DPlayer 内置截图按钮（接管逻辑见 takeoverDPlayerScreenshotButton）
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
              options.apiBackend = makeDPlayerBackend(danmakuClient, remoteMatchId)
            }
            else {
              // 本地:直接用 currentDanmakuId() 作 storage key
              options.apiBackend = makeDPlayerBackend(danmakuClient, videoMatchId)
            }
            return options
          }

          // 3) 内嵌走完:直接用 matchId = currentDanmakuId()(与 localStorage 体系对齐)
          options.apiBackend = makeDPlayerBackend(danmakuClient, videoMatchId)
        }
        return options
      },
      // onloadedmetadata(composable 已设 playbackRate)
      onMetadata: ({ video, player }) => {
        loading.value = false
        const duration = video.duration
        // 两级降级:番级手动标记 > 全局默认值
        const plan = introSkip.getPlan(filmName.value, duration)
        livePlan.value = plan
        const canAutoSkip = playerStore.autoSkipIntroOutro && (!isInRoom.value || isOwner.value)

        let startAt = seek
        outroStartTime = canAutoSkip && plan.ed ? plan.ed.start : null
        // 起播跳过 + 续播不闪跳:续播点在 OP 区间内 → 直接起播于 op.end
        if (canAutoSkip && plan.op && Number.isFinite(duration)) {
          const opEnd = Math.min(plan.op.end, duration - 1)
          if (opEnd > 0) startAt = Math.max(startAt, opEnd)
        }
        seekTime.value = startAt
        // 已续播到片尾时不再立刻切集,让用户把这一段看完。
        hasSkippedOutro.value = outroStartTime != null && startAt >= outroStartTime
        if (startAt > 0 && Number.isFinite(duration)) player.seek(startAt)

        // 兜底教学按钮:尚无手动标记时显示
        showQuickSkip.value = !introSkip.hasPerFilmData(filmName.value) && playerStore.autoSkipIntroOutro
        showOutroSkip.value = false
      },
      // ontimeupdate:端独有全部时间相关逻辑
      onTimeUpdate: ({ video, player }) => {
        const time = video.currentTime
        const duration = video.duration || 0
        if (time <= 0) return
        // AB 循环：越过 B 点回跳 A 点（timeupdate 粒度 ~250ms，回跳精度足够观看）
        if (abLoop.value?.b != null && time >= abLoop.value.b) {
          video.currentTime = abLoop.value.a
          return
        }
        // 字幕渲染（overlay 未挂载时惰性挂载）
        if (!subtitle.overlay.isAttached) {
          const c = playerContainer.value
          if (c) subtitle.overlay.attach(c)
        }
        subtitle.overlay.tick(time)
        // 快速跳过按钮:无逐片缓存 + 片头区域(<180s)显示;用户拖走/跳过后隐藏。
        if (showQuickSkip.value && (time > 180 || time < 5)) showQuickSkip.value = false
        // 片尾跳过提示:进入片尾区(outro 起点 或 最后 90s)时显示。
        const outroThreshold = outroStartTime ?? (duration > 0 ? duration - 90 : null)
        showOutroSkip.value = playerStore.autoSkipIntroOutro
          && outroThreshold != null
          && time >= outroThreshold - 5
          && time < duration - 1
        // 等待 seek 完成
        if (seekTime.value > 0 && !hasResumed.value) {
          if (time >= seekTime.value * 0.5) hasResumed.value = true
          return
        }
        if (autoSkipOutro(video, outroStartTime, skipSession)) return
        // op 区间自动跳(livePlan 支持数据迟到生效)
        const live = livePlan.value
        if (
          live?.op
          && playerStore.autoSkipIntroOutro
          && (!isInRoom.value || isOwner.value)
          && time >= live.op.start
          && time < live.op.end - 5
        ) {
          player.seek(live.op.end)
          showQuickSkip.value = false
          return
        }
        // 每 5s 保存进度
        const now = Date.now()
        if (now - lastSaveTime < 5000) return
        lastSaveTime = now
        persistProgress(time, video.duration || 0)
      },
      onFatalError: (msg) => {
        error.value = msg
        loading.value = false
      },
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

  videoEl.value = playerLoader!.video
  // 内置相机按钮接本地截图（clone 换节点摘掉 DPlayer 默认「下载 DPlayer.png」回调）
  takeoverDPlayerScreenshotButton()
}

/** 快速跳过：跳到 OP 结束区域（+quickSkipSeconds）。尚无片头标记时落点即 head（零成本学习，不覆盖精确标记）。 */
function quickSkip() {
  const video = videoEl.value
  if (!video || !Number.isFinite(video.duration)) return
  const target = Math.min(video.currentTime + playerStore.quickSkipSeconds, video.duration - 1)
  // 期 3:playerLoader 持有 DPlayer 实例,seek 走 player.seek(target)
  playerLoader?.player.seek(target)
  if (!introSkip.hasMark(filmName.value, 'head')) {
    introSkip.recordBehavior(filmName.value, Math.round(target))
    applyPlanNow()
  }
  showQuickSkip.value = false
}

/** 片尾跳过：tail = duration - currentTime；最后一集或关闭自动下一集时暂停。 */
function skipOutro() {
  showOutroSkip.value = false
  const video = videoEl.value
  if (video && Number.isFinite(video.duration)) {
    // 尚无片尾标记时记忆本次位置；已有精确标记不覆盖
    if (!introSkip.hasMark(filmName.value, 'tail')) {
      introSkip.recordBehavior(filmName.value, undefined, Math.round(video.duration - video.currentTime))
      applyPlanNow()
    }
  }
  if (isTorrent.value) {
    if (video) video.pause()
    return
  }
  if (playerStore.autoPlayNext && currentIndex.value < playUrls.value.length - 1) {
    switchEpisode(currentIndex.value + 1)
  } else {
    if (video) video.pause()
  }
}

/** 标记后让当前这一集立即吃到新区间（播放器未初始化时静默跳过）。 */
function applyPlanNowIfPlayerReady() {
  const video = videoEl.value
  if (video && Number.isFinite(video.duration) && video.duration > 0) {
    applyPlanNow()
  }
}

function autoSkipOutro(video: HTMLVideoElement, outroStartTime: number | null, session: number): boolean {
  if (
    session !== skipSession
    || hasSkippedOutro.value
    || isTorrent.value
    || outroStartTime == null
    || !playerStore.autoSkipIntroOutro
    || (isInRoom.value && !isOwner.value)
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

function destroyPlayer(opts: { silent?: boolean } = {}) {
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
  // 截图/GIF/录屏:换集丢弃未完成的录制与分享面板（GIF/视频 blob 一并回收）
  gifRecorder.dispose()
  videoRecorder.dispose()
  gifStatus.value = null
  recStatus.value = null
  if (sharePanel.value) closeSharePanel()
  posterModal.value = null
  cacheBtnEl = null
  videoEl.value = null
  playerEpisodeIndex = -1
}

// === 进度保存 ===
let lastSaveTime = 0

function persistProgress(time: number, duration: number) {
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

function prevEpisode() { if (currentIndex.value > 0) switchEpisode(currentIndex.value - 1) }
function nextEpisode() { if (currentIndex.value < playUrls.value.length - 1) switchEpisode(currentIndex.value + 1) }
function toggleEpisodes() {
  // 宽屏布局选集面板常驻，中央按钮只作位置指示
  if (isWideLayout.value) return
  showEpisodes.value = !showEpisodes.value
  if (showEpisodes.value) {
    episodesRendered.value = true
    if (episodeScrollTargetIndex.value !== currentIndex.value) scrollCurrentEpisodeIntoView()
  }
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

async function handleSwitchSource(candidate: SourceSwitchCandidate) {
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
    const target = await loadSwitchTarget(candidate, {
      name: getEpisodeName(currentIndex.value),
      index: currentIndex.value,
    })
    if (!target) {
      recoverFromSwitchFailure(`「${candidate.siteName}」详情加载失败，换源未生效`)
      return
    }

    siteStore.setCurrentSite(candidate.siteId)
    filmId.value = target.detail.id
    filmName.value = target.detail.name || filmName.value
    filmPic.value = target.detail.pic || ''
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
    isWideLayout.value = entries[0].contentRect.width >= WIDE_LAYOUT_MIN_WIDTH
  })
  if (pageRef.value) layoutResizeObserver.observe(pageRef.value)
})
onUnmounted(() => {
  document.removeEventListener('fullscreenchange', onDocFullscreenChange)
  layoutResizeObserver?.disconnect()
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
</script>

<template>
  <div ref="pageRef" class="player-page -no-drag">
    <div class="player-layout" :class="{ 'is-wide': isWideLayout && !isTorrent }">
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
      <div
        class="dp-wrap"
        @dragover.prevent
        @drop.prevent="onSubtitleDrop"
      >
        <div ref="playerContainer" class="dplayer-host"></div>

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
          </div>
        </div>

        <!-- 右上工具组：默认整组收起，点最右侧小圆标展开（换源/字幕/磁力/投屏/字幕选项） -->
        <div v-if="showSubtitleMenu || showCastMenu" class="tools-backdrop" @click="showSubtitleMenu = false; showCastMenu = false"></div>
        <div class="media-tools" :class="{ collapsed: !toolsExpanded }">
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
          <button class="tool-btn" title="磁力 / 种子播放" @click="showTorrentAdd = true">
            磁力
          </button>
          <button
            class="tool-btn"
            :class="{ active: castActiveControl }"
            :title="castable ? 'DLNA 投屏到局域网设备' : '本地/代理流暂不支持投屏（仅公网直链）'"
            :disabled="!castable"
            @click.stop="toggleCastMenu"
          >
            {{ castActiveControl ? '投屏中' : '投屏' }}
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
          :current-site-id="siteStore.currentSiteId"
          :current-site-name="siteStore.currentSite?.name"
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

      <!-- 信息卡 -->
      <div class="info-card">
        <div class="info-poster" :style="filmPic ? { backgroundImage: `url(${proxyResourceUrl(filmPic)})` } : {}">
          <n-icon v-if="!filmPic" :component="FilmOutline" class="info-poster-empty" />
        </div>
        <div class="info-body">
          <div class="info-title font-display">{{ filmName || '加载中...' }}</div>
          <div class="info-ep">{{ getEpisodeName(currentIndex) }}</div>
        </div>
      </div>

      <!-- 快捷导航（torrent 模式单文件，无选集概念） -->
      <div v-if="!isTorrent" class="quick-nav">
        <button class="nav-item prev" :class="{ disabled: currentIndex === 0 || syncDisableControls }" @click="prevEpisode">
          <svg width="16" height="16" viewBox="0 0 16 16"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
          <span>上一集</span>
        </button>
        <button class="nav-item center" :class="{ disabled: syncDisableControls }" @click="toggleEpisodes">
          <span class="nav-label-main">{{ isWideLayout ? `第 ${currentIndex + 1} 集` : (showEpisodes ? '收起' : '选集') }}</span>
          <span class="nav-count">{{ isWideLayout ? `共 ${playUrls.length} 集` : `${currentIndex + 1}/${playUrls.length}` }}</span>
        </button>
        <button class="nav-item next" :class="{ disabled: currentIndex >= playUrls.length - 1 || syncDisableControls }" @click="nextEpisode">
          <span>下一集</span>
          <svg width="16" height="16" viewBox="0 0 16 16"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
        </button>
      </div>

      <!-- 选集列表（宽屏布局下常驻右侧，见 .player-layout.is-wide） -->
      <aside v-if="!isTorrent && episodesRendered" v-show="showEpisodes || isWideLayout" ref="epListRef" class="ep-list side-col">
        <div class="ep-grid">
          <button
            v-for="ep in episodes"
            :key="ep.index"
            :data-episode-index="ep.index"
            class="ep"
            :class="{ active: ep.index === currentIndex, disabled: syncDisableControls }" :disabled="syncDisableControls"
            :title="ep.name"
            @click="switchEpisode(ep.index)"
          >
            {{ ep.name || `第${ep.index + 1}集` }}
          </button>
        </div>
      </aside>
    </div>

    <!-- 海报分享：n-modal teleport 到 body 全窗口居中（不困在播放器容器里，打开前先退全屏） -->
    <n-modal
      :show="!!posterModal"
      preset="card"
      title="分享海报"
      style="width: auto; max-width: 94vw"
      @close="closePosterModal"
      @mask-click="closePosterModal"
    >
      <div v-if="posterModal" class="poster-body">
        <div class="poster-preview">
          <img :src="posterModal.dataUrl" alt="分享海报">
        </div>
        <div class="poster-side">
          <p class="poster-side-desc">封面已装裱成海报墙，扫码直接跳到这一集继续看。</p>
          <div class="poster-actions">
            <button class="share-btn primary poster-btn" :disabled="!!posterAction" @click="posterShareToWeixin">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 2.5C4 2.5 2.7 3.4 2.1 4.7L8 7.9l5.9-3.2C13.3 3.4 12 2.5 10.5 2.5h-5zM2 5.7v5.3c0 1.4 1.1 2.5 2.5 2.5h7c1.4 0 2.5-1.1 2.5-2.5V5.7L8 9 2 5.7z" fill="currentColor"/></svg>
              {{ posterAction === 'weixin' ? '处理中…' : '分享到微信' }}
            </button>
            <button class="share-btn poster-btn" :disabled="!!posterAction" @click="posterSave">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5v8.6m0 0L4.7 6.8M8 10.1l3.3-3.3M2.5 12.5v1.5h11v-1.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
              保存海报
            </button>
            <button class="share-btn poster-btn text-btn" :disabled="!!posterAction" @click="posterCopy">
              <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="9" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M11.5 4V2.8c0-.4-.3-.8-.8-.8H3.8c-.4 0-.8.3-.8.8v8.4c0 .4.3.8.8.8H4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
              复制图片
            </button>
          </div>
          <p class="poster-side-foot">二维码指向当前剧集的播放地址；部分源的地址有时效，尽早扫码。</p>
        </div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.player-page { padding: 24px; }
/* 窄窗口：单列上下堆叠；宽窗口（.is-wide，由 ResizeObserver 按页面可用宽判定，非屏幕分辨率）：
   左列 = 面包屑/播放器/信息/缓存/导航，右列 = 选集面板常驻 sticky */
.player-layout {
  max-width: 1100px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.player-layout.is-wide {
  max-width: 1520px;
  grid-template-columns: minmax(0, 1fr) 300px;
}
/* 宽屏左列各块固定占第 1 列；选集面板独占第 2 列并跨全部行。
   注意只能写死行数（当前左列 5 块）：网格行全是隐式的，1 / -1 的负数
   只数显式网格、会退化成 span 1。左列增减块数时必须同步这里。 */
.player-layout.is-wide > :not(.side-col) { grid-column: 1; }
.player-layout.is-wide > .side-col {
  grid-column: 2;
  grid-row: 1 / 6;
  position: sticky;
  top: 0;
  /* 可视高度 = 视口 - 顶栏 48 - 底部播放条 64 - 余量 */
  max-height: calc(100vh - 136px);
  padding: 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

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

/* GIF 录制/生成角标（左上角，避开 DPlayer 控件区） */
.gif-status-badge {
  position: absolute;
  top: 12px;
  left: 12px;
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

/* 海报分享弹层（n-modal card 提供背景与边框）：海报本体是主角，预览给足尺寸，操作列靠右。
   img 必须用显式 max-height——n-modal 卡片高度随内容生长，父级没有可参照的 100% 高度 */
.poster-body {
  display: flex;
  align-items: stretch;
  gap: 18px;
}
.poster-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
}
.poster-preview img {
  display: block;
  width: auto;
  height: auto;
  max-width: min(52vw, 480px);
  max-height: min(68vh, 640px);
  object-fit: contain;
  border-radius: 12px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
}
.poster-side {
  width: 220px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 10px;
}
.poster-side-title {
  margin: 0 0 2px;
  font-size: 17px;
  font-weight: 600;
  color: #fff;
  letter-spacing: 0.02em;
  line-height: 1.3;
}
.poster-side-desc {
  margin: 0 0 14px;
  font-size: 12.5px;
  line-height: 1.55;
  color: rgba(255, 255, 255, 0.55);
}
.poster-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.poster-side-foot {
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: rgba(255, 255, 255, 0.4);
}

/* 海报弹层按钮：覆盖通用 .share-btn 胶囊，统一圆角 12，三档清晰分层（主 / 次 / 文字），无外发光 */
.poster-side .share-btn.poster-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  padding: 9px 14px;
  border-radius: 12px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease,
    transform 0.1s ease, filter 0.18s ease;
}
.poster-side .share-btn.poster-btn svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}
.poster-side .share-btn.poster-btn:active:not(:disabled) { transform: translateY(0.5px); }
.poster-side .share-btn.poster-btn:disabled { opacity: 0.5; cursor: default; }

/* 主：accent 实色 + transparent border */
.poster-side .share-btn.primary.poster-btn {
  background: var(--accent);
  color: #fff;
  font-weight: 600;
  border: 1px solid transparent;
}
.poster-side .share-btn.primary.poster-btn:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--accent);
}

/* 次：透明背景 + 1px outline border（明显但低权重） */
.poster-side .share-btn.poster-btn:not(.primary):not(.text-btn) {
  background: transparent;
  color: rgba(255, 255, 255, 0.85);
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.poster-side .share-btn.poster-btn:not(.primary):not(.text-btn):hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.22);
  color: #fff;
}

/* 文字按钮：复制图片 / 关闭，最弱权重 */
.poster-side .share-btn.text-btn.poster-btn {
  background: transparent;
  color: rgba(255, 255, 255, 0.55);
  border: 1px solid transparent;
  padding: 7px 14px;
  font-size: 12px;
}
.poster-side .share-btn.text-btn.poster-btn:hover:not(:disabled) {
  color: rgba(255, 255, 255, 0.85);
  background: rgba(255, 255, 255, 0.03);
}

/* 右上工具组：字幕 / 磁力 / 弹出菜单 */
.media-tools {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 60;
  display: flex;
  align-items: center;
  gap: 6px;
}
.tools-backdrop {
  position: fixed;
  inset: 0;
  z-index: 55;
}
.tool-btn {
  padding: 5px 14px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.2s, color 0.2s, transform 0.15s;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.tool-btn:hover { background: var(--accent); color: #fff; transform: scale(1.04); }
.tool-btn:active { transform: scale(0.97); }
.tool-chevron { padding: 5px 8px; }
.tool-chevron.open { background: var(--accent); color: #fff; border-color: var(--accent); }
.tool-chevron svg { transition: transform 0.2s; }
.tool-chevron.open svg { transform: rotate(180deg); }

/* 收起/展开：默认整组收起只留最右小圆标；胶囊淡出+右移（右缘锚定，小圆标位置不动） */
.tool-toggle { padding: 6px 9px; }
.tool-toggle svg { transition: transform 0.2s; }
.media-tools:not(.collapsed) .tool-toggle svg { transform: rotate(180deg); }
.media-tools .tool-btn {
  transition: background 0.2s, color 0.2s, transform 0.15s, opacity 0.18s ease, visibility 0.18s;
}
.media-tools.collapsed .tool-btn:not(.tool-toggle) {
  opacity: 0;
  transform: translateX(8px);
  visibility: hidden;
  pointer-events: none;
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

/* 信息卡 */
.info-card {
  display: flex;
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
.info-poster-empty {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  font-size: 38px; opacity: 0.18; color: var(--text-secondary);
}
.info-body { display: flex; flex-direction: column; justify-content: center; gap: 4px; }
.info-title { font-size: 16px; font-weight: 700; color: var(--text-primary); letter-spacing: -0.01em; }
.info-ep { font-size: 12px; color: var(--accent); font-weight: 500; }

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
.nav-item:hover:not(.disabled) { border-color: var(--accent); color: var(--accent); }
.nav-item.disabled { opacity: 0.35; pointer-events: none; }
.nav-item.center { flex: 1; flex-direction: column; gap: 2px; }
.nav-label-main { font-size: 14px; font-weight: 600; color: var(--text-primary); }
.nav-count { font-size: 11px; color: var(--text-muted); }

/* 选集列表 */
/* position:relative 让列表成为按钮的 offsetParent，滚动定位走 offsetTop 布局坐标（宽屏态为 sticky 同样成立） */
.ep-list { position: relative; max-height: 320px; overflow-y: auto; }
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
.ep:hover:not(.disabled) { border-color: var(--accent); color: var(--accent); }
.ep.disabled { opacity: 0.35; pointer-events: none; }
.ep.active {
  background: var(--accent-bg);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}

.cast-menu { min-width: 260px; max-height: 320px; overflow-y: auto; }
.cast-error { color: var(--danger); cursor: default; }
.cast-active { color: var(--accent); font-weight: 600; }
</style>
