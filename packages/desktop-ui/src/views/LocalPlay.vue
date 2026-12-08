<script setup lang="ts">
// 本地播放（三 tab）：本地文件 / WebDAV 网盘 / 网盘文件
// 本地与 WebDAV 走主进程 127.0.0.1 流服务（<video> 带不了 Authorization）；
// 网盘文件由 DriveTab 注册带 Cookie 的媒体代理。视觉稿：zplayer.pen 本地播放两帧。
import type { Component } from 'vue'
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import {
  AlertCircleOutline,
  AddOutline,
  ChevronBackOutline,
  CloudOutline,
  CreateOutline,
  EyeOffOutline,
  EyeOutline,
  FilmOutline,
  FolderOpenOutline,
  FolderOutline,
  GridOutline,
  ListOutline,
  MusicalNotesOutline,
  RefreshOutline,
  ScanOutline,
  SearchOutline,
  ServerOutline,
  ShieldCheckmarkOutline,
  TimeOutline,
  TvOutline,
  VideocamOutline,
} from '@vicons/ionicons5'
import type { WebDAVConfig } from '@zplayer/shared/core'
import { tmdbSearch, useSettingStore } from '@zplayer/shared/video'
import {
  listWebDAVDir,
  loadPersistedDavMediaAccounts,
  migrateLegacyDavMediaAccounts,
  persistDavMediaAccounts,
  probeDavMediaPersistMode,
  WEBDAV_AUDIO_EXTENSIONS,
  WEBDAV_IMAGE_EXTENSIONS,
  WEBDAV_VIDEO_EXTENSIONS,
  type DavMediaPersistMode,
  type WebDAVDirEntry,
} from '@/utils/webdav'
import {
  createVideoProbe,
  isProbeCacheFresh,
  readProbeCache,
  saveProbeCache,
  type DavDirKind,
  type DavProbeCacheEntry,
} from '@/utils/dav-content-probe'
import { useDavMediaWall } from '@/composables/useDavMediaWall'
import { useDavAudioMeta } from '@/composables/useDavAudioMeta'
import { useDavFolderCover, type DavFolderCoverInfo } from '@/composables/useDavFolderCover'
import { useDavImageThumbs } from '@/composables/useDavImageThumbs'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { pickSidecarImage } from '@/utils/dav-media'
import DavMediaCard from '@/components/dav/DavMediaCard.vue'
import DavImageViewer from '@/components/dav/DavImageViewer.vue'
import DavThumbImg from '@/components/dav/DavThumbImg.vue'
import DavEpisodePicker from '@/components/dav/DavEpisodePicker.vue'
import { groupDavVideos, naturalCompare, sortDavEntries, type DavSeries } from '@/utils/dav-group'
import LocalPlayerStage from '@/components/local/LocalPlayerStage.vue'
import type { MusicSong } from '@zplayer/shared/music'
import { getDesktopPlatform } from '@/platform/current'
import { fetchResourceAsDataUrl } from '@/api/http'
import DriveTab from './drive/DriveTab.vue'

interface LocalFile {
  name: string
  path: string
  size: number
}

const tab = ref<'local' | 'webdav' | 'drive'>('local')
/** 播放进度落盘后自增：让「最近播放」与卡片进度条在播放中也能刷新（5s 一次） */
const davResumeVersion = ref(0)

/** 播放源：统一交给 LocalPlayerStage（内置 DPlayer；HLS 由 loader 内部 hls.js 接管） */
// source 决定播放区归属：三个 tab 共用 current，必须按 source 门控，否则跨 tab 串画面
interface PlayTarget {
  label: string
  url: string
  kind?: 'file' | 'hls'
  source: 'local' | 'webdav' | 'drive'
  /** 内置 DPlayer 的起播类型：代理 URL 没有扩展名，必须由源文件类型决定 */
  playerKind: 'direct' | 'hls'
  /** 续播点（秒）；0 表示从头播 */
  seek?: number
}

// ─── 播放进度持久化（C15 补测项：自放 <video> 此前无进度记忆，第三条「播 URL」路径）───
// localStorage 单键多条目（LRU 50）；resumeKey 用稳定标识（本地=文件路径，WebDAV=账号+远端路径），
// 不能用播放 URL——port/token 是会话态，跨会话会变。
const RESUME_KEY = '__local_play_resume__'
// 当前播放器实例里的 <video>（由 LocalPlayerStage 在 metadata 时回传）；
// 不再用模板 ref —— 播放器可能因换片/切 tab 重建。
let stageVideo: HTMLVideoElement | null = null
let resumeKey = ''
let lastSaveAt = 0

interface LocalResumeEntry { time: number, duration: number, updatedAt: number }

function loadResumeMap(): Record<string, LocalResumeEntry> {
  try { return JSON.parse(localStorage.getItem(RESUME_KEY) || '{}') } catch { return {} }
}

function saveResume(k: string, time: number, duration: number) {
  if (!k || time < 5) return
  try {
    const map = loadResumeMap()
    map[k] = { time, duration, updatedAt: Date.now() }
    const entries = Object.entries(map).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 50)
    localStorage.setItem(RESUME_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch { /* 忽略 */ }
}

function onVideoTimeUpdate(video: HTMLVideoElement) {
  const now = Date.now()
  if (now - lastSaveAt < 5000) return // 5s 节流（与 Player.persistProgress 同节奏）
  lastSaveAt = now
  saveResume(resumeKey, video.currentTime || 0, video.duration || 0)
  if (resumeKey.startsWith('dav:')) davResumeVersion.value++
}

/** 换视频 / 关页前冲刷：节流窗口内的最后几秒不丢（Player.vue onUnmounted 保存同款兜底）。 */
function flushResume() {
  const v = stageVideo
  if (!v || !resumeKey) return
  lastSaveAt = Date.now()
  saveResume(resumeKey, v.currentTime || 0, v.duration || 0)
}

/** 有效续播点：>30s 且未播到尾部（最后 10s 内重头，避免「看完重进卡片尾」）。 */
function resumeSeekFor(key: string): number {
  const saved = loadResumeMap()[key]
  if (saved && saved.time > 30 && (!saved.duration || saved.time < saved.duration - 10)) return saved.time
  return 0
}

/** LocalPlayerStage 在 metadata 后回传真实 video 元素，进度保存与冲刷都以它为准。 */
function onVideoMetadata(video: HTMLVideoElement) {
  stageVideo = video
}

// ─── 本地 tab ───
const files = ref<LocalFile[]>([])
const folder = ref('')
const current = ref<PlayTarget | null>(null)
/** 当前播放的本地文件（用于路径 / 大小 / 格式元信息条） */
const currentLocal = ref<LocalFile | null>(null)
const busy = ref(false)
const hint = ref('')
/** 播放期错误（地址过期 / 403 / 解码失败）；与 tab 内提示分开，跟着播放器显示 */
const playError = ref('')
const lastPort = ref(0)
const lastToken = ref('')
const filterKeyword = ref('')

const filteredFiles = computed(() => {
  const kw = filterKeyword.value.trim().toLowerCase()
  return kw ? files.value.filter(f => f.name.toLowerCase().includes(kw)) : files.value
})

function fmtSize(size: number): string {
  if (!size) return ''
  if (size > 1024 ** 3) return `${(size / 1024 ** 3).toFixed(2)} GB`
  if (size > 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MB`
  return `${(size / 1024).toFixed(0)} KB`
}

function fileExt(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : '视频'
}

/** 桌面桥：Electron 随 legacyServices，Tauri 经 localFiles + 原生对话框接线。 */
function desktopLegacy() {
  const caps = getDesktopPlatform().capabilities
  return caps.legacyServices || caps.localFiles ? getDesktopPlatform().legacy : undefined
}

async function pick(pickFolder = false) {
  if (busy.value) return
  busy.value = true
  hint.value = ''
  try {
    // capability 判定：legacy 不可用时 res=undefined，仍走下方 !res?.ok 降级分支
    const legacy = desktopLegacy()
    const res = await legacy?.invoke<any>('zplayer:local:pick', { folder: pickFolder })
    if (!res?.ok) {
      hint.value = res?.error || '本地播放需要桌面服务，此版本暂未开放'
      return
    }
    if (res.canceled) return
    files.value = res.files
    folder.value = res.folder
    current.value = null
    currentLocal.value = null
    filterKeyword.value = ''
    lastPort.value = res.port
    lastToken.value = res.token
    // 选了即播（单文件/文件夹均播第一个，用户可在列表里换）
    if (res.files.length) playLocal(res.files[0])
  }
  finally {
    busy.value = false
  }
}

function playLocal(file: LocalFile) {
  const p = lastPort.value
  const t = lastToken.value
  if (!p || !t) return
  flushResume() // 上一条视频节流窗口内的尾巴落盘
  stageVideo = null
  playError.value = ''
  // 视频起播时停掉全局音乐播放器（两者同时出声会叠音）
  if (musicPlayer.musicStore.currentSong) musicPlayer.stopMusic()
  currentLocal.value = file
  resumeKey = `local:${file.path}`
  current.value = {
    label: folder.value ? `${folder.value} · ${file.name}` : file.name,
    url: `http://127.0.0.1:${p}/media?token=${t}&path=${encodeURIComponent(file.path)}`,
    source: 'local',
    playerKind: 'direct',
    seek: resumeSeekFor(resumeKey),
  }
}

// ─── WebDAV tab ───
interface DavAccount extends WebDAVConfig {
  name: string
  accId: string
  port: number
  token: string
  /** 最近一次列目录是否成功（会话态，不持久化）——只有它才算「已连接」 */
  connected?: boolean
  /** 最近一次列目录被 401 拒绝：UI 要显示认证失败，不能假装连上了 */
  authFailed?: boolean
}
const davAccounts = ref<DavAccount[]>([])
/** 首屏加载完成前不回写，避免空数组覆盖已存账号 */
let davAccountsReady = false
/** 凭据持久化去向：secure=系统加密存储；fallback=无凭据桥，只存了非敏感字段 */
const davPersistMode = ref<DavMediaPersistMode>('secure')
/** 上次写盘的内容指纹：connected 之类的会话态变更不该触发写盘 */
let lastPersistedFingerprint = ''

/** 只取需要持久化的凭据字段（port/token 是会话态，不落盘）。 */
function davCredentialRecords(list: DavAccount[]) {
  return list.map(({ name, accId, url, username, password, remotePath }) => ({ name, accId, url, username, password, remotePath }))
}

/**
 * 加载已保存的 WebDAV 媒体账号。
 * 凭据不再放 localStorage：走平台凭据桥（Electron=safeStorage 加密文件，
 * Tauri=appData DPAPI 信封）；老版本的明文 localStorage 档一次性迁进加密存储。
 */
async function loadDavAccounts() {
  davPersistMode.value = await probeDavMediaPersistMode()
  await migrateLegacyDavMediaAccounts()
  const saved = await loadPersistedDavMediaAccounts()
  const loaded = (saved || []).map(rec => ({
    ...rec,
    remotePath: rec.remotePath || '/',
    // port/token 是会话态（服务随应用退出清空），浏览时由主进程重注册补齐
    port: 0,
    token: '',
    connected: false,
    authFailed: false,
  }))
  // 加载期间用户可能已经手动加过账号：合并而不是整体覆盖，别把刚加的账号冲掉
  const added = davAccounts.value.filter(a => !loaded.some(l => l.accId === a.accId))
  davAccounts.value = [...loaded, ...added]
  // 指纹先对齐已加载的列表：避免「首屏回写一次空列表」把主进程里的账号文件删掉
  lastPersistedFingerprint = JSON.stringify(davCredentialRecords(loaded))
  davAccountsReady = true
  // 账号是异步到的：此时若正停在 WebDAV tab，需要补一次「选中首个账号并读根目录」
  ensureDavActive()
}

watch(davAccounts, (list) => {
  if (!davAccountsReady) return
  const records = davCredentialRecords(list)
  const fingerprint = JSON.stringify(records)
  if (fingerprint === lastPersistedFingerprint) return
  lastPersistedFingerprint = fingerprint
  void persistDavMediaAccounts(records).then((mode) => { davPersistMode.value = mode })
}, { deep: true })

onMounted(() => {
  void loadDavAccounts()
})
const davForm = reactive({ name: '', baseUrl: '', username: '', password: '', remotePath: '/' })
/** 密码默认遮蔽，眼睛按钮切换明文（只在表单内，不落盘、不进日志） */
const davShowPassword = ref(false)

// 常见 WebDAV 服务商：选中即带出地址，省掉手输。固定地址的服务商（坚果云）连地址都不用填；
// 模板型（NAS / Alist / Nextcloud）主机各人不同，仍需补全，但给了占位示例。
interface DavPreset { id: string, label: string, url: string, placeholder?: string, hint?: string }
const DAV_PRESETS: DavPreset[] = [
  { id: 'jianguoyun', label: '坚果云', url: 'https://dav.jianguoyun.com/dav/', hint: '坚果云要填网页端创建的应用密码，不能用登录密码' },
  { id: 'alist', label: 'Alist / OpenList', url: '', placeholder: 'http://192.168.1.10:5244/dav/', hint: 'Alist 可把百度网盘等第三方盘转成 WebDAV' },
  { id: 'synology', label: '群晖 NAS', url: '', placeholder: 'http://192.168.1.10:5005/dav/' },
  { id: 'zspace', label: '极空间 NAS', url: '', placeholder: 'http://192.168.1.10:5005' },
  { id: 'nextcloud', label: 'Nextcloud', url: '', placeholder: 'https://cloud.example.com/remote.php/dav/files/你的用户名/' },
  { id: 'custom', label: '自定义地址', url: '', placeholder: 'https://…' },
]
const davPresetId = ref<string | null>(null)
const davPreset = computed(() => DAV_PRESETS.find(p => p.id === davPresetId.value) ?? null)
/** 原生 select 的取值桥（页面控件统一成一套自定义风格，不再混 Naive UI 外观） */
const davPresetSelect = computed({
  get: () => davPresetId.value ?? '',
  set: (value: string) => onDavPresetChange(value),
})
/** 服务商自带完整地址时锁定输入框，选模板型时仍允许补全主机 */
const davUrlLocked = computed(() => !!davPreset.value?.url)
/** 手动处理选择（不用 watch）：编辑回填时不应被自动清空地址 */
function onDavPresetChange(id: string) {
  davPresetId.value = id
  davForm.baseUrl = DAV_PRESETS.find(p => p.id === id)?.url ?? ''
}
const davAdding = ref(false)
const davFormOpen = ref(false)
/** 非空 = 正在编辑该 accId 的账号（表单复用，保存时覆盖而不是新增） */
const editingId = ref('')
const davHint = ref('')
const davActiveId = ref('')
const davEntries = ref<WebDAVDirEntry[]>([])
const davPath = ref('/')
const davLoading = ref(false)

const davActive = computed(() => davAccounts.value.find(a => a.accId === davActiveId.value) ?? null)
const davExtOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}
// 目录条目统一排序：文件夹在前，文件按自然序（剑来02 在 剑来10 前面，不是字典序）
const davSortedEntries = computed(() => sortDavEntries(davEntries.value))
const davVideoEntries = computed(() => davSortedEntries.value.filter(e => !e.isDir && WEBDAV_VIDEO_EXTENSIONS.has(davExtOf(e.name))))
const davAudioEntries = computed(() => davSortedEntries.value.filter(e => !e.isDir && WEBDAV_AUDIO_EXTENSIONS.has(davExtOf(e.name))))
const davImageEntries = computed(() => davSortedEntries.value.filter(e => !e.isDir && WEBDAV_IMAGE_EXTENSIONS.has(davExtOf(e.name))))
const davDirEntries = computed(() => davSortedEntries.value.filter(e => e.isDir))

