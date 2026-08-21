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
  previous: 'MediaPrevious',
  next: 'MediaNext',
  volumeUp: 'Alt+ArrowUp',
  volumeDown: 'Alt+ArrowDown',
  togglePlayer: 'Alt+L',
}

let getWindow = () => null
let config = { ...DEFAULT_GLOBAL_SHORTCUTS }
const registeredAccelerators = new Set()

function shortcutsFile() {
  return path.join(app.getPath('userData'), 'global-shortcuts.json')
}

function sanitizeConfig(input) {
  const enabled = input?.enabled !== false
  const next = { enabled }
  for (const action of SHORTCUT_ACTIONS) {
    const raw = String(input?.[action] || DEFAULT_GLOBAL_SHORTCUTS[action]).trim()
    next[action] = raw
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

function registerAll(next) {
  unregisterAllManaged()
  if (!next.enabled) return
  for (const action of SHORTCUT_ACTIONS) {
    const accelerator = next[action]
    if (!accelerator) continue
    const ok = globalShortcut.register(accelerator, () => sendAction(action))
    if (!ok || !globalShortcut.isRegistered(accelerator)) {
      throw new Error(`快捷键注册失败：${accelerator}`)
    }
    registeredAccelerators.add(accelerator)
  }
}

export function initGlobalShortcuts(winProvider) {
  if (winProvider) getWindow = winProvider
  return (async () => {
    try {
      const raw = await fsp.readFile(shortcutsFile(), 'utf8')
      config = sanitizeConfig(JSON.parse(raw))
    }
    catch {
      config = { ...DEFAULT_GLOBAL_SHORTCUTS }
    }
    try {
      registerAll(config)
    }
    catch (err) {
      console.warn('[shortcuts] initial registration failed:', err.message)
    }
    return { ...config }
  })()
}

export function getGlobalShortcuts() {
  return { ...config }
}

export async function setGlobalShortcuts(input) {
  const next = sanitizeConfig(input)
  const previous = config
  try {
    registerAll(next)
  }
  catch (err) {
    unregisterAllManaged()
    try { registerAll(previous) } catch {}
    return { ok: false, error: err.message, config: { ...config } }
  }

  config = next
  try {
    await fsp.writeFile(shortcutsFile(), JSON.stringify(config, null, 2), 'utf8')
  }
  catch (err) {
    console.warn('[shortcuts] persist failed:', err.message)
  }
  return { ok: true, config: { ...config } }
}
