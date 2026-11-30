// ========== 自动更新服务（electron-updater） ==========
// 参考 zyfun AppUpdater.ts：不自动下载、不静默安装，由渲染层手动触发。
// 发布源默认来自 electron-builder 生成的 app-update.yml（公开 zplayer-release 仓库），
// 也可用 ZPLAYER_UPDATE_FEED 环境变量覆盖为 generic 直链目录。
import { app } from 'electron'
import path from 'path'
import { fileURLToPath } from 'url'
import { autoUpdater } from 'electron-updater'
import { releaseNotesText } from './update-notes.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

let getWindow = () => null
let updateCheckResult = null
let releaseInfo = null
let lastStatus = {
  state: 'idle',
  currentVersion: '',
  latestVersion: '',
  releaseNotes: '',
  progress: 0,
  downloadedBytes: 0,
  totalBytes: null,
  error: '',
  portable: false,
}

function send(channel, payload) {
  const win = getWindow()
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

// electron-updater 对私有 / 无 Release 的 GitHub 仓库会抛 "releases.atom ... 404" 原始报错，
// 对用户没有可操作性，转成中文提示。
function friendlyUpdateError(err) {
  const message = err && err.message ? err.message : String(err || '')
  if (/releases\.atom/i.test(message) && /404|not found/i.test(message)) {
    return '检查更新失败：无法访问 zplayer-release 的 GitHub Releases（仓库尚未创建、尚未发布 Release，或网络不可达）'
  }
  return message || '检查更新失败'
}

export function isPortable() {
  return process.platform === 'win32' && 'PORTABLE_EXECUTABLE_DIR' in process.env
}

export function initAutoUpdater(winProvider) {
  if (winProvider) getWindow = winProvider
  if (isPortable()) return
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.disableDifferentialDownload = true
  autoUpdater.logger = console

  const feed = process.env.ZPLAYER_UPDATE_FEED
  if (feed) {
    if (!app.isPackaged) {
      autoUpdater.updateConfigPath = path.join(__dirname, 'dev-app-update.yml')
      autoUpdater.forceDevUpdateConfig = true
    }
    autoUpdater.setFeedURL({ provider: 'generic', url: feed })
  }

  // 原始事实转发：error 事件不改写 state（store 按失败时所处原始态派生 UX 态）。
  // checking 阶段抑制广播——check 失败由 checkForUpdates 返回值承载，
  // 防止 auto check 失败后渲染层重绑 refresh 再派生出错误。
  autoUpdater.on('error', (error) => {
    const msg = friendlyUpdateError(error)
    if (lastStatus.state === 'checking') {
      lastStatus.error = msg
      return
    }
    lastStatus.error = msg
    send('update:error', { ...lastStatus })
  })

  autoUpdater.on('update-available', (info) => {
    releaseInfo = info
    lastStatus = {
      ...lastStatus,
      state: 'available',
      latestVersion: info && info.version ? String(info.version) : lastStatus.latestVersion,
      releaseNotes: releaseNotesText(info && info.releaseNotes),
      error: '',
    }
    send('update:available', { ...lastStatus })
  })

  autoUpdater.on('update-not-available', () => {
    lastStatus = { ...lastStatus, state: 'not-available', error: '' }
    send('update:not-available', { ...lastStatus })
  })

  autoUpdater.on('download-progress', (progress) => {
    lastStatus = {
      ...lastStatus,
      state: 'downloading',
      progress: Math.min(100, Math.max(0, Number(progress && progress.percent) || 0)),
      downloadedBytes: Number(progress && progress.transferred) || 0,
      totalBytes: (progress && Number(progress.total)) || null,
    }
    send('update:download-progress', { ...lastStatus })
  })

  autoUpdater.on('update-downloaded', (info) => {
    releaseInfo = info
    lastStatus = { ...lastStatus, state: 'downloaded', progress: 100 }
    send('update:downloaded', { ...lastStatus })
  })
}

export async function checkForUpdates() {
  const base = { ...lastStatus, currentVersion: lastStatus.currentVersion || app.getVersion() }
  if (isPortable()) {
    lastStatus = { ...base, state: 'error', error: '便携版不支持自动更新' }
    return { ok: false, portable: true, ...lastStatus }
  }
  if (!app.isPackaged && !process.env.ZPLAYER_UPDATE_FEED) {
    lastStatus = { ...base, state: 'error', error: '开发模式未配置 ZPLAYER_UPDATE_FEED' }
    return { ok: false, dev: true, ...lastStatus }
  }
  if (lastStatus.state === 'checking') return { ok: false, ...base }

  lastStatus = { ...base, state: 'checking', progress: 0, error: '' }
  send('update:checking', { ...lastStatus })
  try {
    const result = await autoUpdater.checkForUpdates()
    updateCheckResult = result
    const info = result && result.updateInfo
    const available = Boolean(result && result.isUpdateAvailable)
    lastStatus = {
      ...lastStatus,
      state: available ? 'available' : 'not-available',
      currentVersion: String(autoUpdater.currentVersion || app.getVersion() || ''),
      latestVersion: info && info.version ? String(info.version) : String(autoUpdater.currentVersion || ''),
      releaseNotes: releaseNotesText(info && info.releaseNotes),
      error: '',
    }
    send(available ? 'update:available' : 'update:not-available', { ...lastStatus })
    return { ok: true, available, ...lastStatus }
  } catch (err) {
    // check 失败回到 idle 且不广播：可见性由调用方（store）按 manual/auto 分流，
    // 广播会让 auto 检查失败也弹错误（AC3）
    lastStatus = {
      ...base,
      state: 'idle',
      error: friendlyUpdateError(err),
    }
    return { ok: false, ...lastStatus }
  }
}

export function startDownloadUpdate() {
  if (isPortable()) return { ok: false, error: '便携版不支持自动更新' }
  if (!(updateCheckResult && updateCheckResult.isUpdateAvailable) && !releaseInfo) {
    return { ok: false, error: '没有可用更新' }
  }
  lastStatus = { ...lastStatus, state: 'downloading', progress: 0 }
  send('update:download-progress', { ...lastStatus })
  try {
    const promise = autoUpdater.downloadUpdate(updateCheckResult && updateCheckResult.cancellationToken)
    if (promise && typeof promise.catch === 'function') {
      promise.catch((err) => {
        if (!err || (err.message && err.message === 'cancelled')) return
        lastStatus = { ...lastStatus, error: err.message || String(err) }
        send('update:error', { ...lastStatus })
      })
    }
    return { ok: true, ...lastStatus }
  } catch (err) {
    lastStatus = { ...lastStatus, error: err && err.message ? err.message : String(err) }
    send('update:error', { ...lastStatus })
    return { ok: false, ...lastStatus }
  }
}

export function cancelDownloadUpdate() {
  try {
    if (updateCheckResult && updateCheckResult.cancellationToken) {
      updateCheckResult.cancellationToken.cancel()
    }
  } catch {}
  if (lastStatus.state === 'downloading') {
    lastStatus = { ...lastStatus, state: 'available', progress: 0 }
  }
  return { ok: true, ...lastStatus }
}

export function installUpdate() {
  if (isPortable()) return { ok: false, error: '便携版不支持自动更新' }
  if (lastStatus.state !== 'downloaded') return { ok: false, error: '更新尚未下载完成' }
  setImmediate(() => autoUpdater.quitAndInstall(true, true))
  return { ok: true }
}

export function getUpdateStatus() {
  return {
    ...lastStatus,
    portable: isPortable(),
    currentVersion: lastStatus.currentVersion || app.getVersion(),
  }
}