/** 同片名的视频聚合成一张剧集卡（NAS 上「剑来01~12」不该平铺 12 张几乎一样的卡）。 */
const davVideoSeries = computed(() => groupDavVideos(davVideoEntries.value))

/** 目录内筛选（按文件名/片名匹配） */
const davFilterKeyword = ref('')
function davMatchFilter(name: string): boolean {
  const kw = davFilterKeyword.value.trim().toLowerCase()
  if (!kw) return true
  return name.toLowerCase().includes(kw)
}

// ─── 媒体类型筛选（左栏「快捷媒体目录」与类型 chips 共用同一状态）───
// 设计稿左栏区分「电影与视频 / 剧集·番剧」，chips 只分「视频」；因此状态比 chips 更细。
type DavKindFilter = 'all' | 'video' | 'movie' | 'series' | 'audio' | 'dir' | 'image' | 'recent'
const davKindFilter = ref<DavKindFilter>('all')
/** 目录内排序：设计稿默认按名称；大小排序在混合大文件目录里更好用 */
const davSort = ref<'name' | 'size'>('name')

const davMovieGroups = computed(() => davVideoSeries.value.filter(g => !g.isSeries))
const davSeriesGroups = computed(() => davVideoSeries.value.filter(g => g.isSeries))

/** 进度快照：一次解析 localStorage，卡片进度/最近播放共用（避免每张卡各 parse 一遍） */
const davResumeMapSnapshot = computed(() => {
  // 依赖播放状态、目录条目与进度落盘版本：切集/换目录/播放中都能刷新
  void davPlayingHref.value
  void davEntries.value
  void davResumeVersion.value
  return loadResumeMap()
})

/** 最近播放：当前账号下有播放进度的视频组（进度按「accId + 相对路径」存在 localStorage） */
const davRecentGroups = computed(() => {
  const acc = davActive.value
  if (!acc) return []
  const prefix = `dav:${acc.accId}:`
  const replayed = new Set<string>()
  for (const [key, entry] of Object.entries(davResumeMapSnapshot.value)) {
    if (key.startsWith(prefix) && entry.time > 5) replayed.add(key.slice(prefix.length))
  }
  return davVideoSeries.value.filter(g => g.files.some(f => replayed.has(f.href.replace(/\/+$/, ''))))
})

const davSeriesBase = computed<DavSeries[]>(() => {
  switch (davKindFilter.value) {
    case 'all':
    case 'video': return davVideoSeries.value
    case 'movie': return davMovieGroups.value
    case 'series': return davSeriesGroups.value
    case 'recent': return davRecentGroups.value
    default: return []
  }
})
const davShowsDirs = computed(() => davKindFilter.value === 'all' || davKindFilter.value === 'dir')
const davShowsAudio = computed(() => davKindFilter.value === 'all' || davKindFilter.value === 'audio')
const davShowsImages = computed(() => davKindFilter.value === 'all' || davKindFilter.value === 'image')

/** 按当前排序策略排一批条目（名称自然序 / 大小降序） */
function sortDavByMode<T extends { name: string, size?: number }>(list: T[]): T[] {
  if (davSort.value !== 'size') return [...list].sort((a, b) => naturalCompare(a.name, b.name))
  return [...list].sort((a, b) => (b.size || 0) - (a.size || 0))
}

const davFilteredDirs = computed(() => sortDavByMode(
  (davShowsDirs.value ? davVisibleDirEntries.value : []).filter(e => davMatchFilter(e.name)),
))
const davFilteredAudio = computed(() => sortDavByMode(
  (davShowsAudio.value ? davAudioEntries.value : []).filter(e => davMatchFilter(e.name)),
))
const davFilteredImages = computed(() => sortDavByMode(
  (davShowsImages.value ? davImageEntries.value : []).filter(e => davMatchFilter(e.name)),
))
const davFilteredSeries = computed(() => {
  const list = davSeriesBase.value.filter(g =>
    davMatchFilter(g.title) || g.files.some(f => davMatchFilter(f.name)),
  )
  if (davSort.value === 'size') return [...list].sort((a, b) => b.totalSize - a.totalSize)
  return [...list].sort((a, b) => naturalCompare(a.title, b.title))
})

/** 左栏「快捷媒体目录」：图标 / 数量按当前目录实时统计 */
const davQuickLibraries = computed<{
  key: DavKindFilter
  label: string
  icon: Component
  count: number
  unit: string
}[]>(() => [
  {
    key: 'all',
    label: '全部媒体',
    icon: GridOutline,
    count: davVisibleDirEntries.value.length + davVideoSeries.value.length + davAudioEntries.value.length + davImageEntries.value.length,
    unit: '项',
  },
  { key: 'movie', label: '电影与视频', icon: FilmOutline, count: davMovieGroups.value.length, unit: '部' },
  { key: 'series', label: '剧集 / 番剧', icon: TvOutline, count: davSeriesGroups.value.length, unit: '季' },
  { key: 'audio', label: '音乐曲库', icon: MusicalNotesOutline, count: davAudioEntries.value.length, unit: '项' },
  { key: 'recent', label: '最近播放', icon: TimeOutline, count: davRecentGroups.value.length, unit: '项' },
])

/** 类型 chips（设计稿：全部 / 视频 / 音乐 / 文件夹；目录里有图片时追加「图片」） */
const davTypeChips = computed<{ key: DavKindFilter, label: string, count: number }[]>(() => {
  const chips: { key: DavKindFilter, label: string, count: number }[] = [
    {
      key: 'all',
      label: '全部',
      count: davVisibleDirEntries.value.length + davVideoSeries.value.length + davAudioEntries.value.length + davImageEntries.value.length,
    },
    { key: 'video', label: '视频', count: davVideoSeries.value.length },
    { key: 'audio', label: '音乐', count: davAudioEntries.value.length },
    { key: 'dir', label: '文件夹', count: davVisibleDirEntries.value.length },
  ]
  if (davImageEntries.value.length) chips.push({ key: 'image', label: '图片', count: davImageEntries.value.length })
  return chips
})

/** chip 高亮：左栏选了更细的 movie/series/recent 时，「视频」chip 也算选中 */
function isDavChipActive(key: DavKindFilter): boolean {
  if (key === 'video') return ['video', 'movie', 'series', 'recent'].includes(davKindFilter.value)
  return davKindFilter.value === key
}

/** 已挂载路径：账号远程根；进入子目录后再补一条当前目录（根目录下 '/' 与远程根是同一处，不重复列） */
const davMountedPaths = computed(() => {
  const root = (davActive.value?.remotePath || '/').replace(/\/+$/, '') || '/'
  return davPath.value === '/' ? [root] : [root, davPath.value]
})

/** 当前目录体积构成（左栏存储摘要；根目录也能看到各类型占比） */
const davDirStats = computed(() => {
  let video = 0
  let audio = 0
  let other = 0
  for (const entry of davEntries.value) {
    if (entry.isDir) continue
    const bytes = entry.size || 0
    const ext = davExtOf(entry.name)
    if (WEBDAV_VIDEO_EXTENSIONS.has(ext)) video += bytes
    else if (WEBDAV_AUDIO_EXTENSIONS.has(ext)) audio += bytes
    else other += bytes
  }
  const total = video + audio + other
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0)
  return { video, audio, other, total, videoPct: pct(video), audioPct: pct(audio), otherPct: 100 - pct(video) - pct(audio) }
})

/** 剧集卡进度条：每个分组取组内文件已存进度的最大值（0 表示没看过，不建条目） */
const davSeriesProgress = computed(() => {
  const acc = davActive.value
  const out = new Map<string, number>()
  if (!acc) return out
  const map = davResumeMapSnapshot.value
  for (const group of davVideoSeries.value) {
    let best = 0
    for (const file of group.files) {
      const saved = map[`dav:${acc.accId}:${file.href.replace(/\/+$/, '')}`]
      if (saved?.duration && saved.time > 5) {
        best = Math.max(best, Math.min(100, (saved.time / saved.duration) * 100))
      }
    }
    if (best > 0) out.set(group.key, best)
  }
  return out
})

/** 账号条序号（设计稿的 1 号徽标） */
const davActiveIndex = computed(() => Math.max(0, davAccounts.value.findIndex(a => a.accId === davActiveId.value)) + 1)

/** 面包屑：每一段都能点回去 */
const davCrumbs = computed(() => {
  const parts = davPath.value.split('/').filter(Boolean)
  return parts.map((name, index) => ({
    name,
    path: `/${parts.slice(0, index + 1).join('/')}/`,
  }))
})

/** 剧集选集面板：点开某部剧时打开 */
const davSeriesOpen = ref<DavSeries | null>(null)
/** 正在播放的 WebDAV 文件 href：选集面板里高亮对应集 */
const davPlayingHref = ref('')

/** 当前播放的集是否属于该剧集组（不一定是最先播放的封面集） */
function isDavSeriesActive(group: DavSeries): boolean {
  return group.files.some(file => isDavEntryActive(file))
}

