<script setup lang="ts">
import { computed, reactive, ref, watch, onMounted, onActivated } from 'vue'
import { NButton, NSwitch, NSlider, NInputNumber, useMessage, NEmpty, NProgress, NAlert, NRadioGroup, NRadio, NRadioButton, NCheckbox } from 'naive-ui'
import { NInput, NSelect, NIcon, NTag } from 'naive-ui'
import { useTorrentStore } from '@/stores/torrent'
import { addTorrent, useTorrentEvents } from '@/composables/useTorrentPlayer'
import type { TorrentSnapshot } from '@/composables/useTorrentPlayer'
import { useSettingStore, themeColorOptions, themeModeOptions, isTmdbApiKey } from '@zplayer/shared/video'
import type { ThemeMode } from '@zplayer/shared/video'
import { usePlayerStore } from '@zplayer/shared/video'
import { useIntroSkipStore } from '@zplayer/shared/video'
import { useHistoryStore } from '@zplayer/shared/video'
import { useFavoriteStore } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import {
  useNovelSettingStore, READER_THEMES, FONT_SIZE_OPTIONS, LINE_HEIGHT_OPTIONS,
  useNovelBookshelfStore, useNovelHistoryStore, useNovelSourceStore,
} from '@zplayer/shared/novel'
import {
  useMusicStore, useMusicFavoriteStore, useMusicHistoryStore, useMusicSearchHistoryStore,
  PLAY_MODE_ORDER, PLAY_MODE_LABEL,
} from '@zplayer/shared/music'
import { DEFAULT_AGGREGATE_FILENAME, loadAggregatePlugin } from '@/utils/aggregate-plugin'
import { isWebDAVConfigured, isGitHubConfigured } from '@zplayer/shared/core'
import { fetchTvboxConfig, parseTvboxConfig, useTvboxConfig, useTvboxStore } from '@zplayer/shared/tvbox'
import type { TvboxMultiRepoEntry, TvboxSubscription } from '@zplayer/shared/tvbox'
import { useEmbyStore, useEmbyServers } from '@zplayer/shared/emby'
import type { GitHubConfig, SyncBackendId } from '@zplayer/shared/core'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'
import { useVideoCache } from '@/composables/useVideoCache'
import { useVideoCacheStore } from '@/stores/video-cache'
import { useSync, useSyncStore, encodeConfigTransfer, testGistConnection } from '@zplayer/shared/sync'
import {
  requestDeviceCode, pollDeviceToken, isDeviceFlowConfigured,
  GITHUB_OAUTH_CLIENT_ID, GITHUB_DEVICE_VERIFY_URL,
} from '@zplayer/shared/sync'
import type { ConfigTransferPayload } from '@zplayer/shared/sync'
import { useAiStore, AI_PRESETS } from '@zplayer/shared/ai'
import {
  usePanStore, invalidatePanHealthCache, normalizePanBaseUrl, panHealth, panLogin,
  PAN_ALL_CLOUD_TYPES, PAN_CLOUD_TYPE_LABELS, PanError,
} from '@zplayer/shared/pan'
import {
  TORRENT_SOURCE_KIND_LABELS, TorrentSearchError, useTorrentSearchStore,
  capsTorznab, normalizeTorznabEndpoint, normalizeTorrentsCsvBaseUrl, searchTorrentsCsv,
} from '@zplayer/shared/torrent-search'
import type { TorrentSearchSourceConfig, TorrentSearchSourceKind } from '@zplayer/shared/torrent-search'
import {
  HOTLIST_CHANNELS, NewsClientError, fetchFeed, fetchHotlist, normalizeNewsBaseUrl, useNewsStore,
} from '@zplayer/shared/news'
import type { RssFeedConfig } from '@zplayer/shared/news'
import { createSyncTransport, testWebDAV as rawTestWebDAV, persistWebDAVConfig, persistGitHubConfig, scheduleDataSync } from '@/utils/webdav'
import { toDataURL } from 'qrcode'
import SettingsNav from '../components/SettingsNav.vue'
import SourceManager from '../components/sources/SourceManager.vue'
import TvPairingPanel from '../components/TvPairingPanel.vue'
import { useRoute } from 'vue-router'
import WallpaperSettings from '../components/WallpaperSettings.vue'
import TorrentFileSelectModal from '../components/TorrentFileSelectModal.vue'
import CacheManager from './cache/CacheManager.vue'
import { useAppUpdater } from '../composables/useAppUpdater'
import { useTvPairing as useDesktopTvPairing } from '../composables/useTvPairing'
import { GLOBAL_SHORTCUT_FIELDS, useGlobalShortcutsStore } from '@/stores/global-shortcuts'

defineOptions({ name: 'Settings' })

const message = useMessage()
const settingStore = useSettingStore()
const playerStore = usePlayerStore()
const introSkipStore = useIntroSkipStore()

// === 磁力下载（desktop 专属；任务历史不进 WebDAV 云同步）===
const torrentStore = useTorrentStore()
const torrentTasks = ref<TorrentSnapshot[]>([])
const torrentDeleteData = ref(false)
const torrentDiskCapGb = computed({
  get: () => Math.round(torrentStore.diskCapBytes / 1024 ** 3),
  set: (gb: number) => { torrentStore.diskCapBytes = gb * 1024 ** 3 },
})

// === 添加任务（设置页内直接粘贴磁力 / 选 .torrent，与播放器弹窗共用 addTorrent IPC）===
const magnetInput = ref('')
const torrentAdding = ref(false)
const torrentAddError = ref('')
const pickedTorrentName = ref('')
let pickedTorrentBase64 = ''
const canTorrentSubmit = computed(() => !torrentAdding.value && (magnetInput.value.trim().startsWith('magnet:?') || !!pickedTorrentName.value))

function pickTorrentFile() {
  window.electronAPI?.invoke('zplayer:torrent:pick-file').then((res) => {
    if (!res || res.canceled) return
    if (res.error) { torrentAddError.value = res.error; return }
    pickedTorrentName.value = res.name
    pickedTorrentBase64 = res.base64
    magnetInput.value = ''
    torrentAddError.value = ''
  }).catch((e: any) => { torrentAddError.value = e?.message || '选择文件失败' })
}

async function torrentAdd() {
  torrentAdding.value = true
  torrentAddError.value = ''
  try {
    // IPC 要等元数据才返回（上限 120s），期间按钮 loading。
    // 设置页是「批量下载」入口，用 rarest 选片吞吐更高；播放器弹窗走默认 sequential（边下边播）
    const snap = await addTorrent({
      magnetURI: magnetInput.value.trim() || undefined,
      torrentDataBase64: pickedTorrentBase64 || undefined,
    }, { strategy: 'rarest' })
    magnetInput.value = ''
    pickedTorrentName.value = ''
    pickedTorrentBase64 = ''
    message.success(`「${snap.name}」已添加，请勾选要下载的文件`)
    await refreshTorrentTasks()
    // 选择性下载：确认勾选前不下载任何内容——元数据到手立即弹框交给用户勾选
    fileModal.value = { show: true, infoHash: snap.infoHash, name: snap.name, files: snap.files ?? [], initialSelected: [] }
  } catch (e: any) {
    torrentAddError.value = e?.message || '添加失败'
  } finally {
    torrentAdding.value = false
  }
}

// === 文件勾选弹窗（选择性下载）===
const fileModal = ref<{
  show: boolean
  infoHash: string
  name: string
  files: TorrentSnapshot['files']
  initialSelected: string[]
}>({ show: false, infoHash: '', name: '', files: [], initialSelected: [] })

function openFileModal(task: TorrentRow) {
  if (!task.files?.length) { message.warning('先续传任务拿到文件列表后再选择'); return }
  fileModal.value = {
    show: true,
    infoHash: task.infoHash,
    name: task.name,
    files: task.files,
    initialSelected: task.files.filter(f => f.isSelected).map(f => f.path),
  }
}

async function onFileModalConfirm(wantedPaths: string[]) {
  const { infoHash } = fileModal.value
  try {
    const snap: TorrentSnapshot = await window.electronAPI.invoke('zplayer:torrent:select-files', { infoHash, wantedPaths })
    const idx = torrentTasks.value.findIndex(t => t.infoHash === infoHash)
    if (idx !== -1) torrentTasks.value.splice(idx, 1, { ...torrentTasks.value[idx], ...snap })
    message.success(`已开始下载 ${wantedPaths.length} 个文件`)
  } catch (e: any) {
    message.error(e?.message || '更新文件选择失败')
  }
  fileModal.value.show = false
}

async function refreshTorrentTasks() {
  try {
    torrentTasks.value = await window.electronAPI.invoke('zplayer:torrent:list')
    // 回写 magnetURI 等元数据到持久化 store（重启后续传依据）
    for (const snap of torrentTasks.value) torrentStore.upsertFromSnapshot(snap)
  } catch { /* electronAPI 不存在等，静默 */ }
}

/** 展示列表：主进程在线任务优先；重启后 state 为空 → 回退渲染持久化任务（标记可续传） */
interface TorrentRow {
  infoHash: string
  name: string
  status: string
  progress?: number
  error?: string
  downloadSpeed?: number
  peers?: number
  files?: TorrentSnapshot['files']
}
const displayTasks = computed<TorrentRow[]>(() => {
  if (torrentTasks.value.length > 0) return torrentTasks.value
  return torrentStore.tasks.map(t => ({
    infoHash: t.infoHash,
    name: t.name,
    status: 'paused',
    progress: 0,
    error: t.magnetURI ? undefined : '缺少 magnet 元数据，无法续传',
  }))
})

function torrentStatusText(task: TorrentRow): string {
  switch (task.status) {
    case 'ready': return '就绪'
    case 'paused': return '已暂停'
    case 'error': return task.error || '出错'
    case 'fetching-metadata': return '获取元数据…'
    case 'downloading': {
      // 选择性下载：没确认过勾选集时是待选状态，不是 0% 下载
      if (task.files?.length && !task.files.some(f => f.isSelected)) return '等待选择文件'
      const parts = [`下载中 ${Math.round((task.progress ?? 0) * 100)}%`]
      if (task.downloadSpeed) parts.push(`${(task.downloadSpeed / 1024).toFixed(0)} KB/s`)
      if (task.peers) parts.push(`${task.peers} peers`)
      return parts.join(' · ')
    }
    default: return ''
  }
}

/** 只有暂停/出错的任务显示续传；在途任务重入 resume 没有意义 */
const torrentResumeVisible = (task: TorrentRow) => task.status === 'paused' || task.status === 'error'

// 实时刷新：progress 事件原地补丁（主进程已节流 1s），其余事件（metadata/ready/error/removed）
// 低频，直接拉全量快照。订阅在 setup 注册一次，KeepAlive 藏起时也持续更新。
useTorrentEvents((payload) => {
  if (payload.type === 'removed') {
    torrentTasks.value = torrentTasks.value.filter(t => t.infoHash !== payload.infoHash)
    // LRU 自动清理也走 removed 广播：持久化 store 不同步就会留幽灵「可续传」行
    torrentStore.removeMeta(payload.infoHash)
    return
  }
  if (payload.type === 'progress') {
    const idx = torrentTasks.value.findIndex(t => t.infoHash === payload.infoHash)
    if (idx === -1) return
    const cur = torrentTasks.value[idx]
    torrentTasks.value.splice(idx, 1, {
      ...cur,
      status: 'downloading',
      progress: payload.progress ?? cur.progress,
      downloadSpeed: payload.downloadSpeed ?? cur.downloadSpeed,
      peers: payload.peers ?? cur.peers,
    })
    return
  }
  refreshTorrentTasks()
})

async function torrentPause(infoHash: string) {
  try {
    // 主进程销毁 torrent（保留已下载数据），快照带回保存的进度
    const snap: TorrentSnapshot = await window.electronAPI.invoke('zplayer:torrent:pause', { infoHash })
    const idx = torrentTasks.value.findIndex(t => t.infoHash === infoHash)
    if (idx !== -1) torrentTasks.value.splice(idx, 1, { ...torrentTasks.value[idx], ...snap, downloadSpeed: 0, peers: 0 })
    torrentStore.upsertFromSnapshot(snap)
  } catch (e: any) {
    message.error(e?.message || '暂停失败')
  }
}

async function torrentResume(infoHash: string) {
  const meta = torrentStore.tasks.find(t => t.infoHash === infoHash)
  const isLive = torrentTasks.value.some(t => t.infoHash === infoHash)
  try {
    // 在线任务走 resume；重启后的持久化任务（主进程无 state）走 add 重建
    const snap: TorrentSnapshot = isLive
      ? await window.electronAPI.invoke('zplayer:torrent:resume', { infoHash })
      : await window.electronAPI.invoke('zplayer:torrent:add', {
          magnetURI: meta?.magnetURI || '',
          opts: { dht: torrentStore.dht, diskCapBytes: torrentStore.diskCapBytes },
        })
    if (!snap) throw new Error(meta?.magnetURI ? '恢复失败' : '缺少 magnet 元数据，无法续传')
    torrentStore.upsertFromSnapshot(snap)
    refreshTorrentTasks()
    // 没确认过勾选集的任务：弹框补选，否则会一直 0 速度等待
    if (snap.files?.length && !snap.files.some(f => f.isSelected)) {
      message.success(`「${snap.name}」已恢复，请勾选要下载的文件`)
      fileModal.value = { show: true, infoHash: snap.infoHash, name: snap.name, files: snap.files, initialSelected: [] }
    } else {
      message.success(`「${snap.name}」已恢复下载`)
    }
  } catch (e: any) {
    message.error(e?.message || '恢复失败')
  }
}
async function torrentRemove(infoHash: string) {
  try {
    await window.electronAPI.invoke('zplayer:torrent:remove', { infoHash, deleteData: torrentDeleteData.value })
    torrentStore.removeMeta(infoHash)
    torrentTasks.value = torrentTasks.value.filter(t => t.infoHash !== infoHash)
  } catch (e: any) {
    message.error(e?.message || '删除失败')
  }
}

onMounted(() => {
  refreshTorrentTasks()
})
// KeepAlive 下 setup 只跑一次：每次进入设置页补拉一次，兜住隐藏期间错过的事件
onActivated(() => {
  refreshTorrentTasks()
})

function openTorrentDir() {
  window.electronAPI?.invoke('zplayer:torrent:open-dir')
}

function formatSkipMeta(item: { head?: number; tail?: number }): string {
  const parts: string[] = []
  if (item.head != null && item.head > 0) parts.push(`头 ${fmtMarkTime(item.head)}`)
  if (item.tail != null && item.tail > 0) parts.push(`尾 -${fmtMarkTime(item.tail)}`)
  return parts.length ? `手动标记（${parts.join(' / ')}）` : '空记录'
}

