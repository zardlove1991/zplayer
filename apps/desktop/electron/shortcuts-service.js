// ========== 可配置全局媒体快捷键 ==========
// Boss Key 仍由 main.js 独立注册；本服务只管理媒体快捷键，避免 unregisterAll 误清其它全局键。
import { app, globalShortcut } from 'electron'
import fsp from 'fs/promises'
import path from 'path'

export const SHORTCUT_ACTIONS = [
  'playPause',
  'previous',
  'next',
  'volumeUp',
  'volumeDown',
  'togglePlayer',
]

export const DEFAULT_GLOBAL_SHORTCUTS = {
  enabled: true,
  playPause: 'MediaPlayPause',
  previous: 'MediaPreviousTrack',
  next: 'MediaNextTrack',
  volumeUp: 'Alt+ArrowUp',
  volumeDown: 'Alt+ArrowDown',
  togglePlayer: 'Alt+L',
}

// 旧版本曾使用非 Electron 键名；读取旧配置时自动迁移。
const LEGACY_ACCELERATORS = new Map([
  ['MediaPrevious', 'MediaPreviousTrack'],
  ['MediaNext', 'MediaNextTrack'],
])

let getWindow = () => null
let config = { ...DEFAULT_GLOBAL_SHORTCUTS }
const registeredAccelerators = new Set()
let status = {}
let readyPromise = null

function shortcutsFile() {
  return path.join(app.getPath('userData'), 'global-shortcuts.json')
}

function sanitizeConfig(input) {
  const enabled = input?.enabled !== false
  const next = { enabled }
  for (const action of SHORTCUT_ACTIONS) {
    const raw = String(input?.[action] || DEFAULT_GLOBAL_SHORTCUTS[action]).trim()
    next[action] = LEGACY_ACCELERATORS.get(raw) || raw
  }
  const accelerators = SHORTCUT_ACTIONS.map(action => next[action]).filter(Boolean)
  if (new Set(accelerators).size !== accelerators.length) {
    throw new Error('快捷键不能重复')
  }
  return next
}

function unregisterAllManaged() {
  for (const accelerator of registeredAccelerators) {
    try { globalShortcut.unregister(accelerator) } catch {}
  }
  registeredAccelerators.clear()
}

function sendAction(action) {
  const win = getWindow()
  if (!win || win.isDestroyed()) return
  if (action === 'togglePlayer') {
    win.show()
    win.focus()
  }
  win.webContents.send('global-shortcut:action', { action })
}

function registrationStatus() {
  const next = {}
  for (const action of SHORTCUT_ACTIONS) {
    if (!config.enabled) next[action] = 'disabled'
    else if (registeredAccelerators.has(config[action])) next[action] = 'registered'
    else next[action] = 'failed'
  }
  return next
}

function registerAvailable(next) {
  unregisterAllManaged()
  if (!next.enabled) return []
  const failures = []
  for (const action of SHORTCUT_ACTIONS) {
    const accelerator = next[action]
    if (!accelerator) continue
    let ok = false
    try {
      ok = globalShortcut.register(accelerator, () => sendAction(action))
    }
    catch {
      ok = false
    }
    if (!ok || !globalShortcut.isRegistered(accelerator)) {
      failures.push(accelerator)
      continue
    }
    registeredAccelerators.add(accelerator)
  }
  return failures
}

function registerAll(next) {
  const failures = registerAvailable(next)
  if (failures.length) {
    throw new Error(`快捷键注册失败：${failures.join('、')}`)
  }
}

export function initGlobalShortcuts(winProvider) {
  if (winProvider) getWindow = winProvider
  readyPromise = (async () => {
    try {
      const raw = await fsp.readFile(shortcutsFile(), 'utf8')
      config = sanitizeConfig(JSON.parse(raw))
    }
    catch {
      config = { ...DEFAULT_GLOBAL_SHORTCUTS }
    }
    const failures = registerAvailable(config)
    if (failures.length) {
      console.warn('[shortcuts] initial registration partially failed:', failures.join('、'))
    }
    status = registrationStatus()
    return { ...config }
  })()
  return readyPromise
}

export function getGlobalShortcuts() {
  return Promise.resolve(readyPromise).then(() => ({
    config: { ...config },
    status: { ...status },
  }))
}

export async function setGlobalShortcuts(input) {
  await readyPromise
  const next = sanitizeConfig(input)
  const previous = config
  try {
    registerAll(next)
  }
  catch (err) {
    unregisterAllManaged()
    try { registerAll(previous) } catch {}
    status = registrationStatus()
    return { ok: false, error: err.message, config: { ...config }, status: { ...status } }
  }

  config = next
  status = registrationStatus()
  try {
    await fsp.writeFile(shortcutsFile(), JSON.stringify(config, null, 2), 'utf8')
  }
  catch (err) {
    console.warn('[shortcuts] persist failed:', err.message)
  }
  return { ok: true, config: { ...config }, status: { ...status } }
}
