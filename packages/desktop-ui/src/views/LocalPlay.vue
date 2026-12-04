<script setup lang="ts">
// 本地播放（三 tab）：本地文件 / WebDAV 网盘 / 网盘文件
// 本地与 WebDAV 走主进程 127.0.0.1 流服务（<video> 带不了 Authorization）；
// 网盘文件由 DriveTab 注册带 Cookie 的媒体代理。视觉稿：zplayer.pen 本地播放两帧。
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { NSelect } from 'naive-ui'
import {
  AlertCircleOutline,
  AddOutline,
  ChevronBackOutline,
  CloudOutline,
  EyeOffOutline,
  EyeOutline,
  FilmOutline,
  FolderOpenOutline,
  FolderOutline,
  GridOutline,
  ListOutline,
  LockClosedOutline,
  MusicalNotesOutline,
  RefreshOutline,
  SearchOutline,
  ServerOutline,
  VideocamOutline,
} from '@vicons/ionicons5'
import type { WebDAVConfig } from '@zplayer/shared/core'
import { tmdbSearch, useSettingStore } from '@zplayer/shared/video'
import { listWebDAVDir, WEBDAV_AUDIO_EXTENSIONS, WEBDAV_VIDEO_EXTENSIONS, type WebDAVDirEntry } from '@/utils/webdav'
import {
  createVideoProbe,
  isProbeCacheFresh,
  readProbeCache,
  saveProbeCache,
  type DavProbeCacheEntry,
} from '@/utils/dav-content-probe'
import { useDavMediaWall } from '@/composables/useDavMediaWall'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { pickSidecarImage } from '@/utils/dav-media'
import DavMediaCard from '@/components/dav/DavMediaCard.vue'
import LocalPlayerStage from '@/components/local/LocalPlayerStage.vue'
import type { MusicSong } from '@zplayer/shared/music'
import { getDesktopPlatform } from '@/platform/current'
import DriveTab from './drive/DriveTab.vue'

interface LocalFile {
  name: string
  path: string
  size: number
}

const tab = ref<'local' | 'webdav' | 'drive'>('local')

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
const DAV_ACCOUNTS_KEY = '__webdav_media_accounts__'
const davAccounts = ref<DavAccount[]>([])
// 账号持久化（localStorage，本机；凭据形态与 sync 的 webdavConfig persist 同先例）——
// 无持久化的话每次进页面都要重填（查漏补缺修复）
try {
  const saved = localStorage.getItem(DAV_ACCOUNTS_KEY)
  if (saved) davAccounts.value = JSON.parse(saved)
} catch { /* 忽略坏档 */ }
watch(davAccounts, (list) => {
  try {
    // port/token 是会话态（服务随应用退出清空），只持久化凭据字段
    const slim = list.map(({ name, accId, url, username, password, remotePath }) => ({ name, accId, url, username, password, remotePath }))
    localStorage.setItem(DAV_ACCOUNTS_KEY, JSON.stringify(slim))
  } catch { /* 忽略 */ }
}, { deep: true })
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
const davPresetOptions = DAV_PRESETS.map(p => ({ label: p.label, value: p.id }))
const davPreset = computed(() => DAV_PRESETS.find(p => p.id === davPresetId.value) ?? null)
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
const davVideoEntries = computed(() => davEntries.value.filter(e => !e.isDir && WEBDAV_VIDEO_EXTENSIONS.has(davExtOf(e.name))))
const davAudioEntries = computed(() => davEntries.value.filter(e => !e.isDir && WEBDAV_AUDIO_EXTENSIONS.has(davExtOf(e.name))))
const davDirEntries = computed(() => davEntries.value.filter(e => e.isDir))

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
})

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
  const folderName = davPath.value.replace(/^\/+|\/+$/g, '').split('/').pop() || ''
  return {
    id: davAudioId(acc, entry),
    title: entry.name.replace(/\.[^.]+$/, ''),
    artist: folderName || 'WebDAV',
    album: acc.name || acc.url,
    cover: coverEntry ? davProxyUrl(acc, coverEntry.href.replace(/\/+$/, '')) : '',
    duration: 0,
    source: 'webdav',
    url: davProxyUrl(acc, full),
  }
}