/** 筛选后是否还有任何可见条目（决定空态文案） */
const davHasVisibleEntries = computed(() =>
  davFilteredDirs.value.length + davFilteredSeries.value.length + davFilteredAudio.value.length
  + davFilteredImages.value.length > 0)
const davFilterActive = computed(() => !!davFilterKeyword.value.trim())

// ─── 媒体墙视图状态（持久化视图模式 / 空目录开关）───
const DAV_VIEW_MODE_KEY = 'zplayer:dav:view-mode'
const DAV_SHOW_EMPTY_KEY = 'zplayer:dav:show-empty'
const davViewMode = ref<'wall' | 'list'>((() => {
  try { return localStorage.getItem(DAV_VIEW_MODE_KEY) === 'list' ? 'list' : 'wall' }
  catch { return 'wall' }
})())
watch(davViewMode, (mode) => {
  try { localStorage.setItem(DAV_VIEW_MODE_KEY, mode) }
  catch { /* 存储不可用忽略 */ }
})
const davShowEmpty = ref((() => {
  try { return localStorage.getItem(DAV_SHOW_EMPTY_KEY) === '1' }
  catch { return false }
})())
watch(davShowEmpty, (show) => {
  try { localStorage.setItem(DAV_SHOW_EMPTY_KEY, show ? '1' : '0') }
  catch { /* 存储不可用忽略 */ }
})
/** 已确认无视频的目录 href；必须整体换新 Set 才能触发 ref 更新 */
const davHiddenDirs = ref(new Set<string>())
/** 目录内容类型：视频目录封面走 TMDB 海报，音乐目录走歌手头像 */
const davDirKinds = ref(new Map<string, DavDirKind>())

const davVisibleDirEntries = computed(() => {
  if (davShowEmpty.value || !davHiddenDirs.value.size) return davDirEntries.value
  return davDirEntries.value.filter(e => !davHiddenDirs.value.has(e.href))
})

const settingStore = useSettingStore()
// WebDAV 目录里的音乐交给全局音乐播放器（底栏 FooterPlayer），不再用 <video> 裸播
const musicPlayer = useMusicPlayer()

/** <video> 带不了 Authorization，统一走本机流代理 */
function davProxyUrl(acc: DavAccount, fullPath: string): string {
  return `http://127.0.0.1:${acc.port}/dav?token=${acc.token}&acc=${acc.accId}&path=${encodeURIComponent(fullPath)}`
}

const davWall = useDavMediaWall({
  proxyUrl: (fullPath) => {
    const acc = davActive.value
    return acc ? davProxyUrl(acc, fullPath) : fullPath
  },
  getApiKey: () => settingStore.tmdbApiKey || '',
  tmdb: (key, title, year) => tmdbSearch(key, title, year),
  // 海报图床 image.tmdb.org 国内直连被墙：交主进程代取（走本地代理）转 data URL，
  // 取不到时它回填原地址，由 <img> onerror 走降级链并出提示。
  resolvePoster: url => fetchResourceAsDataUrl(url),
  // 缓存键带账号 id：不同账号的同名文件不能串图
  cacheKeyOf: href => `${davActive.value?.accId || ''}:${href}`,
})

/** TMDB 链路降级提示：原来静默退化成抽帧，用户只看到封面糊，不知道原因 */
const davWallNotice = computed(() => {
  const d = davWall.degraded.value
  if (!d) return ''
  const base = d.reason === 'no-key'
    ? '未配置 TMDB Key，封面已降级为视频抽帧（设置 → TMDB 配置）'
    : d.reason === 'request-failed'
      ? 'TMDB 请求失败（网络或代理不通），封面已降级为视频抽帧'
      : 'TMDB 海报加载失败，封面已降级为视频抽帧'
  return d.count > 1 ? `${base}（${d.count} 项）` : base
})

/** WebDAV 音乐刮削：标签 → 同名 .lrc → 在线封面/歌词；与媒体墙共用代理与缓存口径 */
const davAudio = useDavAudioMeta({
  proxyUrl: (fullPath) => {
    const acc = davActive.value
    return acc ? davProxyUrl(acc, fullPath) : fullPath
  },
  cacheKeyOf: href => `${davActive.value?.accId || ''}:${href}`,
})

/** 图片缩略图：进视口才拉字节 → 降采样 → 会话内缓存（切回来不再重下原图） */
const davThumbs = useDavImageThumbs({
  proxyUrl: (fullPath) => {
    const acc = davActive.value
    return acc ? davProxyUrl(acc, fullPath) : fullPath
  },
  cacheKeyOf: href => `${davActive.value?.accId || ''}:${href}`,
})

/** 文件夹封面：优先目录内置 cover.jpg（探测时发现），没有才按目录名联网搜歌手头像 */
const davFolderCover = useDavFolderCover({
  cacheKeyOf: href => `${davActive.value?.accId || ''}:${href}`,
  coverUrl: (href) => {
    const acc = davActive.value
    return acc ? davProxyUrl(acc, href) : href
  },
})

/**
 * 目录一级的内置封面（cover.jpg / folder.jpg / poster.jpg）：探测列目录时顺带发现，
 * 文件夹卡片第一优先级用它；值为封面文件条目，href 拼 /dav 代理即可取图。
 */
const davInsideCovers = ref(new Map<string, WebDAVDirEntry>())

function insideCoverOf(entry: WebDAVDirEntry): WebDAVDirEntry | undefined {
  return davInsideCovers.value.get(entry.href)
}

/** 探测只回 href，卡片需要条目形态（name 仅作提示，不参与取图） */
function insideCoverEntry(href: string): WebDAVDirEntry {
  return { href, name: href.split('/').filter(Boolean).pop() || href, isDir: false }
}

/** 整体换新 Map 触发更新（与 davDirKinds 同一约定） */
function rememberInsideCover(dirHref: string, coverHref: string) {
  const next = new Map(davInsideCovers.value)
  next.set(dirHref, insideCoverEntry(coverHref))
  davInsideCovers.value = next
}

function davFolderName(path: string): string {
  return path.replace(/^\/+|\/+$/g, '').split('/').pop() || ''
}

function davAudioCtx() {
  return {
    folderName: davFolderName(davPath.value),
    accountName: davActive.value?.name || davActive.value?.url || 'WebDAV',
  }
}

function requestDavAudio(entry: WebDAVDirEntry) {
  davAudio.request(entry, davEntries.value, davAudioCtx())
}

/** 视频/混合目录走 TMDB 海报，其余（含未探明）走歌手头像 */
function isVideoDir(entry: WebDAVDirEntry): boolean {
  const kind = davDirKinds.value.get(entry.href)
  return kind === 'video' || kind === 'mixed'
}

/** 把两条管线的状态归一成卡片要的封面信息 */
function folderCoverOf(entry: WebDAVDirEntry): DavFolderCoverInfo | undefined {
  if (!isVideoDir(entry)) return davFolderCover.covers.get(entry.href)
  const info = davWall.infos.get(entry.href)
  if (!info) return undefined
  return {
    state: info.state === 'ready' ? 'ready' : info.state === 'pending' ? 'pending' : 'none',
    url: info.imageUrl,
    // 媒体墙里目录内置封面也记成 sidecar（用户自己的图，展示时不裁切）
    kind: info.imageKind === 'sidecar' ? 'local' : undefined,
  }
}

/** 单个目录取封面：有目录内置 cover.jpg 就优先用它，否则视频→TMDB、音乐→歌手头像 */
function requestDirCover(entry: WebDAVDirEntry) {
  const inside = insideCoverOf(entry)
  if (isVideoDir(entry)) davWall.requestFolder(entry, davEntries.value, inside)
  else davFolderCover.request(entry.href, entry.name, inside?.href)
}

/** 两条管线都先看目录内置封面：有 cover.jpg 就不再联网取图 */
function requestDavFolderCovers(entries: WebDAVDirEntry[]) {
  for (const entry of entries) if (entry.isDir) requestDirCover(entry)
}

/**
 * 探测刚列出某个目录时立刻把 cover.jpg 用上：此时内容类型（video/audio）可能还没探明，
 * 两条管线都喂同一张内置封面，先到者定图；后续 requestDavFolderCovers 会因已就绪直接跳过。
 */
function applyInsideCover(dirHref: string, coverHref: string) {
  rememberInsideCover(dirHref, coverHref)
  const dir = davEntries.value.find(e => e.isDir && e.href === dirHref)
  if (!dir) return
  const cover = insideCoverEntry(coverHref)
  davWall.requestFolder(dir, davEntries.value, cover)
  davFolderCover.request(dir.href, dir.name, coverHref)
}

function onDavFolderImageError(entry: WebDAVDirEntry) {
  // 坏的是目录自带 cover.jpg：摘掉它，否则每次重进目录都会再挂同一张坏图
  if (davInsideCovers.value.has(entry.href)) {
    const next = new Map(davInsideCovers.value)
    next.delete(entry.href)
    davInsideCovers.value = next
  }
  if (isVideoDir(entry)) davWall.markImageFailed(entry.href)
  else davFolderCover.markFailed(entry.href)
}

/** 图片全屏预览：左右切换只在当前目录筛选出的这批图片里走 */
interface DavPreviewImage { name: string, url: string, size?: number }
const davPreview = ref<{ items: DavPreviewImage[], index: number } | null>(null)

function davImageUrl(entry: WebDAVDirEntry): string {
  const acc = davActive.value
  return acc ? davProxyUrl(acc, entry.href.replace(/\/+$/, '')) : ''
}

function openDavImage(entry: WebDAVDirEntry) {
  const items = davFilteredImages.value
  if (!items.length) return
  davPreview.value = {
    items: items.map(e => ({ name: e.name, url: davImageUrl(e), size: e.size })),
    index: Math.max(0, items.findIndex(e => e.href === entry.href)),
  }
}

/** 账号状态：已连接 / 认证失败 / 凭据未保存（降级路径丢密码，需重填）/ 待连接 */
function davStatusOf(acc: DavAccount | null): { text: string, dot: string } {
  if (!acc) return { text: '未选择', dot: 'off' }
  if (acc.connected) return { text: '已连接', dot: 'on' }
  if (acc.authFailed) return { text: '认证失败', dot: 'fail' }
  if (!acc.password) return { text: '需重填密码', dot: 'off' }
  return { text: '待连接', dot: 'off' }
}

function isDavEntryActive(entry: WebDAVDirEntry): boolean {
  const acc = davActive.value
  if (!acc) return false
  // 音乐在全局播放器里播：高亮跟当前歌曲走，而不是视频舞台的 current
  if (WEBDAV_AUDIO_EXTENSIONS.has(davExtOf(entry.name))) {
    return musicPlayer.musicStore.currentSong?.id === davAudioId(acc, entry)
  }
  return current.value?.label === `${acc.name || acc.url} · ${entry.name}`
}

/** 直链歌曲 id：账号 + 相对路径，避免与在线音乐源的 id 撞车 */
function davAudioId(acc: DavAccount, entry: WebDAVDirEntry): string {
  return `dav:${acc.accId}:${entry.href.replace(/\/+$/, '')}`
}

/**
 * WebDAV 音乐 → MusicSong。source 用 'webdav'（不在音乐源注册表里），
 * url 是带会话 token 的本机流代理地址，playSong 会直接用它起播。
 * 封面优先取同目录 sidecar（同名图 / cover / folder / poster）。
 */
function davAudioSong(acc: DavAccount, entry: WebDAVDirEntry): MusicSong {
  const full = entry.href.replace(/\/+$/, '')
  const coverEntry = pickSidecarImage(entry.name, davEntries.value)
  const info = davAudio.infos.get(entry.href)
  return {
    id: davAudioId(acc, entry),
    title: info?.title || entry.name.replace(/\.[^.]+$/, ''),
    artist: info?.artist || davFolderName(davPath.value) || 'WebDAV',
    album: info?.album || acc.name || acc.url,
    cover: info?.coverUrl || (coverEntry ? davProxyUrl(acc, coverEntry.href.replace(/\/+$/, '')) : ''),
    duration: info?.duration || 0,
    source: 'webdav',
    url: davProxyUrl(acc, full),
    lyricText: info?.lyricText,
    lyricTranslation: info?.lyricTranslation,
    lyricYrc: info?.lyricYrc,
  }
}

