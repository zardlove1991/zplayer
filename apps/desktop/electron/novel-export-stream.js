// apps/desktop/electron/novel-export-stream.js
// 小说流式导出 —— 主进程文件句柄管理。
//
// 与旧「整本 base64 一次性写」通道（zplayer-novel:save-*，已随本模块下线）的区别：
// 渲染层先弹另存为拿到目标路径，再边抓章节边推字节，主进程只负责
// 「开句柄 → 追加（含统计行原位回填 patch）→ 收尾关闭」。
// 收益：整本不再驻留内存、中途取消保留可打开的半截文件、IPC 无大载荷。
//
// 通道全部挂在 'zplayer-novel:' 前缀下（preload invoke 白名单已放行，零 preload 改动）。
// 字节走 Electron 结构化克隆的 Uint8Array（逐章几十 KB，无需 base64）。
//
// 泄漏防护四道：
//   1. handleId 为随机 UUID，close 后再写直接拒绝；
//   2. 每 handle 一条 promise 链串行化写入，写失败（磁盘满等）即标记 broken；
//   3. 空闲 TTL 兜底（默认 10 分钟无写入强制关闭，文件保留）；
//   4. before-quit 时 closeAllNovelExportHandles() 兜底清全部句柄。

import fsp from 'node:fs/promises'
import crypto from 'node:crypto'
import path from 'node:path'

/** handleId → { fh, filePath, pos, senderId, chain, broken, lastWriteAt } */
const activeHandles = new Map()

const IDLE_TTL_MS = 10 * 60 * 1000
const SWEEP_INTERVAL_MS = 60 * 1000

export const NOVEL_EXPORT_CHANNELS = {
  begin: 'zplayer-novel:export-begin',
  write: 'zplayer-novel:export-write',
  patch: 'zplayer-novel:export-patch',
  close: 'zplayer-novel:export-close',
}

const FORMAT_META = {
  txt: { ext: '.txt', title: '导出小说为 TXT', filters: [{ name: 'TXT 文本', extensions: ['txt'] }] },
  'txt-gbk': { ext: '.txt', title: '导出小说为 TXT(GBK)', filters: [{ name: 'TXT 文本', extensions: ['txt'] }] },
  epub: { ext: '.epub', title: '导出小说为 EPUB', filters: [{ name: 'EPUB 电子书', extensions: ['epub'] }] },
  html: { ext: '.html', title: '导出小说为 HTML', filters: [{ name: 'HTML 网页', extensions: ['html'] }] },
}

function sanitizeBase(name) {
  return String(name || 'novel').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) || 'novel'
}

/**
 * 拼另存为默认文件名。渲染层传来的 defaultName 已带扩展名（writer.fileName），
 * 必须先剥掉当前格式的扩展名再追加一次，否则出现「书名.txt.txt」双扩展名。
 */
function defaultFileName(defaultName, ext) {
  const stripped = String(defaultName || 'novel').replace(new RegExp(`\\${ext}$`, 'i'), '')
  return sanitizeBase(stripped) + ext
}

function getEntry(handle, event) {
  const entry = activeHandles.get(String(handle || ''))
  if (!entry) throw new Error('导出会话已失效')
  if (entry.senderId !== event.sender.id) throw new Error('导出会话不属于当前窗口')
  return entry
}

/** 在 handle 自己的 promise 链上串行执行一次写操作；失败标记 broken（后续写快速失败）并抛给本次调用方 */
function enqueueWrite(entry, op) {
  const run = entry.chain.then(async () => {
    if (entry.broken) throw new Error('导出会话已失效')
    try {
      return await op()
    }
    catch (e) {
      // 磁盘满 / EACCES 等：句柄不再可用，标记后拒绝后续写入（close 由渲染层或 TTL 兜底）
      entry.broken = true
      throw e
    }
  })
  entry.chain = run.then(() => {}, () => {})
  return run
}

async function closeEntry(entry) {
  activeHandles.delete(entry.handleId)
  try { await entry.fh.close() } catch { /* 句柄可能已被 TTL/quit 关闭 */ }
}

