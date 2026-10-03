// pet-bridge-service —— 桌面宠物桥 IPC（C15 表驱动收编）。
// 宠物窗口请求主窗口渲染进程执行 window.__petBridge.<method>（搜索 / 详情跳转 / 直接播放）。
// 原 main.js 有 8 个 ~95% 相似的 handler 复制粘贴（仅方法名/参数序列化/返回形态不同），
// 收编为 BRIDGE_CALLS 表 + 通用 runner；新增桥接方法 = 表里加一行，勿再复制 handler。
//
// 三种返回形态：
//   search —— 结果恒为数组（空参/bridge 未就绪/异常 → []）
//   fire   —— 打开详情类，无返回值（show+focus 主窗口后执行）
//   bool   —— playMusic，恒为 boolean（result === true）
import { ipcMain } from 'electron'

const BRIDGE_CALLS = [
  { channel: 'pet-window:search-movie', method: 'searchMovie', kind: 'search' },
  { channel: 'pet-window:search-novel', method: 'searchNovel', kind: 'search' },
  { channel: 'pet-window:search-comic', method: 'searchComic', kind: 'search' },
  { channel: 'pet-window:search-music', method: 'searchMusic', kind: 'search' },
  { channel: 'pet-window:open-detail', method: 'openDetail', kind: 'fire', showMain: true, argOf: p => { const id = p && (p.id || p); return id ? String(id) : '' } },
  { channel: 'pet-window:open-novel-detail', method: 'openNovelDetail', kind: 'fire', showMain: true, argOf: p => (p && p.site && p.bookId) ? p : null },
  { channel: 'pet-window:open-comic-detail', method: 'openComicDetail', kind: 'fire', showMain: true, argOf: p => (p && p.site && p.bookId) ? p : null },
  { channel: 'pet-window:play-music', method: 'playMusic', kind: 'bool', showMain: true, argOf: s => (s && s.id) ? s : null },
]

function fallbackFor(kind) {
  return kind === 'search' ? [] : kind === 'bool' ? false : undefined
}

/** bridge 未就绪时的占位表达式（search 类走 __error 语义，open 类直接 null）。 */
function notReadyExpr(kind) {
  return kind === 'search' || kind === 'bool'
    ? 'Promise.resolve({ __error: "bridge-not-ready" })'
    : 'null'
}

async function runBridgeCall(call, payload, ctx) {
  try {
    const win = await ctx.ensureMainWindow()
    if (!win) return fallbackFor(call.kind)
    if (call.showMain) {
      win.show()
      win.focus()
    }
    const arg = call.argOf ? call.argOf(payload) : payload
    if (!arg || arg === '') return fallbackFor(call.kind)
    const result = await win.webContents.executeJavaScript(
      `window.__petBridge ? window.__petBridge.${call.method}(${JSON.stringify(arg)}) : ${notReadyExpr(call.kind)}`,
      true,
    )
    if (call.kind === 'search') {
      if (result && result.__error) return []
      return Array.isArray(result) ? result : []
    }
    if (call.kind === 'bool') {
      if (result && result.__error) return false
      return result === true
    }
    return undefined
  }
  catch (err) {
    console.warn(`[main] pet ${call.channel.replace('pet-window:', '')} failed:`, err)
    return fallbackFor(call.kind)
  }
}

/** 注册全部宠物桥 IPC（main.js 顶层调用一次）。 */
export function registerPetBridgeService({ ensureMainWindow }) {
  const ctx = { ensureMainWindow }
  for (const call of BRIDGE_CALLS) {
    ipcMain.handle(call.channel, (_event, payload) => runBridgeCall(call, payload, ctx))
  }
}