/** 点音频卡片：用全局音乐播放器播放当前目录的整张曲目列表，底栏接管进度/切歌。 */
async function playDavAudio(entry: WebDAVDirEntry) {
  const acc = davActive.value
  if (!acc) return
  if (!acc.port) {
    davHint.value = 'WebDAV 播放需要桌面流服务，此版本暂未开放'
    return
  }
  // 刮削还没结束就点击时最多等一小会儿；超时照常起播，播放不被网络阻塞
  await davAudio.ready(entry, 1200)
  if (davActive.value !== acc) return
  flushResume()
  stageVideo = null
  current.value = null
  currentLocal.value = null
  playError.value = ''
  davPlayingHref.value = ''
  const list = davAudioEntries.value.map(e => davAudioSong(acc, e))
  const target = list.find(song => song.id === davAudioId(acc, entry)) ?? davAudioSong(acc, entry)
  void musicPlayer.playSong(target, list)
}
const davHost = computed(() => {
  try { return new URL(davActive.value?.url || '').host } catch { return davActive.value?.url || '' }
})

function resetDavForm() {
  davRemoveArmed.value = false
  davForm.name = ''
  davForm.baseUrl = ''
  davForm.username = ''
  davForm.password = ''
  davForm.remotePath = '/'
  davPresetId.value = null
  davShowPassword.value = false
  davHint.value = ''
}

/** 顶部 + 按钮：打开空白表单（再点一次收起） */
function openDavForm() {
  if (davFormOpen.value) {
    closeDavForm()
    return
  }
  editingId.value = ''
  resetDavForm()
  davFormOpen.value = true
}

function closeDavForm() {
  davFormOpen.value = false
  editingId.value = ''
  // 密码不留在表单里；其他字段也一并清掉，避免下次添加看到上一个账号的残值
  resetDavForm()
}

/** 详情头「编辑」入口（computed 在模板里传参会有 null 收窄问题） */
function editActiveDav() {
  const acc = davActive.value
  if (acc) startEditDav(acc)
}

/** 详情头「编辑」：回填当前账号，保存时覆盖 */
function startEditDav(acc: DavAccount) {
  editingId.value = acc.accId
  davRemoveArmed.value = false
  davForm.name = acc.name
  davForm.baseUrl = acc.url
  davForm.username = acc.username
  davForm.password = acc.password
  davForm.remotePath = acc.remotePath || '/'
  const matched = DAV_PRESETS.find(p => !!p.url && p.url.replace(/\/+$/, '') === acc.url.replace(/\/+$/, ''))
  davPresetId.value = matched ? matched.id : 'custom'
  davShowPassword.value = false
  davHint.value = ''
  davFormOpen.value = true
}

async function submitDavAccount() {
  if (davAdding.value) return
  const baseUrl = davForm.baseUrl.trim()
  if (!davPresetId.value) {
    davHint.value = '请选择服务商'
    return
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    davHint.value = '服务器地址需以 http:// 或 https:// 开头'
    return
  }
  if (!davForm.username.trim()) {
    davHint.value = '请填写账号'
    return
  }
  davAdding.value = true
  davHint.value = ''
  try {
    const legacy = desktopLegacy()
    if (!legacy) {
      davHint.value = 'WebDAV 媒体需要桌面服务，此版本暂未开放'
      return
    }
    const username = davForm.username.trim()
    // 先 PROPFIND 根目录验证凭据：401 就到此为止，绝不把无效账号存进列表
    let entries: WebDAVDirEntry[]
    try {
      entries = await listWebDAVDir({ url: baseUrl, username, password: davForm.password, remotePath: '/' })
    }
    catch (err) {
      davHint.value = err instanceof Error ? err.message : '目录读取失败'
      return
    }
    // 验证通过后再注册流代理（播放时 <video> 带不了 Authorization）
    const res = await legacy.invoke<any>('zplayer:webdav-media:register', {
      baseUrl,
      username,
      password: davForm.password,
    })
    if (!res?.ok) {
      davHint.value = res?.error || 'WebDAV 媒体需要桌面服务，此版本暂未开放'
      return
    }
    if (!res.accId) {
      davHint.value = '桌面流服务未返回账号 id，请重启应用后重试'
      return
    }
    const previousId = editingId.value
    const acc: DavAccount = {
      accId: res.accId,
      port: res.port,
      token: res.token,
      name: davForm.name.trim() || (davPresetId.value !== 'custom' ? davPreset.value?.label : '') || baseUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
      url: baseUrl,
      username,
      password: davForm.password,
      remotePath: davForm.remotePath.trim() || '/',
      connected: true,
      authFailed: false,
    }
    // 地址/账号变了 accId 会跟着变：旧代理账号要注销，列表里的旧条目也要移除
    if (previousId && previousId !== acc.accId) {
      await legacy.invoke('zplayer:webdav-media:remove', previousId).catch(() => {})
    }
    davAccounts.value = [acc, ...davAccounts.value.filter(a => a.accId !== acc.accId && a.accId !== previousId)]
    davActiveId.value = acc.accId
    davProbeGen++
    const probeGen = davProbeGen
    davWall.reset()
    davAudio.reset()
    davFolderCover.reset()
    davThumbs.reset()
    davHiddenDirs.value = new Set()
    davDirKinds.value = new Map()
    davInsideCovers.value = new Map()
    davEntries.value = entries
    davPath.value = '/'
    closeDavForm()
    startDavProbe(acc, entries, { url: acc.url, username: acc.username, password: acc.password, remotePath: '/' }, probeGen, false)
  }
  finally {
    davAdding.value = false
  }
}

