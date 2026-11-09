// ========== 视频缓存协议 + IPC 服务（N6 拆自 main.js，2026-10-25） ==========
// 渲染层无 Node fs 权限，全部文件 IO / 下载 / 磁盘信息走这里的 zplayer-cache:* IPC；
// zplayer-cache:// 协议把本地缓存文件以流式 Response 提供给渲染层（Range 支持 HLS/seek）。
// 路径守卫 / 扫描 / 导出 / Range 解析的纯逻辑在 cache-fs.js（可直测）；
// 下载走 cache-downloader.js，mp4 remux 走 cache-export-mp4.js。
// 生命周期照 pan-service 惯例：main.js 只留薄注册（scheme 特权在模块顶层、
// 协议 handle 在 app ready、IPC 在模块加载段——时序与拆分前逐点一致）。
import { app, ipcMain, protocol, shell } from 'electron'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createCachePathResolver, scanCacheMetas, exportCacheScope, parseRangeHeader, CACHE_EXPORT_SCOPES } from './cache-fs.js'
import { downloadWithFetch, cancelActiveDownload } from './cache-downloader.js'
import { listMp4Exportables, exportManifestToMp4, cancelMp4Export } from './cache-export-mp4.js'

/**
 * 注册 zplayer-cache:// 为特权协议。**必须在 app ready 之前调用**（模块顶层），
 * 否则渲染层 <video>/<img>/fetch 无法访问（secure + stream 让 HLS 分片与 seek 可用）。
 */
export function registerCacheSchemePrivileges() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'zplayer-cache',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: true,
      },
    },
  ])
}

function cacheRootDir() {
  return path.join(app.getPath('userData'), 'zplayer-cache')
}

/** 逻辑路径 → 绝对路径（目录穿越守卫在 cache-fs.createCachePathResolver，单测直锁）。 */
function resolveCachePath(logicalPath) {
  return createCachePathResolver(cacheRootDir())(logicalPath)
}

async function ensureCacheParent(abs) {
  await fsp.mkdir(path.dirname(abs), { recursive: true })
}

// ─────────────────────────── zplayer-cache:// 协议 ───────────────────────────

const CACHE_MIME = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

function mimeFromPath(p) {
  return CACHE_MIME[path.extname(p).toLowerCase()] || 'application/octet-stream'
}

async function handleCacheProtocol(request) {
  try {
    const url = new URL(request.url)
    if (url.hostname !== 'local') return new Response('Not found', { status: 404 })
    const logical = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    const abs = resolveCachePath(logical)
    const stat = await fsp.stat(abs)
    if (!stat.isFile()) return new Response('Not found', { status: 404 })

    const headers = {
      'content-type': mimeFromPath(abs),
      'accept-ranges': 'bytes',
      'access-control-allow-origin': '*',
    }
    const range = request.headers.get('range')
    const parsed = range ? parseRangeHeader(range, stat.size) : null
    if (parsed) {
      headers['content-range'] = `bytes ${parsed.start}-${parsed.end}/${stat.size}`
      headers['content-length'] = String(parsed.end - parsed.start + 1)
      return new Response(
        Readable.toWeb(fs.createReadStream(abs, { start: parsed.start, end: parsed.end })),
        { status: 206, headers },
      )
    }

    headers['content-length'] = String(stat.size)
    return new Response(Readable.toWeb(fs.createReadStream(abs)), { status: 200, headers })
  }
  catch {
    return new Response('Not found', { status: 404 })
  }
}

/** 注册协议 handler（app ready 之后调用一次）。 */
export function registerCacheProtocol() {
  protocol.handle('zplayer-cache', handleCacheProtocol)
}

// ─────────────────────────── zplayer-cache:* IPC ───────────────────────────
// 对话框包装（showOpenDialogSafe / showSaveDialogSafe）在 main.js 定义（带父窗口归属），
// 经 registerCacheIpc 参数注入——本模块不 import main.js（防环）。