function fmtMarkTime(s: number): string {
  return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`
}
const historyStore = useHistoryStore()
const favoriteStore = useFavoriteStore()
const siteStore = useSiteStore()
const novelSetting = useNovelSettingStore()
const novelBookshelf = useNovelBookshelfStore()
const novelHistory = useNovelHistoryStore()
const novelSource = useNovelSourceStore()
const musicStore = useMusicStore()
const musicFavorite = useMusicFavoriteStore()
const musicHistory = useMusicHistoryStore()
const musicSearchHistory = useMusicSearchHistoryStore()
const shortcutsStore = useGlobalShortcutsStore()
void shortcutsStore.load()

const SHORTCUT_STATUS_META: Record<string, { label: string, type: 'success' | 'error' | 'default' }> = {
  registered: { label: '可用', type: 'success' },
  failed: { label: '被占用或无效', type: 'error' },
  disabled: { label: '未启用', type: 'default' },
}

// === 聚合插件（小说/漫画/视频/音乐一体化，从 WebDAV 拉取 zplayer-aggregate.js） ===
const aggregateEnabled = ref(settingStore.aggregatePlugin.enabled)
const aggregateFilename = ref(settingStore.aggregatePlugin.filename || DEFAULT_AGGREGATE_FILENAME)
const aggregateLoading = ref(false)
const aggregateMessage = ref('')

const aggregateLastText = computed(() => {
  const t = settingStore.aggregatePlugin.lastLoadedAt
  if (!t) return '从未加载'
  const diff = Date.now() - t
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
})

function onAggregateToggle(value: boolean) {
  aggregateEnabled.value = value
  settingStore.updateAggregatePlugin({ enabled: value })
  if (value && isWebDAVConfigured(settingStore.webdavConfig)) loadAggregate()
}

async function saveAggregateConfig() {
  settingStore.updateAggregatePlugin({
    enabled: aggregateEnabled.value,
    filename: aggregateFilename.value.trim() || DEFAULT_AGGREGATE_FILENAME,
  })
  if (settingStore.aggregatePlugin.enabled && isWebDAVConfigured(settingStore.webdavConfig)) {
    await loadAggregate()
    return
  }
  message.success('聚合插件设置已保存')
}

async function loadAggregate() {
  if (!isWebDAVConfigured(settingStore.webdavConfig)) {
    message.error('请先配置 WebDAV 数据同步')
    return
  }
  aggregateLoading.value = true
  aggregateMessage.value = ''
  try {
    const result = await loadAggregatePlugin(settingStore.webdavConfig, aggregateFilename.value.trim() || DEFAULT_AGGREGATE_FILENAME)
    const a = result.added
    const t = result.total
    const text = `小说 +${a.novel}/${t.novel} · 漫画 +${a.comic}/${t.comic} · 视频 +${a.video}/${t.video} · 直播 +${a.live}/${t.live} · 音乐 +${a.music}/${t.music}`
    aggregateMessage.value = `导入成功：${text}（跳过 ${result.skipped.novel + result.skipped.comic + result.skipped.video + result.skipped.live + result.skipped.music} 个已存在）`
    message.success(`导入成功：${text}`)
  }
  catch (e: any) {
    aggregateMessage.value = e?.message || '导入失败'
    message.error(`导入失败：${e?.message || '未知错误'}`)
  }
  finally {
    aggregateLoading.value = false
  }
}
const cacheStore = useVideoCacheStore()
const { clearAll: clearAllCache } = useVideoCache()
useThemeColor()
const updater = useAppUpdater()

// === 数据同步（后端：WebDAV / GitHub Gist，按 settingStore.syncBackend 分发） ===
// `sync` 只用于模板读状态（syncing/lastSyncedAt 等都代理自共享 syncStore，实例无关）；
// 执行动作时必须按当前后端重新解析 transport（见 doSync 内的 useSync(createSyncTransport())），
// 否则本会话内切换后端会拿旧 transport 配新后端 config。
const sync = useSync(createSyncTransport())
const syncStore = useSyncStore()

const webdavUrl = ref(settingStore.webdavConfig.url)
const webdavUsername = ref(settingStore.webdavConfig.username)
const webdavPassword = ref(settingStore.webdavConfig.password)
const webdavSyncPassword = ref(settingStore.webdavConfig.syncPassword || '')
const webdavRemotePath = ref(settingStore.webdavConfig.remotePath || '/zplayer-sync')
const testingConnection = ref(false)
const webdavFormConfigured = computed(() => isWebDAVConfigured({
  url: webdavUrl.value.trim(),
  username: webdavUsername.value,
  password: webdavPassword.value,
}))

// === GitHub Gist 后端 ===
const syncBackendChoice = ref<SyncBackendId>(settingStore.syncBackend)
const gistToken = ref(settingStore.githubConfig.token)
const gistGistId = ref(settingStore.githubConfig.gistId)
const gistSyncPassword = ref(settingStore.githubConfig.syncPassword)
const testingGist = ref(false)

/** gist 表单可保存条件：token + 同步密码都非空（gistId 允许空，首推自动创建）。 */
const gistFormFilled = computed(() => isGitHubConfigured({
  token: gistToken.value.trim(),
  syncPassword: gistSyncPassword.value,
}))
/** 同步操作按钮守卫：看当前后端的 store 态（已保存配置），表单没保存不放行。 */
const syncActiveConfigured = computed(() => sync.isConfigured.value)

function onBackendSwitch(id: SyncBackendId) {
  syncBackendChoice.value = id
  settingStore.syncBackend = id
  // 停用标志跨后端无意义：A 后端的配额满/限流不能卡死 B 后端的自动同步
  if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
  if (syncStore.rateLimited) syncStore.clearRateLimited()
  syncStore.error = null
}

async function saveGistConfig() {
  const token = gistToken.value.trim()
  if (!token) {
    message.error('请先连接 GitHub 或填写 token')
    return
  }
  // 双闸之一：gist 是「未列出」不是私有，明文观影历史不落 gist，密码必填
  if (!gistSyncPassword.value.trim()) {
    message.error('Gist 后端必须设置同步密码：快照会强制加密后再上传')
    return
  }
  const config: GitHubConfig = {
    token,
    gistId: gistGistId.value.trim(),
    syncPassword: gistSyncPassword.value,
  }
  settingStore.githubConfig = config
  try {
    await persistGitHubConfig(config)
  } catch (err) {
    console.warn('[sync] github config persist failed:', err)
  }
  if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
  if (syncStore.rateLimited) syncStore.clearRateLimited()
  message.success('GitHub Gist 配置已保存')
}

async function testGist() {
  testingGist.value = true
  try {
    await testGistConnection({
      token: gistToken.value.trim(),
      gistId: gistGistId.value.trim(),
      syncPassword: gistSyncPassword.value,
    })
    message.success('连接成功')
  } catch (err) {
    message.error(`连接失败：${(err as Error).message}`)
  } finally {
    testingGist.value = false
  }
}

// --- OAuth Device Flow（点一下授权） ---
// GITHUB_OAUTH_CLIENT_ID 未注册时 isDeviceFlowConfigured=false，入口隐藏，只留手动贴 token。
const deviceFlowAvailable = isDeviceFlowConfigured()
const deviceFlowActive = ref(false)
const deviceFlowUserCode = ref('')
const deviceFlowVerifyUrl = ref('')
const deviceFlowDone = ref(false)
const deviceFlowError = ref('')
let deviceFlowCancelled = false

async function startDeviceFlow() {
  deviceFlowCancelled = false
  deviceFlowActive.value = true
  deviceFlowDone.value = false
  deviceFlowError.value = ''
  try {
    const code = await requestDeviceCode(GITHUB_OAUTH_CLIENT_ID)
    deviceFlowUserCode.value = code.userCode
    deviceFlowVerifyUrl.value = code.verifyUrlComplete
    const token = await pollDeviceToken(GITHUB_OAUTH_CLIENT_ID, code.deviceCode, {
      intervalSec: code.intervalSec,
      expiresSec: code.expiresSec,
      isCancelled: () => deviceFlowCancelled,
    })
    if (deviceFlowCancelled) return
    gistToken.value = token
    deviceFlowDone.value = true
  } catch (err) {
    if (deviceFlowCancelled) return
    deviceFlowError.value = (err as Error).message
  }
}

function cancelDeviceFlow() {
  deviceFlowCancelled = true
  deviceFlowActive.value = false
}

async function openExternalUrl(url: string) {
  try {
    const api = (window as any).electronAPI
    const handled = await api?.invoke?.('zplayer:open-external', url)
    if (!handled) window.open(url, '_blank', 'noopener')
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}

const tmdbKey = ref(settingStore.tmdbApiKey)

function saveTMDBConfig() {
  const key = tmdbKey.value.trim()
  if (key && !isTmdbApiKey(key)) {
    message.error('Key 格式不正确（应为 32 位十六进制）')
    return
  }
  settingStore.tmdbApiKey = key
  message.success('TMDB 配置已保存')
}

const aiStore = useAiStore()
const aiPresetId = ref(aiStore.presetId)
const aiBaseURL = ref(aiStore.baseURL)
const aiModel = ref(aiStore.model)
const aiApiKey = ref(aiStore.apiKey)

function onSelectAIPreset(id: string) {
  aiStore.applyPreset(id)
  aiBaseURL.value = aiStore.baseURL
  aiModel.value = aiStore.model
  fetchAiModels()
}

// 模型列表自动获取：选中服务商 / 改完 baseURL 后拉 {baseURL}/models（OpenAI 兼容约定），
// 拉到列表时「模型 ID」变可搜索下拉（tag 模式仍可手输）；网关不支持 /models 时
// 静默回退手输，不打扰。请求走主进程 zplayer:fetch 转发，绕开 CORS。
const aiModelOptions = ref<string[]>([])
const aiModelsLoading = ref(false)

async function fetchAiModels() {
  const baseURL = aiBaseURL.value.trim().replace(/\/+$/, '')
  if (!baseURL || aiModelsLoading.value) return
  aiModelsLoading.value = true
  try {
    const api = (window as any).electronAPI
    const key = aiApiKey.value.trim()
    const res = await api.invoke('zplayer:fetch', {
      url: `${baseURL}/models`,
      method: 'GET',
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      timeout: 15000,
    })
    if (!res || res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTTP ${res?.statusCode}`)
    const raw = Array.isArray(res.data?.data) ? res.data.data : []
    aiModelOptions.value = raw
      .map((m: any) => (typeof m === 'string' ? m : m?.id))
      .filter((id: unknown) => typeof id === 'string' && !!id.trim())
      .sort((a: string, b: string) => a.localeCompare(b))
  }
  catch {
    aiModelOptions.value = []
  }
  finally {
    aiModelsLoading.value = false
  }
}

// 下拉选项：拉到的服务商模型列表优先；没拉到（网关不支持 / 未进过面板）时用内置预设的
// 模型 ID 兜底，「模型 ID」始终是可搜索下拉；当前配置的模型不在选项里时补最前保证显示不丢。
const aiModelSelectOptions = computed(() => {
  const ids = aiModelOptions.value.length ? aiModelOptions.value : AI_PRESETS.map(p => p.model)
  const seen = new Set<string>()
  const opts: { label: string, value: string }[] = []
  const push = (id: string) => {
    if (id && !seen.has(id)) { seen.add(id); opts.push({ label: id, value: id }) }
  }
  push(aiModel.value)
  for (const id of ids) push(id)
  return opts
})

function saveAIConfig() {
  aiStore.setConfig({ baseURL: aiBaseURL.value, model: aiModel.value, apiKey: aiApiKey.value })
  message.success('AI 配置已保存')
}

// === 网盘搜索（pansou）：服务地址 / token / 盘类型过滤 ===
const panStore = usePanStore()
const panBaseURL = ref(panStore.baseURL)
const panToken = ref(panStore.token)
const panCloudTypes = ref<string[]>([...panStore.cloudTypes])
const panTesting = ref(false)
const panSvcStarting = ref(false)
const panSvcHint = ref('')

/** 拉起/重启内置 pansou 服务，返回 { ok, url?, error? }（仅桌面端可用；restart 内部含 ensure 全流程） */
async function ensureBuiltinPanService(restart: boolean) {
  if (panSvcStarting.value) return undefined
  panSvcStarting.value = true
  try {
    const api = (window as any).electronAPI
    const res = await api?.invoke?.(restart ? 'zplayer:pan:restart' : 'zplayer:pan:ensure')
    if (res?.ok && res.url) {
      panSvcHint.value = `内置服务运行中：${res.url}`
      return res
    }
    panSvcHint.value = res?.error || '内置服务不可用'
    return res
  }
  catch {
    panSvcHint.value = '内置服务不可用（仅桌面端提供）'
    return undefined
  }
  finally {
    panSvcStarting.value = false
  }
}

/** 一键切换到内置服务地址并保存（不动 token / 盘类型过滤） */
async function useBuiltinPanService() {
  const res = await ensureBuiltinPanService(false)
  if (res?.ok && res.url) {
    panBaseURL.value = res.url
    panStore.setConfig({ baseURL: res.url })
    invalidatePanHealthCache()
    message.success('已切换为内置服务地址')
  }
}

function savePanConfig() {
  let baseURL = panBaseURL.value
  try {
    baseURL = normalizePanBaseUrl(baseURL)
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '服务地址无效')
    return
  }
  panBaseURL.value = baseURL
  panStore.setConfig({ baseURL, token: panToken.value, cloudTypes: panCloudTypes.value })
  // 配置变更后健康缓存必须失效，否则搜索页拿到旧鉴权状态
  invalidatePanHealthCache()
  message.success('网盘搜索配置已保存')
}

async function testPanConnection() {
  if (panTesting.value) return
  let baseURL: string
  try {
    baseURL = normalizePanBaseUrl(panBaseURL.value)
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '服务地址无效')
    return
  }
  panTesting.value = true
  try {
    const health = await panHealth({ baseURL, token: panToken.value })
    if (health.authEnabled && !panToken.value.trim()) {
      message.warning('服务连接正常，但已开启鉴权，请填写 Token 后保存')
    }
    else {
      message.success('服务连接正常')
    }
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '连接失败，请检查服务地址')
  }
  finally {
    panTesting.value = false
  }
}

const panTypeOptions = PAN_ALL_CLOUD_TYPES.map(t => ({ label: PAN_CLOUD_TYPE_LABELS[t] ?? t, value: t }))

// 账号密码换 Token（服务端 AUTH_ENABLED=true 时用；凭据本身不落盘，换到的 token 随 store 持久化）
const panUsername = ref('')
const panPassword = ref('')
const panLoggingIn = ref(false)

async function loginPanToken() {
  if (panLoggingIn.value) return
  let baseURL: string
  try {
    baseURL = normalizePanBaseUrl(panBaseURL.value)
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '服务地址无效')
    return
  }
  panLoggingIn.value = true
  try {
    const result = await panLogin({ baseURL, token: panToken.value }, panUsername.value, panPassword.value)
    panToken.value = result.token
    panStore.setConfig({ baseURL, token: result.token, cloudTypes: panCloudTypes.value })
    invalidatePanHealthCache()
    message.success(result.username ? `Token 已获取并保存（${result.username}）` : 'Token 已获取并保存')
    panPassword.value = ''
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '获取 Token 失败')
  }
  finally {
    panLoggingIn.value = false
  }
}

function clearPanHistory() {
  panStore.clearHistory()
  message.success('网盘搜索历史已清空')
}

// === 磁力搜索（desktop；源配置与搜索历史仅存本机，不进 WebDAV 云同步）===
const magnetStore = useTorrentSearchStore()
const magnetForm = reactive({
  name: '',
  kind: 'torznab' as TorrentSearchSourceKind,
  baseURL: '',
  apiKey: '',
})
const magnetKindOptions = (Object.keys(TORRENT_SOURCE_KIND_LABELS) as TorrentSearchSourceKind[])
  // pansou/apibay 仅作内置默认源（服务在 shared 层写死/复用），不进自建源表单
  .filter(kind => kind !== 'pansou' && kind !== 'apibay')
  .map(kind => ({ label: TORRENT_SOURCE_KIND_LABELS[kind], value: kind }))