/** 拼 remotePath + 当前目录：去掉两端多余斜杠，根目录归一为 '/'（避免拼出 base// 这类畸形路径） */
function joinDavRemote(remoteRoot: string, path: string): string {
  const segs = [remoteRoot || '', path || '']
    .map(p => p.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
  return segs.length ? `/${segs.join('/')}` : '/'
}

/** 探测代际：换目录/刷新时递增，迟到的 BFS 结果直接丢弃 */
let davProbeGen = 0

/**
 * 后台确认目录里是否真有视频（只隐藏完整枚举后确认无视频的目录）。
 * 缓存命中直接决定显隐；force 时忽略缓存重探（刷新按钮用）。
 */
function startDavProbe(
  acc: DavAccount,
  entries: WebDAVDirEntry[],
  config: WebDAVConfig,
  probeGen: number,
  force: boolean,
) {
  const dirs = entries.filter(e => e.isDir)
  if (!dirs.length) return

  // 强制刷新：当前层级及其整棵子树的旧结论一并作废（含更早浏览写入的深层缓存），
  // 否则刷新后进入子目录仍可能被 24h 的旧 none 缓存误藏。
  if (force) {
    const old = readProbeCache(acc.accId)
    const kept: Record<string, DavProbeCacheEntry> = {}
    for (const [path, entry] of Object.entries(old)) {
      const underCurrent = dirs.some((dir) => {
        const base = dir.href.replace(/\/+$/, '')
        return path === base || path.startsWith(`${base}/`)
      })
      if (!underCurrent) kept[path] = entry
    }
    saveProbeCache(acc.accId, kept)
  }

  const cached = readProbeCache(acc.accId)
  const hidden = new Set(davHiddenDirs.value)
  const kinds = new Map(davDirKinds.value)
  const covers = new Map<string, WebDAVDirEntry>()
  const cachedDirs: WebDAVDirEntry[] = []
  const pending: string[] = []
  for (const dir of dirs) {
    const hit = cached[dir.href]
    if (hit && isProbeCacheFresh(hit)) {
      if (hit.has === false) hidden.add(dir.href)
      else hidden.delete(dir.href)
      if (hit.kind) kinds.set(dir.href, hit.kind)
      if (hit.cover) covers.set(dir.href, insideCoverEntry(hit.cover))
      cachedDirs.push(dir)
      continue
    }
    pending.push(dir.href)
  }
  davHiddenDirs.value = hidden
  davDirKinds.value = kinds
  davInsideCovers.value = covers
  // 缓存命中的目录类型与内置封面已知：立刻出图（有 cover.jpg 优先，否则视频→TMDB，音乐→歌手头像）
  requestDavFolderCovers(cachedDirs)
  if (!pending.length) return

  const inFlightKinds = new Map<string, DavDirKind>()
  const inFlightCovers = new Map<string, string>()
  const probe = createVideoProbe({
    list: path => listWebDAVDir({ ...config, remotePath: path }),
    isCancelled: () => probeGen !== davProbeGen,
    onKind: (root, kind, coverHref) => {
      inFlightKinds.set(root, kind)
      if (coverHref) inFlightCovers.set(root, coverHref)
    },
    // 目录一级刚列出来就先把 cover.jpg 用上，不等整棵子树探完
    onCover: (root, coverHref) => {
      if (probeGen !== davProbeGen) return
      inFlightCovers.set(root, coverHref)
      applyInsideCover(root, coverHref)
    },
  })
  const pendingEntries = dirs.filter(e => pending.includes(e.href))
  void probe.probe(pending).then((result) => {
    if (probeGen !== davProbeGen) return
    const nextHidden = new Set(davHiddenDirs.value)
    const nextKinds = new Map(davDirKinds.value)
    const nextCovers = new Map<string, WebDAVDirEntry>()
    const nextCache = { ...readProbeCache(acc.accId) }
    const at = Date.now()
    for (const [path, state] of result) {
      if (state === 'none') nextHidden.add(path)
      else nextHidden.delete(path)
      const kind = inFlightKinds.get(path)
      if (kind) nextKinds.set(path, kind)
      else nextKinds.delete(path)
      const cover = inFlightCovers.get(path)
      if (cover) nextCovers.set(path, insideCoverEntry(cover))
      const has: boolean | null = state === 'has' ? true : state === 'none' ? false : null
      nextCache[path] = { has, kind, cover, at }
    }
    // 本轮只回填本次探测的目录：其余（缓存命中 / 更早浏览）保持原样
    davInsideCovers.value = new Map([...davInsideCovers.value, ...nextCovers])
    davHiddenDirs.value = nextHidden
    davDirKinds.value = nextKinds
    saveProbeCache(acc.accId, nextCache)
    // 探测结果出来才知道目录类型，这时再按类型取封面
    requestDavFolderCovers(pendingEntries)
  }).catch(() => {
    // 探测失败：类型未知，按歌手头像兜底（仍保留展示）
    if (probeGen === davProbeGen) requestDavFolderCovers(pendingEntries)
  })
}

async function browseDav(path: string, opts: { forceProbe?: boolean } = {}) {
  const acc = davActive.value
  if (!acc) return
  // 换目录时选集面板属于上一次目录的组，必须收起
  davSeriesOpen.value = null
  davProbeGen++
  const probeGen = davProbeGen
  davWall.reset()
  davAudio.reset()
  davFolderCover.reset()
  davThumbs.reset()
  davHiddenDirs.value = new Set()
  davDirKinds.value = new Map()
  davInsideCovers.value = new Map()
  davLoading.value = true
  davHint.value = ''
  try {
    // 每次浏览前重注册（确保主进程流服务活着且凭据最新）；legacy 不可用时 reg=undefined，跳过重注册继续浏览
    const legacy = desktopLegacy()
    const reg = await legacy?.invoke<any>('zplayer:webdav-media:register', {
      baseUrl: acc.url, username: acc.username, password: acc.password,
    })
    // 主进程正常返回 { ok, accId, port, token }；老版本/桩可能缺字段——
    // 缺 accId 时绝不能覆盖，否则选中态会和账号列表失联
    if (reg?.ok) {
      if (reg.accId) acc.accId = reg.accId
      if (reg.port) acc.port = reg.port
      if (reg.token) acc.token = reg.token
    }
    davPath.value = path
    davFilterKeyword.value = ''
    // 条目 href 已归一为「相对账号 URL」；只有根目录需要把账号配置的远程子目录拼回来
    const remotePath = path === '/' ? joinDavRemote(acc.remotePath ?? '/', '/') : path
    const config: WebDAVConfig = { url: acc.url, username: acc.username, password: acc.password, remotePath }
    const entries = await listWebDAVDir(config)
    davEntries.value = entries
    // 音乐富化在列目录后启动：卡片先出文件名，标签/sidecar/在线结果随后逐张回填
    davAudio.requestAll(
      entries.filter(e => !e.isDir && WEBDAV_AUDIO_EXTENSIONS.has(davExtOf(e.name))),
      entries,
      davAudioCtx(),
    )
    acc.connected = true
    acc.authFailed = false
    startDavProbe(acc, entries, config, probeGen, opts.forceProbe === true)
  }
  catch (err) {
    const msg = err instanceof Error ? err.message : '目录读取失败'
    davHint.value = msg
    davEntries.value = []
    // 连接状态只认「列目录成功」；401 单独标记，左侧不能显示已连接
    acc.connected = false
    acc.authFailed = /401/.test(msg)
  }
  finally {
    davLoading.value = false
  }
}

function selectDav(acc: DavAccount) {
  davActiveId.value = acc.accId
  davEntries.value = []
  davPath.value = '/'
  davPlayingHref.value = ''
  void browseDav('/')
}

/** 点剧集卡：多集开选集面板，单文件直接播。 */
function openDavSeries(group: DavSeries) {
  if (!group.isSeries) {
    playDav(group.cover)
    return
  }
  davSeriesOpen.value = group
}

function pickDavEpisode(entry: WebDAVDirEntry) {
  davSeriesOpen.value = null
  playDav(entry)
}

/** 删除账号（二次确认）：主进程注销代理账号 + 本地列表移除。 */
const davRemoveArmed = ref(false)
async function removeDavAccount() {
  const acc = davActive.value
  if (!acc) return
  const legacy = desktopLegacy()
  if (legacy) {
    await legacy.invoke('zplayer:webdav-media:remove', acc.accId).catch(() => {})
  }
  davAccounts.value = davAccounts.value.filter(a => a.accId !== acc.accId)
  davRemoveArmed.value = false
  closeDavForm()
  if (davActiveId.value === acc.accId) {
    davActiveId.value = ''
    davEntries.value = []
    davPath.value = '/'
    ensureDavActive()
  }
}

/** 选中第一个账号并读根目录（首次进入 WebDAV tab / 账号异步加载完成后都走这里）。 */
function ensureDavActive() {
  if (davActiveId.value || !davAccounts.value.length) return
  const first = davAccounts.value[0]
  davActiveId.value = first.accId
  void browseDav('/')
}

// 首次进入 WebDAV tab：自动选中第一个账号并读根目录（设计稿默认展开当前账号）
watch(tab, (t) => {
  if (t !== 'webdav') {
    // 离开 WebDAV：作废进行中的探测与取图，迟到结果不再回填
    davProbeGen++
    davWall.reset()
    davAudio.reset()
    davFolderCover.reset()
    davThumbs.reset()
    davDirKinds.value = new Map()
    davInsideCovers.value = new Map()
    davSeriesOpen.value = null
    return
  }
  ensureDavActive()
}, { immediate: true })

function davUp() {
  const parts = davPath.value.split('/').filter(Boolean)
  parts.pop()
  void browseDav(`/${parts.join('/')}${parts.length ? '/' : ''}`)
}

function playDav(entry: WebDAVDirEntry) {
  // 图片只做全屏预览：进播放舞台只会黑屏报错
  if (WEBDAV_IMAGE_EXTENSIONS.has(davExtOf(entry.name))) {
    openDavImage(entry)
    return
  }
  // 音乐走全局音乐播放器，视频/其它才进播放舞台
  if (WEBDAV_AUDIO_EXTENSIONS.has(davExtOf(entry.name))) {
    void playDavAudio(entry)
    return
  }
  const acc = davActive.value
  if (!acc) return
  // P4 审核 P1：legacy 流服务（webdav-media:register）未接线时 acc.port=0，拼出的
  // 127.0.0.1:0 是死地址、播放器黑屏无提示——诚实门控（WebDAV 点播 P5 下沉 Rust）
  if (!acc.port) {
    davHint.value = 'WebDAV 播放需要桌面流服务，此版本暂未开放'
    return
  }
  flushResume() // 上一条视频节流窗口内的尾巴落盘
  stageVideo = null
  playError.value = ''
  // 视频起播时停掉全局音乐播放器（两者同时出声会叠音）
  if (musicPlayer.musicStore.currentSong) musicPlayer.stopMusic()
  currentLocal.value = null
  // 条目 href 已相对账号 URL（含账号远程子目录），不能再拼 acc.remotePath，否则路径重复
  const full = entry.href.replace(/\/+$/, '')
  davPlayingHref.value = entry.href
  resumeKey = `dav:${acc.accId}:${full}`
  current.value = {
    label: `${acc.name || acc.url} · ${entry.name}`,
    url: davProxyUrl(acc, full),
    source: 'webdav',
    playerKind: 'direct',
    seek: resumeSeekFor(resumeKey),
  }
}

/** 403/410 多数是网盘直链过期（10 分钟级）或 Cookie 失效，文案要指向「重新打开/重新登录」 */
function describeStreamError(code?: number): string {
  if (code === 401 || code === 403 || code === 410) return '播放地址已过期或没有权限，请重新打开该文件（必要时重新登录网盘）'
  if (code === 404) return '文件不存在或已被移动'
  return '视频加载失败，可能是地址已过期或编码不受支持'
}

/** LocalPlayerStage 的错误：decode = 浏览器解不了该编码/封装；否则按 HTTP 状态码给地址类提示。 */
function onStageError(payload: { httpStatus?: number, decode?: boolean }) {
  playError.value = payload.decode
    ? '浏览器无法解码该文件（编码或封装不受支持），请下载后播放'
    : describeStreamError(payload.httpStatus)
}

// 切 tab 时播放器随分支卸载：先把节流窗口内的最后几秒落盘，并把最新进度
// 回写到 current.seek —— 切回来重建 DPlayer 时要从这里续播，不能用点开时的旧值。
watch(tab, () => {
  flushResume()
  if (current.value && stageVideo) current.value.seek = stageVideo.currentTime || current.value.seek
  stageVideo = null
  playError.value = ''
})

function onDrivePlay(payload: { label: string, url: string, resumeKey: string, kind: 'file' | 'hls' }) {
  flushResume()
  stageVideo = null
  playError.value = ''
  // 视频起播时停掉全局音乐播放器（两者同时出声会叠音）
  if (musicPlayer.musicStore.currentSong) musicPlayer.stopMusic()
  currentLocal.value = null
  resumeKey = payload.resumeKey
  current.value = {
    label: payload.label,
    url: payload.url,
    kind: payload.kind,
    source: 'drive',
    playerKind: payload.kind === 'hls' ? 'hls' : 'direct',
    seek: resumeSeekFor(payload.resumeKey),
  }
}

onUnmounted(() => {
  flushResume()
})
</script>

<template>
  <div class="lp-page -no-drag">
    <!-- ═══ 模式与动作条 ═══ -->
    <div class="lp-modebar">
      <div class="lp-modes" role="tablist">
        <button class="lp-mode" :class="{ active: tab === 'local' }" role="tab" :aria-selected="tab === 'local'" @click="tab = 'local'">
          <component :is="FolderOpenOutline" class="lp-mode-icon" />
          本地文件
        </button>
        <button class="lp-mode" :class="{ active: tab === 'webdav' }" role="tab" :aria-selected="tab === 'webdav'" @click="tab = 'webdav'">
          <component :is="CloudOutline" class="lp-mode-icon" />
          WebDAV 网盘
          <span v-if="davAccounts.length" class="lp-mode-count">{{ davAccounts.length }}</span>
        </button>
        <button class="lp-mode" :class="{ active: tab === 'drive' }" role="tab" :aria-selected="tab === 'drive'" @click="tab = 'drive'">
          <component :is="ServerOutline" class="lp-mode-icon" />
          网盘文件
        </button>
      </div>

      <div class="lp-actions">
        <template v-if="tab === 'local'">
          <button class="lp-btn lp-btn--ghost" :disabled="busy" @click="pick(true)">
            <component :is="FolderOpenOutline" class="lp-btn-icon" />
            打开文件夹
          </button>
          <button class="lp-btn lp-btn--primary" :disabled="busy" @click="pick(false)">
            <component :is="FilmOutline" class="lp-btn-icon" />
            选择本地视频
          </button>
        </template>
        <template v-else-if="tab === 'webdav'">
          <button class="lp-btn lp-btn--ghost" :disabled="!davActive || davLoading" @click="browseDav(davPath, { forceProbe: true })">
            <component :is="RefreshOutline" class="lp-btn-icon" />
            刷新目录
          </button>
          <button class="lp-btn lp-btn--primary" @click="openDavForm()">
            <component :is="AddOutline" class="lp-btn-icon" />
            添加 WebDAV 账号
          </button>
        </template>
      </div>
    </div>

    <!-- ═══ 本地文件：播放区 + 剧集侧栏 ═══ -->
    <div v-if="tab === 'local'" class="lp-local">
      <section class="lp-stage">
        <div class="lp-video-frame" :class="{ 'is-empty': current?.source !== 'local' }">
          <LocalPlayerStage
            v-if="current?.source === 'local'"
            :url="current.url"
            :seek="current.seek ?? 0"
            kind="direct"
            @metadata="onVideoMetadata"
            @timeupdate="onVideoTimeUpdate"
            @ended="flushResume"
            @error="onStageError"
          />
          <div v-else class="lp-stage-empty">
            <component :is="FolderOpenOutline" class="lp-empty-icon" />
            <strong class="lp-empty-title">选择一个视频开始播放</strong>
            <span class="lp-empty-desc">支持 MP4 / WebM / MOV 等浏览器可解码的封装；MKV / AVI 能否播放取决于编码</span>
            <div class="lp-empty-actions">
              <button class="lp-btn lp-btn--ghost" :disabled="busy" @click="pick(true)">打开文件夹</button>
              <button class="lp-btn lp-btn--primary" :disabled="busy" @click="pick(false)">选择本地视频</button>
            </div>
          </div>
        </div>

        <div v-if="hint" class="lp-alert">{{ hint }}</div>
        <div v-if="playError" class="lp-alert">
          <component :is="AlertCircleOutline" class="lp-alert-icon" />
          {{ playError }}
        </div>

        <div v-if="current" class="lp-meta">
          <component :is="FolderOutline" class="lp-meta-icon" />
          <span class="lp-meta-path">{{ currentLocal ? (folder || '本地文件') : '当前播放' }}</span>
          <span class="lp-meta-sep">·</span>
          <strong class="lp-meta-name">{{ currentLocal?.name || current.label }}</strong>
          <span v-if="currentLocal" class="lp-meta-tech">{{ fmtSize(currentLocal.size) }} · {{ fileExt(currentLocal.name) }}</span>
        </div>
      </section>

      <aside class="lp-panel lp-playlist">
        <div class="lp-panel-head">
          <div class="lp-panel-title">
            文件夹内的视频
            <span v-if="files.length" class="lp-count">{{ files.length }}</span>
          </div>
          <button class="lp-icon-btn" title="重新选择文件夹" @click="pick(true)">
            <component :is="RefreshOutline" class="lp-icon" />
          </button>
        </div>

        <label class="lp-filter">
          <component :is="SearchOutline" class="lp-filter-icon" />
          <input v-model="filterKeyword" placeholder="筛选当前目录视频…">
        </label>

        <div class="lp-list">
          <button
            v-for="f in filteredFiles"
            :key="f.path"
            class="lp-row"
            :class="{ active: currentLocal?.path === f.path }"
            @click="playLocal(f)"
          >
            <span class="lp-thumb" :class="{ active: currentLocal?.path === f.path }">
              <component :is="VideocamOutline" class="lp-thumb-icon" />
            </span>
            <span class="lp-row-info">
              <span class="lp-row-name" :title="f.name">{{ f.name }}</span>
              <span class="lp-row-meta">{{ fmtSize(f.size) }} · {{ fileExt(f.name) }}</span>
            </span>
          </button>
          <div v-if="!files.length" class="lp-empty-list">还没有选择文件</div>
          <div v-else-if="!filteredFiles.length" class="lp-empty-list">没有匹配的视频</div>
        </div>

        <div class="lp-drop">
          <component :is="FolderOpenOutline" class="lp-drop-icon" />
          <div class="lp-drop-text">
            <strong>打开一个文件夹</strong>
            <span>批量加载目录内的视频，按列表切换</span>
          </div>
          <button class="lp-btn lp-btn--ghost lp-btn--sm" :disabled="busy" @click="pick(true)">选择</button>
        </div>
      </aside>
    </div>

    <!-- ═══ WebDAV：左轨（账号 / 快捷目录 / 存储）+ 右侧账号条 & 媒体浏览 ═══ -->
    <div v-else-if="tab === 'webdav'" class="lp-dav">
      <aside class="lp-rail">
        <div class="lp-rail-head">
          <span class="lp-rail-title">
            网盘账号
            <span v-if="davAccounts.length" class="lp-count">{{ davAccounts.length }}</span>
          </span>
          <button class="lp-mini-btn" :title="davFormOpen ? '收起表单' : '添加账号'" @click="openDavForm">
            <component :is="AddOutline" />
          </button>
        </div>

        <div class="lp-accounts-list">
          <button
            v-for="a in davAccounts"
            :key="a.accId"
            class="lp-account-card"
            :class="{ active: davActiveId === a.accId }"
            @click="selectDav(a)"
          >
            <span class="lp-avatar">{{ (a.name || a.url).slice(0, 1).toUpperCase() }}</span>
            <span class="lp-account-main">
              <span class="lp-account-name">{{ a.name || a.url }}</span>
              <span class="lp-account-status" :class="{ 'lp-status-fail': a.authFailed }">
                <i class="lp-dot" :class="davStatusOf(a).dot" />
                {{ davStatusOf(a).text }}
              </span>
            </span>
            <span class="lp-account-host">{{ a.url.replace(/^https?:\/\//i, '').replace(/\/+$/, '') }}</span>
          </button>
          <div v-if="!davAccounts.length" class="lp-rail-empty">还没有 WebDAV 账号</div>
        </div>

        <!-- 表单校验 / 连接失败的提示：没有选中账号时主浏览区不渲染，必须留在左轨里 -->
        <div v-if="davFormOpen && davHint" class="lp-alert lp-alert--rail">
          <component :is="AlertCircleOutline" class="lp-alert-icon" />
          {{ davHint }}
        </div>

        <form v-if="davFormOpen" class="lp-form lp-form--rail" @submit.prevent="submitDavAccount">
          <div class="lp-form-title">{{ editingId ? '编辑账号' : '添加账号' }}</div>
          <label class="lp-field">
            <span>显示名称</span>
            <input v-model="davForm.name" class="lp-input" placeholder="可选，如 坚果云">
          </label>
          <div class="lp-field">
            <span>服务商</span>
            <select v-model="davPresetSelect" class="lp-input lp-select">
              <option value="" disabled>选择服务商</option>
              <option v-for="p in DAV_PRESETS" :key="p.id" :value="p.id">{{ p.label }}</option>
            </select>
          </div>
          <label class="lp-field">
            <span>服务器地址</span>
            <input
              v-model="davForm.baseUrl"
              class="lp-input"
              :readonly="davUrlLocked"
              :placeholder="davPreset?.placeholder || '先选择服务商，或选「自定义地址」'"
            >
          </label>
          <p v-if="davPreset?.hint" class="lp-field-hint">{{ davPreset.hint }}</p>
          <label class="lp-field">
            <span>账号</span>
            <input v-model="davForm.username" class="lp-input" placeholder="账号或邮箱" autocomplete="username">
          </label>
          <div class="lp-field">
            <span>密码 / 应用密码</span>
            <span class="lp-password">
              <input
                v-model="davForm.password"
                class="lp-input"
                :type="davShowPassword ? 'text' : 'password'"
                placeholder="应用密码"
                autocomplete="current-password"
              >
              <button
                type="button"
                class="lp-eye"
                :title="davShowPassword ? '隐藏密码' : '显示密码'"
                :aria-label="davShowPassword ? '隐藏密码' : '显示密码'"
                @click="davShowPassword = !davShowPassword"
              >
                <component :is="davShowPassword ? EyeOffOutline : EyeOutline" class="lp-eye-icon" />
              </button>
            </span>
          </div>
          <label class="lp-field">
            <span>远程目录</span>
            <input v-model="davForm.remotePath" class="lp-input" placeholder="/（默认根目录）">
          </label>
          <div v-if="editingId && davRemoveArmed" class="lp-form-confirm">
            <span>删除后需要重新添加账号，确认删除？</span>
            <button type="button" class="lp-btn lp-btn--danger lp-btn--sm" @click="removeDavAccount">确认删除</button>
            <button type="button" class="lp-btn lp-btn--ghost lp-btn--sm" @click="davRemoveArmed = false">取消</button>
          </div>
          <div class="lp-form-actions">
            <button
              v-if="editingId && !davRemoveArmed"
              type="button"
              class="lp-btn lp-btn--danger lp-btn--sm"
              @click="davRemoveArmed = true"
            >
              删除账号
            </button>
            <button type="button" class="lp-btn lp-btn--ghost lp-btn--sm" @click="closeDavForm">取消</button>
            <button type="submit" class="lp-btn lp-btn--primary lp-btn--sm" :disabled="davAdding">
              {{ davAdding ? (editingId ? '保存中…' : '连接中…') : (editingId ? '保存修改' : '连接') }}
            </button>
          </div>
        </form>

        <template v-else>
          <div class="lp-rail-sep" />

          <div class="lp-rail-section">
            <div class="lp-rail-section-head">
              <strong>快捷媒体目录</strong>
              <span>自动分类</span>
            </div>
            <button
              v-for="q in davQuickLibraries"
              :key="q.key"
              class="lp-quick"
              :class="{ active: davKindFilter === q.key }"
              @click="davKindFilter = q.key"
            >
              <component :is="q.icon" class="lp-quick-icon" />
              <span class="lp-quick-name">{{ q.label }}</span>
              <span class="lp-quick-count">{{ q.count }} {{ q.unit }}</span>
            </button>
          </div>

          <div class="lp-rail-section">
            <div class="lp-rail-section-head">
              <strong>已挂载路径</strong>
            </div>
            <button
              v-for="p in davMountedPaths"
              :key="p"
              class="lp-mount"
              :title="p"
              @click="browseDav(p === davMountedPaths[0] ? '/' : p)"
            >
              <component :is="FolderOpenOutline" />
              <span>{{ p }}</span>
            </button>
          </div>

          <div class="lp-rail-section">
            <div class="lp-rail-section-head">
              <strong>目录体积</strong>
              <span>共 {{ fmtSize(davDirStats.total) || '—' }}</span>
            </div>
            <div class="lp-storage-value">
              <strong>{{ fmtSize(davDirStats.video) || '0 KB' }}</strong>
              <span>视频占比 {{ davDirStats.videoPct }}%</span>
            </div>
            <div class="lp-storage-bar">
              <i class="seg--video" :style="{ width: `${davDirStats.videoPct}%` }" />
              <i class="seg--audio" :style="{ width: `${davDirStats.audioPct}%` }" />
              <i class="seg--other" :style="{ width: `${davDirStats.otherPct}%` }" />
            </div>
            <div class="lp-storage-legend">
              <span><i class="seg--video" />视频</span>
              <span><i class="seg--audio" />音乐</span>
              <span><i class="seg--other" />其他</span>
            </div>
          </div>

          <div class="lp-credential">
            <component :is="ShieldCheckmarkOutline" class="lp-credential-icon" />
            <div>
              <strong>{{ davPersistMode === 'secure' ? '凭据经系统加密保存在本机' : '当前环境无法加密保存凭据' }}</strong>
              <span>{{ davPersistMode === 'secure' ? '支持 坚果云 · AList · 群晖 · 极空间 · Nextcloud' : '密码需每次重填' }}</span>
            </div>
          </div>
        </template>
      </aside>

      <section class="lp-dav-right">
        <div v-if="current?.source === 'webdav'" class="lp-video-frame lp-video-frame--dav">
          <LocalPlayerStage
            :url="current.url"
            :seek="current.seek ?? 0"
            kind="direct"
            @metadata="onVideoMetadata"
            @timeupdate="onVideoTimeUpdate"
            @ended="flushResume"
            @error="onStageError"
          />
        </div>
        <div v-if="playError" class="lp-alert">
          <component :is="AlertCircleOutline" class="lp-alert-icon" />
          {{ playError }}
        </div>

        <div v-if="davActive" class="lp-dav-strip">
          <span class="lp-strip-badge">{{ davActiveIndex }}</span>
          <div class="lp-strip-info">
            <div class="lp-strip-title-row">
              <strong>{{ davActive.name || davActive.url }}</strong>
              <span class="lp-tag">WebDAV</span>
              <span class="lp-status" :class="{ 'lp-status-fail': davActive.authFailed }">
                <i class="lp-dot" :class="davStatusOf(davActive).dot" />
                {{ davStatusOf(davActive).text }}
              </span>
            </div>
            <span class="lp-strip-sub" :title="davActive.url">
              {{ davHost || '—' }} · 账号 {{ davActive.username || '—' }} · 远程目录 {{ davActive.remotePath || '/' }}
            </span>
          </div>
          <div class="lp-strip-actions">
            <button class="lp-strip-btn" :disabled="davLoading" @click="browseDav(davPath, { forceProbe: true })">
              <component :is="ScanOutline" class="lp-btn-icon" />
              扫描媒体库
            </button>
            <button class="lp-strip-btn" @click="editActiveDav">
              <component :is="CreateOutline" class="lp-btn-icon" />
              编辑
            </button>
            <button class="lp-strip-btn" :disabled="davLoading" @click="browseDav(davPath)">
              <component :is="RefreshOutline" class="lp-btn-icon" />
              重新连接
            </button>
          </div>
        </div>

        <div v-if="davActive" class="lp-browser-card">
          <div class="lp-btoolbar">
            <button class="lp-back" :disabled="davPath === '/'" title="上一级" @click="davUp">
              <component :is="ChevronBackOutline" />
            </button>
            <nav class="lp-crumbs" aria-label="目录路径">
              <button class="lp-crumb" :class="{ current: !davCrumbs.length }" @click="browseDav('/')">根目录</button>
              <template v-for="c in davCrumbs" :key="c.path">
                <span class="lp-crumb-sep">/</span>
                <button
                  class="lp-crumb"
                  :class="{ current: c.path === davPath }"
                  :title="c.path"
                  @click="browseDav(c.path)"
                >
                  {{ c.name }}
                </button>
              </template>
            </nav>
            <div class="lp-btoolbar-right">
              <label class="lp-bfilter">
                <component :is="SearchOutline" class="lp-bfilter-icon" />
                <input v-model="davFilterKeyword" placeholder="筛选当前目录（片名 / 歌曲）…">
              </label>
              <select v-model="davSort" class="lp-bsort" title="排序方式">
                <option value="name">按名称</option>
                <option value="size">按大小</option>
              </select>
              <div class="lp-viewswitch">
                <button :class="{ active: davViewMode === 'wall' }" title="海报墙视图" @click="davViewMode = 'wall'">
                  <component :is="GridOutline" />
                </button>
                <button :class="{ active: davViewMode === 'list' }" title="列表视图" @click="davViewMode = 'list'">
                  <component :is="ListOutline" />
                </button>
              </div>
            </div>
          </div>

          <div class="lp-bchips">
            <button
              v-for="c in davTypeChips"
              :key="c.key"
              class="lp-chip-btn"
              :class="{ active: isDavChipActive(c.key) }"
              @click="davKindFilter = c.key"
            >
              {{ c.label }}
              <span>{{ c.count }}</span>
            </button>
            <label class="lp-check">
              <input v-model="davShowEmpty" type="checkbox">
              显示空目录
            </label>
            <span v-if="davLoading" class="lp-loading">读取中…</span>
          </div>

          <div v-if="davHint && !davFormOpen" class="lp-alert">
            <component :is="AlertCircleOutline" class="lp-alert-icon" />
            {{ davHint }}
          </div>
          <div v-if="davWallNotice" class="lp-dav-notice">
            <component :is="AlertCircleOutline" class="lp-alert-icon" />
            {{ davWallNotice }}
          </div>

          <div v-if="davViewMode === 'wall'" class="dav-grid">
            <DavMediaCard
              v-for="e in davFilteredDirs"
              :key="`d-${e.href}`"
              :entry="e"
              kind="dir"
              :folder-cover="folderCoverOf(e)"
              @request="requestDirCover(e)"
              @image-error="onDavFolderImageError(e)"
              @open="browseDav(e.href)"
            />
            <DavMediaCard
              v-for="g in davFilteredSeries"
              :key="`s-${g.key}`"
              :entry="g.cover"
              kind="video"
              :display-title="g.title"
              :episode-count="g.files.length"
              :total-size="g.totalSize"
              :info="davWall.infos.get(g.cover.href)"
              :active="isDavSeriesActive(g)"
              :progress="davSeriesProgress.get(g.key) || 0"
              @request="davWall.request(g.cover, davEntries)"
              @image-error="davWall.markImageFailed(g.cover.href)"
              @open="openDavSeries(g)"
            />
            <DavMediaCard
              v-for="e in davFilteredAudio"
              :key="`a-${e.href}`"
              :entry="e"
              kind="audio"
              :audio-info="davAudio.infos.get(e.href)"
              :active="isDavEntryActive(e)"
              @request="requestDavAudio(e)"
              @image-error="davAudio.markImageFailed(e.href)"
              @open="playDav(e)"
            />
            <DavMediaCard
              v-for="e in davFilteredImages"
              :key="`i-${e.href}`"
              :entry="e"
              kind="image"
              :image-src="davImageUrl(e)"
              :thumb="davThumbs.thumbs.get(e.href)"
              @request="davThumbs.request(e.href, e.size ?? 0)"
              @image-error="davThumbs.markFailed(e.href)"
              @open="openDavImage(e)"
            />
          </div>

          <div v-else class="lp-list lp-list--browser">
            <button v-for="e in davFilteredDirs" :key="e.href" class="lp-row" @click="browseDav(e.href)">
              <span class="lp-thumb lp-thumb--folder">
                <img
                  v-if="folderCoverOf(e)?.url"
                  class="lp-thumb-img"
                  :src="folderCoverOf(e)?.url"
                  alt=""
                  @error="onDavFolderImageError(e)"
                >
                <component v-else :is="FolderOutline" class="lp-thumb-icon" />
              </span>
              <span class="lp-row-info">
                <span class="lp-row-name" :title="e.name">{{ e.name }}</span>
                <span class="lp-row-meta">文件夹</span>
              </span>
            </button>
            <button
              v-for="g in davFilteredSeries"
              :key="g.key"
              class="lp-row"
              :class="{ active: isDavSeriesActive(g) }"
              @click="openDavSeries(g)"
            >
              <span class="lp-thumb">
                <component :is="VideocamOutline" class="lp-thumb-icon" />
              </span>
              <span class="lp-row-info">
                <span class="lp-row-name" :title="g.isSeries ? `${g.title}（${g.episodeCount} 集）` : g.cover.name">
                  {{ g.isSeries ? g.title : g.cover.name }}
                </span>
                <span class="lp-row-meta">
                  {{ g.isSeries ? `${g.episodeCount} 集 · ${fmtSize(g.totalSize)}` : `${fmtSize(g.cover.size ?? 0)} · ${fileExt(g.cover.name)}` }}
                </span>
              </span>
            </button>
            <button
              v-for="e in davFilteredAudio"
              :key="`a-${e.href}`"
              class="lp-row"
              :class="{ active: isDavEntryActive(e) }"
              @click="playDav(e)"
            >
              <span class="lp-thumb lp-thumb--audio">
                <img
                  v-if="davAudio.infos.get(e.href)?.coverUrl"
                  class="lp-thumb-img"
                  :src="davAudio.infos.get(e.href)?.coverUrl"
                  alt=""
                  @error="davAudio.markImageFailed(e.href)"
                >
                <component v-else :is="MusicalNotesOutline" class="lp-thumb-icon" />
              </span>
              <span class="lp-row-info">
                <span class="lp-row-name" :title="davAudio.infos.get(e.href)?.title || e.name">{{ davAudio.infos.get(e.href)?.title || e.name }}</span>
                <span class="lp-row-meta">
                  {{ [davAudio.infos.get(e.href)?.artist, fmtSize(e.size ?? 0), fileExt(e.name)].filter(Boolean).join(' · ') }}
                </span>
              </span>
            </button>
            <button
              v-for="e in davFilteredImages"
              :key="`i-${e.href}`"
              class="lp-row"
              @click="openDavImage(e)"
            >
              <span class="lp-thumb">
                <DavThumbImg
                  :src="davImageUrl(e)"
                  :thumb="davThumbs.thumbs.get(e.href)"
                  @request="davThumbs.request(e.href, e.size ?? 0)"
                />
              </span>
              <span class="lp-row-info">
                <span class="lp-row-name" :title="e.name">{{ e.name }}</span>
                <span class="lp-row-meta">{{ fmtSize(e.size ?? 0) }} · {{ fileExt(e.name) }}</span>
              </span>
            </button>
          </div>

          <div v-if="!davLoading && !davHasVisibleEntries" class="lp-empty-list">
            {{ davFilterActive ? '没有匹配的文件' : (davKindFilter === 'all' ? '空目录' : '当前分类下没有内容') }}
          </div>
        </div>

        <div v-else class="lp-browser-card lp-browser-card--empty">
          <component :is="CloudOutline" class="lp-empty-icon" />
          <strong class="lp-empty-title">添加一个 WebDAV 账号开始浏览</strong>
          <span class="lp-empty-desc">坚果云 / AList / 群晖 / 极空间 / Nextcloud 均可</span>
          <button class="lp-btn lp-btn--primary" @click="openDavForm">添加账号</button>
        </div>
      </section>
    </div>

    <!-- ═══ 网盘文件：DriveTab（自带账号 / 浏览 / 播放） ═══ -->
    <div v-else class="lp-drive">
      <section v-if="current?.source === 'drive'" class="lp-stage lp-stage--drive">
        <div class="lp-video-frame lp-video-frame--dav">
          <LocalPlayerStage
            :url="current.url"
            :seek="current.seek ?? 0"
            :kind="current.playerKind"
            @metadata="onVideoMetadata"
            @timeupdate="onVideoTimeUpdate"
            @ended="flushResume"
            @error="onStageError"
          />
        </div>
        <div v-if="playError" class="lp-alert">
          <component :is="AlertCircleOutline" class="lp-alert-icon" />
          {{ playError }}
        </div>
        <div class="lp-meta">
          <component :is="ServerOutline" class="lp-meta-icon" />
          <strong class="lp-meta-name">{{ current.label }}</strong>
        </div>
      </section>
      <DriveTab @play="onDrivePlay" />
    </div>

    <!-- 剧集选集面板（媒体墙里点开一部剧） -->
    <DavEpisodePicker
      v-if="davSeriesOpen"
      :series="davSeriesOpen"
      :active-href="davPlayingHref"
      @close="davSeriesOpen = null"
      @pick="pickDavEpisode"
    />

    <!-- 图片全屏预览（海报墙/列表里点图片） -->
    <DavImageViewer
      v-if="davPreview"
      :items="davPreview.items"
      :index="davPreview.index"
      @close="davPreview = null"
      @change="davPreview = { ...davPreview, index: $event }"
    />
  </div>
</template>

<style scoped>
.lp-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  height: 100%;
  min-height: 0;
  padding: 18px 24px 20px;
}

/* ─── 模式与动作条 ─── */
.lp-modebar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}
.lp-modes {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-surface);
}
.lp-mode {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 14px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.lp-mode:hover { color: var(--text-primary); background: var(--bg-hover); }
.lp-mode.active { background: var(--accent-gradient); color: #fff; font-weight: 600; }
.lp-mode-icon { width: 13px; height: 13px; }
.lp-mode-count {
  padding: 0 6px;
  border-radius: 999px;
  background: color-mix(in oklab, #fff 22%, transparent);
  font-size: 10px;
  line-height: 15px;
}
.lp-actions { display: flex; gap: 8px; }

/* 按钮尺寸 / 圆角与同页签 DriveTab 的 .dt-btn 对齐（32 / 28，radius 9） */
.lp-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 14px;
  border: none;
  border-radius: 9px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: filter var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.lp-btn:disabled { opacity: 0.5; cursor: default; }
.lp-btn--primary { background: var(--accent-gradient); color: #fff; }
.lp-btn--primary:hover:not(:disabled) { filter: brightness(1.08); }
.lp-btn--ghost { border: 1px solid var(--border); background: var(--bg-surface); color: var(--text-primary); font-weight: 500; }
.lp-btn--ghost:hover:not(:disabled) { border-color: var(--border-hover); background: var(--bg-elevated); }
.lp-btn--danger { background: color-mix(in oklab, var(--danger) 10%, transparent); color: var(--danger); }
.lp-btn--danger:hover:not(:disabled) { background: color-mix(in oklab, var(--danger) 16%, transparent); }
.lp-btn--sm { height: 28px; padding: 0 11px; font-size: 11px; }
.lp-btn-icon { width: 14px; height: 14px; }

/* ─── 通用面板 ─── */
.lp-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  overflow: hidden;
}
.lp-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  flex-shrink: 0;
}
.lp-panel-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}
.lp-count {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent-text);
  font-size: 10px;
  font-weight: 600;
}
.lp-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  cursor: pointer;
  flex-shrink: 0;
}
.lp-icon-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.lp-icon-btn:disabled { opacity: 0.4; cursor: default; }
.lp-icon { width: 14px; height: 14px; }

