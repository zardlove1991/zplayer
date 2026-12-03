<script setup lang="ts">
// 本地播放（双 tab）：本地文件/文件夹（主进程 Range 流服务）+ WebDAV 媒体库
// （PROPFIND 浏览 + 主进程认证代理流——<video> 无法带 Authorization 头）。
import { computed, nextTick, onUnmounted, reactive, ref, watch } from 'vue'
import { NButton, NEmpty, NInput, NTag } from 'naive-ui'
import type { WebDAVConfig } from '@zplayer/shared/core'
import { listWebDAVDir, WEBDAV_VIDEO_EXTENSIONS, type WebDAVDirEntry } from '@/utils/webdav'
import { getDesktopPlatform } from '@/platform/current'
import DriveTab from './drive/DriveTab.vue'

interface LocalFile {
  name: string
  path: string
  size: number
}

const tab = ref<'local' | 'webdav' | 'drive'>('local')

/** 播放源：HLS 由 hls.js 接管（src 必须留空，否则浏览器先按原生 m3u8 试一遍） */
interface PlayTarget { label: string, url: string, kind?: 'file' | 'hls' }

// ─── 播放进度持久化（C15 补测项：自放 <video> 此前无进度记忆，第三条「播 URL」路径）───
// localStorage 单键多条目（LRU 50）；resumeKey 用稳定标识（本地=文件路径，WebDAV=账号+远端路径），
// 不能用播放 URL——port/token 是会话态，跨会话会变。
const RESUME_KEY = '__local_play_resume__'
const videoEl = ref<HTMLVideoElement | null>(null)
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

function onVideoTimeUpdate() {
  const v = videoEl.value
  if (!v) return
  const now = Date.now()
  if (now - lastSaveAt < 5000) return // 5s 节流（与 Player.persistProgress 同节奏）
  lastSaveAt = now
  saveResume(resumeKey, v.currentTime || 0, v.duration || 0)
}

/** 换视频 / 关页前冲刷：节流窗口内的最后几秒不丢（Player.vue onUnmounted 保存同款兜底）。 */
function flushResume() {
  const v = videoEl.value
  if (!v || !resumeKey) return
  lastSaveAt = Date.now()
  saveResume(resumeKey, v.currentTime || 0, v.duration || 0)
}

function onVideoLoadedMetadata() {
  const v = videoEl.value
  if (!v) return
  const saved = loadResumeMap()[resumeKey]
  // 有效续播点：>30s 且未播到尾部（最后 10s 内重头，避免「看完重进卡片尾」）
  if (saved && saved.time > 30 && (!saved.duration || saved.time < saved.duration - 10)) {
    v.currentTime = saved.time
  }
}

// ─── 本地 tab ───
const files = ref<LocalFile[]>([])
const folder = ref('')
const current = ref<PlayTarget | null>(null)
const videoSrc = computed(() => (current.value?.kind === 'hls' ? undefined : current.value?.url))
const busy = ref(false)
const hint = ref('')
/** 播放期错误（地址过期 / 403 / 解码失败）；与 tab 内提示分开，跟着播放器显示 */
const playError = ref('')
const lastPort = ref(0)
const lastToken = ref('')