const magnetTestHints = ref<Record<string, string>>({})
const magnetTestingId = ref('')

async function addMagnetSource() {
  // 添加前按对应协议规范化一次，尽早暴露地址错误；入库存原始输入（请求前还会再规范化）
  try {
    if (magnetForm.kind === 'torznab') normalizeTorznabEndpoint(magnetForm.baseURL)
    else normalizeTorrentsCsvBaseUrl(magnetForm.baseURL)
  }
  catch (err) {
    message.error(err instanceof TorrentSearchError ? err.message : '服务地址无效')
    return
  }
  magnetStore.addSource({
    name: magnetForm.name || (magnetForm.kind === 'torznab' ? 'Torznab 源' : 'torrents-csv 源'),
    kind: magnetForm.kind,
    baseURL: magnetForm.baseURL,
    apiKey: magnetForm.apiKey || undefined,
  })
  magnetForm.name = ''
  magnetForm.baseURL = ''
  magnetForm.apiKey = ''
  message.success('搜索源已添加')
}

async function testMagnetSource(src: TorrentSearchSourceConfig) {
  if (magnetTestingId.value) return
  magnetTestingId.value = src.id
  try {
    if (src.kind === 'torznab') {
      // caps 探测：成功回显服务端 title（bitmagnet/Prowlarr/Jackett 都会带）
      const caps = await capsTorznab({ endpoint: src.baseURL, apiKey: src.apiKey })
      magnetTestHints.value = { ...magnetTestHints.value, [src.id]: caps.title ? `连接成功：${caps.title}` : '连接成功' }
    }
    else {
      // torrents-csv 无 caps：发一次 size=1 的最小搜索当探活
      const rows = await searchTorrentsCsv({ baseURL: src.baseURL, sourceId: 'test', sourceName: 'test' }, 'test', { size: 1 })
      magnetTestHints.value = { ...magnetTestHints.value, [src.id]: `连接成功（测试搜索返回 ${rows.length} 条）` }
    }
  }
  catch (err) {
    const msg = err instanceof TorrentSearchError ? err.message : '连接失败'
    magnetTestHints.value = { ...magnetTestHints.value, [src.id]: `连接失败：${msg}` }
  }
  finally {
    magnetTestingId.value = ''
  }
}

function removeMagnetSource(id: string) {
  magnetStore.removeSource(id)
  const hints = { ...magnetTestHints.value }
  delete hints[id]
  magnetTestHints.value = hints
}

// 删除源是破坏性操作：两段式确认（第一次点进入武装态 3 秒，再点才真删），不做弹窗打断
const magnetRemoveArmed = ref('')
let magnetRemoveArmTimer: ReturnType<typeof setTimeout> | null = null
function onRemoveMagnetSource(id: string) {
  if (magnetRemoveArmTimer) clearTimeout(magnetRemoveArmTimer)
  if (magnetRemoveArmed.value === id) {
    magnetRemoveArmed.value = ''
    removeMagnetSource(id)
    message.success('搜索源已删除')
    return
  }
  magnetRemoveArmed.value = id
  magnetRemoveArmTimer = setTimeout(() => {
    magnetRemoveArmed.value = ''
  }, 3000)
}

function clearMagnetHistory() {
  magnetStore.clearHistory()
  message.success('磁力搜索历史已清空')
}

// === 新闻：60s 热榜服务 / 频道开关 / RSS 订阅管理 ===
const newsStore = useNewsStore()
const newsBaseURL = ref(newsStore.hotlistBaseURL)
const newsTesting = ref(false)
const newsTestHint = ref('')
const newsFeedForm = reactive({ name: '', url: '' })
const newsFeedHints = ref<Record<string, string>>({})
const newsFeedTestingId = ref('')
const newsRemoveArmed = ref('')
let newsRemoveArmTimer: ReturnType<typeof setTimeout> | null = null

function saveNewsHotlistConfig() {
  try {
    const base = normalizeNewsBaseUrl(newsBaseURL.value)
    newsBaseURL.value = base
    newsStore.setHotlistBaseURL(base)
    message.success('热榜服务地址已保存')
  }
  catch (err) {
    message.error(err instanceof NewsClientError ? err.message : '服务地址无效')
  }
}

async function testNewsHotlist() {
  if (newsTesting.value) return
  newsTesting.value = true
  newsTestHint.value = ''
  try {
    const base = normalizeNewsBaseUrl(newsBaseURL.value)
    const { daily } = await fetchHotlist('60s', base)
    newsTestHint.value = `连接成功，日报日期：${daily?.date || '未知'}`
  }
  catch (err) {
    const msg = err instanceof NewsClientError ? err.message : '连接失败，请检查服务地址'
    newsTestHint.value = `连接失败：${msg}`
  }
  finally {
    newsTesting.value = false
  }
}

function resetNewsHotlist() {
  newsStore.resetHotlistBaseURL()
  newsBaseURL.value = newsStore.hotlistBaseURL
  newsTestHint.value = ''
  message.success('已恢复默认公共实例')
}

