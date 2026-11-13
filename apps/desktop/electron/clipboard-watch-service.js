// clipboard-watch-service —— 剪贴板磁力监听（迅雷式：复制 magnet 链接自动通知渲染层弹添加窗）。
// 从 main.js 收编成 service（C15，照 pan-service/ipc-fetch-service 惯例）。
//
// 隐私边界：只匹配以 magnet:? 开头的剪贴板文本且 parseMagnetUri 校验通过才动作，
// 其余剪贴板内容不解析不存储；链接只在内存比对，永不落盘。
// 去重语义（无剪贴板序号 API，只能按内容判变化）：
// - 剪贴板内容没变 → 不重复触发（lastClipboardText）
// - 弹窗被取消 → dismissedClipboardMagnet 锁住该链接，剪贴板换成任何别的内容即解锁；
//   防的是「取消 → 内容没变 → 1.5s 后再弹」的死循环
// - 已添加过的 infoHash → 照发事件但带 alreadyAdded，渲染层给「已在任务中」提示而非沉默
import { ipcMain, clipboard } from 'electron'
import { parseMagnetUri } from './torrent-service.js'

const CLIPBOARD_POLL_MS = 1500
const MAGNET_MAX_LENGTH = 4096

let clipboardWatchEnabled = true
let lastClipboardText = ''
let dismissedClipboardMagnet = ''
let started = false

/**
 * 轮询决策纯函数（text 已确认 != lastText，调用方负责更新 lastText）。
 * state.dismissedMagnet 只读；返回值带新的 dismissedMagnet 状态。
 */
export function evaluateClipboardText(text, state = {}) {
  const dismissed = state.dismissedMagnet ?? ''
  const trimmed = String(text || '').trim()
  if (!trimmed.startsWith('magnet:?') || trimmed.length > MAGNET_MAX_LENGTH) {
    // 换成了非 magnet 内容：同样解除取消锁（承诺是「剪贴板换了任何内容即解锁」）
    return { kind: 'non-magnet', dismissedMagnet: '' }
  }
  if (trimmed === dismissed) {
    // 内容没变且被取消锁住：不动作、锁保持
    return { kind: 'dismissed', dismissedMagnet: dismissed }
  }
  // 剪贴板换了新内容：解除取消锁
  let infoHash = ''
  try { infoHash = parseMagnetUri(trimmed).infoHash } catch { return { kind: 'invalid', dismissedMagnet: '' } }
  return { kind: 'magnet', magnetURI: trimmed, infoHash, dismissedMagnet: '' }
}

/** IPC 开关与取消锁 rearm（main.js 顶层调用一次）。 */
export function registerClipboardWatchService({ getMainWindow, broadcastTorrentEvent, hasTorrentTask }) {
  ipcMain.handle('zplayer:torrent:set-clipboard-watch', async (_event, { enabled }) => {
    clipboardWatchEnabled = enabled !== false
    // 重新开启时清掉上次快照，让当前剪贴板立刻参与一次检测
    lastClipboardText = ''
    return true
  })
  // 渲染层关掉弹窗且没添加时回调：解除「取消锁」需要它（用户下次复制别的再复制回来要能再弹）
  ipcMain.handle('zplayer:torrent:clipboard-rearm', async (_event, { magnetURI }) => {
    const uri = String(magnetURI || '')
    if (uri) dismissedClipboardMagnet = uri
    lastClipboardText = ''
    return true
  })
}

/** app.ready 后调用（electron clipboard 只在 ready 后可用）。幂等。 */
// 依赖经参数传入（getMainWindow/broadcastTorrentEvent/hasTorrentTask 是
// registerClipboardWatchService 的解构参数，模块级兄弟函数拿不到——
// 旧版裸引用 getMainWindow 在轮询命中 magnet 时必然抛 ReferenceError，
// 主进程未捕获异常直接弹「A JavaScript error occurred」崩溃框）。
export function startMagnetClipboardWatch({ getMainWindow, broadcastTorrentEvent, hasTorrentTask }) {
  if (started) return
  started = true
  setInterval(() => {
    if (!clipboardWatchEnabled) return
    let text = ''
    try { text = clipboard.readText() || '' } catch { return }
    if (!text || text === lastClipboardText) return
    lastClipboardText = text
    const verdict = evaluateClipboardText(text, { dismissedMagnet: dismissedClipboardMagnet })
    dismissedClipboardMagnet = verdict.dismissedMagnet ?? dismissedClipboardMagnet
    if (verdict.kind !== 'magnet') return
    // 未聚焦也照发：渲染层常驻打开弹窗，用户回到窗口即见；任务栏闪灯吸引注意
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      if (!win.isFocused()) { try { win.flashFrame(true) } catch { /* noop */ } }
      broadcastTorrentEvent({ type: 'clipboard-magnet', magnetURI: verdict.magnetURI, alreadyAdded: hasTorrentTask(verdict.infoHash) })
    }
  }, CLIPBOARD_POLL_MS)
}