function fmtSize(size: number): string {
  if (!size) return ''
  if (size > 1024 ** 3) return `${(size / 1024 ** 3).toFixed(2)} GB`
  if (size > 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MB`
  return `${(size / 1024).toFixed(0)} KB`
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
  resumeKey = `local:${file.path}`
  current.value = { label: folder.value ? `${folder.value} · ${file.name}` : file.name, url: `http://127.0.0.1:${p}/media?token=${t}&path=${encodeURIComponent(file.path)}` }
}

// ─── WebDAV tab ───
interface DavAccount extends WebDAVConfig {
  name: string
  accId: string
  port: number
  token: string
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
const davAdding = ref(false)
const davHint = ref('')
const davActiveId = ref('')
const davEntries = ref<WebDAVDirEntry[]>([])
const davPath = ref('/')
const davLoading = ref(false)
const davCurrent = ref<{ label: string, url: string } | null>(null)

const davActive = computed(() => davAccounts.value.find(a => a.accId === davActiveId.value) ?? null)
const davVideoEntries = computed(() => davEntries.value.filter(e => !e.isDir && WEBDAV_VIDEO_EXTENSIONS.has(e.name.slice(e.name.lastIndexOf('.')).toLowerCase())))
const davDirEntries = computed(() => davEntries.value.filter(e => e.isDir))

async function addDavAccount() {
  if (!davForm.baseUrl.trim() || !davForm.username.trim() || davAdding.value) return
  davAdding.value = true
  davHint.value = ''
  try {
    const legacy = desktopLegacy()
    const res = await legacy?.invoke<any>('zplayer:webdav-media:register', {
      baseUrl: davForm.baseUrl.trim(),
      username: davForm.username.trim(),
      password: davForm.password,
    })
    if (!res?.ok) {
      davHint.value = res?.error || 'WebDAV 媒体需要桌面服务，此版本暂未开放'
      return
    }
    const acc: DavAccount = {
      accId: res.accId,
      port: res.port,
      token: res.token,
      name: davForm.name.trim() || davForm.baseUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
      url: davForm.baseUrl.trim(),
      username: davForm.username.trim(),
      password: davForm.password,
      remotePath: davForm.remotePath.trim() || '/',
    }
    davAccounts.value = [acc, ...davAccounts.value.filter(a => a.accId !== acc.accId)]
    davActiveId.value = acc.accId
    davForm.name = ''
    davForm.password = ''
    await browseDav('/')
  }
  finally {
    davAdding.value = false
  }
}

function davRelPath(path: string): string {
  // 拼代理 URL：path 为相对 remotePath 的路径（/开头）
  return path
}

async function browseDav(path: string) {
  const acc = davActive.value
  if (!acc) return
  davLoading.value = true
  davHint.value = ''
  try {
    // 每次浏览前重注册（确保主进程流服务活着且凭据最新）；legacy 不可用时 reg=undefined，跳过重注册继续浏览
    const legacy = desktopLegacy()
    const reg = await legacy?.invoke<any>('zplayer:webdav-media:register', {
      baseUrl: acc.url, username: acc.username, password: acc.password,
    })
    if (reg?.ok) { acc.port = reg.port; acc.token = reg.token; acc.accId = reg.accId }
    davPath.value = path
    const config: WebDAVConfig = { url: acc.url, username: acc.username, password: acc.password, remotePath: (acc.remotePath ?? '/') + path.replace(/^\/+/, '/') }
    davEntries.value = await listWebDAVDir(config)
  }
  catch (err) {
    davHint.value = err instanceof Error ? err.message : '目录读取失败'
    davEntries.value = []
  }
  finally {
    davLoading.value = false
  }
}

function davUp() {
  const parts = davPath.value.split('/').filter(Boolean)
  parts.pop()
  void browseDav(`/${parts.join('/')}${parts.length ? '/' : ''}`)
}

function playDav(entry: WebDAVDirEntry) {
  const acc = davActive.value
  if (!acc) return
  // P4 审核 P1：legacy 流服务（webdav-media:register）未接线时 acc.port=0，拼出的
  // 127.0.0.1:0 是死地址、播放器黑屏无提示——诚实门控（WebDAV 点播 P5 下沉 Rust）
  if (!acc.port) {
    davHint.value = 'WebDAV 播放需要桌面流服务，此版本暂未开放'
    return
  }
  flushResume() // 上一条视频节流窗口内的尾巴落盘
  const remote = (acc.remotePath ?? '/').replace(/\/+$/, '')
  const full = `${remote}${entry.href.replace(/\/+$/, '')}`
  resumeKey = `dav:${acc.accId}:${full}`
  current.value = { label: `${acc.name || acc.url} · ${entry.name}`, url: `http://127.0.0.1:${acc.port}/dav?token=${acc.token}&acc=${acc.accId}&path=${encodeURIComponent(full)}` }
}

// ─── 网盘 tab（HLS 由 hls.js 接管）───
let hls: any = null
// 代际守卫：动态 import 期间用户可能已经切走/换片，别把旧实例挂到新 <video> 上
let hlsSeq = 0

function destroyHls() {
  hlsSeq++
  try { hls?.destroy() } catch { /* 已销毁 */ }
  hls = null
}

/** 403/410 多数是网盘直链过期（10 分钟级）或 Cookie 失效，文案要指向「重新打开/重新登录」 */
function describeStreamError(code?: number): string {
  if (code === 401 || code === 403 || code === 410) return '播放地址已过期或没有权限，请重新打开该文件（必要时重新登录网盘）'
  if (code === 404) return '文件不存在或已被移动'
  return '视频加载失败，可能是地址已过期或编码不受支持'
}

function onVideoError() {
  const err = videoEl.value?.error
  // MediaError: 3=解码失败 4=封装/编码不受支持；HLS 的 HTTP 错误走下面的 hls.js ERROR 事件
  playError.value = err?.code === 4
    ? '浏览器无法解码该视频（编码或封装不受支持），请下载后播放'
    : describeStreamError()
}

async function attachHls(url: string) {
  const seq = ++hlsSeq
  const video = videoEl.value
  if (!video) return
  try {
    const { default: Hls } = await import('hls.js')
    if (seq !== hlsSeq) return // 加载期间已切走
    if (!Hls.isSupported()) {
      playError.value = '当前环境不支持 HLS 播放'
      return
    }
    const instance = new Hls()
    hls = instance
    instance.on(Hls.Events.ERROR, (_evt: unknown, data: { fatal?: boolean, type?: string, response?: { code?: number } }) => {
      if (!data?.fatal) return
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        instance.recoverMediaError()
        return
      }
      destroyHls()
      playError.value = describeStreamError(data.response?.code)
    })
    instance.loadSource(url)
    instance.attachMedia(video)
  }
  catch (err) {
    if (seq !== hlsSeq) return
    playError.value = err instanceof Error ? err.message : 'HLS 初始化失败'
  }
}

// 换片**或切 tab** 都要重建：离开网盘 tab 时 <video> 会卸载，hls.js 继续下载/发声没意义；
// 切回来时是新 DOM 节点，必须重新 attachMedia，否则黑屏。
watch([() => current.value?.url, tab], async () => {
  destroyHls()
  playError.value = ''
  if (tab.value !== 'drive' || current.value?.kind !== 'hls' || !current.value?.url) return
  await nextTick()
  await attachHls(current.value.url)
})

function onDrivePlay(payload: { label: string, url: string, resumeKey: string, kind: 'file' | 'hls' }) {
  flushResume()
  playError.value = ''
  resumeKey = payload.resumeKey
  current.value = { label: payload.label, url: payload.url, kind: payload.kind }
}

onUnmounted(() => {
  flushResume()
  destroyHls()
})
</script>

<template>
  <div class="local-page -no-drag">
    <header class="local-header">
      <h1 class="local-title font-display">本地播放</h1>
      <div class="local-tabs">
        <n-button :type="tab === 'local' ? 'primary' : 'default'" size="small" @click="tab = 'local'">本地文件</n-button>
        <n-button :type="tab === 'webdav' ? 'primary' : 'default'" size="small" @click="tab = 'webdav'">WebDAV 网盘</n-button>
        <n-button :type="tab === 'drive' ? 'primary' : 'default'" size="small" @click="tab = 'drive'">网盘文件</n-button>
      </div>
    </header>

    <!-- ═══ 本地 tab ═══ -->
    <template v-if="tab === 'local'">
      <div class="local-actions">
        <n-button type="primary" :loading="busy" @click="pick(false)">选择视频文件</n-button>
        <n-button :loading="busy" @click="pick(true)">选择文件夹</n-button>
      </div>
      <div v-if="hint" class="local-hint">{{ hint }}</div>
      <div v-if="current" class="local-player">
        <video ref="videoEl" :src="videoSrc" controls autoplay class="local-video" @timeupdate="onVideoTimeUpdate" @loadedmetadata="onVideoLoadedMetadata" @error="onVideoError" />
        <div class="local-now">{{ current.label }}</div>
        <div v-if="playError" class="local-hint local-play-error">{{ playError }}</div>
      </div>
      <section v-if="files.length > 1" class="local-list-section">
        <h3 class="local-list-title">{{ folder ? '文件夹内的视频' : '文件' }}（{{ files.length }}）</h3>
        <div
          v-for="f in files"
          :key="f.path"
          class="local-item"
          :class="{ active: current?.label === (folder ? `${folder} · ${f.name}` : f.name) }"
          @click="playLocal(f)"
        >
          <span class="local-item-name">{{ f.name }}</span>
          <span class="local-item-size">{{ fmtSize(f.size) }}</span>
        </div>
      </section>
      <n-empty v-if="!files.length && !hint" description="选择一个视频文件，或含视频的文件夹" class="local-empty" />
    </template>

    <!-- ═══ WebDAV tab ═══ -->
    <template v-else-if="tab === 'webdav'">
      <section class="setting-section">
        <h3 class="local-list-title">添加 WebDAV 账号</h3>
        <div class="dav-form">
          <n-input v-model:value="davForm.name" placeholder="名称（可选，如 坚果云）" size="small" />
          <n-input v-model:value="davForm.baseUrl" placeholder="https://dav.jianguoyun.com/dav/" size="small" />
          <n-input v-model:value="davForm.username" placeholder="账号" size="small" />
          <n-input v-model:value="davForm.password" type="password" placeholder="密码/应用密码" size="small" show-password-on="click" />
          <n-button type="primary" size="small" :loading="davAdding" @click="addDavAccount">连接</n-button>
        </div>
        <div v-if="davHint" class="local-hint">{{ davHint }}</div>
        <div class="set-hint">支持坚果云 / Alist / 任何 WebDAV 网盘（挂载夸克/115/阿里的 Alist 即可直连其文件）。凭据仅存本机。</div>
      </section>

      <section v-if="davAccounts.length" class="setting-section">
        <h3 class="local-list-title">账号</h3>
        <div class="dav-account-row">
          <n-button
            v-for="a in davAccounts"
            :key="a.accId"
            size="small"
            :type="davActiveId === a.accId ? 'primary' : 'default'"
            @click="davActiveId = a.accId; browseDav('/')"
          >
            {{ a.name || a.url }}
          </n-button>
        </div>

        <template v-if="davActive">
          <div class="dav-nav">
            <n-button size="tiny" :disabled="davPath === '/'" @click="davUp">上一级</n-button>
            <span class="dav-path">{{ davActive.name || davActive.url }}{{ davPath }}</span>
          </div>
          <div v-if="davLoading" class="local-hint">读取中…</div>
          <div class="local-list-section">
            <div v-for="e in davDirEntries" :key="e.href" class="local-item" @click="browseDav(e.href)">
              <span class="local-item-name">📁 {{ e.name }}</span>
            </div>
            <div
              v-for="e in davVideoEntries"
              :key="e.href"
              class="local-item"
              :class="{ active: current?.label === `${davActive.name || davActive.url} · ${e.name}` }"
              @click="playDav(e)"
            >
              <span class="local-item-name">🎬 {{ e.name }}</span>
              <span class="local-item-size">{{ fmtSize(e.size ?? 0) }}</span>
            </div>
            <n-empty v-if="!davEntries.length && !davLoading" description="空目录" size="small" class="local-empty" />
          </div>
          <div v-if="current" class="local-player">
            <video ref="videoEl" :src="videoSrc" controls autoplay class="local-video" @timeupdate="onVideoTimeUpdate" @loadedmetadata="onVideoLoadedMetadata" @error="onVideoError" />
            <div class="local-now">{{ current.label }}</div>
        <div v-if="playError" class="local-hint local-play-error">{{ playError }}</div>
          </div>
          <div class="set-hint">仅直接播放浏览器可解码的格式（mp4/webm 等）；mkv 能否播放取决于编码。需转码的文件后续版本支持。</div>
        </template>
      </section>
      <n-empty v-if="!davAccounts.length" description="添加一个 WebDAV 账号开始浏览" class="local-empty" />
    </template>

    <!-- ═══ 网盘文件 tab ═══ -->
    <template v-else>
      <section v-if="current" class="local-player">
        <video ref="videoEl" :src="videoSrc" controls autoplay class="local-video" @timeupdate="onVideoTimeUpdate" @loadedmetadata="onVideoLoadedMetadata" @error="onVideoError" />
        <div class="local-now">{{ current.label }}</div>
        <div v-if="playError" class="local-hint local-play-error">{{ playError }}</div>
      </section>
      <DriveTab @play="onDrivePlay" />
    </template>
  </div>
</template>

<style scoped>
.local-page { padding: 24px 32px; height: 100%; overflow-y: auto; }
.local-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
.local-title { font-size: 22px; font-weight: 800; color: var(--text-primary); margin: 0; }
.local-tabs { display: flex; gap: 8px; }
.local-actions { display: flex; gap: 8px; margin-bottom: 16px; }
.local-hint { margin-bottom: 14px; font-size: 13px; color: var(--danger); }
.local-player { margin-bottom: 22px; }
.local-video { width: 100%; max-height: 62vh; border-radius: var(--radius-md); background: #000; outline: none; }
.local-now { margin-top: 8px; font-size: 13px; color: var(--text-secondary); word-break: break-all; }
.local-list-section { margin-bottom: 18px; }
.local-list-title { font-size: 14px; font-weight: 700; color: var(--text-secondary); margin: 0 0 10px; }
.local-item {
  display: flex; justify-content: space-between; gap: 12px;
  padding: 10px 14px; border-radius: var(--radius-md); cursor: pointer;
  color: var(--text-secondary); font-size: 13px;
}
.local-item:hover { background: var(--bg-hover); color: var(--text-primary); }
.local-item.active { background: var(--bg-active); color: var(--text-primary); }
.local-item-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.local-item-size { color: var(--text-muted); flex-shrink: 0; }
.local-empty { margin-top: 40px; }
.dav-form { display: flex; flex-direction: column; gap: 8px; max-width: 480px; }
.dav-account-row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.dav-nav { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.dav-path { font-size: 13px; color: var(--text-muted); word-break: break-all; }
</style>