function addNewsFeed() {
  if (!newsFeedForm.url.trim()) {
    message.error('请填写订阅地址')
    return
  }
  // 入库前格式预检：错误当场反馈，而不是等到「测试」或进新闻页才暴露
  try {
    const u = new URL(newsFeedForm.url.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol')
  }
  catch {
    message.error('订阅地址无效（需 http/https 完整 URL）')
    return
  }
  const feed = newsStore.addFeed({ name: newsFeedForm.name, url: newsFeedForm.url })
  newsFeedForm.name = ''
  newsFeedForm.url = ''
  message.success(`已添加订阅「${feed.name}」`)
}

async function testNewsFeed(feed: RssFeedConfig) {
  if (newsFeedTestingId.value) return
  newsFeedTestingId.value = feed.id
  try {
    const rows = await fetchFeed(feed)
    newsFeedHints.value = { ...newsFeedHints.value, [feed.id]: `连接成功（返回 ${rows.length} 条）` }
  }
  catch (err) {
    const msg = err instanceof NewsClientError ? err.message : '连接失败'
    newsFeedHints.value = { ...newsFeedHints.value, [feed.id]: `连接失败：${msg}` }
  }
  finally {
    newsFeedTestingId.value = ''
  }
}

function onRemoveNewsFeed(id: string) {
  if (newsRemoveArmTimer) clearTimeout(newsRemoveArmTimer)
  if (newsRemoveArmed.value === id) {
    newsRemoveArmed.value = ''
    newsStore.removeFeed(id)
    const hints = { ...newsFeedHints.value }
    delete hints[id]
    newsFeedHints.value = hints
    message.success('订阅已删除')
    return
  }
  // 两段式确认（同磁力搜索源删除）
  newsRemoveArmed.value = id
  newsRemoveArmTimer = setTimeout(() => {
    newsRemoveArmed.value = ''
  }, 3000)
}

function onTogglePet(enabled: boolean) {
  const api = (window as any).electronAPI
  if (!api?.invoke) return
  api.invoke(enabled ? 'pet-window:show' : 'pet-window:hide')
}

async function saveWebDAVConfig() {
  const config = {
    url: webdavUrl.value.trim().replace(/\/+$/, ''),
    username: webdavUsername.value,
    password: webdavPassword.value,
    syncPassword: webdavSyncPassword.value,
    remotePath: (webdavRemotePath.value || '/zplayer-sync').replace(/\/+$/, ''),
  }
  settingStore.webdavConfig = config
  try {
    await persistWebDAVConfig(config)
  } catch (err) {
    console.warn('[sync] webdav config persist failed:', err)
  }
  // 换账号/换目录后从干净状态开始：旧配置的配额满标志不再适用于新目标
  if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
  message.success('WebDAV 配置已保存')
  if (settingStore.aggregatePlugin.enabled) await loadAggregate()
}

async function testWebDAV() {
  testingConnection.value = true
  try {
    await rawTestWebDAV({
      url: webdavUrl.value.trim().replace(/\/+$/, ''),
      username: webdavUsername.value,
      password: webdavPassword.value,
      syncPassword: webdavSyncPassword.value,
      remotePath: (webdavRemotePath.value || '/zplayer-sync').replace(/\/+$/, ''),
    })
    message.success('连接成功')
  } catch (err) {
    message.error(`连接失败：${(err as Error).message}`)
  } finally {
    testingConnection.value = false
  }
}

async function doSync() {
  try {
    const result = await useSync(createSyncTransport()).sync()
    message.success(result.message)
  } catch (err) {
    message.error(`同步失败：${(err as Error).message}`)
  }
}

async function doForcePush() {
  try {
    await useSync(createSyncTransport()).forcePush()
    message.success('上传成功')
  } catch (err) {
    message.error(`上传失败：${(err as Error).message}`)
  }
}

async function doForcePull() {
  try {
    await useSync(createSyncTransport()).forcePull()
    message.success('下载成功')
  } catch (err) {
    message.error(`下载失败：${(err as Error).message}`)
  }
}

const lastSyncText = computed(() => {
  if (!sync.lastSyncedAt.value) return '从未同步'
  const diff = Date.now() - sync.lastSyncedAt.value
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
})

async function openNutstoreWeb() {
  // 跳到坚果云 Web 端看流量规则 / 升级套餐。WebDAV 协议层拿不到账号级流量，
  // 必须走 Web UI。Electron 里 window.open 只会开无地址栏的子窗，走系统浏览器。
  const url = 'https://www.jianguoyun.com/#/fileManager'
  try {
    const api = (window as any).electronAPI
    const handled = await api?.invoke?.('zplayer:open-external', url)
    if (!handled) window.open(url, '_blank', 'noopener')
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}

/** 本月 zplayer 同步流量估算文案。 */
const trafficText = computed(() => {
  if (!syncStore.trafficMonth) return '暂无统计'
  return `上传 ${formatBytes(syncStore.trafficUploadedBytes)} / 下载 ${formatBytes(syncStore.trafficDownloadedBytes)}`
})

// === 移动端配置二维码 ===
const qrDataUrl = ref('')
const qrPayloadText = ref('')
const qrGenerating = ref(false)

function buildConfigTransferPayload(): ConfigTransferPayload {
  const payload: ConfigTransferPayload = { v: 1 }
  const webdavUrlValue = webdavUrl.value.trim().replace(/\/+$/, '')
  if (webdavUrlValue) {
    payload.webdav = {
      url: webdavUrlValue,
      username: webdavUsername.value,
      password: webdavPassword.value,
      syncPassword: webdavSyncPassword.value,
      remotePath: (webdavRemotePath.value || '/zplayer-sync').replace(/\/+$/, ''),
    }
  }
  payload.aggregatePlugin = {
    enabled: aggregateEnabled.value,
    filename: aggregateFilename.value.trim() || DEFAULT_AGGREGATE_FILENAME,
  }
  if (aiBaseURL.value.trim()) {
    payload.ai = {
      presetId: aiPresetId.value,
      baseURL: aiBaseURL.value,
      model: aiModel.value,
      apiKey: aiApiKey.value,
    }
  }
  if (tmdbKey.value.trim()) {
    payload.tmdbApiKey = tmdbKey.value
  }
  // GitHub Gist 配置随码下发（token/gistId/同步密码与 webdav.password 同敏感级，密文通道传输），
  // syncBackend 让扫码端镜像切换到桌面端当前后端
  if (gistToken.value.trim() && gistSyncPassword.value.trim()) {
    payload.github = {
      token: gistToken.value.trim(),
      gistId: gistGistId.value.trim(),
      syncPassword: gistSyncPassword.value,
    }
  }
  payload.syncBackend = settingStore.syncBackend
  return payload
}

function buildTvPairingPayload(): ConfigTransferPayload {
  return {
    v: 1,
    webdav: {
      url: webdavUrl.value.trim().replace(/\/+$/, ''),
      username: webdavUsername.value,
      password: webdavPassword.value,
      syncPassword: webdavSyncPassword.value,
      remotePath: (webdavRemotePath.value || '/zplayer-sync').replace(/\/+$/, ''),
    },
    aggregatePlugin: {
      enabled: true,
      filename: aggregateFilename.value.trim() || DEFAULT_AGGREGATE_FILENAME,
    },
  }
}

const tvPairing = useDesktopTvPairing(buildTvPairingPayload)

async function generateConfigQR() {
  qrGenerating.value = true
  try {
    const payload = buildConfigTransferPayload()
    qrPayloadText.value = await encodeConfigTransfer(payload)
    qrDataUrl.value = await toDataURL(qrPayloadText.value, {
      // 完整配置密文 ~450 字符 → ECC L 下 QR v14（73×73 模块）。屏幕显示无破损风险，
      // 用 L 控制密度；margin 按规范留 4 模块静区；width 出高清位图供 CSS 缩放。
      errorCorrectionLevel: 'L',
      margin: 4,
      width: 720,
    })
  }
  catch (err) {
    message.error(`生成二维码失败：${(err as Error).message}`)
  }
  finally {
    qrGenerating.value = false
  }
}

async function copyConfigQR() {
  if (!qrPayloadText.value) return
  try {
    await navigator.clipboard.writeText(qrPayloadText.value)
    message.success('配置内容已复制，可在手机端粘贴导入')
  }
  catch {
    message.error('复制失败，请手动复制配置内容')
  }
}

// === TVBox 配置导入：订阅管理 + 同步（业务逻辑在 @zplayer/shared/tvbox） ===
const tvboxStore = useTvboxStore()
const { syncSubscription: syncTvboxSubscription, cleanupSubscription: cleanupTvboxSubscription } = useTvboxConfig()
const tvboxForm = reactive({ name: '', url: '' })
const tvboxAdding = ref(false)
const tvboxAddHint = ref('')
const tvboxMultiEntries = ref<TvboxMultiRepoEntry[] | null>(null)
const tvboxMultiSelected = ref<string[]>([])
const tvboxSyncingIds = ref<string[]>([])
const tvboxRemoveArmed = ref('')
const tvboxShowSkipped = ref('')

function tvboxFormatTime(ts?: number): string {
  if (!ts) return '从未同步'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function tvboxResetAddForm() {
  tvboxForm.name = ''
  tvboxForm.url = ''
  tvboxMultiEntries.value = null
  tvboxMultiSelected.value = []
}

async function addTvboxSubscription() {
  const url = tvboxForm.url.trim()
  if (!url || tvboxAdding.value) return
  // 重复添加同一 URL 会以新订阅 id 重建全部站点 id（tvbox_<subId>_<key>），源管理里出现整套重复源
  if (tvboxStore.subscriptions.some(s => s.url === url)) {
    message.warning('该配置地址已存在订阅，无需重复添加')
    return
  }
  tvboxAdding.value = true
  tvboxAddHint.value = ''
  try {
    const text = await fetchTvboxConfig(url)
    const parsed = parseTvboxConfig(text, url)
    if (parsed.kind === 'multi') {
      tvboxMultiEntries.value = parsed.entries
      tvboxMultiSelected.value = []
      return
    }
    const sub = tvboxStore.addSubscription({ name: tvboxForm.name, url })
    tvboxResetAddForm()
    message.success(`订阅「${sub.name}」已添加，开始首次同步…`)
    await runTvboxSync(sub)
  }
  catch (err) {
    tvboxAddHint.value = err instanceof Error ? err.message : '添加失败'
  }
  finally {
    tvboxAdding.value = false
  }
}

async function addTvboxMultiSelection() {
  const already = new Set(tvboxStore.subscriptions.map(s => s.url))
  const entries = (tvboxMultiEntries.value ?? [])
    .filter(e => tvboxMultiSelected.value.includes(e.url) && !already.has(e.url))
  if (!entries.length) {
    message.info('所选子配置均已添加')
    return
  }
  for (const e of entries) {
    tvboxStore.addSubscription({ name: e.name ?? '', url: e.url })
  }
  tvboxResetAddForm()
  message.success(`已添加 ${entries.length} 个子配置，可逐个点「同步」拉取源`)
}

async function runTvboxSync(sub: TvboxSubscription) {
  if (tvboxSyncingIds.value.includes(sub.id)) return
  tvboxSyncingIds.value = [...tvboxSyncingIds.value, sub.id]
  try {
    // drpy 客户端引擎源需要本地引擎网关（M3）：同步前按需拉起，失败不阻塞其他源导入
    let drpyGatewayUrl = ''
    try {
      const api = (window as any).electronAPI
      const res = await api?.invoke?.('zplayer:drpy:ensure')
      if (res?.ok && res.url && res.token) drpyGatewayUrl = `${res.url}/drpy?drpy_token=${res.token}`
    } catch { /* 网关不可用时 drpy 源按「未就绪」跳过 */ }
    const r = await syncTvboxSubscription(sub, { drpyGatewayUrl })
    message.success(`同步完成：点播 +${r.sitesAdded}/更新${r.sitesUpdated}，直播 +${r.livesAdded}/更新${r.livesUpdated}，跳过 ${r.skipped.length}`)
  }
  catch (err) {
    message.error(`同步失败：${err instanceof Error ? err.message : '未知错误'}`)
  }
  finally {
    tvboxSyncingIds.value = tvboxSyncingIds.value.filter(id => id !== sub.id)
  }
}

/** 两步确认删除订阅；删除隐含清源——源 id 命名空间归订阅所有，行没了清源入口就没了，
 *  不先清的话 v1.0 导入的几百个死源会永久孤儿化 */
function onRemoveTvbox(sub: TvboxSubscription) {
  if (tvboxRemoveArmed.value !== sub.id) {
    tvboxRemoveArmed.value = sub.id
    return
  }
  tvboxRemoveArmed.value = ''
  const cleaned = cleanupTvboxSubscription(sub)
  tvboxStore.removeSubscription(sub.id)
  message.success(`订阅已删除，同时清理其导入的源：点播 ${cleaned.sites} 个、直播 ${cleaned.lives} 个`)
}

const tvboxCleanupArmed = ref('')

/** 两步确认后清掉该订阅导入的全部点播/直播源（映射规则收紧后旧死源用它清） */
function onCleanupTvbox(sub: TvboxSubscription) {
  if (tvboxCleanupArmed.value !== sub.id) {
    tvboxCleanupArmed.value = sub.id
    return
  }
  tvboxCleanupArmed.value = ''
  const r = cleanupTvboxSubscription(sub)
  message.success(`已清理该订阅导入的源：点播 ${r.sites} 个、直播 ${r.lives} 个`)
}

// === Emby/Jellyfin 服务器管理（凭据仅存本机；emby Site 自动生成进源管理） ===
const embyStore = useEmbyStore()
const { addAndLogin: embyAddAndLogin, relogin: embyRelogin, removeServerWithSite: embyRemoveWithSite } = useEmbyServers()
const embyForm = reactive({ name: '', baseUrl: '', username: '', password: '' })
const embyAdding = ref(false)
const embyAddHint = ref('')
const embyReloginId = ref('')
const embyReloginPassword = ref('')
const embyRemoveArmed = ref('')

async function addEmbyServer() {
  if (!embyForm.baseUrl.trim() || !embyForm.username.trim() || embyAdding.value) return
  embyAdding.value = true
  embyAddHint.value = ''
  try {
    const server = await embyAddAndLogin({
      name: embyForm.name,
      baseUrl: embyForm.baseUrl,
      username: embyForm.username,
      password: embyForm.password,
    })
    message.success(`已连接「${server.name}」并生成媒体源，可在源管理中查看`)
    embyForm.name = ''
    embyForm.baseUrl = ''
    embyForm.username = ''
    embyForm.password = ''
  }
  catch (err) {
    embyAddHint.value = err instanceof Error ? err.message : '连接失败'
  }
  finally {
    embyAdding.value = false
  }
}

async function reloginEmby(id: string) {
  if (!embyReloginPassword.value) {
    message.warning('请先输入密码')
    return
  }
  try {
    await embyRelogin(id, embyReloginPassword.value)
    message.success('已重新登录')
    embyReloginId.value = ''
    embyReloginPassword.value = ''
  }
  catch (err) {
    message.error(err instanceof Error ? err.message : '登录失败')
  }
}

function onRemoveEmby(id: string) {
  if (embyRemoveArmed.value !== id) {
    embyRemoveArmed.value = id
    return
  }
  embyRemoveArmed.value = ''
  embyRemoveWithSite(id)
  message.success('已移除服务器及对应媒体源')
}

const SETTINGS_SECTIONS = [
  'sources', 'appearance', 'shortcuts', 'wallpaper', 'sync', 'config-qr', 'tmdb', 'playback', 'video-data',
  'music', 'novel', 'novel-data', 'cache', 'ai', 'pan', 'torrent', 'magnet-search', 'tvbox', 'news', 'emby', 'about',
] as const
type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

const route = useRoute()
function resolveSettingsSection(value: unknown): SettingsSection | null {
  if (typeof value !== 'string') return null
  // 兼容旧版「聚合插件」独立设置页深链。
  const section = value === 'aggregate-plugin' ? 'sync' : value
  return (SETTINGS_SECTIONS as readonly string[]).includes(section) ? section as SettingsSection : null
}

const activeSection = ref<SettingsSection>(resolveSettingsSection(route.query.section) ?? 'appearance')

watch(() => route.query.section, (s) => {
  activeSection.value = resolveSettingsSection(s) ?? activeSection.value
})

// 进入 AI 设置面板时自动拉取一次模型列表（失败静默走预设兜底；immediate 覆盖直达 ?section=ai）
watch(activeSection, (s) => { if (s === 'ai') fetchAiModels() }, { immediate: true })

const themeOptions = computed(() => themeColorOptions)
const current = computed(() => settingStore.themeColorValue)
function setTheme(value: string) { settingStore.setThemeColor(value) }

const themeMode = computed(() => settingStore.themeMode)
function setThemeMode(value: ThemeMode) { settingStore.setThemeMode(value) }

async function saveShortcutConfig() {
  try {
    if (await shortcutsStore.save()) message.success('全局快捷键已保存')
  }
  catch (error: unknown) {
    message.error(error instanceof Error ? error.message : '全局快捷键保存失败')
  }
}

async function resetShortcutConfig() {
  try {
    if (await shortcutsStore.reset()) message.success('全局快捷键已恢复默认')
  }
  catch (error: unknown) {
    message.error(error instanceof Error ? error.message : '全局快捷键重置失败')
  }
}

// === 视频搜索历史（Search.vue 存在 localStorage） ===
const VIDEO_SEARCH_HISTORY_KEY = 'zplayer:search-history'
function clearVideoSearchHistory() {
  localStorage.removeItem(VIDEO_SEARCH_HISTORY_KEY)
  message.success('已清除视频搜索历史')
}

// === 视频源管理 ===
function clearAllSites() {
  siteStore.clearSites()
  scheduleDataSync()
  message.success('已清除全部视频源')
}

// === 视频数据清理 ===
const cacheEntryCount = computed(() => cacheStore.lookupAll().length)
function clearVideoHistory() {
  historyStore.clearHistory()
  scheduleDataSync()
  message.success('已清除播放历史')
}
function clearVideoFavorites() {
  favoriteStore.clearFavorites()
  scheduleDataSync()
  message.success('已清除全部收藏')
}
async function clearVideoCache() {
  await clearAllCache()
  message.success('已清除全部视频缓存')
}

// === 小说书源规则管理 ===
function clearNovelCustomRules() {
  novelSource.clearCustomRules()
  scheduleDataSync()
  message.success('已清除全部自定义书源')
}

// === 小说数据清理 ===
function clearNovelBookshelf() {
  novelBookshelf.clearAll()
  scheduleDataSync()
  message.success('已清空书架')
}
function clearNovelHistory() {
  novelHistory.clearHistory()
  scheduleDataSync()
  message.success('已清除小说历史')
}

// === 音乐数据清理 ===
function clearMusicFavorites() {
  musicFavorite.clear()
  scheduleDataSync()
  message.success('已清除音乐收藏')
}
function clearMusicHistory() {
  musicHistory.clear()
  scheduleDataSync()
  message.success('已清除音乐播放历史')
}
function clearMusicSearchHistory() {
  musicSearchHistory.clear()
  scheduleDataSync()
  message.success('已清除音乐搜索历史')
}

function formatBytes(n: number): string {
  if (!n) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}
</script>

<template>
  <div class="settings-page -no-drag">
    <aside class="settings-sidebar">
      <SettingsNav v-model="activeSection" />
    </aside>

    <main class="settings-main">
      <!-- ============ 外观主题 ============ -->
      <!-- ============ 源管理（全局） ============ -->
      <div v-if="activeSection === 'sources'" class="settings-panel settings-panel--wide">
        <h2 class="panel-title font-display">源管理</h2>
        <SourceManager />
      </div>

      <div v-else-if="activeSection === 'appearance'" class="settings-panel">
        <h2 class="panel-title font-display">外观主题</h2>

        <section class="setting-section">
          <h3 class="section-title">主题色</h3>
          <div class="swatch-row">
            <div
              v-for="opt in themeOptions"
              :key="opt.value"
              class="swatch"
              :class="{ active: current === opt.value }"
              :style="{ background: opt.primary }"
              :title="opt.name"
              @click="setTheme(opt.value)"
            ></div>
          </div>
          <div class="set-hint">当前：{{ themeOptions.find(c => c.value === current)?.name }}</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">显示模式</h3>
          <div class="rate-row">
            <n-button
              v-for="opt in themeModeOptions"
              :key="opt.value"
              size="small"
              :type="themeMode === opt.value ? 'primary' : 'default'"
              @click="setThemeMode(opt.value)"
            >{{ opt.name }}</n-button>
          </div>
          <div class="set-hint">「跟随系统」将根据操作系统的深浅色自动切换</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">壁纸效果</h3>
          <div class="set-row">
            <span class="set-text">背景暗度</span>
            <div class="slider-wrap">
              <n-slider v-model:value="settingStore.wallpaperMask" :min="0" :max="0.9" :step="0.05" style="width: 160px;" />
              <span class="set-val">{{ Math.round(settingStore.wallpaperMask * 100) }}%</span>
            </div>
          </div>
          <div class="set-row">
            <span class="set-text">背景模糊</span>
            <div class="slider-wrap">
              <n-slider v-model:value="settingStore.wallpaperBlur" :min="0" :max="20" :step="1" style="width: 160px;" />
              <span class="set-val">{{ settingStore.wallpaperBlur }}px</span>
            </div>
          </div>
        </section>
      </div>

      <!-- ============ 全局快捷键 ============ -->
      <div v-else-if="activeSection === 'shortcuts'" class="settings-panel">
        <h2 class="panel-title font-display">全局快捷键</h2>

        <section class="setting-section">
          <h3 class="section-title">媒体控制</h3>
          <div class="set-row">
            <span class="set-text">启用全局媒体快捷键</span>
            <n-switch v-model:value="shortcutsStore.config.enabled" />
          </div>
          <div class="set-hint">应用在后台或最小化时也可控制音乐播放；Boss Key 保持独立配置。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">按键配置</h3>
          <div class="webdav-form">
            <div v-for="field in GLOBAL_SHORTCUT_FIELDS" :key="field.action" class="form-row">
              <div class="form-row-head">
                <label class="form-label">{{ field.label }}</label>
                <n-tag
                  size="small"
                  :type="SHORTCUT_STATUS_META[shortcutsStore.registrationStatus[field.action]]?.type || 'default'"
                >
                  {{ SHORTCUT_STATUS_META[shortcutsStore.registrationStatus[field.action]]?.label || '未知' }}
                </n-tag>
              </div>
              <n-input
                v-model:value="shortcutsStore.config[field.action]"
                :disabled="!shortcutsStore.config.enabled"
                placeholder="MediaPlayPause"
              />
            </div>
            <div class="form-actions">
              <n-button type="primary" :loading="shortcutsStore.saving" @click="saveShortcutConfig">
                保存快捷键
              </n-button>
              <n-button :disabled="shortcutsStore.saving" @click="resetShortcutConfig">
                恢复默认
              </n-button>
            </div>
          </div>
          <div class="set-hint">
            使用 Electron Accelerator 写法，例如 MediaPlayPause、CmdOrCtrl+Alt+P、Alt+ArrowUp。
            保存时会立即注册，冲突或被系统占用会回滚为原配置。
          </div>
        </section>
      </div>

      <!-- ============ 壁纸 ============ -->
      <div v-else-if="activeSection === 'wallpaper'" class="settings-panel">
        <h2 class="panel-title font-display">壁纸</h2>
        <WallpaperSettings />
      </div>

      <!-- ============ 数据同步 ============ -->
      <div v-else-if="activeSection === 'sync'" class="settings-panel">
        <h2 class="panel-title font-display">数据同步</h2>

        <!-- 同步后端选择：切换即清停用标志（A 后端的配额满/限流不卡死 B 后端） -->
        <section class="setting-section">
          <h3 class="section-title">同步后端</h3>
          <n-radio-group :value="syncBackendChoice" @update:value="onBackendSwitch">
            <n-radio value="webdav">WebDAV · 坚果云 / 自建 NAS</n-radio>
            <n-radio value="gist">GitHub Gist · 数据存在自己的 GitHub（强制端到端加密）</n-radio>
          </n-radio-group>
        </section>

        <!-- 配额已满 banner（红，仅 WebDAV 后端）：自动同步已停用 -->
        <div v-if="syncStore.quotaExceeded && settingStore.syncBackend === 'webdav'" class="quota-banner">
          <n-alert type="error" :show-icon="true" title="坚果云上传流量已用完，自动同步已停用">
            本月上传流量已耗尽（免费版 1GB / 月）。清理文件不会恢复流量——等流量按月重置，或升级套餐后，
            点下方「立即同步试试」验证：上传成功会自动恢复正常同步。zplayer 本月自身已上传 {{ formatBytes(syncStore.trafficUploadedBytes) }}。
          </n-alert>
          <div class="quota-banner-actions">
            <n-button size="small" type="error" ghost @click="openNutstoreWeb">
              打开坚果云（看流量 / 升级）
            </n-button>
            <n-button
              size="small"
              type="primary"
              :loading="sync.syncing.value"
              :disabled="!syncActiveConfigured"
              @click="doSync"
            >
              立即同步试试
            </n-button>
          </div>
        </div>

        <!-- GitHub 限流 banner（红，仅 gist 后端）：自动同步已停用 -->
        <div v-else-if="syncStore.rateLimited && settingStore.syncBackend === 'gist'" class="quota-banner">
          <n-alert type="error" :show-icon="true" title="GitHub API 限流，自动同步已暂停">
            GitHub 接口每小时限 5000 次请求，一般约 1 小时后自动恢复。点「立即同步试试」验证：成功会自动重新启用。
          </n-alert>
          <div class="quota-banner-actions">
            <n-button
              size="small"
              type="primary"
              :loading="sync.syncing.value"
              :disabled="!syncActiveConfigured"
              @click="doSync"
            >
              立即同步试试
            </n-button>
          </div>
        </div>

        <!-- 普通同步失败 banner（黄）：非配额/限流问题，但用户应该知道 -->
        <div v-else-if="syncStore.error" class="quota-banner">
          <n-alert type="warning" :show-icon="true" :title="`上次同步失败：${syncStore.error}`">
            自动同步会按下次变更重试。如果持续失败，检查同步配置或网络。
          </n-alert>
          <div class="quota-banner-actions">
            <n-button size="small" @click="syncStore.error = null">知道了</n-button>
          </div>
        </div>

        <section v-if="syncBackendChoice === 'webdav'" class="setting-section">
          <h3 class="section-title">WebDAV 配置</h3>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">WebDAV 地址</label>
              <n-input v-model:value="webdavUrl" placeholder="http://192.168.x.x:5212" />
            </div>
            <div class="form-row">
              <label class="form-label">账号</label>
              <n-input v-model:value="webdavUsername" placeholder="WebDAV 账号" />
            </div>
            <div class="form-row">
              <label class="form-label">密码</label>
              <n-input v-model:value="webdavPassword" type="password" show-password-on="click" placeholder="WebDAV 密码" />
            </div>
            <div class="form-row">
              <label class="form-label">同步密码（可选）</label>
              <n-input v-model:value="webdavSyncPassword" type="password" show-password-on="click" placeholder="用于加密同步快照" />
            </div>
            <div class="form-row">
              <label class="form-label">远程目录</label>
              <n-input v-model:value="webdavRemotePath" placeholder="/zplayer-sync" />
            </div>
            <div class="form-actions">
              <n-button :loading="testingConnection" @click="testWebDAV">测试连接</n-button>
              <n-button type="primary" @click="saveWebDAVConfig">保存配置</n-button>
            </div>
          </div>
          <div class="set-hint">坚果云填 https://dav.jianguoyun.com/dav + 目录 /zplayer-sync；极空间地址如 http://内网IP:端口 + 目录 /dav/zplayer-sync</div>
          <div class="set-hint">同步密码会用 AES-256 加密上传的快照，服务商只能看到密文；忘记后远程数据无法找回。留空则按明文同步。</div>
        </section>

        <section v-else class="setting-section">
          <h3 class="section-title">GitHub Gist 配置</h3>

          <!-- Device Flow：点一下授权。成功后面板保留（label 变「重新连接」），
               Settings 在 KeepAlive 里 setup 只跑一次，藏掉会导致本会话内无法重新授权 -->
          <div v-if="deviceFlowAvailable" class="webdav-form">
            <div v-if="!deviceFlowActive" class="form-actions">
              <n-button type="primary" @click="startDeviceFlow">
                {{ deviceFlowDone ? '重新连接 GitHub（点一下授权）' : '连接 GitHub（点一下授权）' }}
              </n-button>
            </div>
            <template v-else>
              <div class="form-row">
                <label class="form-label">在浏览器打开 GitHub 授权页，输入以下代码并点 Authorize：</label>
                <div class="form-actions">
                  <span class="device-code">{{ deviceFlowUserCode }}</span>
                  <n-button size="small" @click="openExternalUrl(deviceFlowVerifyUrl || 'https://github.com/login/device')">打开授权页</n-button>
                  <n-button size="small" quaternary @click="cancelDeviceFlow">取消</n-button>
                </div>
              </div>
              <div class="set-hint">等待授权中，完成后自动填入 token…（授权页打不开多半是网络问题，可改用下方手动填 token）</div>
            </template>
            <div v-if="deviceFlowError" class="set-hint" style="color: var(--n-error-color, #e88080);">授权失败：{{ deviceFlowError }}</div>
          </div>

          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">GitHub Token</label>
              <n-input v-model:value="gistToken" type="password" show-password-on="click" placeholder="Personal Access Token（勾选 gist 权限）" />
            </div>
            <div class="form-row">
              <label class="form-label">Gist ID</label>
              <n-input v-model:value="gistGistId" placeholder="留空 = 首次上传自动创建" />
            </div>
            <div class="form-row">
              <label class="form-label">同步密码（必填）</label>
              <n-input v-model:value="gistSyncPassword" type="password" show-password-on="click" placeholder="快照强制加密；忘记后远程数据无法找回" />
            </div>
            <div class="form-actions">
              <n-button :loading="testingGist" :disabled="!gistToken.trim()" @click="testGist">测试连接</n-button>
              <n-button type="primary" :disabled="!gistFormFilled" @click="saveGistConfig">保存配置</n-button>
            </div>
          </div>
          <div class="set-hint">数据以密文存在你自己的 Secret Gist 里（仅访问 https://api.github.com；快照 gzip 压缩 + AES-256-GCM 加密，GitHub 也只能看到密文）。Gist 是「未列出」而非私有，同步密码必填。</div>
          <div class="set-hint">Gist ID 留空即可：首次上传自动创建秘密 Gist 并回填。token 只用于授权头，不会出现在任何日志里。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">同步操作</h3>
          <div class="set-row">
            <span class="set-text">上次同步</span>
            <span class="set-val">{{ sync.syncing.value ? '同步中…' : lastSyncText }}</span>
          </div>
          <div class="set-row">
            <span class="set-text">本月同步流量（zplayer 自身估算）</span>
            <span class="set-val">{{ trafficText }}</span>
          </div>
          <div v-if="settingStore.syncBackend === 'webdav'" class="set-hint">只统计 zplayer 的同步请求；坚果云账号总流量（含其他文件和设备）以上方「打开坚果云」官网显示为准。免费版每月上传 1GB / 下载 3GB。</div>
          <div v-else class="set-hint">GitHub 认证 API 限额 5000 请求/小时，无月流量上限；已启用 gzip 压缩，正常使用远低于限额。</div>
          <div class="sync-actions">
            <n-button type="primary" :loading="sync.syncing.value" :disabled="!syncActiveConfigured" @click="doSync">
              双向同步
            </n-button>
            <n-button :loading="sync.syncing.value" :disabled="!syncActiveConfigured" @click="doForcePush">
              仅上传
            </n-button>
            <n-button :loading="sync.syncing.value" :disabled="!syncActiveConfigured" @click="doForcePull">
              仅下载
            </n-button>
          </div>
          <div class="set-hint">双向同步先合并远程数据到本地，再上传合并后的结果。首次使用建议先在一端「仅上传」，另一端「仅下载」。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">聚合插件</h3>
          <div class="set-row">
            <span class="set-text">自动加载</span>
            <n-switch :value="aggregateEnabled" @update:value="onAggregateToggle" />
          </div>
          <div class="set-row">
            <span class="set-text">上次加载</span>
            <span class="set-val">{{ aggregateLastText }}</span>
          </div>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">文件名（放在 WebDAV remotePath 目录下）</label>
              <n-input v-model:value="aggregateFilename" placeholder="zplayer-aggregate.js" />
            </div>
            <div class="form-actions">
              <n-button @click="saveAggregateConfig">保存设置</n-button>
              <n-button type="primary" :loading="aggregateLoading" @click="loadAggregate">重新拉取</n-button>
            </div>
          </div>
          <div v-if="aggregateMessage" class="set-hint" style="margin-top: 12px;">{{ aggregateMessage }}</div>
          <div class="set-hint">插件会在启动、回到前台、保存相关配置时自动拉取，并每 5 分钟主动检查一次（内容未变化时近零流量）；修改文件名后保存会立即重新拉取。</div>
          <div class="set-hint">构建产物来自私有仓库 zplayer-plugin：pnpm build 后上传 dist/zplayer-aggregate.js。</div>
        </section>

        <TvPairingPanel
          :status="tvPairing.status.value"
          :starting="tvPairing.starting.value"
          :remaining-seconds="tvPairing.remainingSeconds.value"
          :completed-device="tvPairing.completedDevice.value"
          :error-message="tvPairing.errorMessage.value"
          :configured="webdavFormConfigured"
          @start="tvPairing.start"
          @stop="tvPairing.stop"
        />
      </div>

      <!-- ============ 配置二维码 ============ -->
      <div v-else-if="activeSection === 'config-qr'" class="settings-panel">
        <h2 class="panel-title font-display">配置二维码</h2>

        <section class="setting-section">
          <h3 class="section-title">移动端一键导入</h3>
          <div class="set-row">
            <span class="set-text">包含内容</span>
            <span class="set-val">WebDAV · 聚合插件 · TMDB · AI</span>
          </div>
          <div class="set-row">
            <span class="set-text">使用方式</span>
            <span class="set-val">手机端「我的 → 扫码导入配置」</span>
          </div>
          <div class="set-hint">二维码会带上当前表单里的全部配置，生成前请先确认 WebDAV / 聚合插件 / TMDB / AI 各项已填写并保存。内容会加密，手机端扫码或粘贴后自动解密导入。此二维码密度高：扫码时手机请靠近屏幕、让二维码尽量占满取景框并正对屏幕避免反光；若屡扫不中，可将本页二维码截图传到手机，用扫码页的「相册」识别截图。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">生成</h3>
          <div class="form-actions">
            <n-button type="primary" :loading="qrGenerating" @click="generateConfigQR">生成二维码</n-button>
            <n-button v-if="qrDataUrl" @click="copyConfigQR">复制加密配置内容</n-button>
            <n-button v-if="qrDataUrl" @click="qrDataUrl = ''">清除</n-button>
          </div>
          <div v-if="qrDataUrl" class="qr-preview">
            <img :src="qrDataUrl" alt="ZPlayer 配置二维码" class="qr-image" />
            <div class="set-hint">二维码包含密码与 API Key，请勿随意公开。</div>
          </div>
        </section>
      </div>

      <div v-else-if="activeSection === 'tmdb'" class="settings-panel">
        <h2 class="panel-title font-display">TMDB 配置</h2>

        <section class="setting-section">
          <h3 class="section-title">TMDB API Key</h3>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">API Key</label>
              <n-input v-model:value="tmdbKey" type="password" show-password-on="click" placeholder="请输入 TMDB API Key" />
            </div>
            <div class="form-actions">
              <n-button type="primary" @click="saveTMDBConfig">保存配置</n-button>
            </div>
          </div>
          <div class="set-hint">TMDB（The Movie Database）用于视频详情页的演员照片与简介增强。Key 留空则不启用该功能。</div>
          <div class="set-hint">获取方式：登录 https://www.themoviedb.org/ → 设置 → API → 创建 API Key。</div>
        </section>
      </div>

      <!-- ============ 视频播放设置 ============ -->
      <div v-else-if="activeSection === 'playback'" class="settings-panel">
        <h2 class="panel-title font-display">播放设置</h2>

        <section class="setting-section">
          <h3 class="section-title">播放页快捷键</h3>
          <div class="hotkey-grid">
            <span class="hotkey-key">Space</span><span class="hotkey-desc">播放 / 暂停</span>
            <span class="hotkey-key">← / →</span><span class="hotkey-desc">快退 / 快进 10 秒</span>
            <span class="hotkey-key">↑ / ↓</span><span class="hotkey-desc">音量 ±10%</span>
            <span class="hotkey-key">F</span><span class="hotkey-desc">全屏</span>
            <span class="hotkey-key">S</span><span class="hotkey-desc">截图（当前帧存 PNG）</span>
            <span class="hotkey-key">P</span><span class="hotkey-desc">画中画</span>
            <span class="hotkey-key">A</span><span class="hotkey-desc">AB 循环（设 A → 设 B → 取消）</span>
            <span class="hotkey-key">, / .</span><span class="hotkey-desc">逐帧后退 / 前进</span>
            <span class="hotkey-key">[ / ]</span><span class="hotkey-desc">字幕延迟 ±500ms</span>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">播放行为</h3>
          <div class="set-row">
            <span class="set-text">自动播放下一集</span>
            <n-switch v-model:value="playerStore.autoPlayNext" />
          </div>
          <div class="set-row">
            <span class="set-text">过滤视频广告（ffzy/feifei/量子资源）</span>
            <n-switch v-model:value="playerStore.adStripEnabled" />
          </div>
          <div class="set-hint" style="margin: -4px 0 8px 0; font-size: 12px;">
              关闭时不过滤注入广告段, 避免 ffzy 资源在 strip 后 hls.js 跨边界偶发画面冻结。开启后去掉广告但部分剧集可能短暂卡顿, 可随时切换。
          </div>
          <div class="set-row">
            <span class="set-text">优先播放本地缓存</span>
            <n-switch v-model:value="settingStore.preferCache" />
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">外挂字幕</h3>
          <div class="set-row">
            <span class="set-text">字幕字号（px）</span>
            <div class="slider-wrap">
              <n-slider v-model:value="playerStore.subtitleFontSize" :min="12" :max="48" :step="2" style="width: 160px;" />
              <span class="set-val">{{ playerStore.subtitleFontSize }}px</span>
            </div>
          </div>
          <div class="set-row">
            <span class="set-text">默认延迟（ms，正值延后）</span>
            <n-input-number v-model:value="playerStore.subtitleDelayMs" :step="100" style="width: 140px;" />
          </div>
          <div class="set-row">
            <span class="set-text">OpenSubtitles API key</span>
            <div class="row-right">
              <n-input
                v-model:value="playerStore.opensubtitlesApiKey"
                type="password"
                show-password-on="click"
                placeholder="opensubtitles.com 申请"
                clearable
                style="width: 260px;"
              />
            </div>
          </div>
          <div class="set-row">
            <span class="set-text">ASSRT token</span>
            <div class="row-right">
              <n-input
                v-model:value="playerStore.assrtToken"
                type="password"
                show-password-on="click"
                placeholder="assrt.net 申请"
                clearable
                style="width: 260px;"
              />
            </div>
          </div>
          <div class="set-hint">字幕入口在播放器右上角「字幕」按钮或播放器右键菜单；快捷键 [ ] 调整延迟。未配置 key 时在线搜索不显示对应源。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">弹幕</h3>
          <div class="set-row">
            <span class="set-text">启用弹幕</span>
            <n-switch v-model:value="playerStore.danmakuEnabled" />
          </div>
          <div class="set-row">
            <span class="set-text">弹幕 API 地址</span>
            <div class="row-right">
              <n-input v-model:value="playerStore.danmakuApi" placeholder="https://fc.lyz05.cn" clearable style="width: 260px;" />
            </div>
          </div>
          <div class="set-hint">三级 fallback:内嵌(资源站 m3u8 自带,仅 API 留空时尝试)→ 远程(填公共端点如 fc.lyz05.cn,兼容弹弹 play 协议 v2)→ 本地(localStorage 单机,自己发过的才有)。</div>
          <div class="set-row">
            <span class="set-text">弹幕昵称</span>
            <div class="row-right">
              <n-input v-model:value="playerStore.danmakuUserId" placeholder="观众" clearable style="width: 160px;" />
            </div>
          </div>
          <div class="set-hint">API 留空时使用本地弹幕，填写 DPlayer v3 兼容地址后多端共享；以 /v3/ 结尾也会自动兼容。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">跳过片头片尾</h3>
          <div class="set-row">
            <span class="set-text">自动跳过</span>
            <n-switch v-model:value="playerStore.autoSkipIntroOutro" />
          </div>
          <div class="set-row">
            <span class="set-text">快速跳过秒数</span>
            <div class="slider-wrap">
              <n-slider v-model:value="playerStore.quickSkipSeconds" :min="10" :max="180" :step="5" :disabled="!playerStore.autoSkipIntroOutro" style="width: 160px;" />
              <span class="set-val">{{ playerStore.quickSkipSeconds }}s</span>
            </div>
          </div>
          <details class="set-advanced">
            <summary>默认值（没学习过的番）</summary>
            <div class="set-row">
              <span class="set-text">跳过片头</span>
              <div class="slider-wrap">
                <n-slider v-model:value="playerStore.skipHeadSeconds" :min="0" :max="180" :step="5" :disabled="!playerStore.autoSkipIntroOutro" style="width: 160px;" />
                <span class="set-val">{{ playerStore.skipHeadSeconds }}s</span>
              </div>
            </div>
            <div class="set-row">
              <span class="set-text">跳过片尾</span>
              <div class="slider-wrap">
                <n-slider v-model:value="playerStore.skipEndSeconds" :min="0" :max="180" :step="5" :disabled="!playerStore.autoSkipIntroOutro" style="width: 160px;" />
                <span class="set-val">{{ playerStore.skipEndSeconds }}s</span>
              </div>
            </div>
          </details>
          <details class="set-advanced">
            <summary>跳过数据管理（{{ introSkipStore.items.length }} 部）</summary>
            <div v-if="introSkipStore.items.length">
              <div v-for="item in introSkipStore.items" :key="item.id" class="set-row">
                <span class="set-text">{{ item.id }}</span>
                <div class="row-right">
                  <span class="set-val">{{ formatSkipMeta(item) }}</span>
                  <n-button size="tiny" quaternary type="error" @click="introSkipStore.removeSkip(item.id)">删除</n-button>
                </div>
              </div>
              <div class="set-row">
                <span class="set-text"></span>
                <n-button size="small" quaternary type="error" @click="introSkipStore.clearSkips()">清空全部</n-button>
              </div>
            </div>
            <div v-else class="set-hint" style="padding: 8px 0;">暂无数据（在播放器右键「标记片头/片尾」或点击跳过按钮后生成）</div>
          </details>
          <div class="set-hint">在播放器画面上右键 →「标记片头 / 标记片尾」，把当前播放位置记为该片每一集的片头结束点/片尾开始点；也可以点播放器里的跳过按钮自动记忆。下方默认值只在没有任何标记时生效。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">默认倍速</h3>
          <div class="rate-row">
            <n-button
              v-for="rate in [0.5, 0.75, 1, 1.25, 1.5, 2]"
              :key="rate"
              size="small"
              :type="playerStore.defaultPlaybackRate === rate ? 'primary' : 'default'"
              @click="playerStore.defaultPlaybackRate = rate"
            >
              {{ rate }}x
            </n-button>
          </div>
        </section>
      </div>

      <!-- ============ 视频数据管理 ============ -->
      <div v-else-if="activeSection === 'video-data'" class="settings-panel">
        <h2 class="panel-title font-display">视频数据管理</h2>

        <section class="setting-section">
          <h3 class="section-title">视频源</h3>
          <div class="set-row">
            <span class="set-text">{{ siteStore.sites.length }} 个视频源</span>
            <div class="row-right">
              <n-button size="small" @click="activeSection = 'sync'">数据同步</n-button>
              <n-button size="small" type="error" ghost :disabled="!siteStore.sites.length" @click="clearAllSites">全部清除</n-button>
            </div>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">播放历史</h3>
          <div class="set-row">
            <span class="set-text">{{ historyStore.history.length }} 条记录</span>
            <n-button size="small" type="error" ghost :disabled="!historyStore.history.length" @click="clearVideoHistory">清除</n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">收藏</h3>
          <div class="set-row">
            <span class="set-text">{{ favoriteStore.favorites.length }} 部影片</span>
            <n-button size="small" type="error" ghost :disabled="!favoriteStore.favorites.length" @click="clearVideoFavorites">清除</n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">搜索历史</h3>
          <div class="set-row">
            <span class="set-text">关键词搜索记录</span>
            <n-button size="small" type="error" ghost @click="clearVideoSearchHistory">清除</n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">视频缓存</h3>
          <div class="set-row">
            <span class="set-text">{{ cacheEntryCount }} 集 · {{ formatBytes(cacheStore.totalBytes) }}</span>
            <n-button size="small" type="error" ghost :disabled="!cacheEntryCount" @click="clearVideoCache">清除全部</n-button>
          </div>
        </section>
      </div>

      <!-- ============ 音乐 ============ -->
      <div v-else-if="activeSection === 'music'" class="settings-panel">
        <h2 class="panel-title font-display">音乐</h2>

        <section class="setting-section">
          <h3 class="section-title">默认播放模式</h3>
          <div class="rate-row">
            <n-button
              v-for="mode in PLAY_MODE_ORDER"
              :key="mode"
              size="small"
              :type="musicStore.playMode === mode ? 'primary' : 'default'"
              @click="musicStore.playMode = mode"
            >
              {{ PLAY_MODE_LABEL[mode] }}
            </n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">默认音量</h3>
          <div class="set-row">
            <span class="set-text">下次启动时记住音量</span>
            <div class="slider-wrap">
              <n-slider v-model:value="musicStore.volume" :min="0" :max="1" :step="0.01" style="width: 160px;" />
              <span class="set-val">{{ Math.round(musicStore.volume * 100) }}%</span>
            </div>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">数据管理</h3>
          <div class="set-row">
            <span class="set-text">收藏歌曲</span>
            <div class="row-right">
              <span class="set-val">{{ musicFavorite.favorites.length }} 首</span>
              <n-button size="small" type="error" ghost :disabled="!musicFavorite.favorites.length" @click="clearMusicFavorites">清除</n-button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-text">播放历史</span>
            <div class="row-right">
              <span class="set-val">{{ musicHistory.history.length }} 首</span>
              <n-button size="small" type="error" ghost :disabled="!musicHistory.history.length" @click="clearMusicHistory">清除</n-button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-text">搜索历史</span>
            <div class="row-right">
              <span class="set-val">{{ musicSearchHistory.history.length }} 条</span>
              <n-button size="small" type="error" ghost :disabled="!musicSearchHistory.history.length" @click="clearMusicSearchHistory">清除</n-button>
            </div>
          </div>
        </section>
      </div>

      <!-- ============ 小说阅读设置 ============ -->
      <div v-else-if="activeSection === 'novel'" class="settings-panel">
        <h2 class="panel-title font-display">阅读设置</h2>

        <section class="setting-section">
          <h3 class="section-title">字号</h3>
          <div class="rate-row">
            <n-button
              v-for="size in FONT_SIZE_OPTIONS"
              :key="size"
              size="small"
              :type="novelSetting.fontSize === size ? 'primary' : 'default'"
              @click="novelSetting.fontSize = size"
            >
              {{ size }}
            </n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">行距</h3>
          <div class="rate-row">
            <n-button
              v-for="lh in LINE_HEIGHT_OPTIONS"
              :key="lh"
              size="small"
              :type="novelSetting.lineHeight === lh ? 'primary' : 'default'"
              @click="novelSetting.lineHeight = lh"
            >
              {{ lh.toFixed(1) }}
            </n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">阅读主题</h3>
          <div class="rate-row">
            <n-button
              v-for="t in READER_THEMES"
              :key="t.value"
              size="small"
              :type="novelSetting.readerTheme === t.value ? 'primary' : 'default'"
              @click="novelSetting.readerTheme = t.value"
            >
              {{ t.label }}
            </n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">翻页方式</h3>
          <div class="rate-row">
            <n-button size="small" :type="novelSetting.turnPageType === 'cover' ? 'primary' : 'default'" @click="novelSetting.turnPageType = 'cover'">覆盖</n-button>
            <n-button size="small" :type="novelSetting.turnPageType === 'transition' ? 'primary' : 'default'" @click="novelSetting.turnPageType = 'transition'">滑动</n-button>
            <n-button size="small" :type="novelSetting.turnPageType === 'none' ? 'primary' : 'default'" @click="novelSetting.turnPageType = 'none'">无动画</n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">行为</h3>
          <div class="set-row">
            <span class="set-text">自动加载下一章</span>
            <n-switch v-model:value="novelSetting.autoLoadNext" />
          </div>
        </section>
      </div>

      <!-- ============ 小说数据管理 ============ -->
      <div v-else-if="activeSection === 'novel-data'" class="settings-panel">
        <h2 class="panel-title font-display">小说数据管理</h2>

        <section class="setting-section">
          <h3 class="section-title">自定义书源</h3>
          <div class="set-row">
            <span class="set-text">{{ novelSource.customRules.length }} 个自定义规则</span>
            <n-button size="small" type="error" ghost :disabled="!novelSource.customRules.length" @click="clearNovelCustomRules">全部清除</n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">书架</h3>
          <div class="set-row">
            <span class="set-text">{{ novelBookshelf.books.length }} 本书</span>
            <n-button size="small" type="error" ghost :disabled="!novelBookshelf.books.length" @click="clearNovelBookshelf">清空</n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">阅读历史</h3>
          <div class="set-row">
            <span class="set-text">{{ novelHistory.history.length }} 条记录</span>
            <n-button size="small" type="error" ghost :disabled="!novelHistory.history.length" @click="clearNovelHistory">清除</n-button>
          </div>
        </section>
      </div>

      <!-- ============ 磁力下载 ============ -->
      <div v-else-if="activeSection === 'torrent'" class="settings-panel">
        <h2 class="panel-title font-display">磁力下载</h2>

        <section class="setting-section">
          <h3 class="section-title">添加任务</h3>
          <n-input
            v-model:value="magnetInput"
            type="textarea"
            :rows="2"
            placeholder="粘贴 magnet:?xt=urn:btih:… 链接，或选择 .torrent 文件"
            :disabled="torrentAdding"
          />
          <div class="torrent-add-actions">
            <n-button size="small" :disabled="torrentAdding || !!pickedTorrentName" @click="pickTorrentFile">
              {{ pickedTorrentName ? `已选：${pickedTorrentName}` : '选择 .torrent 文件' }}
            </n-button>
            <n-button size="small" type="primary" :loading="torrentAdding" :disabled="!canTorrentSubmit" @click="torrentAdd">
              {{ torrentAdding ? '获取元数据中…' : '添加' }}
            </n-button>
          </div>
          <div v-if="torrentAddError" class="torrent-error">{{ torrentAddError }}</div>
          <div class="set-hint">元数据获取最多等待 2 分钟；仅播放你自备的种子/磁力，不做任何资源搜索与推荐。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">任务列表</h3>
          <div v-if="displayTasks.length === 0" class="set-hint">暂无任务。在上方粘贴磁力链接或选择 .torrent 文件添加。</div>
          <div v-for="task in displayTasks" :key="task.infoHash" class="torrent-task">
            <div class="torrent-task-line">
              <span class="set-text torrent-name" :title="task.name">{{ task.name }}</span>
              <span class="set-val torrent-status">{{ torrentStatusText(task) }}</span>
            </div>
            <n-progress
              v-if="task.status === 'downloading' || task.status === 'ready'"
              type="line"
              :percentage="Math.round((task.progress ?? 0) * 100)"
              :height="5"
              :show-indicator="false"
            />
            <div class="torrent-task-actions">
              <n-button size="small" @click="openFileModal(task)">
                {{ task.files?.length ? `文件 (${task.files.filter(f => f.isSelected).length}/${task.files.length})` : '文件' }}
              </n-button>
              <n-button
                v-if="task.status === 'downloading' || task.status === 'fetching-metadata'"
                size="small"
                @click="torrentPause(task.infoHash)"
              >暂停</n-button>
              <n-button v-if="torrentResumeVisible(task)" size="small" @click="torrentResume(task.infoHash)">续传</n-button>
              <n-button size="small" @click="torrentRemove(task.infoHash)">删除</n-button>
            </div>
          </div>
          <div class="set-hint">删除只移除任务；勾选「同时删除文件」才清磁盘数据。任务历史不会进入 WebDAV 云同步。</div>
          <div class="set-row" style="margin-top: 8px;">
            <span class="set-text">删除任务时同时删除文件</span>
            <n-switch v-model:value="torrentDeleteData" />
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">下载设置</h3>
          <div class="set-row">
            <span class="set-text">复制磁力链接时自动弹出添加（剪贴板监听）</span>
            <n-switch v-model:value="torrentStore.clipboardWatch" />
          </div>
          <div class="set-hint">只在剪贴板内容以 magnet:? 开头时触发，其余内容不读取；已添加过的链接不会重复弹出。</div>
          <div class="set-row">
            <span class="set-text">启用 DHT（关闭后仅 tracker 可用）</span>
            <n-switch v-model:value="torrentStore.dht" />
          </div>
          <div class="set-row">
            <span class="set-text">磁盘缓存上限（GB）</span>
            <div class="slider-wrap">
              <n-slider v-model:value="torrentDiskCapGb" :min="1" :max="100" :step="1" style="width: 160px;" />
              <span class="set-val">{{ torrentDiskCapGb }} GB</span>
            </div>
          </div>
          <div class="set-row">
            <span class="set-text">数据目录</span>
            <n-button size="small" @click="openTorrentDir">打开目录</n-button>
          </div>
        </section>

        <!-- 文件勾选弹框：添加/续传后选择要下载的文件，确认前不下载 -->
        <TorrentFileSelectModal
          :show="fileModal.show"
          :name="fileModal.name"
          :files="fileModal.files"
          :initial-selected="fileModal.initialSelected"
          @confirm="onFileModalConfirm"
          @close="fileModal.show = false"
        />
      </div>

      <!-- ============ 缓存管理 ============ -->
      <div v-else-if="activeSection === 'cache'" class="settings-panel">
        <h2 class="panel-title font-display">缓存管理</h2>
        <CacheManager />
      </div>

      <!-- ============ AI 助手 ============ -->
      <div v-else-if="activeSection === 'ai'" class="settings-panel">
        <h2 class="panel-title font-display">AI 助手</h2>

        <section class="setting-section">
          <h3 class="section-title">桌面宠物</h3>
          <div class="set-row">
            <span class="set-text">启用 Z宝 桌面宠物</span>
            <n-switch v-model:value="settingStore.petEnabled" @update:value="onTogglePet" />
          </div>
          <div class="set-hint">关闭后桌面上不再显示 Z宝 悬浮窗，可在托盘菜单或此处重新开启。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">服务商</h3>
          <div class="set-row">
            <span class="set-text">选择预设（可手动修改下方地址与模型）</span>
            <n-select
              :value="aiPresetId"
              :options="AI_PRESETS.map(p => ({ label: p.name, value: p.id }))"
              style="width: 220px"
              @update:value="onSelectAIPreset"
            />
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">接口配置</h3>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">接口地址（baseURL）</label>
              <n-input v-model:value="aiBaseURL" placeholder="https://opencode.ai/zen/go/v1" @blur="fetchAiModels" />
            </div>
            <div class="form-row">
              <label class="form-label">
                模型 ID
                <n-button size="tiny" quaternary :loading="aiModelsLoading" title="从服务商拉取可用模型列表" @click.prevent="fetchAiModels">获取列表</n-button>
              </label>
              <n-select
                v-model:value="aiModel"
                :options="aiModelSelectOptions"
                filterable
                tag
                placeholder="选择或输入模型 ID"
              />
            </div>
            <div class="form-row">
              <label class="form-label">API Key</label>
              <n-input v-model:value="aiApiKey" type="password" show-password-on="click" placeholder="sk-..." />
            </div>
            <div class="form-actions">
              <n-button type="primary" @click="saveAIConfig">保存配置</n-button>
            </div>
          </div>
          <div class="set-hint">进入本页会自动拉取当前服务商的模型列表（OpenAI 兼容 /models 接口）；列表外的新模型直接键入即可。</div>
          <div class="set-hint">OpenCode Go 套餐：在 https://opencode.ai/auth 获取 Key，模型 deepseek-v4-flash，套餐内计费。</div>
          <div class="set-hint">本地 Ollama（http://localhost:11434/v1）可留空 Key。</div>
        </section>
      </div>

      <!-- ============ 网盘搜索（pansou） ============ -->
      <div v-else-if="activeSection === 'pan'" class="settings-panel">
        <h2 class="panel-title font-display">网盘搜索</h2>

        <section class="setting-section">
          <h3 class="section-title">内置服务</h3>
          <div class="set-row">
            <span class="set-text">桌面端内置 pansou 本地服务（推荐，开箱即用）</span>
            <n-button size="small" :loading="panSvcStarting" @click="ensureBuiltinPanService(true)">重启服务</n-button>
          </div>
          <div class="set-hint">{{ panSvcHint || '打开网盘搜索页时会自动拉起，无需手动配置；重启可排除异常。' }}</div>
          <div class="form-actions">
            <n-button size="small" :loading="panSvcStarting" @click="useBuiltinPanService">将搜索地址切换为内置服务</n-button>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">自定义服务（自建 / 远端实例）</h3>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">服务地址</label>
              <n-input v-model:value="panBaseURL" placeholder="http://192.168.1.10:8888" @blur="panBaseURL = panBaseURL.trim()" />
            </div>
            <div class="form-row">
              <label class="form-label">Token（服务端开启鉴权 AUTH_ENABLED 时必填）</label>
              <n-input v-model:value="panToken" type="password" show-password-on="click" placeholder="留空 = 未开启鉴权" />
            </div>
            <div class="form-row">
              <label class="form-label">
                获取 Token（填服务端 AUTH_USERS 里配置的账号密码）
                <n-button size="tiny" quaternary :loading="panLoggingIn" title="调用服务端 /api/auth/login 换取 Token 并保存" @click.prevent="loginPanToken">登录获取</n-button>
              </label>
              <div class="pan-login-row">
                <n-input v-model:value="panUsername" placeholder="账号" :disabled="panLoggingIn" />
                <n-input
                  v-model:value="panPassword" type="password" show-password-on="click"
                  placeholder="密码" :disabled="panLoggingIn" @keyup.enter="loginPanToken"
                />
              </div>
            </div>
            <div class="form-row">
              <label class="form-label">盘类型过滤（搜索结果只保留勾选类型，留空 = 全部）</label>
              <n-select v-model:value="panCloudTypes" :options="panTypeOptions" multiple clearable placeholder="全部类型" />
            </div>
            <div class="form-actions">
              <n-button type="primary" @click="savePanConfig">保存配置</n-button>
              <n-button :loading="panTesting" @click="testPanConnection">测试连接</n-button>
            </div>
          </div>
          <div class="set-hint">不想自建就用上面的内置服务；自建部署：docker run -d -p 8888:8888 ghcr.io/fish2018/pansou。</div>
          <div class="set-hint">公网部署建议套 HTTPS 反代，Token 走明文 HTTP 有泄露风险。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">数据管理</h3>
          <div class="set-row">
            <span class="set-text">网盘搜索历史</span>
            <n-button size="small" :disabled="!panStore.searchHistory.length" @click="clearPanHistory">清空历史</n-button>
          </div>
          <div class="set-hint">当前保留 {{ panStore.searchHistory.length }} 条搜索记录，仅存本机。</div>
        </section>
      </div>

<!-- ============ 磁力搜索（Torznab / torrents-csv） ============ -->
      <div v-else-if="activeSection === 'magnet-search'" class="settings-panel">
        <h2 class="panel-title font-display">磁力搜索</h2>

        <section class="setting-section">
          <h3 class="section-title">添加搜索源</h3>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">源名称（可选，留空按类型命名）</label>
              <n-input v-model:value="magnetForm.name" placeholder="我的 bitmagnet" />
            </div>
            <div class="form-row">
              <label class="form-label">类型</label>
              <n-select v-model:value="magnetForm.kind" :options="magnetKindOptions" />
            </div>
            <div class="form-row">
              <label class="form-label">服务地址</label>
              <n-input
                v-model:value="magnetForm.baseURL"
                placeholder="torznab 填 API 端点；torrents-csv 填服务根地址"
                @blur="magnetForm.baseURL = magnetForm.baseURL.trim()"
              />
            </div>
            <div v-if="magnetForm.kind === 'torznab'" class="form-row">
              <label class="form-label">API Key（无鉴权自建实例可留空；粘贴含 apikey 的完整 Torznab URL 会自动剥离）</label>
              <n-input v-model:value="magnetForm.apiKey" type="password" show-password-on="click" placeholder="留空 = 服务未开鉴权" />
            </div>
            <div class="form-actions">
              <n-button type="primary" @click="addMagnetSource">添加源</n-button>
            </div>
          </div>
          <div class="set-hint">常见自建：bitmagnet（DHT 自爬索引，http://host:3333/torznab/api）、Prowlarr（host:9696/索引器名/api）、Jackett（host:9117/api/v2.0/indexers/索引器名/results/torznab/api）、torrents-csv（http://host:9090）。</div>
          <div class="set-hint">公开仓库不内置任何源；搜索结果一键接入「磁力下载」链路，源配置与历史仅存本机。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">搜索源</h3>
          <div class="magnet-source-row">
            <div class="magnet-source-info">
              <div class="magnet-source-name">TPB 索引 <n-tag size="tiny" round :bordered="false">apibay</n-tag></div>
              <div class="magnet-source-url">ThePirateBay 官方 API（apibay.org），做种/体积数据齐全；英文关键词覆盖强、中文较弱</div>
            </div>
            <div class="magnet-source-actions">
              <n-switch v-model:value="magnetStore.builtinApibayEnabled" size="small" />
            </div>
          </div>
          <div class="magnet-source-row">
            <div class="magnet-source-info">
              <div class="magnet-source-name">内置聚合 <n-tag size="tiny" round :bordered="false">pansou</n-tag></div>
              <div class="magnet-source-url">复用网盘搜索的服务配置，打开磁力搜索页自动拉起内置服务；中文 TG 资源聚合</div>
            </div>
            <div class="magnet-source-actions">
              <n-switch v-model:value="magnetStore.builtinPansouEnabled" size="small" />
            </div>
          </div>
          <template v-if="magnetStore.sources.length">
            <div v-for="src in magnetStore.sources" :key="src.id" class="magnet-source-row">
              <div class="magnet-source-info">
                <div class="magnet-source-name">
                  {{ src.name }}
                  <n-tag size="tiny" round :bordered="false">{{ src.kind }}</n-tag>
                </div>
                <div class="magnet-source-url" :title="src.baseURL">{{ src.baseURL }}</div>
                <div v-if="magnetTestHints[src.id]" class="magnet-source-hint" :class="{ 'magnet-source-hint--bad': magnetTestHints[src.id]?.startsWith('连接失败') }">
                  {{ magnetTestHints[src.id] }}
                </div>
              </div>
              <div class="magnet-source-actions">
                <n-switch size="small" :value="src.enabled" @update:value="v => magnetStore.toggleSource(src.id, v)" />
                <n-button size="tiny" :loading="magnetTestingId === src.id" @click="testMagnetSource(src)">测试连接</n-button>
                <n-button size="tiny" quaternary type="error" @click="onRemoveMagnetSource(src.id)">
                  {{ magnetRemoveArmed === src.id ? '确认删除' : '删除' }}
                </n-button>
              </div>
            </div>
          </template>
          <n-empty v-else description="暂无自建搜索源（TPB 索引与内置聚合默认可用）" size="small" />
        </section>

        <section class="setting-section">
          <h3 class="section-title">数据管理</h3>
          <div class="set-row">
            <span class="set-text">磁力搜索历史</span>
            <n-button size="small" :disabled="!magnetStore.searchHistory.length" @click="clearMagnetHistory">清空历史</n-button>
          </div>
          <div class="set-hint">当前保留 {{ magnetStore.searchHistory.length }} 条搜索记录，仅存本机、不进云同步。</div>
        </section>
      </div>

<!-- ============ TVBox 导入 ============ -->
      <div v-else-if="activeSection === 'tvbox'" class="settings-panel">
        <h2 class="panel-title font-display">TVBox 导入</h2>

        <section class="setting-section">
          <h3 class="section-title">添加配置订阅</h3>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">名称（可选）</label>
              <n-input v-model:value="tvboxForm.name" placeholder="我的 TVBox 配置" />
            </div>
            <div class="form-row">
              <label class="form-label">配置地址（vod.json / 多仓 fast.json）</label>
              <n-input
                v-model:value="tvboxForm.url"
                placeholder="https://…/config.json"
                @blur="tvboxForm.url = tvboxForm.url.trim()"
              />
            </div>
            <div class="form-actions">
              <n-button type="primary" :loading="tvboxAdding" @click="addTvboxSubscription">添加订阅</n-button>
            </div>
          </div>
          <div v-if="tvboxAddHint" class="set-hint">{{ tvboxAddHint }}</div>
          <div class="set-hint">配置地址用户自备（TVBox / 影视仓 / OK影视 生态的公开配置仓库均可）；本应用不内置任何配置地址。添加后自动首次同步。</div>
        </section>

        <section v-if="tvboxMultiEntries" class="setting-section">
          <h3 class="section-title">多仓子配置（{{ tvboxMultiEntries.length }}）</h3>
          <div v-for="e in tvboxMultiEntries" :key="e.url" class="set-row">
            <n-checkbox
              :checked="tvboxMultiSelected.includes(e.url)"
              @update:checked="v => tvboxMultiSelected = v ? [...tvboxMultiSelected, e.url] : tvboxMultiSelected.filter(u => u !== e.url)"
            >
              {{ e.name ?? e.url }}
            </n-checkbox>
          </div>
          <div class="form-actions">
            <n-button type="primary" :disabled="!tvboxMultiSelected.length" @click="addTvboxMultiSelection">添加所选（{{ tvboxMultiSelected.length }}）</n-button>
            <n-button quaternary @click="tvboxResetAddForm">取消</n-button>
          </div>
          <div class="set-hint">该地址是多仓配置：勾选想要的子配置逐个添加为订阅（子配置间共享爬虫引擎时无需重复处理）。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">订阅列表（{{ tvboxStore.subscriptions.length }}）</h3>
          <n-empty v-if="!tvboxStore.subscriptions.length" description="暂无订阅，粘贴上方配置地址添加" />
          <div v-for="sub in tvboxStore.subscriptions" :key="sub.id" class="magnet-source-row">
            <div class="magnet-source-info">
              <div class="magnet-source-name">{{ sub.name }}</div>
              <div class="magnet-source-url" :title="sub.url">{{ sub.url }}</div>
              <div class="magnet-source-hint">
                上次同步：{{ tvboxFormatTime(sub.lastSyncAt) }}<template v-if="sub.lastResult"> · 点播 +{{ sub.lastResult.sitesAdded }}/更新{{ sub.lastResult.sitesUpdated }} · 直播 +{{ sub.lastResult.livesAdded }}/更新{{ sub.lastResult.livesUpdated }}</template>
              </div>
              <div class="tvbox-scope-row">
                <n-checkbox
                  size="small"
                  :checked="sub.importSites"
                  @update:checked="v => tvboxStore.updateSubscription(sub.id, { importSites: v })"
                >
                  点播
                </n-checkbox>
                <n-checkbox
                  size="small"
                  :checked="sub.importLives"
                  @update:checked="v => tvboxStore.updateSubscription(sub.id, { importLives: v })"
                >
                  直播
                </n-checkbox>
              </div>
              <div v-if="sub.lastResult?.skipped.length" class="magnet-source-hint">
                <n-button text size="tiny" @click="tvboxShowSkipped = tvboxShowSkipped === sub.id ? '' : sub.id">
                  跳过 {{ sub.lastResult.skipped.length }} 个源（点击{{ tvboxShowSkipped === sub.id ? '收起' : '展开' }}）
                </n-button>
                <div v-if="tvboxShowSkipped === sub.id" class="tvbox-skip-list">
                  <div v-for="(s, i) in sub.lastResult.skipped" :key="i" class="tvbox-skip-item">{{ s.name }}：{{ s.reason }}</div>
                </div>
              </div>
            </div>
            <div class="magnet-source-actions">
              <n-switch size="small" :value="sub.enabled" @update:value="v => tvboxStore.updateSubscription(sub.id, { enabled: v })" />
              <n-button size="tiny" :loading="tvboxSyncingIds.includes(sub.id)" :disabled="!sub.enabled" @click="runTvboxSync(sub)">同步</n-button>
              <n-button size="tiny" quaternary type="warning" @click="onCleanupTvbox(sub)">
                {{ tvboxCleanupArmed === sub.id ? '确认清理' : '清源' }}
              </n-button>
              <n-button size="tiny" quaternary type="error" @click="onRemoveTvbox(sub)">
                {{ tvboxRemoveArmed === sub.id ? '确认删除并清源' : '删除' }}
              </n-button>
            </div>
          </div>
          <div class="set-hint">开关控制订阅是否参与同步；点播/直播勾选决定导入范围。导入的点播源随「源管理」正常参与云同步；直播源与订阅列表仅存本机、不进云同步（iptv store 尚未接入 useSync）。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">支持范围</h3>
          <div class="set-hint">
            可导入：type 0（XML 采集）· type 1（JSON CMS）· type 3 drpy 脚本源（经本地引擎网关翻译，同步时自动拉起）· 直播 lives type 0（m3u/txt 清单）。<br>
            暂不支持：csp_ 系列 jar 爬虫源、需要网页嗅探的 type 3 源、type 4 源——同步时跳过并在结果明细里标注原因，绝不静默丢弃。
          </div>
        </section>
      </div>

<!-- ============ Emby ============ -->
      <div v-else-if="activeSection === 'emby'" class="settings-panel">
        <h2 class="panel-title font-display">Emby / Jellyfin</h2>

        <section class="setting-section">
          <h3 class="section-title">添加服务器</h3>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">名称（可选）</label>
              <n-input v-model:value="embyForm.name" placeholder="我的 Emby" />
            </div>
            <div class="form-row">
              <label class="form-label">服务器地址</label>
              <n-input v-model:value="embyForm.baseUrl" placeholder="https://emby.example.com:8096" @blur="embyForm.baseUrl = embyForm.baseUrl.trim()" />
            </div>
            <div class="form-row">
              <label class="form-label">用户名</label>
              <n-input v-model:value="embyForm.username" />
            </div>
            <div class="form-row">
              <label class="form-label">密码</label>
              <n-input v-model:value="embyForm.password" type="password" show-password-on="click" />
            </div>
            <div class="form-actions">
              <n-button type="primary" :loading="embyAdding" @click="addEmbyServer">连接并登录</n-button>
            </div>
          </div>
          <div v-if="embyAddHint" class="set-hint">{{ embyAddHint }}</div>
          <div class="set-hint">支持 Emby 与 Jellyfin。连接成功后自动生成媒体源（源管理中可见），可浏览媒体库、搜索与直连播放。凭据仅存本机、不进云同步。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">服务器列表（{{ embyStore.servers.length }}）</h3>
          <n-empty v-if="!embyStore.servers.length" description="暂无服务器，粘贴上方地址添加" />
          <div v-for="server in embyStore.servers" :key="server.id" class="magnet-source-row">
            <div class="magnet-source-info">
              <div class="magnet-source-name">
                {{ server.name }}
                <n-tag size="tiny" round :bordered="false" :type="server.accessToken ? 'success' : 'warning'">
                  {{ server.accessToken ? '已登录' : '未登录' }}
                </n-tag>
              </div>
              <div class="magnet-source-url" :title="server.baseUrl">{{ server.baseUrl }} · {{ server.username }}</div>
            </div>
            <div class="magnet-source-actions">
              <n-button v-if="server.accessToken" size="tiny" @click="embyReloginId = embyReloginId === server.id ? '' : server.id">
                {{ embyReloginId === server.id ? '取消' : '重新登录' }}
              </n-button>
              <n-button v-else size="tiny" type="warning" @click="embyReloginId = embyReloginId === server.id ? '' : server.id">
                {{ embyReloginId === server.id ? '取消' : '登录' }}
              </n-button>
              <n-button size="tiny" quaternary type="error" @click="embyRemoveArmed = embyRemoveArmed === server.id ? '' : server.id">
                {{ embyRemoveArmed === server.id ? '确认移除' : '移除' }}
              </n-button>
            </div>
            <div v-if="embyReloginId === server.id" class="tvbox-scope-row" style="width: 100%;">
              <n-input v-model:value="embyReloginPassword" type="password" placeholder="密码" size="small" style="flex: 1;" show-password-on="click" />
              <n-button size="tiny" type="primary" @click="reloginEmby(server.id)">登录</n-button>
            </div>
          </div>
          <div class="set-hint">登录失效（服务器改密/令牌过期）时源会提示重新登录；移除服务器会连带移除源管理中的对应媒体源。</div>
        </section>
      </div>

<!-- ============ 新闻 ============ -->
      <div v-else-if="activeSection === 'news'" class="settings-panel">
        <h2 class="panel-title font-display">新闻</h2>

        <section class="setting-section">
          <h3 class="section-title">阅读方式</h3>
          <div class="set-row">
            <span class="set-text">点击新闻条目时</span>
            <n-radio-group
              size="small"
              :value="newsStore.readerMode"
              @update:value="v => newsStore.setReaderMode(v)"
            >
              <n-radio-button value="internal">应用内阅读</n-radio-button>
              <n-radio-button value="external">系统浏览器</n-radio-button>
            </n-radio-group>
          </div>
          <div class="set-hint">应用内阅读在独立窗口打开文章页；条目旁的 ↗ 按钮始终用系统浏览器打开。选择立即生效。</div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">热榜服务（60s API）</h3>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">服务地址</label>
              <n-input
                v-model:value="newsBaseURL"
                placeholder="https://60s.viki.moe（或自部署实例地址）"
                @blur="newsBaseURL = newsBaseURL.trim()"
              />
            </div>
            <div class="form-actions">
              <n-button type="primary" @click="saveNewsHotlistConfig">保存</n-button>
              <n-button :loading="newsTesting" @click="testNewsHotlist">测试连接</n-button>
              <n-button quaternary @click="resetNewsHotlist">恢复默认</n-button>
            </div>
          </div>
          <div v-if="newsTestHint" class="set-hint news-hint" :class="{ 'news-hint--bad': newsTestHint.startsWith('连接失败') }">
            {{ newsTestHint }}
          </div>
          <div class="set-hint">默认使用 60s API 公共实例（开源项目，MIT 协议）；服务有分钟级限流，客户端已做 3 分钟节流。可自部署（docker run -d -p 4399:4399 vikiboss/60s）后替换地址。</div>

          <h3 class="section-title">热榜频道</h3>
          <div v-for="ch in HOTLIST_CHANNELS" :key="ch.id" class="set-row">
            <span class="set-text">{{ ch.name }}</span>
            <n-switch
              size="small"
              :value="!newsStore.disabledChannels.includes(ch.id)"
              @update:value="v => newsStore.toggleChannel(ch.id, !v)"
            />
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">添加 RSS 订阅</h3>
          <div class="webdav-form">
            <div class="form-row">
              <label class="form-label">名称（可选）</label>
              <n-input v-model:value="newsFeedForm.name" placeholder="我的信息源" />
            </div>
            <div class="form-row">
              <label class="form-label">订阅地址（RSS 2.0 / Atom）</label>
              <n-input
                v-model:value="newsFeedForm.url"
                placeholder="https://example.com/feed"
                @blur="newsFeedForm.url = newsFeedForm.url.trim()"
              />
            </div>
            <div class="form-actions">
              <n-button type="primary" @click="addNewsFeed">添加订阅</n-button>
            </div>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">订阅管理（{{ newsStore.feeds.length }}）</h3>
          <div v-for="feed in newsStore.feeds" :key="feed.id" class="magnet-source-row">
            <div class="magnet-source-info">
              <div class="magnet-source-name">
                {{ feed.name }}
                <n-tag v-if="feed.builtIn" size="tiny" round :bordered="false">内置</n-tag>
              </div>
              <div class="magnet-source-url" :title="feed.url">{{ feed.url }}</div>
              <div v-if="newsFeedHints[feed.id]" class="magnet-source-hint" :class="{ 'magnet-source-hint--bad': newsFeedHints[feed.id]?.startsWith('连接失败') }">
                {{ newsFeedHints[feed.id] }}
              </div>
            </div>
            <div class="magnet-source-actions">
              <n-switch size="small" :value="feed.enabled" @update:value="v => newsStore.toggleFeed(feed.id, v)" />
              <n-button size="tiny" :loading="newsFeedTestingId === feed.id" @click="testNewsFeed(feed)">测试</n-button>
              <n-button v-if="!feed.builtIn" size="tiny" quaternary type="error" @click="onRemoveNewsFeed(feed.id)">
                {{ newsRemoveArmed === feed.id ? '确认删除' : '删除' }}
              </n-button>
            </div>
          </div>
          <div class="set-hint">内置预设为媒体官方公开订阅地址（实测可用且更新中），只可停用不可删；订阅配置仅存本机、不进云同步。</div>
        </section>
      </div>

<!-- ============ 关于 ============ -->
      <div v-else class="settings-panel">
        <h2 class="panel-title font-display">关于</h2>

        <section class="setting-section">
          <div class="about-card">
            <div class="about-logo">Z</div>
            <div class="about-name font-display">ZPlayer Desktop</div>
            <div class="about-ver">v{{ updater.currentVersion || '1.1.1' }} · Electron + Vue 3</div>
          </div>

          <div class="update-card">
            <div class="update-head">
              <div>
                <div class="update-title">应用更新</div>
                <div class="update-sub" v-if="updater.latestVersion">最新 v{{ updater.latestVersion }}</div>
              </div>
              <n-button size="small" type="primary" :loading="updater.checking" :disabled="updater.state === 'downloading' || updater.state === 'downloaded'" @click="updater.check()">检查更新</n-button>
            </div>

            <div class="set-row">
              <span class="set-text">启动时自动检查更新</span>
              <n-switch v-model:value="settingStore.autoCheckUpdates" />
            </div>
            <div class="set-hint">发现新版本时仅在关于页提醒，不会自动下载或重启安装。</div>

            <div v-if="updater.state === 'downloading'" class="update-progress">
              <n-progress type="line" :percentage="Math.round(updater.progress)" :show-indicator="true" />
              <div class="update-actions">
                <n-button size="tiny" secondary @click="updater.cancel()">取消下载</n-button>
              </div>
            </div>

            <div v-else-if="updater.state === 'downloaded'" class="update-downloaded">
              <div class="update-downloaded-text">新版本已下载完成</div>
              <n-button size="small" type="primary" @click="updater.install()">立即重启安装</n-button>
            </div>

            <div v-else-if="updater.state === 'available'" class="update-notes">
              <div class="update-notes-title">发现新版本 v{{ updater.latestVersion }}</div>
              <pre class="update-notes-text">{{ updater.releaseNotes || '暂无更新说明' }}</pre>
              <div class="update-actions">
                <n-button size="small" type="primary" @click="updater.download()">下载更新</n-button>
              </div>
            </div>

            <div v-else-if="updater.state === 'not-available'" class="update-hint">当前已是最新版本</div>
            <div v-else-if="updater.state === 'error'" class="update-hint update-hint--error">{{ updater.error || '检查更新失败' }}</div>
            <div v-else class="update-hint">发布到 GitHub Releases 后，可在这里检查并下载新版本。</div>
          </div>
        </section>
      </div>
    </main>
  </div>


</template>
<style scoped>
.settings-page {
  display: flex;
  gap: 24px;
  padding: 24px;
  height: 100%;
}

.settings-sidebar { width: 196px; flex-shrink: 0; }

.settings-main {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}

.settings-panel { padding: 4px 8px; max-width: 680px; }
.settings-panel--wide { max-width: 960px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-val { font-size: 13px; color: var(--text-secondary); font-weight: 500; font-variant-numeric: tabular-nums; }

.hotkey-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 16px;
  align-items: center;
  max-width: 420px;
}
.hotkey-key {
  font-family: ui-monospace, monospace;
  font-size: 12px;
  color: var(--text-primary);
  background: var(--bg-active);
  border-radius: 4px;
  padding: 2px 8px;
  text-align: center;
  white-space: nowrap;
}
.hotkey-desc { font-size: 12px; color: var(--text-secondary); }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.slider-wrap { display: flex; align-items: center; gap: 12px; }
.row-right { display: flex; align-items: center; gap: 12px; }

/* 折叠的默认值 */
.set-advanced {
  margin-top: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 12px;
  background: var(--bg-elevated);
}
.set-advanced > summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--text-secondary);
  font-weight: 500;
  list-style: none;
}
.set-advanced > summary::-webkit-details-marker { display: none; }
.set-advanced > summary::before {
  content: '▸ ';
  display: inline-block;
  transition: transform 0.15s;
}
.set-advanced[open] > summary::before { transform: rotate(90deg); }
.set-advanced .set-row:first-of-type { margin-top: 10px; }
.set-advanced .set-row { padding: 8px 0; }

.swatch-row { display: flex; gap: 10px; flex-wrap: wrap; }
.swatch {
  width: 34px; height: 34px;
  border-radius: var(--radius-md);
  border: 2px solid transparent;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s, border-color 0.15s;
  position: relative;
}
.swatch:hover { transform: scale(1.1); }
.swatch.active {
  border-color: var(--text-primary);
  box-shadow: 0 0 0 2px var(--bg-base), 0 0 0 3px var(--accent);
}

.rate-row { display: flex; gap: 8px; flex-wrap: wrap; }

.about-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 40px 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}
.about-logo {
  width: 56px; height: 56px;
  border-radius: 16px;
  background: var(--accent);
  color: #fff;
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 30%, transparent),
    0 4px 14px color-mix(in oklab, var(--accent) 28%, transparent);
}
.about-name { font-size: 16px; font-weight: 700; color: var(--text-primary); }
.about-ver { font-size: 12px; color: var(--text-muted); }
.update-card { margin-top: 18px; padding: 16px; background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-md); }
.update-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.update-title { font-size: 14px; font-weight: 600; color: var(--text-primary); }
.update-sub { margin-top: 2px; font-size: 11px; color: var(--text-muted); }
.update-progress { display: flex; flex-direction: column; gap: 10px; }
.update-actions { display: flex; justify-content: flex-end; }
.update-downloaded { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.update-downloaded-text { font-size: 13px; color: var(--success); }
.update-notes { display: flex; flex-direction: column; gap: 10px; }
.update-notes-title { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.update-notes-text { margin: 0; padding: 10px 12px; max-height: 220px; overflow: auto; font-family: var(--font-display); font-size: 12px; line-height: 1.6; color: var(--text-secondary); background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-sm); white-space: pre-wrap; word-break: break-word; }
.update-hint { padding: 10px 0; font-size: 12px; color: var(--text-muted); }
.update-hint--error { color: var(--danger); }

.webdav-form { display: flex; flex-direction: column; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-row-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
/* 网盘搜索：账号/密码并排取 Token */
.pan-login-row { display: flex; gap: 8px; }
.pan-login-row .n-input { flex: 1; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }
.sync-actions { display: flex; gap: 12px; margin-top: 12px; }

/* 同步异常 banner：alert + 按钮组上下排版，按钮组与 alert 间距一致 */
.quota-banner { margin-bottom: 24px; }
/* Device Flow 授权码大字展示：等宽 + 字距，方便跨屏抄写 */
.device-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 3px;
  user-select: all;
}
.quota-banner-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  justify-content: flex-end;
}
.qr-preview { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; margin-top: 18px; }
.qr-image {
  /* 高密度配置二维码（~73×73 模块）：显示 <400px 时模块 <5px，手机摄像头识别率骤降。
     460px 下每模块 ~5.4px，靠近屏幕可稳定识别。 */
  width: 460px;
  height: 460px;
  max-width: 100%;
  padding: 10px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

/* 插件管理 */
.plugin-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.plugin-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.plugin-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 0;
}
.plugin-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.plugin-meta {
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.plugin-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  margin-left: 16px;
}