/* ─── 本地：播放区 + 侧栏 ─── */
.lp-local {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 344px;
  gap: 16px;
  flex: 1;
  min-height: 0;
}
.lp-stage {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
}
.lp-video-frame {
  position: relative;
  width: 100%;
  flex: 1 1 auto;
  min-height: 280px;
  display: flex;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: #000;
  overflow: hidden;
}
.lp-video-frame--dav {
  flex: 0 0 auto;
  width: 100%;
  height: 34vh;
  min-height: 0;
  max-height: 38vh;
  margin: 0;
}
/* 空态用面板底色 + 虚线：浅色主题下纯黑大块太突兀，播放中才铺黑 */
.lp-video-frame.is-empty { background: var(--bg-base); border-style: dashed; border-color: var(--border-hover); }

.lp-stage-empty {
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 28px;
  text-align: center;
}
.lp-stage-empty--inline { margin: auto; }
.lp-empty-icon { width: 42px; height: 42px; color: var(--text-muted); opacity: 0.8; }
.lp-empty-title { font-size: 14px; color: var(--text-primary); }
.lp-empty-desc { max-width: 420px; font-size: 12px; color: var(--text-muted); line-height: 1.6; }
.lp-empty-actions { display: flex; gap: 8px; margin-top: 4px; }