/**
 * 注册全部 zplayer-cache:* IPC（16 个 handler，模块加载段调用一次，时序与拆分前一致）。
 * @param {{ showOpenDialogSafe: Function, showSaveDialogSafe: Function }} deps
 */
export function registerCacheIpc({ showOpenDialogSafe, showSaveDialogSafe }) {
  // 打开缓存目录到系统文件管理器。logicalPath 为相对 cacheRoot 的逻辑路径。
  // is_dir 门（red team 继承-1，安全项，与 Tauri 壳同批修防漂）：只放行目录——文件路径
  // （渲染层先写 x.bat/x.url 再调 open-path）会被 shell.openPath 交给系统默认处理程序
  // = OS 执行链。mkdir 后 stat：目录已存在/新建成功 → 放行；文件（mkdir 失败被吞）→ 拒绝。
  ipcMain.handle('zplayer-cache:open-path', async (_e, { path: p }) => {
    const abs = resolveCachePath(p)
    await fsp.mkdir(abs, { recursive: true }).catch(() => {})
    const stat = await fsp.stat(abs).catch(() => null)
    if (!stat || !stat.isDirectory()) return '仅支持打开缓存目录'
    const result = await shell.openPath(abs)
    return result || ''
  })

  // 导出缓存到用户选择的外部目录：先确认缓存存在再弹选框（拆分前同序），
  // 边界校验 + staging 复制在 cache-fs.exportCacheScope（单测直锁）。
  ipcMain.handle('zplayer-cache:export', async (_e, { scope = 'all' }) => {
    const exportScope = CACHE_EXPORT_SCOPES[scope] || CACHE_EXPORT_SCOPES.all
    const source = resolveCachePath(exportScope.subdir ? `zplayer-cache/${exportScope.subdir}` : 'zplayer-cache')
    const sourceStat = await fsp.stat(source).catch(() => null)
    if (!sourceStat) throw new Error('缓存不存在')

    const picked = await showOpenDialogSafe({
      title: '选择缓存导出目录',
      defaultPath: app.getPath('downloads'),
      properties: ['openDirectory', 'createDirectory'],
    })
    if (picked.canceled || !picked.filePaths?.[0]) return { canceled: true }

    const target = await exportCacheScope({ root: cacheRootDir(), scope, destinationRoot: picked.filePaths[0] })
    return { canceled: false, target }
  })

  ipcMain.handle('zplayer-cache:ensure-dir', async (_e, { path: p }) => {
    await fsp.mkdir(resolveCachePath(p), { recursive: true })
  })

  ipcMain.handle('zplayer-cache:write-text', async (_e, { path: p, content }) => {
    const abs = resolveCachePath(p)
    await ensureCacheParent(abs)
    // 原子写(2026-09 审计 3.8):直接 writeFile 写一半崩溃会留截断 JSON(_meta.json 损坏
    // → scan-metas 跳过 → 该剧集目录变孤儿占盘)。tmp + rename 保证可见即完整。
    const tmp = `${abs}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    try {
      await fsp.writeFile(tmp, String(content ?? ''), 'utf8')
      await fsp.rename(tmp, abs)
    }
    catch (e) {
      await fsp.rm(tmp, { force: true }).catch(() => {})
      throw e
    }
  })

  ipcMain.handle('zplayer-cache:read-text', async (_e, { path: p }) => {
    try {
      return await fsp.readFile(resolveCachePath(p), 'utf8')
    }
    catch {
      return null
    }
  })

  ipcMain.handle('zplayer-cache:exists', async (_e, { path: p }) => {
    try {
      await fsp.stat(resolveCachePath(p))
      return true
    }
    catch {
      return false
    }
  })

  ipcMain.handle('zplayer-cache:list-dir', async (_e, { path: p }) => {
    try {
      const entries = await fsp.readdir(resolveCachePath(p), { withFileTypes: true })
      return entries.map(e => e.name)
    }
    catch {
      return []
    }
  })

  ipcMain.handle('zplayer-cache:remove-dir', async (_e, { path: p }) => {
    await fsp.rm(resolveCachePath(p), { recursive: true, force: true })
  })

  ipcMain.handle('zplayer-cache:move', async (_e, { from, to }) => {
    const fromAbs = resolveCachePath(from)
    const toAbs = resolveCachePath(to)
    await ensureCacheParent(toAbs)
    try {
      await fsp.rename(fromAbs, toAbs)
    }
    catch {
      await fsp.cp(fromAbs, toAbs, { recursive: true, force: true })
      await fsp.rm(fromAbs, { recursive: true, force: true })
    }
  })

  ipcMain.handle('zplayer-cache:download', async (_e, opts) => {
    const { url, path: p, timeout = 30000, token = '', keepPart = false } = opts || {}
    if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('下载 URL 仅支持 http/https')
    // 私网/环回地址拒绝（SSRF 防护，2026-09-29 Mimosa）：缓存下载面向公网 CDN，
    // 局域网资源不走此通道
    try {
      const host = new URL(url).hostname
      if (/^(localhost|127\.|0\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|\[fc|\[fd)/i.test(host)) {
        throw new Error('下载 URL 不允许指向内网地址')
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes('内网')) throw e
      throw new Error('下载 URL 非法')
    }
    const abs = resolveCachePath(p)
    await ensureCacheParent(abs)
    return downloadWithFetch(url, abs, token || `dl-${Date.now()}-${Math.random().toString(36).slice(2)}`, timeout, _e.sender, keepPart)
  })

  ipcMain.handle('zplayer-cache:cancel-download', (_e, { token }) => {
    cancelActiveDownload(token)
  })

  ipcMain.handle('zplayer-cache:disk-info', async () => {
    try {
      const root = cacheRootDir()
      await fsp.mkdir(root, { recursive: true })
      const stats = await fsp.statfs(root)
      return {
        total: stats.blocks * stats.bsize,
        free: stats.bavail * stats.bsize,
      }
    }
    catch {
      return { total: 0, free: 0 }
    }
  })

  ipcMain.handle('zplayer-cache:scan-metas', async (_e, { path: p, excludeDirs }) => {
    return scanCacheMetas(resolveCachePath(p || 'zplayer-cache'), excludeDirs)
  })

  // ── 缓存视频导出 mp4（ffmpeg-static remux）──
  ipcMain.handle('zplayer-cache:mp4:list', async () => {
    try {
      return { ok: true, items: await listMp4Exportables(resolveCachePath('zplayer-cache')) }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('zplayer-cache:mp4:export', async (e, { manifestAbs, outName }) => {
    try {
      if (typeof manifestAbs !== 'string' || !manifestAbs.includes('manifest.m3u8')) {
        return { ok: false, error: 'manifest 路径非法' }
      }
      // 输出位置：系统保存对话框（默认文件名按 剧-集 预填）
      const suggested = `${(outName || 'export').replace(/[\\/:*?"<>|]+/g, '_')}.mp4`
      const save = await showSaveDialogSafe({
        title: '导出 mp4',
        defaultPath: path.join(app.getPath('videos'), suggested),
        filters: [{ name: 'MP4', extensions: ['mp4'] }],
      })
      if (save.canceled || !save.filePath) return { ok: true, canceled: true }
      // 立即返回 exportId（渲染层据此映射进度）；完成/失败经 zplayer-cache:mp4:done 推送
      // ——若 handle await 整个 promise，exportId 要到导出结束才可得，进度映射无从建立
      const { exportId, promise } = exportManifestToMp4({ manifestAbs, outPath: save.filePath }, e.sender)
      promise
        .then(out => e.sender.send('zplayer-cache:mp4:done', { exportId, ok: true, outPath: out }))
        .catch(err => e.sender.send('zplayer-cache:mp4:done', { exportId, ok: false, error: err.message }))
      return { ok: true, exportId }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('zplayer-cache:mp4:cancel', (_e, exportId) => ({ ok: cancelMp4Export(exportId) }))
}