/** 点音频卡片：用全局音乐播放器播放当前目录的整张曲目列表，底栏接管进度/切歌。 */
function playDavAudio(entry: WebDAVDirEntry) {
  const acc = davActive.value
  if (!acc) return
  if (!acc.port) {
    davHint.value = 'WebDAV 播放需要桌面流服务，此版本暂未开放'
    return
  }
  flushResume()
  stageVideo = null
  current.value = null
  currentLocal.value = null
  playError.value = ''
  const list = davAudioEntries.value.map(e => davAudioSong(acc, e))
  const target = list.find(song => song.id === davAudioId(acc, entry)) ?? davAudioSong(acc, entry)
  void musicPlayer.playSong(target, list)
}
const davHost = computed(() => {
  try { return new URL(davActive.value?.url || '').host } catch { return davActive.value?.url || '' }
})

function resetDavForm() {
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
    davHiddenDirs.value = new Set()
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
  if (davShowEmpty.value) return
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
  const pending: string[] = []
  for (const dir of dirs) {
    const hit = cached[dir.href]
    if (hit && isProbeCacheFresh(hit)) {
      if (hit.has === false) hidden.add(dir.href)
      continue
    }
    pending.push(dir.href)
  }
  davHiddenDirs.value = hidden
  if (!pending.length) return

  const probe = createVideoProbe({
    list: path => listWebDAVDir({ ...config, remotePath: path }),
    isCancelled: () => probeGen !== davProbeGen,
  })
  void probe.probe(pending).then((result) => {
    if (probeGen !== davProbeGen) return
    const nextHidden = new Set(davHiddenDirs.value)
    const nextCache = { ...readProbeCache(acc.accId) }
    const at = Date.now()
    for (const [path, state] of result) {
      if (state === 'none') nextHidden.add(path)
      else nextHidden.delete(path)
      const has: boolean | null = state === 'has' ? true : state === 'none' ? false : null
      nextCache[path] = { has, at }
    }
    davHiddenDirs.value = nextHidden
    saveProbeCache(acc.accId, nextCache)
  }).catch(() => { /* 探测失败一律保留展示 */ })
}

async function browseDav(path: string, opts: { forceProbe?: boolean } = {}) {
  const acc = davActive.value
  if (!acc) return
  davProbeGen++
  const probeGen = davProbeGen
  davWall.reset()
  davHiddenDirs.value = new Set()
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
    // 条目 href 已归一为「相对账号 URL」；只有根目录需要把账号配置的远程子目录拼回来
    const remotePath = path === '/' ? joinDavRemote(acc.remotePath ?? '/', '/') : path
    const config: WebDAVConfig = { url: acc.url, username: acc.username, password: acc.password, remotePath }
    const entries = await listWebDAVDir(config)
    davEntries.value = entries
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
  void browseDav('/')
}

// 首次进入 WebDAV tab：自动选中第一个账号并读根目录（设计稿默认展开当前账号）
watch(tab, (t) => {
  if (t !== 'webdav') {
    // 离开 WebDAV：作废进行中的探测与取图，迟到结果不再回填
    davProbeGen++
    davWall.reset()
    return
  }
  if (davActiveId.value || !davAccounts.value.length) return
  const first = davAccounts.value[0]
  davActiveId.value = first.accId
  void browseDav('/')
}, { immediate: true })

function davUp() {
  const parts = davPath.value.split('/').filter(Boolean)
  parts.pop()
  void browseDav(`/${parts.join('/')}${parts.length ? '/' : ''}`)
}