.lp-alert {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border: 1px solid color-mix(in oklab, var(--danger) 24%, transparent);
  border-radius: 9px;
  background: color-mix(in oklab, var(--danger) 8%, transparent);
  color: var(--danger);
  font-size: 12px;
  flex-shrink: 0;
}
.lp-alert-icon { width: 14px; height: 14px; flex-shrink: 0; }

/* TMDB 降级提示：不是错误（浏览不受影响），用 warning 色与 lp-alert 的 danger 区分 */
.lp-dav-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border: 1px solid color-mix(in oklab, var(--warning) 26%, transparent);
  border-radius: 9px;
  background: color-mix(in oklab, var(--warning) 8%, transparent);
  color: var(--warning);
  font-size: 12px;
  flex-shrink: 0;
}

.lp-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 9px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-surface);
  font-size: 12px;
  flex-shrink: 0;
}
.lp-meta-icon { width: 13px; height: 13px; color: var(--accent-text); flex-shrink: 0; }
.lp-meta-path { color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40%; }
.lp-meta-sep { color: var(--text-muted); }
.lp-meta-name { color: var(--text-primary); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-meta-tech { margin-left: auto; color: var(--text-muted); font-size: 11px; flex-shrink: 0; }

.lp-playlist { min-height: 0; }
.lp-filter {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  margin: 0 12px 8px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-base);
  flex-shrink: 0;
}
.lp-filter-icon { width: 13px; height: 13px; color: var(--text-muted); flex-shrink: 0; }
.lp-filter input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
.lp-filter input::placeholder { color: var(--text-muted); }