/* ===== 磁力下载 ===== */
.magnet-source-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.magnet-source-row:last-of-type { border-bottom: none; }
.magnet-source-info { flex: 1; min-width: 0; }
.magnet-source-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.magnet-source-url {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-muted);
  font-family: var(--font-mono, monospace);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.magnet-source-hint {
  margin-top: 4px;
  font-size: 12px;
  color: var(--success);
}
.magnet-source-hint--bad { color: var(--danger); }

.tvbox-scope-row {
  display: flex;
  gap: 14px;
  margin-top: 4px;
}
.tvbox-skip-list {
  margin-top: 4px;
  max-height: 180px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tvbox-skip-item {
  font-size: 12px;
  color: var(--text-muted);
  padding-left: 8px;
}
.news-hint { margin-top: 6px; }
.news-hint--bad { color: var(--danger); }
.magnet-source-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.torrent-add-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 8px;
}
.torrent-error {
  margin-top: 6px;
  color: #e88080;
  font-size: 12.5px;
  white-space: pre-wrap;
}
.torrent-task {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}
.torrent-task:last-of-type {
  border-bottom: none;
}
.torrent-task-line {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.torrent-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.torrent-status {
  flex-shrink: 0;
  max-width: 55%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.torrent-task-actions {
  display: flex;
  gap: 8px;
  align-self: flex-end;
}

</style>