function playDav(entry: WebDAVDirEntry) {
  // 音乐走全局音乐播放器，视频/其它才进播放舞台
  if (WEBDAV_AUDIO_EXTENSIONS.has(davExtOf(entry.name))) {
    playDavAudio(entry)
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

    <!-- ═══ WebDAV：账号 / 浏览 + 播放 / 账户信息 ═══ -->
    <div v-else-if="tab === 'webdav'" class="lp-dav">
      <aside class="lp-panel lp-accounts">
        <div class="lp-panel-head">
          <div class="lp-panel-title">
            网盘账号
            <span v-if="davAccounts.length" class="lp-count">{{ davAccounts.length }}</span>
          </div>
          <button class="lp-icon-btn" title="添加账号" @click="openDavForm">
            <component :is="AddOutline" class="lp-icon" />
          </button>
        </div>

        <div class="lp-list">
          <button
            v-for="a in davAccounts"
            :key="a.accId"
            class="lp-account"
            :class="{ active: davActiveId === a.accId }"
            @click="selectDav(a)"
          >
            <span class="lp-mark">{{ (a.name || a.url).slice(0, 1).toUpperCase() }}</span>
            <span class="lp-account-info">
              <span class="lp-account-top">
                <span class="lp-account-name">{{ a.name || a.url }}</span>
                <span class="lp-status" :class="{ 'lp-status-fail': a.authFailed }">
                  <span class="lp-dot" :class="a.connected ? 'on' : a.authFailed ? 'fail' : 'off'" />
                  {{ a.connected ? '已连接' : a.authFailed ? '认证失败' : '待连接' }}
                </span>
              </span>
              <span class="lp-account-host">{{ a.url.replace(/^https?:\/\//i, '').replace(/\/+$/, '') }}</span>
            </span>
          </button>
          <div v-if="!davAccounts.length" class="lp-empty-list">还没有 WebDAV 账号</div>
        </div>

        <form v-if="davFormOpen" class="lp-form" @submit.prevent="submitDavAccount">
          <div class="lp-form-title">{{ editingId ? '编辑账号' : '添加账号' }}</div>
          <label class="lp-field">
            <span>显示名称</span>
            <input v-model="davForm.name" class="lp-input" placeholder="可选，如 坚果云">
          </label>
          <div class="lp-field">
            <span>服务商</span>
            <NSelect
              v-model:value="davPresetId"
              :options="davPresetOptions"
              placeholder="选择服务商"
              size="small"
              @update:value="onDavPresetChange"
            />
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
          <div class="lp-form-actions">
            <button type="button" class="lp-btn lp-btn--ghost lp-btn--sm" @click="closeDavForm">取消</button>
            <button type="submit" class="lp-btn lp-btn--primary lp-btn--sm" :disabled="davAdding">
              {{ davAdding ? (editingId ? '保存中…' : '连接中…') : (editingId ? '保存修改' : '连接') }}
            </button>
          </div>
        </form>

        <div class="lp-hint-card">
          <component :is="LockClosedOutline" class="lp-hint-icon" />
          <div>
            <span>凭据仅保存在本机浏览器存储</span>
            <span>支持坚果云 / AList / 群晖 / 极空间 / Nextcloud 等任意 WebDAV</span>
          </div>
        </div>
      </aside>

      <section class="lp-panel lp-dav-main">
        <div v-if="davActive" class="lp-dav-head">
          <span class="lp-mark lp-mark--lg">{{ (davActive.name || davActive.url).slice(0, 1).toUpperCase() }}</span>
          <div class="lp-dav-head-info">
            <div class="lp-dav-name-row">
              <strong class="lp-dav-name">{{ davActive.name || davActive.url }}</strong>
              <span class="lp-tag">WebDAV</span>
            </div>
            <span class="lp-dav-endpoint" :title="davActive.url">{{ davActive.url }}</span>
          </div>
          <div class="lp-dav-head-actions">
            <button class="lp-btn lp-btn--ghost lp-btn--sm" @click="editActiveDav">编辑</button>
            <button class="lp-btn lp-btn--ghost lp-btn--sm" :disabled="davLoading" @click="browseDav(davPath, { forceProbe: true })">
              <component :is="RefreshOutline" class="lp-btn-icon" />
              重新连接
            </button>
          </div>
        </div>

        <div v-if="davHint" class="lp-alert">
          <component :is="AlertCircleOutline" class="lp-alert-icon" />
          {{ davHint }}
        </div>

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

        <div v-if="davActive" class="lp-browser">
          <div class="lp-nav">
            <button class="lp-icon-btn" :disabled="davPath === '/'" title="上一级" @click="davUp">
              <component :is="ChevronBackOutline" class="lp-icon" />
            </button>
            <span class="lp-path">{{ davPath }}</span>
            <span class="lp-count">{{ davVisibleDirEntries.length + davVideoEntries.length + davAudioEntries.length }} 项</span>
            <button
              class="lp-icon-btn"
              :title="davViewMode === 'wall' ? '列表视图' : '海报墙视图'"
              @click="davViewMode = davViewMode === 'wall' ? 'list' : 'wall'"
            >
              <component :is="davViewMode === 'wall' ? ListOutline : GridOutline" class="lp-icon" />
            </button>
            <label class="lp-check">
              <input v-model="davShowEmpty" type="checkbox">
              显示空目录
            </label>
            <span v-if="davLoading" class="lp-loading">读取中…</span>
          </div>

          <div v-if="davViewMode === 'wall'" class="dav-grid">
            <DavMediaCard
              v-for="e in davVisibleDirEntries"
              :key="`d-${e.href}`"
              :entry="e"
              kind="dir"
              @open="browseDav(e.href)"
            />
            <DavMediaCard
              v-for="e in davVideoEntries"
              :key="`v-${e.href}`"
              :entry="e"
              kind="video"
              :info="davWall.infos.get(e.href)"
              :active="isDavEntryActive(e)"
              @request="davWall.request(e, davEntries)"
              @image-error="davWall.markImageFailed(e.href)"
              @open="playDav(e)"
            />
            <DavMediaCard
              v-for="e in davAudioEntries"
              :key="`a-${e.href}`"
              :entry="e"
              kind="audio"
              :active="isDavEntryActive(e)"
              @open="playDav(e)"
            />
          </div>

          <div v-else class="lp-list lp-list--browser">
            <button v-for="e in davVisibleDirEntries" :key="e.href" class="lp-row" @click="browseDav(e.href)">
              <span class="lp-thumb lp-thumb--folder">
                <component :is="FolderOutline" class="lp-thumb-icon" />
              </span>
              <span class="lp-row-info">
                <span class="lp-row-name" :title="e.name">{{ e.name }}</span>
                <span class="lp-row-meta">文件夹</span>
              </span>
            </button>
            <button
              v-for="e in davVideoEntries"
              :key="e.href"
              class="lp-row"
              :class="{ active: isDavEntryActive(e) }"
              @click="playDav(e)"
            >
              <span class="lp-thumb">
                <component :is="VideocamOutline" class="lp-thumb-icon" />
              </span>
              <span class="lp-row-info">
                <span class="lp-row-name" :title="e.name">{{ e.name }}</span>
                <span class="lp-row-meta">{{ fmtSize(e.size ?? 0) }} · {{ fileExt(e.name) }}</span>
              </span>
            </button>
            <button
              v-for="e in davAudioEntries"
              :key="`a-${e.href}`"
              class="lp-row"
              :class="{ active: isDavEntryActive(e) }"
              @click="playDav(e)"
            >
              <span class="lp-thumb lp-thumb--audio">
                <component :is="MusicalNotesOutline" class="lp-thumb-icon" />
              </span>
              <span class="lp-row-info">
                <span class="lp-row-name" :title="e.name">{{ e.name }}</span>
                <span class="lp-row-meta">{{ fmtSize(e.size ?? 0) }} · {{ fileExt(e.name) }}</span>
              </span>
            </button>
          </div>

          <div v-if="!davLoading && !davVisibleDirEntries.length && !davVideoEntries.length && !davAudioEntries.length" class="lp-empty-list">空目录</div>
        </div>
        <div v-else class="lp-stage-empty lp-stage-empty--inline">
          <component :is="CloudOutline" class="lp-empty-icon" />
          <strong class="lp-empty-title">添加一个 WebDAV 账号开始浏览</strong>
          <span class="lp-empty-desc">坚果云 / AList / 群晖 / 极空间 / Nextcloud 均可</span>
          <button class="lp-btn lp-btn--primary" @click="davFormOpen = true">添加账号</button>
        </div>
      </section>

      <aside class="lp-panel lp-dav-info">
        <div class="lp-panel-head">
          <div class="lp-panel-title">账户信息</div>
        </div>
        <dl class="lp-info">
          <div class="lp-info-row"><dt>协议</dt><dd>WebDAV</dd></div>
          <div class="lp-info-row"><dt>主机</dt><dd>{{ davHost || '—' }}</dd></div>
          <div class="lp-info-row"><dt>账号</dt><dd>{{ davActive?.username || '—' }}</dd></div>
          <div class="lp-info-row"><dt>远程目录</dt><dd>{{ davActive?.remotePath || '/' }}</dd></div>
          <div class="lp-info-row">
            <dt>状态</dt>
            <dd :class="davActive?.connected ? 'lp-status-ok' : davActive?.authFailed ? 'lp-status-fail' : ''">
              {{ davActive ? (davActive.connected ? '已连接' : davActive.authFailed ? '认证失败' : '待连接') : '未选择' }}
            </dd>
          </div>
        </dl>
        <div class="lp-info-divider" />
        <span class="lp-info-label">支持的网盘服务</span>
        <div class="lp-chips">
          <span v-for="name in ['坚果云', 'AList', '群晖 NAS', '极空间 NAS', 'Nextcloud', '任意 WebDAV']" :key="name" class="lp-chip">{{ name }}</span>
        </div>
      </aside>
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
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 11px;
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

.lp-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 16px;
  border: none;
  border-radius: 10px;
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
.lp-btn--sm { height: 30px; padding: 0 12px; font-size: 11.5px; }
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
  width: auto;
  height: 38vh;
  min-height: 0;
  max-height: 42vh;
  margin: 0 14px 10px;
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
.lp-thumb--audio { color: var(--el-color-primary, #63a8ff); }
.lp-thumb-icon { width: 16px; height: 16px; }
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

/* ─── WebDAV：三栏 ─── */
.lp-dav {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr) 272px;
  gap: 14px;
  flex: 1;
  min-height: 0;
}
.lp-accounts { min-height: 0; }
.lp-account {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  flex-shrink: 0;
}
.lp-account:hover { background: var(--bg-hover); }
.lp-account.active { background: var(--accent-bg); }
.lp-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 700;
  flex-shrink: 0;
}
.lp-account.active .lp-mark { background: var(--accent-gradient); color: #fff; }
.lp-mark--lg { width: 40px; height: 40px; font-size: 15px; background: var(--accent-bg); color: var(--accent-text); }
.lp-account-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.lp-account-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.lp-account-name { font-size: 12.5px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-account-host { font-size: 10.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-status { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; color: var(--text-secondary); flex-shrink: 0; }
.lp-dot { width: 5px; height: 5px; border-radius: 999px; }
.lp-dot.on { background: var(--success); }
.lp-dot.off { background: var(--text-muted); }
.lp-dot.fail { background: var(--danger); }
.lp-status-fail { color: var(--danger); }
.lp-status-ok { color: var(--success) !important; }

.lp-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 4px 12px 10px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-base);
  flex-shrink: 0;
}
.lp-form-title { margin-bottom: 2px; font-size: 11.5px; font-weight: 600; color: var(--text-secondary); }
.lp-field { display: flex; flex-direction: column; gap: 4px; }
.lp-field span { font-size: 10.5px; color: var(--text-muted); }
.lp-input {
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
.lp-input:focus { border-color: var(--accent); }
.lp-input::placeholder { color: var(--text-muted); }
.lp-input[readonly] { color: var(--text-secondary); background: var(--bg-base); cursor: default; }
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

.lp-hint-card {
  display: flex;
  gap: 8px;
  margin: auto 12px 12px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--bg-base);
  flex-shrink: 0;
}
.lp-hint-icon { width: 13px; height: 13px; color: var(--success); flex-shrink: 0; margin-top: 1px; }
.lp-hint-card div { display: flex; flex-direction: column; gap: 2px; }
.lp-hint-card span { font-size: 10px; color: var(--text-muted); line-height: 1.5; }

.lp-dav-main { min-height: 0; }
.lp-dav-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.lp-dav-head-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.lp-dav-name-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.lp-dav-name { font-size: 14px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-tag {
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 10px;
  flex-shrink: 0;
}
.lp-dav-endpoint { font-size: 11px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-dav-head-actions { display: flex; gap: 8px; flex-shrink: 0; }

.lp-browser { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.lp-nav {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  flex-shrink: 0;
}
.lp-path { font-size: 12px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  /* 卡片高度由 aspect-ratio 决定，但网格行默认会被压缩高度：窄窗时 auto 行
     被压到远小于卡片高度，相邻行直接叠在一起。行高跟随内容即可。 */
  grid-auto-rows: max-content;
  gap: 12px;
  padding: 0 14px 14px;
  overflow-y: auto;
  align-content: start;
}

.lp-dav-info { padding-bottom: 14px; }
.lp-info { display: flex; flex-direction: column; margin: 0; padding: 0 14px; }
.lp-info-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 0;
  font-size: 11.5px;
}
.lp-info-row dt { color: var(--text-muted); margin: 0; }
.lp-info-row dd { margin: 0; color: var(--text-secondary); text-align: right; overflow-wrap: anywhere; }
.lp-info-divider { height: 1px; margin: 10px 14px; background: var(--border); }
.lp-info-label { display: block; padding: 0 14px 8px; font-size: 11px; color: var(--text-muted); }
.lp-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 14px; }
.lp-chip {
  padding: 4px 9px;
  border-radius: 7px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 10.5px;
}

/* ─── 网盘 tab ─── */
.lp-drive { display: flex; flex-direction: column; gap: 12px; flex: 1; min-height: 0; overflow-y: auto; }
.lp-stage--drive { flex-shrink: 0; overflow: visible; }

/* ─── 窄窗降级：先收右侧信息栏，再叠账号栏 ─── */
@media (max-width: 1240px) {
  .lp-dav { grid-template-columns: 280px minmax(0, 1fr); }
  .lp-dav-info { display: none; }
}
@media (max-width: 960px) {
  .lp-dav { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .lp-accounts { max-height: 240px; }
  .lp-local { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(220px, 1fr); }
}
</style>