.lp-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 8px 8px;
}
.lp-list--browser { padding: 0 12px 12px; }
.lp-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  flex-shrink: 0;
}
.lp-row:hover { background: var(--bg-hover); }
.lp-row.active { background: var(--accent-bg); }
.lp-thumb {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 62px;
  height: 38px;
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text-muted);
  flex-shrink: 0;
}
.lp-thumb.active { background: color-mix(in oklab, var(--accent) 22%, transparent); color: var(--accent-text); }
.lp-thumb--folder { width: 38px; }
.lp-thumb--audio { color: var(--accent-text); }
.lp-thumb-icon { width: 16px; height: 16px; }
.lp-thumb-img { width: 100%; height: 100%; object-fit: cover; border-radius: 6px; }
.lp-row-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.lp-row-name {
  font-size: 12px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lp-row-meta { font-size: 10.5px; color: var(--text-muted); }
.lp-empty-list {
  margin: auto;
  padding: 24px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}
.lp-drop {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 4px 12px 12px;
  padding: 10px 12px;
  border: 1px dashed var(--border-hover);
  border-radius: 10px;
  background: var(--bg-base);
  flex-shrink: 0;
}
.lp-drop-icon { width: 16px; height: 16px; color: var(--accent-text); flex-shrink: 0; }
.lp-drop-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.lp-drop-text strong { font-size: 11.5px; color: var(--text-primary); }
.lp-drop-text span { font-size: 10.5px; color: var(--text-muted); }

/* ─── WebDAV：左轨（账号 / 快捷目录 / 存储）+ 右侧账号条 & 媒体浏览 ─── */
.lp-dav {
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  gap: 16px;
  flex: 1;
  min-height: 0;
}

/* 左轨：设计稿 248 宽信息栏；内容可滚动，凭据说明贴底 */
.lp-rail {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  overflow-y: auto;
}
.lp-rail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-shrink: 0; }
.lp-rail-title { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--text-primary); }
.lp-mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  cursor: pointer;
  flex-shrink: 0;
}
.lp-mini-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.lp-mini-btn svg { width: 13px; height: 13px; }

.lp-accounts-list { display: flex; flex-direction: column; gap: 8px; flex-shrink: 0; }
.lp-account-card {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  column-gap: 9px;
  row-gap: 2px;
  width: 100%;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-elevated);
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.lp-account-card:hover { border-color: var(--border-hover); }
.lp-account-card.active { background: var(--accent-bg); border-color: var(--accent); }
.lp-avatar {
  grid-row: 1 / span 2;
  align-self: center;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--bg-base);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 700;
}
.lp-account-card.active .lp-avatar { background: var(--accent-gradient); color: #fff; }
.lp-account-main { display: flex; align-items: center; gap: 6px; min-width: 0; }
.lp-account-name { font-size: 12.5px; font-weight: 600; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-account-status { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; font-size: 10px; color: var(--text-secondary); }
.lp-account-host { font-size: 10.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-status { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; color: var(--text-secondary); flex-shrink: 0; }
.lp-dot { width: 5px; height: 5px; border-radius: 999px; }
.lp-dot.on { background: var(--success); }
.lp-dot.off { background: var(--text-muted); }
.lp-dot.fail { background: var(--danger); }
.lp-status-fail { color: var(--danger); }
.lp-rail-empty { padding: 10px 4px; font-size: 11px; color: var(--text-muted); text-align: center; }

.lp-rail-sep { height: 1px; background: var(--border); flex-shrink: 0; }
.lp-rail-section { display: flex; flex-direction: column; gap: 5px; flex-shrink: 0; }
.lp-rail-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}
.lp-rail-section-head span { font-size: 10.5px; font-weight: 400; }
.lp-quick {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.lp-quick:hover { background: var(--bg-hover); color: var(--text-primary); }
.lp-quick.active { background: var(--bg-elevated); border-color: var(--border-hover); color: var(--text-primary); font-weight: 600; }
.lp-quick-icon { width: 14px; height: 14px; flex-shrink: 0; color: var(--text-muted); }
.lp-quick.active .lp-quick-icon { color: var(--accent-text); }
.lp-quick-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-quick-count { font-size: 10.5px; font-weight: 400; color: var(--text-muted); white-space: nowrap; }

.lp-mount {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border: none;
  border-radius: 7px;
  background: var(--bg-base);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 10.5px;
  text-align: left;
  cursor: pointer;
}
.lp-mount:hover { background: var(--bg-hover); color: var(--text-primary); }
.lp-mount svg { width: 13px; height: 13px; flex-shrink: 0; color: var(--text-muted); }
.lp-mount span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.lp-storage-value { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 0 2px; }
.lp-storage-value strong { font-size: 15px; font-weight: 600; color: var(--text-primary); }
.lp-storage-value span { font-size: 10.5px; color: var(--text-muted); }
.lp-storage-bar { display: flex; gap: 2px; height: 6px; overflow: hidden; border-radius: 999px; background: var(--bg-base); }
.lp-storage-bar i { display: block; height: 100%; }
.lp-storage-bar .seg--video, .lp-storage-legend .seg--video { background: var(--accent); }
.lp-storage-bar .seg--audio, .lp-storage-legend .seg--audio { background: var(--success); }
.lp-storage-bar .seg--other, .lp-storage-legend .seg--other { background: color-mix(in oklab, var(--text-muted) 60%, transparent); }
.lp-storage-legend { display: flex; gap: 10px; padding: 0 2px; font-size: 9.5px; color: var(--text-muted); }
.lp-storage-legend span { display: inline-flex; align-items: center; gap: 4px; }
.lp-storage-legend i { width: 5px; height: 5px; border-radius: 999px; }

.lp-credential {
  display: flex;
  gap: 8px;
  margin-top: auto;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg-base);
  flex-shrink: 0;
}
.lp-credential-icon { width: 14px; height: 14px; color: var(--success); flex-shrink: 0; margin-top: 1px; }
.lp-credential div { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.lp-credential strong { font-size: 11px; font-weight: 500; line-height: 1.4; color: var(--text-primary); }
.lp-credential span { font-size: 10px; line-height: 1.5; color: var(--text-muted); }

/* 服务商下拉：原生 select（和 DriveTab 输入框同一套 32px / 8px 视觉）。
   用 .lp-input.lp-select 提权：.lp-input 的 background / padding 简写定义在后面，
   单类选择器会被它覆盖掉自定义箭头与右内边距。 */
.lp-input.lp-select {
  appearance: none;
  padding-right: 30px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%238b93a7' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  cursor: pointer;
}
.lp-input.lp-select option { background: var(--bg-surface); color: var(--text-primary); }

/* 删除账号二次确认条（危险操作给整行强调，不和保存按钮混在一起） */
.lp-form-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid color-mix(in oklab, var(--danger) 28%, transparent);
  border-radius: 8px;
  background: color-mix(in oklab, var(--danger) 8%, transparent);
  font-size: 11px;
  color: var(--danger);
}
.lp-form-confirm span { flex: 1; min-width: 150px; }

.lp-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 4px 12px 10px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  /* 与 DriveTab 一致：面板用 surface，输入框用 base 形成层次 */
  background: var(--bg-surface);
  flex-shrink: 0;
}
/* 左轨内的表单由 rail 自己的 padding 定位，不再叠加外边距 */
.lp-form--rail { margin: 0; }
.lp-form-title { margin-bottom: 2px; font-size: 11.5px; font-weight: 600; color: var(--text-secondary); }
.lp-field { display: flex; flex-direction: column; gap: 4px; }
.lp-field span { font-size: 10.5px; color: var(--text-muted); }
.lp-input {
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-base);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
.lp-input:focus { border-color: var(--accent); }
.lp-input::placeholder { color: var(--text-muted); }
.lp-input[readonly] { color: var(--text-secondary); background: var(--bg-elevated); cursor: default; }
.lp-password { position: relative; display: flex; }
.lp-password .lp-input { flex: 1; padding-right: 32px; }
.lp-eye {
  position: absolute;
  top: 50%;
  right: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transform: translateY(-50%);
}
.lp-eye:hover { background: var(--bg-hover); color: var(--text-primary); }
.lp-eye-icon { width: 14px; height: 14px; }
.lp-field-hint { margin: 0; font-size: 10px; line-height: 1.5; color: var(--text-muted); }
.lp-form-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 2px; }

/* ─── 右侧：账号条 + 媒体浏览卡 ─── */
.lp-dav-right { display: flex; flex-direction: column; gap: 12px; min-width: 0; min-height: 0; }

.lp-dav-strip {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 58px;
  padding: 8px 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  flex-shrink: 0;
}
.lp-strip-badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--accent);
  border-radius: 9px;
  background: var(--accent-bg);
  color: var(--accent-text);
  font-size: 14px;
  font-weight: 700;
  flex-shrink: 0;
}
.lp-strip-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.lp-strip-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.lp-strip-title-row strong {
  font-size: 13.5px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lp-strip-sub { font-size: 11px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-strip-actions { display: flex; gap: 8px; flex-shrink: 0; }
.lp-strip-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.lp-strip-btn:hover:not(:disabled) { border-color: var(--border-hover); color: var(--text-primary); }
.lp-strip-btn:disabled { opacity: 0.5; cursor: default; }
.lp-tag {
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 10px;
  flex-shrink: 0;
}

.lp-browser-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
  min-height: 0;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
}
.lp-browser-card--empty { align-items: center; justify-content: center; }

.lp-btoolbar { display: flex; align-items: center; gap: 10px; min-width: 0; flex-shrink: 0; }
.lp-back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  cursor: pointer;
  flex-shrink: 0;
}
.lp-back:hover:not(:disabled) { border-color: var(--border-hover); color: var(--text-primary); }
.lp-back:disabled { opacity: 0.4; cursor: default; }
.lp-back svg { width: 14px; height: 14px; }

/* 面包屑：每段可点回上级；当前段不可再点 */
.lp-crumbs {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.lp-crumbs::-webkit-scrollbar { display: none; }
.lp-crumb {
  max-width: 180px;
  padding: 2px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  flex-shrink: 0;
}
.lp-crumb:hover { background: var(--bg-hover); color: var(--text-primary); }
.lp-crumb.current { color: var(--text-primary); font-weight: 600; cursor: default; }
.lp-crumb.current:hover { background: transparent; }
.lp-crumb-sep { color: var(--text-muted); font-size: 11px; flex-shrink: 0; }

.lp-btoolbar-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; margin-left: auto; }
.lp-bfilter {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 220px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-base);
}
.lp-bfilter-icon { width: 13px; height: 13px; color: var(--text-muted); flex-shrink: 0; }
.lp-bfilter input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 11.5px;
  outline: none;
}
.lp-bfilter input::placeholder { color: var(--text-muted); }
.lp-bsort {
  appearance: none;
  height: 30px;
  padding: 0 26px 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background-color: var(--bg-elevated);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%238b93a7' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.lp-bsort option { background: var(--bg-surface); color: var(--text-primary); }
.lp-viewswitch {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-base);
}
.lp-viewswitch button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 25px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.lp-viewswitch button:hover { color: var(--text-primary); }
.lp-viewswitch button.active { background: var(--accent); color: #fff; }
.lp-viewswitch svg { width: 13px; height: 13px; }

.lp-bchips { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; flex-shrink: 0; }
.lp-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.lp-chip-btn:hover { border-color: var(--border-hover); color: var(--text-primary); }
.lp-chip-btn span { font-size: 10px; color: var(--text-muted); }
.lp-chip-btn.active { background: var(--accent-bg); border-color: var(--accent); color: var(--accent-text); font-weight: 600; }
.lp-chip-btn.active span { color: var(--accent-text); }
.lp-bchips .lp-check { margin-left: auto; }

.lp-loading { margin-left: auto; font-size: 11px; color: var(--text-muted); }
.lp-check {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  user-select: none;
}
.lp-check input { margin: 0; }

.dav-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(158px, 1fr));
  /* 卡片高度由 aspect-ratio 决定，但网格行默认会被压缩高度：窄窗时 auto 行
     被压到远小于卡片高度，相邻行直接叠在一起。行高跟随内容即可。 */
  grid-auto-rows: max-content;
  gap: 12px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  align-content: start;
}

/* ─── 网盘 tab ─── */
.lp-drive { display: flex; flex-direction: column; gap: 12px; flex: 1; min-height: 0; overflow-y: auto; }
.lp-stage--drive { flex-shrink: 0; overflow: visible; }

/* ─── 窄窗降级：先收左轨宽度与工具栏，再整列叠放 ─── */
@media (max-width: 1320px) {
  .lp-bfilter { width: 170px; }
  .lp-strip-btn { padding: 0 9px; }
}
@media (max-width: 1180px) {
  .lp-dav { grid-template-columns: 220px minmax(0, 1fr); }
  .lp-btoolbar { flex-wrap: wrap; }
  .lp-btoolbar-right { width: 100%; margin-left: 0; justify-content: flex-end; }
}
@media (max-width: 960px) {
  .lp-dav { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .lp-rail { max-height: 300px; }
  .lp-local { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(220px, 1fr); }
  .lp-video-frame--dav { height: 30vh; }
}
</style>