/**
 * 注册流式导出 IPC。deps 注入便于单测：
 *   showSaveDialog(options) → { canceled, filePath }
 *   defaultDir() → 另存为默认目录（生产传 app.getPath('documents')）
 */
export function registerNovelExportStreamHandlers(ipcMain, deps) {
  const { showSaveDialog, defaultDir } = deps

  ipcMain.handle(NOVEL_EXPORT_CHANNELS.begin, async (event, opts) => {
    const format = FORMAT_META[String(opts?.format || '')]
    if (!format) throw new Error('不支持的导出格式')
    const picked = await showSaveDialog({
      title: format.title,
      defaultPath: path.join(defaultDir(), defaultFileName(opts?.defaultName, format.ext)),
      filters: format.filters,
    })
    if (picked.canceled || !picked.filePath) return { canceled: true }

    // 'w' 截断旧文件：同一目标重新导出总是从零开始
    const fh = await fsp.open(picked.filePath, 'w')
    const handleId = `nex-${crypto.randomUUID()}`
    activeHandles.set(handleId, {
      handleId,
      fh,
      filePath: picked.filePath,
      pos: 0,
      senderId: event.sender.id,
      chain: Promise.resolve(),
      broken: false,
      lastWriteAt: Date.now(),
    })
    ensureSweep()
    return { canceled: false, handle: handleId, filePath: picked.filePath }
  })

  ipcMain.handle(NOVEL_EXPORT_CHANNELS.write, async (event, { handle, chunk }) => {
    const entry = getEntry(handle, event)
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(0)
    if (!bytes.length) throw new Error('写入内容为空')
    await enqueueWrite(entry, async () => {
      const { bytesWritten } = await entry.fh.write(bytes, 0, bytes.byteLength, entry.pos)
      entry.pos += bytesWritten
      entry.lastWriteAt = Date.now()
      return { written: bytesWritten }
    })
    return { written: bytes.byteLength }
  })

  // 统计行原位回填：写 offset 处但不推进 pos（占位与回填等宽，不挪动后续字节）。
  // offset 钳制在已写范围内，防被注入的渲染层造稀疏洞巨占磁盘。
  ipcMain.handle(NOVEL_EXPORT_CHANNELS.patch, async (event, { handle, offset, chunk }) => {
    const entry = getEntry(handle, event)
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(0)
    if (!bytes.length) throw new Error('写入内容为空')
    const at = Number(offset)
    if (!Number.isInteger(at) || at < 0 || at > entry.pos) throw new Error('回填位置非法')
    await enqueueWrite(entry, async () => {
      await entry.fh.write(bytes, 0, bytes.byteLength, at)
      entry.lastWriteAt = Date.now()
    })
    return { written: bytes.byteLength }
  })

  ipcMain.handle(NOVEL_EXPORT_CHANNELS.close, async (event, { handle }) => {
    const entry = getEntry(handle, event)
    const { filePath, pos } = entry
    await closeEntry(entry)
    return { filePath, bytes: pos }
  })
}

let sweepTimer = null
function ensureSweep() {
  if (sweepTimer) return
  sweepTimer = setInterval(() => {
    const now = Date.now()
    for (const entry of Array.from(activeHandles.values())) {
      if (now - entry.lastWriteAt > IDLE_TTL_MS) {
        console.warn('[novel-export-stream] idle handle force closed:', entry.filePath)
        void closeEntry(entry)
      }
    }
  }, SWEEP_INTERVAL_MS)
  if (sweepTimer.unref) sweepTimer.unref()
}

/** before-quit 兜底：关闭全部句柄（文件保留已写部分） */
export async function closeAllNovelExportHandles() {
  const entries = Array.from(activeHandles.values())
  await Promise.allSettled(entries.map(e => closeEntry(e)))
}

/** 测试/诊断用：当前存活的句柄数 */
export function activeNovelExportCount() {
  return activeHandles.size
}
