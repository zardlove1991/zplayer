import { app, BrowserWindow, clipboard, dialog, ipcMain, protocol, safeStorage, session, Menu, Tray, nativeImage, screen } from 'electron'
import { globalShortcut } from 'electron'
import { shell } from 'electron'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { execFileSync, execFile } from 'node:child_process'
import {
  ensureTorrentService,
  addTorrent,
  hasTorrentTask,
  listTorrents,
  parseMagnetUri,
  pauseTorrent,
  resumeTorrent,
  removeTorrent,
  selectAndStream,
  setTorrentFileSelection,
  stopTorrentService,
  touchTorrent,
} from './torrent-service'
import { lookup as dnsLookup } from 'node:dns/promises'
import { createRequire } from 'module'
import { pipeline } from 'stream/promises'
import { Readable, Transform } from 'stream'
import { startWatchRoomServer, stopWatchRoomServer, getWatchRoomServerInfo } from './watch-room-server.js'
import { startTvboxServer, stopTvboxServer, getTvboxServerInfo, scanTvboxScripts } from './tvbox-server.js'
import { getTvPairingServerInfo, startTvPairingServer, stopTvPairingServer } from './tv-pairing-server.js'
import { ensurePanService, restartPanService, stopPanService, getPanServiceInfo } from './pan-service.js'
import { ensureDrpyGateway, stopDrpyGateway, getDrpyGatewayStatus } from './drpy-gateway.js'
import { allowLocalPaths, ensureLocalMediaService, stopLocalMediaService, VIDEO_EXTENSIONS } from './local-media-service.js'
import { registerWebDAVAccount, removeWebDAVAccount, stopWebDAVMediaService } from './webdav-media-service.js'
import { buildResourceHeaders, cancelActiveDownload, downloadWithFetch } from './cache-downloader.js'
import { listMp4Exportables, exportManifestToMp4, cancelMp4Export } from './cache-export-mp4.js'
import { searchDlnaDevices, fetchDlnaDeviceDesc, avTransportAction } from './dlna-service.js'
import { initAutoUpdater, checkForUpdates, startDownloadUpdate, cancelDownloadUpdate, installUpdate, getUpdateStatus } from './update-service.js'
import { registerNovelExportStreamHandlers, closeAllNovelExportHandles } from './novel-export-stream.js'
import { synthesizeEdgeTts } from './tts-service.js'
import { getGlobalShortcuts, initGlobalShortcuts, setGlobalShortcuts } from './shortcuts-service.js'

// 自定义缓存协议：zplayer-cache://local/<逻辑路径>。必须在 app ready 前注册特权，
// 否则渲染层 <video>/<img>/fetch 无法访问（secure + stream 让 HLS 分片与 seek 可用）。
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

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// vite-plugin-electron 在 dev 时注入 VITE_DEV_SERVER_URL；production 走 dist/index.html
const isDev = !!process.env.VITE_DEV_SERVER_URL

console.log('[main] isDev:', isDev, 'VITE_DEV_SERVER_URL:', process.env.VITE_DEV_SERVER_URL)

let mainWindow

// ========== 启动画面（首启加载动画）==========
// 主窗入口 chunk 4.85MB，Electron 解析执行完之前渲染进程画不出任何东西，而主窗是
// frame:false（连原生标题栏都没有）→ 首启就是一段空白窗口。用独立小窗 boot.html
// 盖住它：该页面与主包零依赖（只引 @zplayer/shared/particle 引擎），几 KB 就能先把
// 画面画出来，粒子从四周飞入聚成应用图标。
//
// 揭示时机 = 两个条件都满足：启动画面动画播完（页面经 'boot:done' 回话）
//           且 主窗 ready-to-show（主包解析 + 首帧绘制完成）。通常后者更晚，于是
// 启动画面多停一会儿（图标已落位 + 不确定进度条），而不是提前露出还没上色的主窗。
// 另有 SPLASH_MAX_MS 兜底：页面异常/加载失败也不能把主窗永远挡在门外。
// 8s 预算推导（渲染层编排上限见 src/boot/main.ts）：boot 页冷加载（慢盘+杀毒
// 扫描 ~3s）+ waitVisible 2s 兜底 + 收敛 0.95s + 交叉 0.42s ≈ 6.4s —— 旧值 6s
// 在冷启动上会拦腰掐断动画，恰好复现"随机看不到"。
const SPLASH_MAX_MS = 8000

let splashWindow = null
let mainReady = false      // 主窗 ready-to-show
let splashDone = false     // 启动画面回话
let bootRevealed = false   // 主窗已揭示（启动画面已收场）
let splashWatchdog = null

function createSplashWindow() {
  if (splashWindow && !splashWindow.isDestroyed()) return
  splashWindow = new BrowserWindow({
    width: 380,
    height: 380,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    // 与 boot.html 的 body 底色同色：页面首帧绘制之前窗口也不会闪白
    backgroundColor: '#04252a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  splashWindow.setAlwaysOnTop(true, 'floating')
  splashWindow.center()

  if (isDev) {
    splashWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}/boot.html`)
  }
  else {
    splashWindow.loadFile(path.join(__dirname, '../dist/boot.html'))
  }

  splashWindow.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.show()
  })
  splashWindow.on('closed', () => { splashWindow = null })
  // 页面加载失败（文件缺失 / CSP 拦截 / 脚本报错）也必须放行
  splashWindow.webContents.once('did-fail-load', (_e, code, desc) => {
    console.warn('[boot] splash load failed:', code, desc)
    splashDone = true
    tryRevealBoot()
  })

  splashWatchdog = setTimeout(() => forceRevealBoot('watchdog'), SPLASH_MAX_MS)
}

function tryRevealBoot() {
  if (bootRevealed) return
  if (!mainReady || !splashDone) return
  revealBoot()
}

/** 兜底放行：无论启动画面有没有回话，都要把主窗交出去 */
function forceRevealBoot(reason) {
  if (bootRevealed) return
  console.warn('[boot] force reveal:', reason)
  mainReady = true
  revealBoot()
}

function revealBoot() {
  if (bootRevealed) return
  bootRevealed = true
  if (splashWatchdog) {
    clearTimeout(splashWatchdog)
    splashWatchdog = null
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show()
    mainWindow.focus()
  }
  if (splashWindow && !splashWindow.isDestroyed()) {
    // destroy 而不是 close：close 会走 BrowserWindow 的 close 事件链，这里只想立刻收掉
    splashWindow.destroy()
  }
  splashWindow = null
}

ipcMain.handle('boot:done', () => {
  if (bootRevealed) return
  splashDone = true
  tryRevealBoot()
})

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    frame: false,                      // 无原生边框，配合自定义 TitleBar
    titleBarStyle: 'hidden',
    // 主窗先隐藏，等 ready-to-show 再到 revealBoot() 里显示：
    // 否则 4.85MB 单包解析期间会露出一块空白窗口（白底闪屏）
    show: false,
    // 与启动画面 / boot.html 同色，窗口出现瞬间不闪色差
    backgroundColor: '#04252a',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // .cjs 确保以 CommonJS 加载（package.json type:module + sandbox:true 要求 CJS）
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  // 首帧真正画出来才算"就绪"：这是启动画面判断何时可以收场的唯一依据
  mainWindow.once('ready-to-show', () => {
    mainReady = true
    if (bootRevealed) {
      // 启动画面早已收场（托盘/activate 重开主窗），直接显示
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show()
    } else {
      tryRevealBoot()
    }
  })

  // 主页面加载失败不能让应用永远停在启动画面上
  mainWindow.webContents.once('did-fail-load', (_e, code, desc) => {
    console.warn('[main] main window load failed:', code, desc)
    forceRevealBoot('main-did-fail-load')
  })

  // 剪贴板磁力触发过任务栏闪灯，聚焦即停
  mainWindow.on('focus', () => {
    try { mainWindow.flashFrame(false) } catch { /* noop */ }
  })

  // 渲染层 <a> 的中键/修饰键点击与 window.open 走同一管线：统一外抛到系统浏览器，
  // 不在应用内繁殖无地址栏裸子窗（新闻模块起首例；左键已由页面 @click.prevent 接管）
  mainWindow.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
    if (typeof popupUrl === 'string' && /^https?:\/\//i.test(popupUrl)) {
      shell.openExternal(popupUrl)
    }
    return { action: 'deny' }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
  // 主窗口关闭但桌面宠物仍在运行 → 提示常驻托盘
  mainWindow.on('close', () => {
    if (!isQuitting && tray) {
      try {
        tray.displayBalloon({ title: 'ZPlayer', content: '主窗口已关闭，Z宝 仍在桌面待命，可从托盘重新打开' })
      }
      catch {}
    }
  })

  // 最大化/还原状态同步到渲染进程
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window-maximized-change', true)
  })
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window-maximized-change', false)
  })
}

// dialog 的 parent 窗口兜底(2026-09 审计 3.9):应用可托盘常驻而主窗已关闭,
// 此时 mainWindow 为 null,直接传给 show*Dialog 会抛 TypeError。
// 优先聚焦窗,其次存活的主窗,都没有则用无 parent 的非模态形式。
function dialogParent() {
  const focused = BrowserWindow.getFocusedWindow()
  if (focused) return focused
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  return null
}

async function showSaveDialogSafe(options) {
  const parent = dialogParent()
  return parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options)
}

async function showOpenDialogSafe(options) {
  const parent = dialogParent()
  return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options)
}

// 确保主窗口存在且页面加载完成（桌面宠物复用主窗口搜索 / 路由时使用）
function ensureMainWindow() {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 15000)
    const done = () => {
      clearTimeout(timer)
      resolve(mainWindow && !mainWindow.isDestroyed() ? mainWindow : null)
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.webContents.isLoading()) { done(); return }
      mainWindow.webContents.once('did-finish-load', done)
      return
    }
    createWindow()
    mainWindow.webContents.once('did-finish-load', done)
  })
}

// ========== CORS 绕过 ==========
// H5 端用 Vite /__proxy/ 中间件绕 CORS；桌面端 Chromium 同样有 CORS 限制，
// 用 session.webRequest 给所有响应注入 Access-Control-Allow-Origin，
// 并对 Bilibili/夸克等需要验 Referer 的源注入对应头。
function setupCorsBypass() {
  const filter = { urls: ['<all_urls>'] }

  // 出站请求：按需注入 Referer / User-Agent
  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const headers = details.requestHeaders
    const url = details.url

    // Bilibili UGC 流 CDN 验 Referer
    if (url.includes('/upgcxcode/') || url.includes('bilivideo.com') || url.includes('bilivideo.cn') || url.includes('akamaized.net')) {
      headers['Referer'] = 'https://www.bilibili.com'
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
    }
    // B站 WBI key 拉取（/nav）：Chromium 跨域 fetch 强制注入 Origin（localhost / file://），
    // B站 WAF 对 GET /nav 带 Origin 返回 403（与 quark.cn 同理）。删掉 Origin 让请求像 Node fetch / curl。
    if (url.includes('api.bilibili.com/x/web-interface/nav')) {
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'origin') delete headers[k]
      }
    }
    // 夸克反爬
    if (url.includes('quark.cn')) {
      headers['Referer'] = 'https://vt.quark.cn/'
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
      // Chromium 跨域 fetch 强制带 Origin (localhost / file://)，夸克 Origin 白名单校验失败 → 302 跳 err.taobao.com。
      // 删掉 Origin 让服务端当作非浏览器请求（与 curl / Node fetch 行为一致）。
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'origin') delete headers[k]
      }
    }
    // 豆瓣图床 doubanio.com（用户头像）反盗链：Referer 必须是豆瓣域名，否则 418 (I'm a teapot)。
    // 与壁纸源相反——不能删 Referer，必须替换成豆瓣域名。
    if (url.includes('doubanio.com')) {
      headers['Referer'] = 'https://www.douban.com/'
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
    }

    // 壁纸 API 域名：lolicon / dmoe / imgapi 等校验 Referer，Electron 渲染层 localhost Referer → 403。
    // 在此统一删除 Referer，覆盖 fetch + CSS background-image 两种加载路径。
    const wallpaperHosts = ['api.lolicon.app', 'www.dmoe.cc', 'imgapi.cn', 'image.baidu.com', '.sinaimg.cn', '.zhimg.com', '.hdslb.com', '.duitang.com', '.bdstatic.com', '.bing.net', '.csdnimg.cn', '.qpic.cn', '.gtimg.cn', '.126.net', '.aliyuncs.com']
    if (wallpaperHosts.some(h => url.includes(h))) {
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'referer' || k.toLowerCase() === 'origin') delete headers[k]
      }
    }

    callback({ requestHeaders: headers })
  })

  // 入站响应：注入 CORS 头，让 renderer fetch 不被拦截。
  // 必须先按大小写不敏感删掉上游已有的 CORS 头再注入单一值——
  // 否则上游自带 Access-Control-Allow-Origin 时两个键并存，浏览器收到
  // '*, *, *' 多值 → 直接 CORS 拒绝（"multiple values, but only one is allowed"）。
  session.defaultSession.webRequest.onHeadersReceived(filter, (details, callback) => {
    const responseHeaders = details.responseHeaders || {}
    for (const key of Object.keys(responseHeaders)) {
      if (key.toLowerCase().startsWith('access-control-')) {
        delete responseHeaders[key]
      }
    }
    responseHeaders['access-control-allow-origin'] = ['*']
    responseHeaders['access-control-allow-methods'] = ['*']
    responseHeaders['access-control-allow-headers'] = ['*']
    callback({ responseHeaders })
  })
}

// 主进程 fetch 请求头构建：复用 setupCorsBypass 里 webRequest 的 Referer/UA 注入规则。
// zplayer:fetch 与缓存下载走 Node fetch，绕过 webRequest，必须在此对齐，
// 否则 B站/夸克等验 Referer 的源在缓存下载时 403（在线播放正常）。
// 注意：注入浏览器 UA 对 Cloudflare 站的 API 是自杀（TLS 指纹对不上会被 403），
// 新接入海外 API 时先 curl 验 UA 敏感性（历史案例见 AGENTS.md AniSkip 排查经验）。
// CDN 证书域名不匹配的已知域名（酷狗 mobilecdn/m.kugou.com 等 → CN=*.cdn.myqcloud.com）。
// Chromium 渲染层 fetch + Node fetch 都会拒绝。走 IPC 时在此临时关闭 TLS 校验。
const CERT_RELAXED_HOST_PATTERNS = [
  /(^|\.)kugou\.com$/,
]

function shouldRelaxCert(url) {
  try {
    return CERT_RELAXED_HOST_PATTERNS.some(p => p.test(new URL(url).hostname))
  } catch {
    return false
  }
}

// per-request TLS relaxation via undici dispatcher（无全局 env 竞态）
const _rq = createRequire(import.meta.url)
const { Agent: UndiciAgent } = _rq('undici')
let _relaxedDispatcher = null
function getRelaxedDispatcher() {
  if (!_relaxedDispatcher)
    _relaxedDispatcher = new UndiciAgent({ connect: { rejectUnauthorized: false } })
  return _relaxedDispatcher
}

// ========== TMDB 本地代理支持 ==========
// 国内直连 api.themoviedb.org / image.tmdb.org 被墙（TCP 连接超时），用户通常开着
// Clash 等代理软件但系统代理未启用（ProxyEnable=0），Chromium / Node fetch 都不会自动走。
// 这里自动探测常见本地 HTTP 代理端口，命中后：
//   - zplayer:fetch（Node undici）→ ProxyAgent 走代理（API 请求）
//   - 渲染层 <img>（Chromium）→ session PAC 仅对 themoviedb.org 走代理（演员照片）
// 探测用 CONNECT 握手验证：端口必须能代理访问 api.themoviedb.org:443 才算可用。
const TMDB_PROXY_PORTS = [7890, 7897, 10809, 2080, 33210, 20171, 8889]
// 收集 TMDB 代理候选：固定常见端口 + 环境变量(HTTPS_PROXY 等) + Windows 系统代理。
// 返回 [{ host, port }]，探测时按序 CONNECT 验证 api.themoviedb.org:443，命中即用。
function tmdbProxyCandidates() {
  const list = TMDB_PROXY_PORTS.map((port) => ({ host: '127.0.0.1', port }))
  const seen = new Set(list.map((c) => `${c.host}:${c.port}`))
  const push = (host, port) => {
    if (!host || !Number.isInteger(port) || port <= 0 || port > 65535)
      return
    const key = `${host}:${port}`
    if (!seen.has(key)) {
      seen.add(key)
      list.push({ host, port })
    }
  }
  // 环境变量代理（Clash Verge / 系统脚本常导出 HTTPS_PROXY）
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    const v = (process.env[k] || '').trim()
    if (!v)
      continue
    try {
      const u = /^[a-z]+:\/\//i.test(v) ? new URL(v) : new URL(`http://${v}`)
      if (u.protocol === 'http:' || u.protocol === 'https:')
        push(u.hostname, Number(u.port) || 80)
    }
    catch { /* 忽略无效代理地址 */ }
  }
  // Windows 系统代理（代理软件开了“系统代理”开关时 ProxyEnable=1）
  if (process.platform === 'win32') {
    try {
      const base = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
      const en = execFileSync('reg', ['query', base, '/v', 'ProxyEnable'], { encoding: 'utf8', timeout: 2000 })
      if (/0x1/i.test(en)) {
        const sv = execFileSync('reg', ['query', base, '/v', 'ProxyServer'], { encoding: 'utf8', timeout: 2000 })
        const m = sv.match(/ProxyServer\s+REG_SZ\s+(\S+)/i)
        if (m) {
          for (const part of m[1].split(';')) {
            if (!part || part.includes('='))
              continue
            const idx = part.lastIndexOf(':')
            if (idx > 0)
              push(part.slice(0, idx), Number(part.slice(idx + 1)))
            else
              push(part, 80)
          }
        }
      }
    }
    catch { /* reg 不可用时静默 */ }
  }
  return list
}
let _tmdbProxy = null // { host, port, at }
let _tmdbProxyProbe = null
// 全扫描未命中的时间戳：30s 内不再空扫。此前探测失败不缓存，代理没开时每个 TMDB 请求
// 都要先扫 7 个端口（最坏 ~10s），再直连被墙挂起到超时——把整条 enrich 链拖死。
let _tmdbProxyMissAt = 0
const TMDB_PROXY_TTL_MS = 60000
const TMDB_PROXY_MISS_TTL_MS = 30000

function tmdbProxyProbe() {
  if (_tmdbProxy && Date.now() - _tmdbProxy.at < TMDB_PROXY_TTL_MS)
    return _tmdbProxy
  if (_tmdbProxyMissAt && Date.now() - _tmdbProxyMissAt < TMDB_PROXY_MISS_TTL_MS)
    return null
  if (_tmdbProxyProbe)
    return _tmdbProxyProbe
  _tmdbProxyProbe = (async () => {
    const { connect } = await import('node:net')
    // 复探时先清掉可能已失效的旧结果：此前复探失败仍返回旧代理，代理一旦关掉就永远用死端口
    const prev = _tmdbProxy
    _tmdbProxy = null
    const candidates = tmdbProxyCandidates()
    // TTL 到期复探时把上次命中的候选提到最前，正常情况下第一次 CONNECT 就续期成功
    if (prev) {
      const idx = candidates.findIndex(c => c.host === prev.host && c.port === prev.port)
      if (idx > 0)
        candidates.unshift(...candidates.splice(idx, 1))
    }
    for (const cand of candidates) {
      const ok = await new Promise((resolve) => {
        const sock = connect({ host: cand.host, port: cand.port, timeout: 1500 })
        let settled = false
        const done = (v) => {
          if (!settled) { settled = true; sock.destroy(); resolve(v) }
        }
        sock.once('connect', () => {
          sock.write('CONNECT api.themoviedb.org:443 HTTP/1.1\r\nHost: api.themoviedb.org:443\r\n\r\n')
        })
        sock.once('data', (buf) => done(/^HTTP\/1\.[01] 200/i.test(buf.toString('latin1'))))
        sock.once('error', () => done(false))
        sock.once('timeout', () => done(false))
        sock.once('close', () => done(false))
      })
      if (ok) {
        _tmdbProxy = { host: cand.host, port: cand.port, at: Date.now() }
        break
      }
    }
    if (!_tmdbProxy)
      _tmdbProxyMissAt = Date.now()
    return _tmdbProxy
  })().finally(() => { _tmdbProxyProbe = null })
  return _tmdbProxyProbe
}

function isTmdbHost(hostname) {
  return /(^|\.)themoviedb\.org$/i.test(hostname || '')
}

// 国内直连被墙、探测到本地代理就走代理的域名（未探测到保持直连）。
// themoviedb.org 直连连接超时。github.com（OAuth 授权端点 + api.github.com 数据）
// 国内直连不稳，与用户浏览器同走本地代理。
const PROXY_OPTIONAL_HOST_PATTERNS = [
  /(^|\.)themoviedb\.org$/i,
  /(^|\.)github\.com$/i,
]

function isProxyOptionalHost(hostname) {
  return PROXY_OPTIONAL_HOST_PATTERNS.some((p) => p.test(hostname || ''))
}

const { ProxyAgent: UndiciProxyAgent } = _rq('undici')
// 缓存 agent 复用连接池，但 key 必须跟随 host:port——探测切换到别的代理端口后旧 agent 还连着死端口
let _tmdbProxyAgent = null // { key, agent }
function getTmdbProxyAgent(host, port) {
  const key = `${host}:${port}`
  if (!_tmdbProxyAgent || _tmdbProxyAgent.key !== key)
    _tmdbProxyAgent = { key, agent: new UndiciProxyAgent(`http://${host}:${port}`) }
  return _tmdbProxyAgent.agent
}

/** 渲染层演员照片（<img>）走 Chromium，用 session PAC 仅对 themoviedb.org 走代理，其余保持直连。 */
async function applyTmdbSessionProxy() {
  const proxy = await tmdbProxyProbe()
  if (!proxy)
    return
  const pac = `function FindProxyForURL(url, host) {
  if (/\\.themoviedb\\.org$/.test(host)) return 'PROXY ${proxy.host}:${proxy.port}';
  return 'DIRECT';
}`
  try {
    const pacUrl = `data:application/x-ns-proxy-autoconfig;charset=utf-8,${encodeURIComponent(pac)}`
    await session.defaultSession.setProxy({ mode: 'pac_script', pacScript: pacUrl })
    console.log(`[tmdb-proxy] session PAC -> PROXY ${proxy.host}:${proxy.port} (themoviedb.org only)`)
  }
  catch (e) {
    console.warn('[tmdb-proxy] setProxy failed:', e?.message || e)
  }
}

// ========== IPC：HTTP fetch ==========
// 渲染层 fetch 受 Chromium 限制：forbidden header（Origin/Referer/Cookie 被强制改写）、
// 自动 Sec-Fetch-* 头、DNS 走系统 resolver。
// 委托主进程 Node fetch 一次性解决：Node fetch 无这些限制，可任意设 header，DNS 也可后续按需切 DoH。
// mobile 端 vite proxy 是同样的"渲染层委托 Node 端"模式，这里架构对齐。
ipcMain.handle('zplayer:fetch', async (_event, opts) => {
  const { url, method = 'GET', headers = {}, body, timeout = 12000, responseType } = opts || {}
  // scheme 白名单(2026-09 审计 3.10):主进程 fetch 不限 CORS 且可带任意 header,
  // 不能让渲染层拿任意协议字符串发起请求
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    throw new Error('zplayer:fetch 仅支持 http/https URL')
  }
  // 补默认 UA + 按源注入 Referer（B站/夸克等验 Referer 的源，在线播放走 webRequest，
  // 缓存下载/主进程 fetch 绕过 webRequest，必须在此对齐）
  const reqHeaders = buildResourceHeaders(url, headers)

  // GBK POST 请求体编码：渲染层无法 GBK 编码（TextEncoder 仅 UTF-8），
  // 主进程用 iconv-lite 将 form body 从 UTF-8 重编码为目标 charset
  const targetCharset = reqHeaders['X-Target-Charset'] || reqHeaders['x-target-charset']
  let sendBody = body
  if (targetCharset && body) {
    delete reqHeaders['X-Target-Charset']
    delete reqHeaders['x-target-charset']
    try {
      const _require = createRequire(import.meta.url)
      const iconv = _require('iconv-lite')
      const params = new URLSearchParams(body)
      const parts = []
      for (const [key, value] of params.entries()) {
        const bytes = iconv.encode(value, targetCharset)
        const encoded = Array.from(bytes).map(b => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('')
        parts.push(`${encodeURIComponent(key)}=${encoded}`)
      }
      sendBody = parts.join('&')
    } catch {
      // iconv-lite 不可用时降级为 UTF-8（GBK 站可能搜不到结果，但不崩溃）
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)

 // 酷狗等 CDN 证书域名不匹配（CN=*.cdn.myqcloud.com 套在 mobilecdn.kugou.com 上），
 // Node fetch 同样拒绝。对已知问题域名临时关闭 TLS 校验，fetch 完成后立即恢复。
 // 窗口内并发的其他请求（kuwo/migu/bilibili 等正规证书域名）不受实质影响。
 const relaxCert = shouldRelaxCert(url)

  // TMDB：国内直连被墙（连接超时），探测到本地 HTTP 代理（Clash 等）就走代理；
  // 命中代理时顺带异步给渲染层 <img> 设 session PAC（image.tmdb.org 图片走同一代理）。
  let dispatcher
  if (relaxCert) {
    dispatcher = getRelaxedDispatcher()
  }
  else {
    const hostname = (() => { try { return new URL(url).hostname } catch { return '' } })()
    if (isProxyOptionalHost(hostname)) {
      const proxy = await tmdbProxyProbe()
      if (proxy) {
        dispatcher = getTmdbProxyAgent(proxy.host, proxy.port)
        applyTmdbSessionProxy().catch(() => {})
      }
    }
  }

  try {
    const resp = await fetch(url, {
      method,
      headers: reqHeaders,
      ...(dispatcher ? { dispatcher } : {}),
      body: sendBody ?? undefined,
      signal: controller.signal,
      redirect: 'follow',
    })
    const contentType = resp.headers.get('content-type') || ''

    // 图片等二进制资源（封面图等）：响应体原样返回 base64 + content-type，
    // 渲染层转 data URL 展示（避免 Chromium <img> 直连撞 DNS/证书/防盗链）。
    if (responseType === 'arraybuffer') {
      const buffer = Buffer.from(await resp.arrayBuffer())
      return { statusCode: resp.status, data: buffer.toString('base64'), contentType }
    }

    // 响应解码：Node fetch resp.text() 仅按 Content-Type charset 解码，
    // 大量中文站不返回 charset 头或声明 GBK。取原始 buffer → 检测 charset → 正确解码。
    const buffer = Buffer.from(await resp.arrayBuffer())
    let charset = 'utf-8'
    const ctMatch = /charset=["']?([^\s;"'>]+)/i.exec(contentType)
    if (ctMatch) charset = ctMatch[1]
    if (!ctMatch || charset.toLowerCase() === 'utf-8' || charset.toLowerCase() === 'utf8') {
      // Content-Type 无 charset 或声明 UTF-8 → 检查 HTML meta 标签
      const head = buffer.subarray(0, 2048).toString('latin1')
      const metaMatch = /<meta[^>]+charset=["']?([^"'\s;>]+)/i.exec(head)
      if (metaMatch && metaMatch[1].toLowerCase() !== 'utf-8' && metaMatch[1].toLowerCase() !== 'utf8') {
        charset = metaMatch[1]
      }
    }

    let data
    if (contentType.includes('application/json')) {
      try { data = JSON.parse(buffer.toString('utf-8')) }
      catch { data = buffer.toString('utf-8') }
    } else {
      let text
      if (charset.toLowerCase() === 'utf-8' || charset.toLowerCase() === 'utf8') {
        text = buffer.toString('utf-8')
      } else {
        // Node 内建 TextDecoder 支持 GBK（需 full-ICU，Node 23+ 默认含）
        try { text = new TextDecoder(charset).decode(buffer) }
        catch { text = buffer.toString('utf-8') }
      }
      const trimmed = text.trim()
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try { data = JSON.parse(trimmed) } catch { data = text }
      } else {
        data = text
      }
    }
    // etag/date 透传给渲染层：WebDAV 条件请求（If-None-Match → 304 省下载流量）用
    return { statusCode: resp.status, data, etag: resp.headers.get('etag'), date: resp.headers.get('date') }
  } catch (e) {
    const msg = e?.name === 'AbortError' ? 'Request timeout' : (e?.message || 'Request failed')
    console.error(`[ipc-fetch] ERROR ${method} ${url.substring(0, 100)}: ${msg}`)
    throw new Error(msg)
  } finally {
    clearTimeout(timer)
  }
})

// ========== IPC：HTTP 流式 fetch（AI SSE） ==========
// 受限域名（opencode.ai 等 OpenAI 兼容端点）CORS preflight 返回非 2xx，渲染层 fetch 直接失败；
// 这里在主进程用 Node fetch 流式转发 SSE 文本，chunk 经事件通道增量回传渲染层。
const streamFetchRequests = new Map()

ipcMain.on('zplayer:fetch-stream:start', (event, payload) => {
  const { requestId, options } = payload || {}
  if (!requestId) return
  const { url, method = 'POST', headers = {}, body, timeout = 120000 } = options || {}
  // scheme 白名单(2026-09 审计 3.10):主进程 fetch 不限 CORS,不能放任意协议
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    event.sender.send('zplayer:fetch-stream:error', {
      requestId,
      error: { message: 'zplayer:fetch-stream 仅支持 http/https URL' },
    })
    return
  }
  const controller = new AbortController()
  streamFetchRequests.set(requestId, controller)
  const sender = event.sender
  const send = (channel, data) => {
    if (!sender.isDestroyed()) sender.send(channel, data)
  }
  const timer = setTimeout(() => controller.abort(), timeout)

  ;(async () => {
    try {
      const resp = await fetch(url, {
        method,
        headers: buildResourceHeaders(url, headers),
        body: body ?? undefined,
        signal: controller.signal,
        redirect: 'follow',
      })
      if (!resp.ok) {
        const text = await resp.text().catch(() => '')
        send('zplayer:fetch-stream:error', {
          requestId,
          error: { message: `AI 请求失败（HTTP ${resp.status}）`, status: resp.status, body: text.slice(0, 500) },
        })
        return
      }
      const reader = resp.body?.getReader()
      if (!reader) {
        send('zplayer:fetch-stream:error', { requestId, error: { message: '当前环境不支持流式响应' } })
        return
      }
      const decoder = new TextDecoder()
      while (true) {
        const { done, value } = await reader.read()
        // 空闲超时(2026-09 审计 3.3):timeout 原为总时长,推理模型长回答 >2min 必被掐断;
        // 每收到 chunk 重置 —— timeout 语义变为「无数据进展的最长等待」
        timer.refresh()
        if (done) break
        if (value && value.byteLength > 0) {
          send('zplayer:fetch-stream:chunk', { requestId, chunk: decoder.decode(value, { stream: true }) })
        }
      }
      const tail = decoder.decode()
      if (tail) send('zplayer:fetch-stream:chunk', { requestId, chunk: tail })
      send('zplayer:fetch-stream:end', { requestId, ok: true })
    }
    catch (e) {
      const aborted = controller.signal.aborted
      send('zplayer:fetch-stream:error', {
        requestId,
        error: { message: aborted ? '已取消' : (e?.message || 'AI 流式请求失败'), aborted },
      })
    }
    finally {
      clearTimeout(timer)
      streamFetchRequests.delete(requestId)
    }
  })()
})

ipcMain.on('zplayer:fetch-stream:abort', (_event, payload) => {
  const controller = payload && streamFetchRequests.get(payload.requestId)
  if (controller) controller.abort()
})
// ========== IPC：Edge TTS 在线合成（听书） ==========
// Electron renderer 的浏览器 WebSocket 无法自定义 Origin/User-Agent，而 Edge TTS 服务器
// 对 WS 握手做 Origin/UA 白名单校验（仅 chrome-extension Origin + Edg UA 组合放行 101，其余 403），
// 因此浏览器直连必失败。改由主进程 Node tls 直连（tts-service.js，零依赖），音频 base64 经 IPC 回传。
// 每个合成会话登记 AbortController，renderer 可经 zplayer:tts:abort 主动取消（stop/换段）。
const pendingTtsSessions = new Map()

ipcMain.handle('zplayer:tts:synthesize', async (_event, opts) => {
  const { requestId } = opts || {}
  const controller = new AbortController()
  if (requestId) pendingTtsSessions.set(requestId, controller)
  try {
    return await synthesizeEdgeTts(opts || {}, { signal: controller.signal, timeoutMs: 30_000 })
  }
  catch (err) {
    // 服务本身不抛错（全部收敛为 { ok:false }），此处兜底防 IPC 层意外异常
    return { ok: false, error: err && err.message ? err.message : String(err), retryable: false }
  }
  finally {
    if (requestId) pendingTtsSessions.delete(requestId)
  }
})

ipcMain.on('zplayer:tts:abort', (_event, requestId) => {
  const controller = pendingTtsSessions.get(requestId)
  if (controller) controller.abort()
  pendingTtsSessions.delete(requestId)
})

// ========== IPC：WebDAV 同步配置持久化 ==========
// 同步连接信息（地址/账号/密码）不随渲染层 localStorage 清空丢失：
// 存到 userData/webdav-sync-config.json，清缓存后启动仍能自动恢复。
function webdavConfigFile() {
  return path.join(app.getPath('userData'), 'webdav-sync-config.json')
}

// 凭据加密(2026-09 审计 2.4.4):同步密码/GitHub token 落盘前用 OS 级 safeStorage
// 加密(Windows DPAPI / macOS Keychain / Linux libsecret),同用户其他进程无法直接读明文。
// 文件格式 { v:1, enc:true, data:<base64> };旧版明文 JSON 读取兼容(返回原对象),
// 下次 set 时自动迁移为加密格式。safeStorage 不可用(Linux 无 keyring 等)降级明文并 warn。
function encryptConfigBlob(config) {
  try {
    if (safeStorage?.isEncryptionAvailable?.()) {
      const buf = safeStorage.encryptString(JSON.stringify(config))
      return JSON.stringify({ v: 1, enc: true, data: buf.toString('base64') })
    }
    console.warn('[main] safeStorage unavailable, sync credentials saved in plain text')
  } catch (err) {
    console.warn('[main] safeStorage encrypt failed, falling back to plain text:', err?.message)
  }
  return JSON.stringify(config, null, 2)
}

function decryptConfigBlob(raw) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (parsed && typeof parsed === 'object' && parsed.enc === true && typeof parsed.data === 'string') {
    try {
      const plain = safeStorage.decryptString(Buffer.from(parsed.data, 'base64'))
      const cfg = JSON.parse(plain)
      return cfg && typeof cfg === 'object' ? cfg : null
    } catch (err) {
      // 解密失败(OS 用户切换/keyring 变更)视为无配置,让用户重新填写而非崩溃
      console.error('[main] safeStorage decrypt failed:', err?.message)
      return null
    }
  }
  return parsed && typeof parsed === 'object' ? parsed : null
}

ipcMain.handle('zplayer:webdav-config:get', async () => {
  try {
    const raw = await fsp.readFile(webdavConfigFile(), 'utf8')
    return decryptConfigBlob(raw)
  }
  catch {
    return null
  }
})

ipcMain.handle('zplayer:webdav-config:set', async (_event, config) => {
  const file = webdavConfigFile()
  try {
    if (!config || !config.url) {
      await fsp.rm(file, { force: true })
      return
    }
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, encryptConfigBlob(config), 'utf8')
  }
  catch (err) {
    console.error('[main] webdav config persist failed:', err)
  }
})

// ========== IPC：GitHub Gist 同步配置持久化 ==========
// 与 WebDAV 配置同构：独立文件独立键，启动时恢复不经过 webdavConfig 的整体覆盖路径。
// token 是全账号 gist 写权限,加密落盘(2.4.4)。
function githubConfigFile() {
  return path.join(app.getPath('userData'), 'github-sync-config.json')
}

ipcMain.handle('zplayer:github-config:get', async () => {
  try {
    const raw = await fsp.readFile(githubConfigFile(), 'utf8')
    return decryptConfigBlob(raw)
  }
  catch {
    return null
  }
})

ipcMain.handle('zplayer:github-config:set', async (_event, config) => {
  const file = githubConfigFile()
  try {
    if (!config || !config.token) {
      await fsp.rm(file, { force: true })
      return
    }
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, encryptConfigBlob(config), 'utf8')
  }
  catch (err) {
    console.error('[main] github config persist failed:', err)
  }
})

// 外部链接走系统默认浏览器（渲染层 window.open 只会开无地址栏的 Electron 子窗）。
// 只放行 http/https，防 file:/js: 等协议被外部打开。
ipcMain.handle('zplayer:open-external', async (_event, url) => {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false
  await shell.openExternal(url)
  return true
})

// ========== IPC：截图/GIF 一键分享到微信（zplayer:share）==========
// 微信 PC 客户端没有对第三方程序开放"直接发送给好友"的 API，业界通行方案
// （Snipaste/QQ 截图同款）：内容进剪贴板 → 拉起微信（weixin:// 协议）→
// 用户在聊天窗口 Ctrl+V 发送。图片走 clipboard.writeImage（聊天框粘贴即图）；
// 文件（GIF 动图/录屏 mp4 等）走剪贴板位图会丢内容语义，改为 PowerShell
// Set-Clipboard 写 CF_HDROP 文件列表（微信聊天框粘贴文件按其类型发出）。
function launchWeixin() {
  // weixin:// 协议由微信客户端注册；未安装/未注册时 openExternal 会 reject
  return shell.openExternal('weixin://')
    .then(() => true)
    .catch((err) => {
      console.warn('[share] weixin:// 拉起失败（未安装微信或协议未注册）:', err?.message || err)
      return false
    })
}

function sanitizeShareFilename(name) {
  const safe = String(name ?? '').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim()
  return (safe || 'zplayer-share').slice(0, 120)
}

// 渲染层传来的文件名收敛为纯 basename，并断言落点仍在根目录内（防目录分量混入）
function resolveSharePath(root, filename) {
  const dir = path.resolve(root)
  const file = path.resolve(dir, path.basename(sanitizeShareFilename(filename)))
  if (path.dirname(file) !== dir) return null
  return file
}

ipcMain.handle('zplayer:share:weixin-image', async (_event, { dataUrl } = {}) => {
  if (typeof dataUrl !== 'string' || !/^data:image\/png;base64,/.test(dataUrl)) {
    return { ok: false, error: '仅支持 PNG dataURL' }
  }
  try {
    clipboard.writeImage(nativeImage.createFromDataURL(dataUrl))
  }
  catch (err) {
    return { ok: false, error: `写入剪贴板失败: ${err?.message || err}` }
  }
  return { ok: true, launched: await launchWeixin() }
})

// 截图即进剪贴板（Snipaste 式：截完不点任何按钮就能去任意窗口 Ctrl+V），
// 不拉起微信——拉起是「分享到微信」按钮的事
ipcMain.handle('zplayer:share:copy-image', async (_event, { dataUrl } = {}) => {
  if (typeof dataUrl !== 'string' || !/^data:image\/png;base64,/.test(dataUrl)) {
    return { ok: false, error: '仅支持 PNG dataURL' }
  }
  try {
    clipboard.writeImage(nativeImage.createFromDataURL(dataUrl))
    return { ok: true }
  }
  catch (err) {
    return { ok: false, error: `写入剪贴板失败: ${err?.message || err}` }
  }
})

ipcMain.handle('zplayer:share:weixin-file', async (_event, { bytes, filename } = {}) => {
  // CF_HDROP 写入依赖 PowerShell，mac 上优雅降级（图片分享走 clipboard 不受影响）
  if (process.platform !== 'win32') {
    return { ok: false, error: '文件分享到微信暂支持 Windows，请先「保存」后在微信中手动发送' }
  }
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return { ok: false, error: '文件数据为空' }
  }
  let file
  try {
    const dir = path.join(app.getPath('temp'), 'zplayer-share')
    await fsp.mkdir(dir, { recursive: true })
    file = resolveSharePath(dir, filename)
    if (!file) return { ok: false, error: '非法文件名' }
    await fsp.writeFile(file, Buffer.from(bytes))
    // Electron clipboard 无写文件列表 API，借助系统 PowerShell 写 CF_HDROP；
    // 单引号内 -LiteralPath 原样解析，内部单引号按 PowerShell 习惯翻倍转义
    const psCommand = `Set-Clipboard -LiteralPath '${file.replace(/'/g, "''")}'`
    await new Promise((resolve, reject) => {
      execFile('powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psCommand],
        { timeout: 8000, windowsHide: true },
        (err) => (err ? reject(err) : resolve(null)))
    })
  }
  catch (err) {
    return { ok: false, error: `文件分享失败: ${err?.message || err}` }
  }
  return { ok: true, launched: await launchWeixin(), path: file }
})

// 截图/GIF 落盘：渲染层 <a download> 会走 Chromium 下载管道，Electron 在没人
// setSavePath 时默认弹「另存为」对话框（DownloadItem 文档明确行为），截图不该弹框。
// 统一由主进程直写系统下载目录，绕开下载管道。
ipcMain.handle('zplayer:share:save-file', async (_event, { dataUrl, bytes, filename } = {}) => {
  try {
    let buf
    if (typeof dataUrl === 'string' && /^data:image\/png;base64,/.test(dataUrl)) {
      buf = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64')
    }
    else if (bytes instanceof Uint8Array && bytes.length > 0) {
      buf = Buffer.from(bytes)
    }
    else {
      return { ok: false, error: '无可保存的数据' }
    }
    const file = resolveSharePath(app.getPath('downloads'), filename)
    if (!file) return { ok: false, error: '非法文件名' }
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, buf)
    return { ok: true, path: file }
  }
  catch (err) {
    return { ok: false, error: `保存失败: ${err?.message || err}` }
  }
})

// ========== IPC：新闻阅读器窗口（zplayer:reader，应用内阅读）==========
// 主进程托管的独立 BrowserWindow 直载文章页。不用 iframe（新闻站普遍 X-Frame-Options
// 拒绝嵌套会白屏），不开 webviewTag（避免扩大主窗口 guest 页安全面）。
// 单例复用：再次调用 = 导航 + focus。URL 校验在 open-external 的协议白名单之上，
// 额外拒绝环回/私网/保留地址与内嵌凭据——新闻外链没有指向内网的合理场景，
// 防应用窗口被用来静默渲染内网资源（SSRF 式探测）。
let readerWindow = null

function isPublicHttpUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) return null
  let u
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  // URL.hostname 对 IPv6 保留方括号；尾点域名（localhost./foo.localhost.）剥离后
  // 再比对——WHATWG 域名路径会保留尾点，OS 解析仍指向环回
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  // IPv4-mapped IPv6（[::ffff:192.168.1.1] → 序列化成 ::ffff:c0a8:101，点分正则抓不到）
  if (host.startsWith('::ffff:')) return null
  const isLoopback = host === 'localhost' || host.endsWith('.localhost')
    || host === '::1' || host === '0.0.0.0' || /^127(\.\d+){3}$/.test(host)
  const isPrivateV4 = /^10(\.\d+){3}$/.test(host)
    || /^192\.168(\.\d+){2}$/.test(host)
    || /^172\.(1[6-9]|2\d|3[01])(\.\d+){2}$/.test(host)
    || /^169\.254(\.\d+){2}$/.test(host)
  const isReservedV6 = /^(f[cd]|fe[89ab])/.test(host)
  if (isLoopback || isPrivateV4 || isReservedV6) return null
  return u.href
}

function openReaderWindow(url) {
  if (readerWindow && !readerWindow.isDestroyed()) {
    readerWindow.loadURL(url).catch(() => {})
    if (readerWindow.isMinimized()) readerWindow.restore()
    readerWindow.show()
    readerWindow.focus()
    return true
  }
  readerWindow = new BrowserWindow({
    width: 1080,
    height: 820,
    minWidth: 560,
    minHeight: 480,
    autoHideMenuBar: true,
    title: '正在加载…',
    parent: mainWindow,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  readerWindow.once('ready-to-show', () => {
    if (readerWindow && !readerWindow.isDestroyed()) readerWindow.show()
  })
  // 文章内 target=_blank 弹窗不在应用内繁殖：http(s) 的交给系统浏览器，其余拒绝
  readerWindow.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
    if (typeof popupUrl === 'string' && /^https?:\/\//i.test(popupUrl)) {
      shell.openExternal(popupUrl)
    }
    return { action: 'deny' }
  })
  // 页内点击导航到非公网地址（环回/私网/伪协议）就地拦下，入口校验同标准贯穿全程
  readerWindow.webContents.on('will-navigate', (event, navUrl) => {
    if (!isPublicHttpUrl(navUrl)) event.preventDefault()
  })
  readerWindow.on('closed', () => { readerWindow = null })
  readerWindow.loadURL(url).catch(() => {})
  return true
}

ipcMain.handle('zplayer:reader:open', (_event, url) => {
  const safe = isPublicHttpUrl(url)
  if (!safe) return false
  return openReaderWindow(safe)
})

// ========== IPC：内置网盘搜索服务（zplayer:pan，pansou 子进程，按需拉起）==========
// ensure/restart 均无入参：端口/二进制全由主进程内部探测与解析，渲染层只消费返回的 { ok, url, error }。
// restart 内部完成 stop → 等旧实例退出 → ensure 全流程，渲染层只调一次。
ipcMain.handle('zplayer:pan:ensure', () => ensurePanService())
ipcMain.handle('zplayer:pan:status', () => getPanServiceInfo())
ipcMain.handle('zplayer:pan:restart', () => restartPanService())

// ========== IPC：drpy 本地网关（zplayer:drpy，引擎沙箱会话池，按需拉起）==========
// 网关把 T4DrpysAdapter 的 mac-JSON 请求翻译成 drpy 引擎调用（见 drpy-gateway.js 头注）。
// 引擎缓存落 userData/drpy-engine/；代理透传给沙箱（墙外源必需），M2 先取 TMDB 探测结果。
ipcMain.handle('zplayer:drpy:ensure', async () => {
  try {
    let proxy = ''
    try {
      const probed = await tmdbProxyProbe()
      if (probed) proxy = `http://${probed.host}:${probed.port}`
    } catch { /* 探测失败保持直连 */ }
    const r = await ensureDrpyGateway({
      proxy,
      cacheDir: path.join(app.getPath('userData'), 'drpy-engine'),
    })
    return { ok: true, url: `http://127.0.0.1:${r.port}`, token: r.token, adopted: r.adopted }
  } catch (e) {
    return { ok: false, error: e.message }
  }
})
ipcMain.handle('zplayer:drpy:status', () => getDrpyGatewayStatus())

// ========== IPC：本地媒体播放（zplayer:local，用户显式选片 → Range 流服务）==========
// 选文件夹：扫描该层视频文件；选单文件：直接注册。路径进白名单（选择即授权），
// 渲染层拿 token+path 拼 /media 流地址（<video> 无法直接播 file://）。
ipcMain.handle('zplayer:local:pick', async () => {
  try {
    const result = await showOpenDialogSafe({
      title: '选择视频文件或文件夹',
      properties: ['openFile', 'openDirectory'],
      filters: [{ name: '视频', extensions: ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'avi', 'flv', 'ts', 'wmv'] }],
    })
    if (result.canceled || !result.filePaths?.length) return { ok: true, canceled: true }
    const picked = result.filePaths[0]
    let files = []
    try {
      const st = await fsp.stat(picked)
      if (st.isDirectory()) {
        const entries = await fsp.readdir(picked, { withFileTypes: true })
        files = entries
          .filter(e => e.isFile() && VIDEO_EXTENSIONS.has(path.extname(e.name).toLowerCase()))
          .map(e => ({ name: e.name, path: path.join(picked, e.name), size: 0 }))
        // size 补齐（并列 stat，失败置 0）
        await Promise.all(files.map(async (f) => {
          try { f.size = (await fsp.stat(f.path)).size } catch { /* 忽略 */ }
        }))
        files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
      } else {
        files = [{ name: path.basename(picked), path: picked, size: st.size }]
      }
    } catch (e) {
      return { ok: false, error: `读取失败：${e.message}` }
    }
    if (!files.length) return { ok: false, error: '该文件夹内没有视频文件' }
    allowLocalPaths(files.map(f => f.path))
    const { port, token } = await ensureLocalMediaService()
    return { ok: true, port, token, files, folder: files.length > 1 ? picked : '' }
  } catch (e) {
    return { ok: false, error: e.message }
  }
})

// ========== IPC：外挂字幕（zplayer:subtitle）==========
// 字幕文件选择 + 读字节（渲染层无 Node fs）。字节走 base64 过桥，≤5MB 上限。
ipcMain.handle('zplayer:subtitle:pick-and-read', async () => {
  const result = await showOpenDialogSafe({
    properties: ['openFile'],
    filters: [
      { name: '字幕文件', extensions: ['srt', 'rt', 'vtt'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  })
  if (result.canceled || !result.filePaths?.length) return { canceled: true }
  const filePath = result.filePaths[0]
  try {
    const stat = fs.statSync(filePath)
    if (stat.size > 5 * 1024 * 1024) return { canceled: false, error: '字幕文件超过 5MB 上限' }
    const bytes = fs.readFileSync(filePath)
    return {
      canceled: false,
      name: path.basename(filePath),
      sizeBytes: stat.size,
      base64: bytes.toString('base64'),
    }
  } catch (e) {
    return { canceled: false, error: `读取失败：${e?.message || e}` }
  }
})

// ========== IPC：磁力/种子播放（zplayer:torrent）==========
// 设计：FEATURE-SUBTITLE-TORRENT-DESKTOP-DESIGN.md §二。服务本体在 torrent-service.js（单例）。
// 合规：只播放用户自备的 magnet/.torrent；无内容发现；任务历史不进 WebDAV 同步。
const TORRENT_ROOT = () => path.join(app.getPath('userData'), 'torrent-cache')

function broadcastTorrentEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.webContents.send('zplayer:torrent:event', payload) } catch { /* noop */ }
  }
}

async function ensureTorrent() {
  return ensureTorrentService({ root: TORRENT_ROOT() }, broadcastTorrentEvent)
}

ipcMain.handle('zplayer:torrent:add', async (_event, input) => {
  const opts = { root: TORRENT_ROOT(), dht: input?.opts?.dht !== false, diskCapBytes: input?.opts?.diskCapBytes, strategy: input?.opts?.strategy }
  return addTorrent(input || {}, opts, broadcastTorrentEvent)
})
ipcMain.handle('zplayer:torrent:list', async () => listTorrents())
ipcMain.handle('zplayer:torrent:pause', async (_event, { infoHash }) => pauseTorrent(infoHash))
ipcMain.handle('zplayer:torrent:resume', async (_event, { infoHash }) => resumeTorrent(infoHash))
ipcMain.handle('zplayer:torrent:remove', async (_event, { infoHash, deleteData }) => removeTorrent(infoHash, !!deleteData))
ipcMain.handle('zplayer:torrent:pick-file', async () => {
  const result = await showOpenDialogSafe({
    properties: ['openFile'],
    filters: [{ name: '种子文件', extensions: ['torrent'] }],
  })
  if (result.canceled || !result.filePaths?.length) return { canceled: true }
  const filePath = result.filePaths[0]
  const stat = fs.statSync(filePath)
  if (stat.size > 20 * 1024 * 1024) return { canceled: false, error: '种子文件超过 20MB 上限' }
  return {
    canceled: false,
    name: path.basename(filePath),
    base64: fs.readFileSync(filePath).toString('base64'),
  }
})
ipcMain.handle('zplayer:torrent:stream-url', async (_event, { infoHash, filePath }) => {
  await ensureTorrent()
  return selectAndStream(infoHash, filePath)
})
ipcMain.handle('zplayer:torrent:select-files', async (_event, { infoHash, wantedPaths }) => {
  await ensureTorrent()
  return setTorrentFileSelection(infoHash, Array.isArray(wantedPaths) ? wantedPaths : [])
})
ipcMain.handle('zplayer:torrent:touch', async (_event, { infoHash }) => {
  await ensureTorrent()
  touchTorrent(infoHash)
  return true
})
ipcMain.handle('zplayer:torrent:open-dir', async () => {
  const dir = TORRENT_ROOT()
  fs.mkdirSync(dir, { recursive: true })
  await shell.openPath(dir)
  return true
})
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

// ========== 剪贴板磁力监听（迅雷式：复制 magnet 链接自动弹出添加弹窗）==========
// 隐私边界：只匹配以 magnet:? 开头的剪贴板文本且 parseMagnetUri 校验通过才动作，
// 其余剪贴板内容不解析不存储；链接只在内存比对，永不落盘。
// 去重语义（无剪贴板序号 API，只能按内容判变化）：
// - 剪贴板内容没变 → 不重复触发（lastClipboardText）
// - 弹窗被取消 → dismissedClipboardMagnet 锁住该链接，剪贴板换成任何别的内容即解锁；
//   防的是「取消 → 内容没变 → 1.5s 后再弹」的死循环
// - 已添加过的 infoHash → 照发事件但带 alreadyAdded，渲染层给「已在任务中」提示而非沉默
let clipboardWatchEnabled = true
let lastClipboardText = ''
let dismissedClipboardMagnet = ''
const CLIPBOARD_POLL_MS = 1500

function startMagnetClipboardWatch() {
  let started = false
  return () => {
    if (started) return
    started = true
    setInterval(() => {
      if (!clipboardWatchEnabled) return
      let text = ''
      try { text = clipboard.readText() || '' } catch { return }
      if (!text || text === lastClipboardText) return
      lastClipboardText = text
      const trimmed = text.trim()
      if (!trimmed.startsWith('magnet:?') || trimmed.length > 4096) {
        // 换成了非 magnet 内容：同样解除取消锁（承诺是「剪贴板换了任何内容即解锁」）
        dismissedClipboardMagnet = ''
        return
      }
      if (trimmed === dismissedClipboardMagnet) return
      dismissedClipboardMagnet = '' // 剪贴板换了新内容：解除取消锁
      let infoHash = ''
      try { infoHash = parseMagnetUri(trimmed).infoHash } catch { return }
      // 未聚焦也照发：渲染层常驻打开弹窗，用户回到窗口即见；任务栏闪灯吸引注意
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (!mainWindow.isFocused()) { try { mainWindow.flashFrame(true) } catch { /* noop */ } }
        broadcastTorrentEvent({ type: 'clipboard-magnet', magnetURI: trimmed, alreadyAdded: hasTorrentTask(infoHash) })
      }
    }, CLIPBOARD_POLL_MS)
  }
}
const startMagnetClipboardWatchOnce = startMagnetClipboardWatch()

// ========== IPC：视频缓存（zplayer-cache）==========
// 渲染层无 Node fs 权限，全部文件 IO / 下载 / 磁盘信息走这里。
// 路径统一是相对 <userData>/zplayer-cache 的逻辑路径（renderer 的 paths.ts 生成），
// 主进程拼绝对路径并做目录穿越校验。
function cacheRootDir() {
  return path.join(app.getPath('userData'), 'zplayer-cache')
}

function resolveCachePath(logicalPath) {
  const raw = String(logicalPath || '')
  const root = cacheRootDir()
  const joined = path.isAbsolute(raw) ? raw : path.resolve(root, raw)
  const rel = path.relative(root, joined)
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`非法缓存路径: ${raw}`)
  }
  return joined
}

async function ensureCacheParent(abs) {
  await fsp.mkdir(path.dirname(abs), { recursive: true })
}

// 打开缓存目录到系统文件管理器。logicalPath 为相对 cacheRoot 的逻辑路径。
ipcMain.handle('zplayer-cache:open-path', async (_e, { path: p }) => {
  const abs = resolveCachePath(p)
  await fsp.mkdir(abs, { recursive: true }).catch(() => {})
  const result = await shell.openPath(abs)
  return result || ''
})

const CACHE_EXPORT_SCOPES = {
  all: { target: 'zplayer-cache' },
  video: { target: 'zplayer-video-cache', excludeDirs: ['music', 'novel', 'comic'] },
  music: { target: 'zplayer-music-cache', subdir: 'music' },
  novel: { target: 'zplayer-novel-cache', subdir: 'novel' },
  comic: { target: 'zplayer-comic-cache', subdir: 'comic' },
}

// 导出缓存到用户选择的外部目录。目标不能落在缓存根内，避免缓存自复制。
ipcMain.handle('zplayer-cache:export', async (_e, { scope = 'all' }) => {
  const exportScope = CACHE_EXPORT_SCOPES[scope] || CACHE_EXPORT_SCOPES.all
  const source = resolveCachePath(exportScope.subdir ? `zplayer-cache/${exportScope.subdir}` : 'zplayer-cache')
  const sourceStat = await fsp.stat(source).catch(() => null)
  if (!sourceStat) throw new Error('缓存不存在')
  if (!sourceStat.isDirectory()) throw new Error('缓存目录无效')

  const picked = await showOpenDialogSafe({
    title: '选择缓存导出目录',
    defaultPath: app.getPath('downloads'),
    properties: ['openDirectory', 'createDirectory'],
  })
  if (picked.canceled || !picked.filePaths?.[0]) return { canceled: true }

  const destinationRoot = path.resolve(picked.filePaths[0])
  const cacheRoot = cacheRootDir()
  const relativeToCache = path.relative(cacheRoot, destinationRoot)
  if (!relativeToCache || relativeToCache === '..' || (!relativeToCache.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeToCache))) {
    throw new Error('导出目录不能位于应用缓存目录内')
  }

  const target = path.join(destinationRoot, exportScope.target)
  await fsp.mkdir(destinationRoot, { recursive: true })
  const targetExists = await fsp.stat(target).then(() => true).catch(() => false)
  if (targetExists) throw new Error('目标目录已存在，请换一个导出目录')

  const stagingTarget = `${target}.exporting-${process.pid}-${Date.now()}`
  try {
    if (exportScope.subdir || !exportScope.excludeDirs) {
      await fsp.cp(source, stagingTarget, {
        recursive: true,
        force: false,
        errorOnExist: true,
        verbatimSymlinks: true,
      })
    }
    else {
      const entries = await fsp.readdir(source, { withFileTypes: true })
      const videoEntries = entries.filter(entry => !exportScope.excludeDirs.includes(entry.name))
      if (!videoEntries.length) throw new Error('该类型暂无可导出缓存')
      await fsp.mkdir(stagingTarget, { recursive: true })
      for (const entry of videoEntries) {
        await fsp.cp(
          path.join(source, entry.name),
          path.join(stagingTarget, entry.name),
          { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true },
        )
      }
    }
    await fsp.rename(stagingTarget, target)
  }
  catch (error) {
    await fsp.rm(stagingTarget, { recursive: true, force: true }).catch(() => {})
    throw error
  }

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
  const { url, path: p, timeout = 30000, token = '' } = opts || {}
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
  return downloadWithFetch(url, abs, token || `dl-${Date.now()}-${Math.random().toString(36).slice(2)}`, timeout, _e.sender)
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
  const root = resolveCachePath(p || 'zplayer-cache')
  // 顶层目录黑名单：video reconcile 扫整个 cacheRoot 时跳过 music/novel/comic
  // 子树（全局缓存统一后这三类各有自己的 reconcile，避免重复扫几千个 _meta.json）。
  const exclude = new Set(Array.isArray(excludeDirs) ? excludeDirs : [])
  const out = []
  async function walk(dir, depth = 0) {
    let names
    try {
      names = await fsp.readdir(dir, { withFileTypes: true })
    }
    catch {
      return
    }
    for (const ent of names) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        // 仅顶层应用黑名单（depth=0），子目录照常递归
        if (depth === 0 && exclude.has(ent.name)) continue
        await walk(full, depth + 1)
      }
      else if (ent.isFile() && ent.name === '_meta.json') {
        try {
          out.push(JSON.parse(await fsp.readFile(full, 'utf8')))
        }
        catch {}
      }
    }
  }
  await walk(root)
  return out
})

// ========== IPC：DLNA 投屏控制端（zplayer:dlna，SSDP 发现 + AVTransport）==========
// v1 仅支持电视可直接拉取的公网 http(s) URL（本地代理流 127.0.0.1 电视拉不到）。
ipcMain.handle('zplayer:dlna:search', async () => {
  try {
    const devices = await searchDlnaDevices()
    // 并发拉描述补 friendlyName/controlURL；单个失败跳过
    const detailed = await Promise.all(devices.map(async (d) => {
      try {
        const desc = await fetchDlnaDeviceDesc(d.location)
        return { location: d.location, usn: d.usn, ...desc }
      } catch { return null }
    }))
    return { ok: true, devices: detailed.filter(Boolean) }
  } catch (e) {
    return { ok: false, error: e.message, devices: [] }
  }
})

ipcMain.handle('zplayer:dlna:cast', async (_e, { controlURL, url, title }) => {
  try {
    if (typeof controlURL !== 'string' || !/^https?:\/\//i.test(controlURL)) throw new Error('设备 controlURL 非法')
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('仅支持投屏公网 http(s) 直链')
    await avTransportAction(controlURL, 'Set', { url, title })
    await avTransportAction(controlURL, 'Play')
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e.message }
  }
})

ipcMain.handle('zplayer:dlna:control', async (_e, { controlURL, action, positionSeconds }) => {
  try {
    if (typeof controlURL !== 'string' || !/^https?:\/\//i.test(controlURL)) throw new Error('设备 controlURL 非法')
    const act = String(action || '')
    if (act === 'Seek') {
      const sec = Math.max(0, Math.round(Number(positionSeconds) || 0))
      const target = `${String(Math.floor(sec / 3600)).padStart(2, '0')}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
      await avTransportAction(controlURL, 'Seek', { target })
    } else if (['Play', 'Pause', 'Stop'].includes(act)) {
      await avTransportAction(controlURL, act)
    } else {
      throw new Error(`未知控制动作：${act}`)
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e.message }
  }
})

// ========== IPC：窗口控制 ==========

// ========== IPC：壁纸下载 ==========
// 走 Chromium 原生下载：复用渲染层 session（命中上方 onBeforeSendHeaders 的
// Referer/Origin 清理），且已加载的缩略图命中浏览器缓存时能存下所见那张原图。
function safeFileName(name) {
  return String(name || 'wallpaper').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80) || 'wallpaper'
}

function extFromUrl(url) {
  try {
    const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname)
    return m ? `.${m[1].toLowerCase()}` : '.jpg'
  } catch {
    return '.jpg'
  }
}

ipcMain.handle('wallpaper-download', async (event, opts) => {
  const { url, title = 'wallpaper' } = opts || {}
  if (!url || typeof url !== 'string') throw new Error('缺少图片 URL')

  const { canceled, filePath } = await showSaveDialogSafe({
    title: '保存壁纸',
    defaultPath: path.join(app.getPath('pictures'), `${safeFileName(title)}-${Date.now()}${extFromUrl(url)}`),
    filters: [
      { name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'] },
    ],
  })
  if (canceled || !filePath) return { canceled: true }

  const ses = event.sender.session
  const targetUrl = new URL(url).href
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('下载超时'))
    }, 60000)

    const onWillDownload = (_e, item) => {
      if (item.getURL() !== targetUrl) return
      cleanup()
      item.setSavePath(filePath)
      item.once('done', (_ev, state) => {
        if (state === 'completed') resolve({ canceled: false, filePath })
        else reject(new Error(state === 'cancelled' ? '下载已取消' : '下载失败'))
      })
    }

    function cleanup() {
      clearTimeout(timer)
      ses.removeListener('will-download', onWillDownload)
    }

    ses.on('will-download', onWillDownload)
    event.sender.downloadURL(targetUrl)
  })
})

// ========== IPC：本地 TXT 小说导入 ==========
// 书架「导入本地 TXT」：主进程选文件 + 解码（UTF-8 优先，失败回退 GBK），
// 文本持久化在 userData/local-novels/<bookId>.txt（与 zplayer-cache 分离，
// 不参与 TTL/LRU 清理）；切分索引由渲染层 shared store 管理（pinia persist）。
const LOCAL_NOVEL_DIR = () => path.join(app.getPath('userData'), 'local-novels')
const LOCAL_NOVEL_ID_RE = /^[0-9a-f]{16}$/

function localNovelPath(bookId) {
  if (!LOCAL_NOVEL_ID_RE.test(String(bookId || ''))) throw new Error('非法的本地书 ID')
  return path.join(LOCAL_NOVEL_DIR(), `${bookId}.txt`)
}

// UTF-8 严格解码失败（无效序列）→ GBK（Electron 主进程带完整 ICU，TextDecoder 支持）
function decodeNovelFile(buf) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' }
  }
  catch {
    try {
      return { text: new TextDecoder('gbk').decode(buf), encoding: 'gbk' }
    }
    catch {
      throw new Error('无法识别文件编码（仅支持 UTF-8 / GBK）')
    }
  }
}

ipcMain.handle('zplayer-novel:local-pick', async () => {
  const picked = await showOpenDialogSafe({
    title: '选择本地 TXT 小说',
    defaultPath: app.getPath('downloads'),
    properties: ['openFile'],
    filters: [{ name: 'TXT 文本', extensions: ['txt', 'text'] }],
  })
  if (picked.canceled || !picked.filePaths?.[0]) return { canceled: true }
  const filePath = picked.filePaths[0]
  const buf = await fsp.readFile(filePath)
  const { text, encoding } = decodeNovelFile(buf)
  return {
    canceled: false,
    fileName: path.basename(filePath),
    sizeBytes: buf.length,
    encoding,
    text,
  }
})

ipcMain.handle('zplayer-novel:local-save', async (_e, { bookId, text }) => {
  const target = localNovelPath(bookId)
  await fsp.mkdir(LOCAL_NOVEL_DIR(), { recursive: true })
  // 原子写（与 zplayer-cache:write-text 同款 tmp+rename，防半截文件）
  const tmp = `${target}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    await fsp.writeFile(tmp, String(text ?? ''), 'utf8')
    await fsp.rename(tmp, target)
  }
  catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
  return { filePath: target }
})

ipcMain.handle('zplayer-novel:local-read', async (_e, { bookId }) => {
  try {
    const text = await fsp.readFile(localNovelPath(bookId), 'utf8')
    return { text }
  }
  catch {
    return { text: null }
  }
})

ipcMain.handle('zplayer-novel:local-delete', async (_e, { bookId }) => {
  await fsp.rm(localNovelPath(bookId), { force: true }).catch(() => {})
  return { ok: true }
})

// ========== IPC：小说流式导出 ==========
// 渲染层先另存为拿到目标路径，边抓章节边推字节（zplayer-novel:export-begin/write/patch/close）。
// 旧「整本抓完 → base64 一次性写」的 save-txt/epub/html 通道已下线（渲染层是唯一调用方，同步移除）。
// 句柄注册表/泄漏防护/取消语义见 novel-export-stream.js。
registerNovelExportStreamHandlers(ipcMain, {
  showSaveDialog: options => showSaveDialogSafe(options),
  defaultDir: () => app.getPath('documents'),
})

ipcMain.on('window-minimize', () => {
  mainWindow?.minimize()
})

ipcMain.on('window-maximize', () => {
  if (!mainWindow) return
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize()
  } else {
    mainWindow.maximize()
  }
})

ipcMain.on('window-close', () => {
  mainWindow?.close()
})

ipcMain.handle('window-is-maximized', () => {
  return mainWindow?.isMaximized() || false
})

// ========== zplayer-cache:// 协议 ==========
// 把本地缓存文件以流式 Response 提供给渲染层，支持 Range（HLS 分段 / 视频 seek）。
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
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range)
      if (m) {
        let start, end
        if (m[1]) {
          start = parseInt(m[1], 10)
          end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1
        }
        else if (m[2]) {
          // suffix range: bytes=-N → 取最后 N 字节（之前误返回前 N 字节）
          const len = parseInt(m[2], 10)
          start = Math.max(0, stat.size - len)
          end = stat.size - 1
        }
        else {
          start = 0
          end = stat.size - 1
        }
        if (start >= 0 && start < stat.size && start <= end) {
          headers['content-range'] = `bytes ${start}-${end}/${stat.size}`
          headers['content-length'] = String(end - start + 1)
          return new Response(
            Readable.toWeb(fs.createReadStream(abs, { start, end })),
            { status: 206, headers },
          )
        }
      }
    }

    headers['content-length'] = String(stat.size)
    return new Response(Readable.toWeb(fs.createReadStream(abs)), { status: 200, headers })
  }
  catch {
    return new Response('Not found', { status: 404 })
  }
}

// ========== 桌面宠物（AI 助手悬浮窗） ==========
// Z宝：透明无边框、置顶、跳过任务栏的独立小窗，常驻桌面。
// 即使主窗口关闭，宠物窗口仍保持运行（应用常驻托盘，托盘菜单可退出）。
let petWindow = null
let tray = null
let isQuitting = false
// 全屏播放暂避标记：true = 宠物因进入全屏被本模块隐藏（退出全屏时只恢复这种情况，
// 用户在设置/宠物菜单里手动藏起的不复活）
let petHiddenForFullscreen = false

function petStateFile() {
  return path.join(app.getPath('userData'), 'pet-state.json')
}

async function loadPetState() {
  try {
    const raw = await fsp.readFile(petStateFile(), 'utf8')
    const s = JSON.parse(raw)
    if (s && typeof s.x === 'number' && typeof s.y === 'number') {
      return { x: s.x, y: s.y }
    }
  }
  catch {}
  return null
}

function savePetState() {
  if (!petWindow || petWindow.isDestroyed()) return
  const [x, y] = petWindow.getPosition()
  fsp.writeFile(petStateFile(), JSON.stringify({ x, y }), 'utf8').catch(() => {})
}

function defaultPetPosition(width, height) {
  const wa = screen.getPrimaryDisplay().workArea
  return {
    x: wa.x + wa.width - width - 28,
    y: wa.y + wa.height - height - 28,
  }
}

async function createPetWindow({ show = true } = {}) {
  if (petWindow && !petWindow.isDestroyed()) {
    if (show) {
      petWindow.show()
      petWindow.focus()
    }
    return
  }
  const W = 200
  const H = 220
  const saved = await loadPetState()
  const pos = saved || defaultPetPosition(W, H)

  petWindow = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: W,
    height: H,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  petWindow.setAlwaysOnTop(true, 'floating')
  petWindow.setSkipTaskbar(true)
  if (process.platform === 'darwin') {
    petWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  if (isDev) {
    petWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}/pet.html`)
  }
  else {
    petWindow.loadFile(path.join(__dirname, '../dist/pet.html'))
  }

  petWindow.on('moved', () => savePetState())

  if (show) {
    petWindow.once('ready-to-show', () => {
      if (petWindow && !petWindow.isDestroyed()) petWindow.show()
    })
  }

  petWindow.on('closed', () => {
    petWindow = null
  })
}

function togglePetWindow() {
  if (petWindow && !petWindow.isDestroyed() && petWindow.isVisible()) {
    petWindow.hide()
    return false
  }
  createPetWindow()
  return true
}

// 托盘图标（内嵌 32x32 PNG：蓝底白色 Z）
const TRAY_ICON_B64 = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAIpUlEQVR4AX3BWa9e50GG4ft51/rGPc/29o4TO8apG8VqSxInpS1IkFgNoLYqolJP4IDSoIo/wAHyD+Cck/4CkBgkFIkDEEgMbcWUBEVuJhxsZ3vP37S/Ya13vQ97sL0dReK61JxZsMQZA+JzbCCAQ4aqCksgcUwS2JASMhgQRwSYUwIMCDAnjMkl/n/mscWNDb7+rW/y1p//Fb/0K1+nKAry2RnSeEwqI//2d/9I0e0hjhgwIMCcEqcEmBM5BsQZ8VkCc6o11SKlxAs3XmL54gajfp/69DTjbo9Br0deq1GYUwIMmM8zj+UGxEMGxGfYgMDA3f+9R3jvNv3+gPc/+pg8D0xGE5pTbRQjg4MDxEMGiTMGxBkBhiCeID5PnGo10NI8w/6AxYV5QgjMzs3RqNWYbjYZD0fkK0vk55ZxEGBssAED4ox4LEeAAfEZNics0MoiSon06TaFMupLi8y2W7TrOWPE8KBD6A+odnZBora6TNXrk4YjhLBAnLFBnAqYM+aEDQgcRFhfw70B3uuQY3ywR/v+J1ycDAif3OXpzDS6XapejyChZMqtHdSoE6anMAZzxiDxWI44IzBHBAa0MEva3oVYUavnXL90Dirxn+/eISVOrC7Nsr6+yngwoZnVqGS6hyOqTo9scR4VJRQFRogj4gki8AQDQhzLVpdgUkCMvHDlAj+8eYP7n3b499v3SOaxrd0u49GEjfVVOv0xRFhdmAGJ6qCD5mY4YR6zAXHEBJ4gwBgDzjLS4YhLF1Z47YVn+dO//lc2Dw4BIYlHJLG5vUetVmNudpruYMRUXifLM455NIZWk2M2j5ljIphHhDklID3YJtQyfnDzZX781k9JKfGIU6KWZzzS7Q0YxZJWq4ENH9/fY2N5AYdAGo2h3QIBAtucMEdMwJwwD0kggQLXL6/zP/f3mRSRK6tzHJM4IsqqIsiASTbD9WWm5qcBgyCXcJZhCabbpBCwhCUsQJwIiCNCAiSOWZAEz64v89HmHo08449+5w0atZwnGZEHOP/UGlUWyG2arQYY2lkgbzYgiLTfIVtdJFtZpHHlIvmFNajXMBA4YoF5SIAEIVBa2GamXWdjfZnv33yJ1cVpWvWMLIiqilx77hnOv/Q81Tvvs9/pMbO2BJn47ztbLM+2cZbhLCPFilRGJtv7lNt72EYSWd5o30KAAAkkLEGWQS5evLTOz27f5Uff+WV+6+Xn+PZXv8jNl7/Ix5/ucG/rgK9+7cvcffsDBiuL9L77OrWfvU2RZ3hcUtRrlAayQPP8KmQin50mtFsISKMJAXFGYAkrYInbmwf85e07LD+zxs+39nnrJ+/SThU3Lq/zJ29+m1arybv9QwaHQ8pzy4SdfcQRm6qKzM+2Ic9wWTK6c5/Y6eOiJG81qDo9BOQckYQBSyBBFsiW5onDMZ8OJqwszfPqFy4xPTkHZUQSl9dXuHHtInfubaG5acKkoP23/4TznMnOAXOtOl0DeQYpkbWbhFpOsbVHTAkQCAIIc0QcEZZwLWfhjV+FRgOHwMr8DNu9AaHZJEy1odmAPOO3X3uJ379xlTwP5HfuUtrs7nVxEekNJ8z0Djk3P42zQOwdksYFoV6DKiFxIsubrVtIUM+pX75I87nLzH3jVZLN3LUrWLBTVexu7vDapXPkM7Moz+mMC65fXKE2HvEPP73NnY83OTzok8oIawu4P2Q8Knh+bQG1m/SGYxgXUEaEwSAgy5utW0g4JcrhiOKgR2g3id0+k61dRvc3iaMxH+x2+bXrz7KxtMCxhivuf/ARpQMLK8t8dH+HThHR5fPUZWLnkCzL2Nzr882vXOW9B/vYCSUjG3HEkNVa7VsIBKgylJHi3ibF1g7FfhfHAhBVLadj+NKFFf7sv27zF//yH1ybanDh6Q1GFr/3xiv8+MEBtdkm4cP7VFUiZBlCTDUyhhKjSQEpIZsTNrkxWCCBDTbYECMKAWc1UIAEf/POh/z92+8zrNWwE1976hzXFuZZ6464fGGFK6tzjO894JPhhCzLEEcEu50BK4uz7Hf6IGEJ2UiBAOKEAAHiIQFGNqQKxRImE0jGRYmKyHujSBkr5qebkMyvP71K2u1xLCWDOHF3+4ClmTZIOASc54AwJqs127c4IRBggwQCJI4pCBTIEUVZQTIkc3llgevnl3n66lXS0nmuX7tGERP//JO3kUTIAmCcEp6eonc4gpVFsNGkIBiCbU6ZR5QSwUBMKCYUK4gVVVFCVaGy5M3Xv8Effut1LvziDcbTSwxToNZo8qPf/S7n15axjW1iWdFut9g+6GIJryyTpqYAYyBwwmCQQYhjThWkBCnhooRJgWPEZeQ3X32RWz/4HsvrT1GS0RsMGRaRw0nkcFzyyosvYJuUEsca9RqpSpCMD0eo1wMEmICNbbCxjZ0wxwQp4ZTAhhihKGkAb37nJlv7fUZFyW6nR29c0h9N2O8d0hmM+fKXnueYkznW649YqNchVdDpQqzABkPOQ8YYkUIGQVDLQeA8RyFgCcXIH//w+8zNTHM4GtOrEsPRBAFlZWwTU2LlwjrHUjISFGXJwW6HrFkjjicQI8YgyFMIOAhL0G6iVJFCRpidBomsitiGwYg/+N5vcO0XLnF3a4diEinLkiolipiIsaJCdIcjlOXU6zXKMnIs2ZRVBVNzKEbIA641YVKQkwllGWrUIQt4PEGNAL0BCiJNSpq1jJdf+QpLzzzFOw/26Xa6jEdjMolYJZRlxCoxKUomk5I8z2m2W5TdHiAw0MhRLCEZJ0OqwCYX4KJEVQUxgU0QeBJRFlAy6+c32Di3ws/f+5Da3BzlpCROCqqyJGvUCSFQjAvKWDE66BICYHNCoAxCMj7ooyBCniGMkskpIgHhKgJCHBmXiCOxYm52mi9cvUJ3r0tVmXRwyGg0pl7LiTGikJGqCgypqoiTglRVpJRAIgQRQoCiRBwxKFYgMPB/+5h3FU3H4ywAAAAASUVORK5CYII='

function createTray() {
  if (tray) return
  const icon = nativeImage.createFromDataURL(`data:image/png;base64,${TRAY_ICON_B64}`)
  tray = new Tray(icon)
  tray.setToolTip('ZPlayer · Z宝 AI 助手')
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show()
          mainWindow.focus()
        }
        else {
          createWindow()
        }
      },
    },
    {
      label: '显示 / 隐藏桌面宠物',
      click: () => togglePetWindow(),
    },
    { type: 'separator' },
    {
      label: '退出 ZPlayer',
      click: () => app.quit(),
    },
  ]))
  tray.on('double-click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
      mainWindow.focus()
    }
    else {
      createWindow()
    }
  })
}

// ========== 桌面宠物 IPC ==========
ipcMain.handle('pet-window:toggle', () => togglePetWindow())
ipcMain.handle('pet-window:hide', () => {
  // 主动隐藏会取消挂起的"全屏退出恢复"，避免把用户刚手动藏掉的宠物又拉出来
  petHiddenForFullscreen = false
  if (petWindow && !petWindow.isDestroyed()) petWindow.hide()
})
ipcMain.handle('pet-window:show', () => createPetWindow())
// 视频全屏播放暂避：DPlayer requestFullscreen 时置顶 pet 窗会浮在视频上方。
// 进入全屏且宠物可见 → 隐藏并记住；退出全屏只恢复"因全屏藏起的"那种情况。
ipcMain.handle('pet-window:set-fullscreen', (_event, fullscreen) => {
  if (fullscreen) {
    if (petWindow && !petWindow.isDestroyed() && petWindow.isVisible()) {
      petWindow.hide()
      petHiddenForFullscreen = true
    }
    return
  }
  if (!petHiddenForFullscreen) return
  petHiddenForFullscreen = false
  if (petWindow && !petWindow.isDestroyed()) petWindow.show()
})
ipcMain.handle('pet-window:set-size', (_event, size) => {
  if (!petWindow || petWindow.isDestroyed()) return
  const w = Math.max(180, Math.round((size && size.width) || 200))
  const h = Math.max(200, Math.round((size && size.height) || 220))
  petWindow.setSize(w, h, false)
  // 展开聊天时窗口可能超出屏幕（宠物默认贴右下角），拉回工作区内保证完整可见
  const [x, y] = petWindow.getPosition()
  const wa = screen.getDisplayNearestPoint({ x: x + w / 2, y: y + h / 2 }).workArea
  const nx = Math.min(Math.max(x, wa.x), wa.x + wa.width - w)
  const ny = Math.min(Math.max(y, wa.y), wa.y + wa.height - h)
  if (nx !== x || ny !== y) petWindow.setPosition(nx, ny)
  savePetState()
})
ipcMain.handle('pet-window:move-by', (_event, delta) => {
  if (!petWindow || petWindow.isDestroyed()) return
  const [x, y] = petWindow.getPosition()
  petWindow.setPosition(x + Math.round((delta && delta.dx) || 0), y + Math.round((delta && delta.dy) || 0))
  savePetState()
})
// 视线跟随：全局光标位置 + 宠物窗口边界（渲染层据此把瞳孔转向鼠标）
ipcMain.handle('pet-window:get-cursor', () => {
  if (!petWindow || petWindow.isDestroyed()) return null
  const pt = screen.getCursorScreenPoint()
  const b = petWindow.getBounds()
  return { x: pt.x, y: pt.y, bounds: { x: b.x, y: b.y, width: b.width, height: b.height } }
})
ipcMain.handle('pet-window:open-main', async () => {
  const win = await ensureMainWindow()
  if (win) {
    win.show()
    win.focus()
  }
})

// 桌面宠物桥：在 mainWindow 渲染进程执行 window.__petBridge（搜索 / 打开详情）
ipcMain.handle('pet-window:search-movie', async (_event, keyword) => {
  try {
    const win = await ensureMainWindow()
    if (!win) return []
    const kw = String(keyword || '').trim()
    if (!kw) return []
    const js = 'window.__petBridge ? window.__petBridge.searchMovie(' + JSON.stringify(kw) + ') : Promise.resolve({ __error: "bridge-not-ready" })'
    const result = await win.webContents.executeJavaScript(js, true)
    if (result && result.__error) return []
    return Array.isArray(result) ? result : []
  }
  catch (err) {
    console.warn('[main] pet search-movie failed:', err)
    return []
  }
})
ipcMain.handle('pet-window:open-detail', async (_event, payload) => {
  try {
    const win = await ensureMainWindow()
    if (!win) return
    win.show()
    win.focus()
    const id = payload && (payload.id || payload)
    if (!id) return
    await win.webContents.executeJavaScript(
      'window.__petBridge ? window.__petBridge.openDetail(' + JSON.stringify(String(id)) + ') : null',
      true,
    )
  }
  catch (err) {
    console.warn('[main] pet open-detail failed:', err)
  }
})

// 桌面宠物桥：在主窗口渲染进程执行 window.__petBridge（小说 / 漫画 / 音乐搜索 + 详情跳转 + 直接播放）
ipcMain.handle('pet-window:search-novel', async (_event, keyword) => {
  try {
    const win = await ensureMainWindow()
    if (!win) return []
    const kw = String(keyword || '').trim()
    if (!kw) return []
    const js = 'window.__petBridge ? window.__petBridge.searchNovel(' + JSON.stringify(kw) + ') : Promise.resolve({ __error: "bridge-not-ready" })'
    const result = await win.webContents.executeJavaScript(js, true)
    if (result && result.__error) return []
    return Array.isArray(result) ? result : []
  }
  catch (err) {
    console.warn('[main] pet search-novel failed:', err)
    return []
  }
})
ipcMain.handle('pet-window:search-comic', async (_event, keyword) => {
  try {
    const win = await ensureMainWindow()
    if (!win) return []
    const kw = String(keyword || '').trim()
    if (!kw) return []
    const js = 'window.__petBridge ? window.__petBridge.searchComic(' + JSON.stringify(kw) + ') : Promise.resolve({ __error: "bridge-not-ready" })'
    const result = await win.webContents.executeJavaScript(js, true)
    if (result && result.__error) return []
    return Array.isArray(result) ? result : []
  }
  catch (err) {
    console.warn('[main] pet search-comic failed:', err)
    return []
  }
})
ipcMain.handle('pet-window:search-music', async (_event, keyword) => {
  try {
    const win = await ensureMainWindow()
    if (!win) return []
    const kw = String(keyword || '').trim()
    if (!kw) return []
    const js = 'window.__petBridge ? window.__petBridge.searchMusic(' + JSON.stringify(kw) + ') : Promise.resolve({ __error: "bridge-not-ready" })'
    const result = await win.webContents.executeJavaScript(js, true)
    if (result && result.__error) return []
    return Array.isArray(result) ? result : []
  }
  catch (err) {
    console.warn('[main] pet search-music failed:', err)
    return []
  }
})
ipcMain.handle('pet-window:open-novel-detail', async (_event, payload) => {
  try {
    const win = await ensureMainWindow()
    if (!win) return
    win.show()
    win.focus()
    if (!payload || !payload.site || !payload.bookId) return
    await win.webContents.executeJavaScript(
      'window.__petBridge ? window.__petBridge.openNovelDetail(' + JSON.stringify(payload) + ') : null',
      true,
    )
  }
  catch (err) {
    console.warn('[main] pet open-novel-detail failed:', err)
  }
})
ipcMain.handle('pet-window:open-comic-detail', async (_event, payload) => {
  try {
    const win = await ensureMainWindow()
    if (!win) return
    win.show()
    win.focus()
    if (!payload || !payload.site || !payload.bookId) return
    await win.webContents.executeJavaScript(
      'window.__petBridge ? window.__petBridge.openComicDetail(' + JSON.stringify(payload) + ') : null',
      true,
    )
  }
  catch (err) {
    console.warn('[main] pet open-comic-detail failed:', err)
  }
})
ipcMain.handle('pet-window:play-music', async (_event, song) => {
  try {
    const win = await ensureMainWindow()
    if (!win) return false
    win.show()
    win.focus()
    if (!song || !song.id) return false
    const js = 'window.__petBridge ? window.__petBridge.playMusic(' + JSON.stringify(song) + ') : Promise.resolve({ __error: "bridge-not-ready" })'
    const result = await win.webContents.executeJavaScript(js, true)
    if (result && result.__error) return false
    return result === true
  }
  catch (err) {
    console.warn('[main] pet play-music failed:', err)
    return false
  }
})
// ========== IPC: 自动更新 ==========
ipcMain.handle('update:check', () => checkForUpdates())
ipcMain.handle('update:download', () => startDownloadUpdate())
ipcMain.handle('update:cancel', () => cancelDownloadUpdate())
ipcMain.handle('update:install', () => installUpdate())
ipcMain.handle('update:status', () => getUpdateStatus())

// ========== IPC: 全局媒体快捷键 ==========
ipcMain.handle('shortcuts:get', () => getGlobalShortcuts())
ipcMain.handle('shortcuts:set', (_event, config) => setGlobalShortcuts(config))

ipcMain.handle('app:quit', () => app.quit())

// ========== IPC: 直播频道级测速 ==========
// 对单个频道 URL 做 Range: bytes=0-1 请求, 返回延迟 + IPv4/IPv6 标记。
// 渲染层频道列表点「测速」按钮调用, 并发限流在渲染层做。
ipcMain.handle('zplayer:channel-speed-test', async (_event, url) => {
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { ok: false, error: 'invalid url' }
  const t0 = Date.now()
  try {
    // DNS 解析: 判断 IPv4 还是 IPv6
    let ipVersion = "unknown" // IPv4 | IPv6 | unknown
    try {
      const hostname = new URL(url).hostname
      const result = await dnsLookup(hostname, { all: true })
      const hasV6 = result.some(r => r.family === 6)
      const hasV4 = result.some(r => r.family === 4)
      ipVersion = hasV6 && !hasV4 ? 'IPv6' : hasV4 && !hasV6 ? 'IPv4' : hasV6 && hasV4 ? 'IPv4' : 'unknown'
    } catch {}

    // Range 请求: 只拉 1 字节, 测延迟
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    const resp = await fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-1', ...buildResourceHeaders(url) },
      signal: controller.signal,
      redirect: 'follow',
    })
    clearTimeout(timer)
    const latency = Date.now() - t0

    if (resp.status === 200 || resp.status === 206 || resp.status === 302) {
      // 释放连接(2026-09 审计 3.6):部分 IPTV 上游忽略 Range,不 cancel 会持续拉整段
      // ts 流,批量测速几百频道时占满连接池并浪费带宽
      await resp.body?.cancel().catch(() => {})
      return { ok: true, latency, ipVersion }
    }
    await resp.body?.cancel().catch(() => {})
    return { ok: false, latency, ipVersion, error: `HTTP ${resp.status}` }
  } catch (err) {
    return { ok: false, latency: Date.now() - t0, error: err?.message || String(err) }
  }
})

// ========== 桌面歌词窗口 ==========
let lyricWindow = null

function createLyricWindow() {
  if (lyricWindow && !lyricWindow.isDestroyed()) {
    lyricWindow.show()
    lyricWindow.focus()
    return
  }
  const W = 800
  const H = 100
  const { screen } = require('electron')
  const display = screen.getPrimaryDisplay()
  const x = Math.round((display.workAreaSize.width - W) / 2)
  const y = Math.round(display.workAreaSize.height - H - 60)

  lyricWindow = new BrowserWindow({
    x, y,
    width: W,
    height: H,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  lyricWindow.setAlwaysOnTop(true, 'floating')
  lyricWindow.setSkipTaskbar(true)
  if (process.platform === 'darwin') {
    lyricWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  if (isDev) {
    lyricWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}/lyric.html`)
  }
  else {
    lyricWindow.loadFile(path.join(__dirname, '../dist/lyric.html'))
  }

  lyricWindow.once('ready-to-show', () => {
    if (lyricWindow && !lyricWindow.isDestroyed()) lyricWindow.show()
  })

  lyricWindow.on('closed', () => { lyricWindow = null })
}

function hideLyricWindow() {
  if (lyricWindow && !lyricWindow.isDestroyed()) lyricWindow.hide()
}

function toggleLyricWindow() {
  if (lyricWindow && !lyricWindow.isDestroyed() && lyricWindow.isVisible()) {
    lyricWindow.hide()
    return false
  }
  createLyricWindow()
  return true
}

ipcMain.handle('lyric-window:toggle', () => toggleLyricWindow())
ipcMain.handle('lyric-window:show', () => createLyricWindow())
ipcMain.handle('lyric-window:hide', () => hideLyricWindow())
ipcMain.handle('lyric-window:is-visible', () => {
  return !!(lyricWindow && !lyricWindow.isDestroyed() && lyricWindow.isVisible())
})
ipcMain.handle('lyric-window:send-lyric', (_e, data) => {
  if (lyricWindow && !lyricWindow.isDestroyed() && lyricWindow.webContents) {
    lyricWindow.webContents.send('lyric:update', data)
  }
})

// ========== 应用生命周期 ==========

// ========== 观影室 Socket.IO 服务器 IPC ==========
ipcMain.handle('watch-room:server:start', async (_event, options) => {
  try {
    return await startWatchRoomServer(options || {})
  } catch (err) {
    return { running: false, error: err && err.message ? err.message : String(err) }
  }
})
ipcMain.handle('watch-room:server:stop', async () => {
  await stopWatchRoomServer()
  return getWatchRoomServerInfo()
})
ipcMain.handle('watch-room:server:status', () => getWatchRoomServerInfo())

// ========== 本地 drpy/TVBox 脚本目录 IPC ==========
// 选择目录 + 扫描 .js/.py + 启动/停止本地 HTTP 服务。.js 走远程 drpy2 API +
// 本地 ext，.py 直接把本地文件 API 当 api（参考 zyfun tvbox.ts）。
ipcMain.handle('tvbox:select-directory', async () => {
  // 与 dialogParent()/showOpenDialogSafe 统一(聚焦窗 → 存活主窗 → 非模态)
  const result = await showOpenDialogSafe({
    title: '选择 drpy/TVBox 脚本目录',
    properties: ['openDirectory'],
  })
  if (result.canceled || !result.filePaths?.length) return { canceled: true, path: '' }
  return { canceled: false, path: result.filePaths[0] }
})

ipcMain.handle('tvbox:scan-scripts', async (_event, dir) => {
  if (!dir || typeof dir !== 'string') return { ok: false, scripts: [], error: 'no dir' }
  try {
    const scripts = await scanTvboxScripts(dir, 3)
    return { ok: true, scripts, dir }
  } catch (err) {
    return { ok: false, scripts: [], error: err && err.message ? err.message : String(err) }
  }
})

ipcMain.handle('tvbox:start-server', async (_event, dir) => {
  if (!dir || typeof dir !== 'string') return { ok: false, error: 'no dir', info: getTvboxServerInfo() }
  try {
    const info = await startTvboxServer(dir)
    return { ok: !!info.running, info }
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err), info: getTvboxServerInfo() }
  }
})

ipcMain.handle('tvbox:stop-server', async () => {
  const info = await stopTvboxServer()
  return { ok: true, info }
})

ipcMain.handle('tvbox:server-status', () => ({ ok: true, info: getTvboxServerInfo() }))

// ========== TV 局域网一键配对 ==========
function sendTvPairingEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('tv-pairing:event', payload)
  }
}

ipcMain.handle('tv-pairing:start', async (_event, options) => {
  try {
    return await startTvPairingServer(options || {}, sendTvPairingEvent)
  }
  catch (err) {
    return {
      running: false,
      error: err && err.message ? err.message : String(err),
    }
  }
})

ipcMain.handle('tv-pairing:stop', async () => stopTvPairingServer())
ipcMain.handle('tv-pairing:status', () => getTvPairingServerInfo())

// ========== 系统深链协议 (zplayer://) ==========
// 注册 zplayer:// 协议，让浏览器/外部程序直接唤起 ZPlayer。
// 支持的 URL 格式:
//   zplayer://play?url=<encoded-url>      → 播放指定视频 URL
//   zplayer://search?q=<keyword>           → 搜索关键词
//   zplayer://open?id=<vod-id>             → 打开详情页
function handleDeepLink(deepUrl) {
  try {
    const u = new URL(deepUrl)
    const action = u.hostname.toLowerCase()
    const params = u.searchParams
    ensureMainWindow().then((win) => {
      if (!win) return
      win.show()
      win.focus()
      if (action === 'play') {
        const url = params.get('url')
        // 只放行 http/https,防 file:/javascript: 等协议被播放器拉起(2026-09 审计 3.2)
        if (url && /^https?:\/\//i.test(url)) win.webContents.send('deep-link:play', { url, name: params.get('name') || '' })
      } else if (action === 'search') {
        const q = params.get('q')
        if (q) win.webContents.send('deep-link:search', { keyword: q })
      } else if (action === 'open') {
        const id = params.get('id')
        if (id) win.webContents.send('deep-link:open', { id })
      }
    })
  } catch (err) {
    console.warn('[deep-link] failed to parse URL:', deepUrl, err)
  }
}

function registerDeepLink() {
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('zplayer', process.execPath, [process.argv[1]])
    }
  } else {
    app.setAsDefaultProtocolClient('zplayer')
  }
}

// macOS: 从 dock/浏览器点击 zplayer:// 链接时触发
app.on('open-url', (event, url) => {
  if (url.startsWith('zplayer://')) {
    event.preventDefault()
    handleDeepLink(url)
  }
})

// Windows/Linux: 第二个实例启动时，协议 URL 通过 argv 传入
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
    else {
      // 主窗口已关闭但应用因桌面宠物托盘常驻：再点快捷方式 = 重新拉起主窗口
      // （此前缺这个分支，关窗后点桌面图标毫无反应，只能从托盘菜单打开）
      createWindow()
    }
    const deepUrl = argv.find(a => a.startsWith('zplayer://'))
    if (deepUrl) handleDeepLink(deepUrl)
  })
}

app.on('ready', () => {
  setupCorsBypass()
  // 剪贴板磁力监听：electron clipboard 只在 ready 后可用（迅雷式复制弹出）
  startMagnetClipboardWatchOnce()
  // 预热 TMDB 本地代理：命中后给渲染层 <img> 设 session PAC（演员照片可加载）
  applyTmdbSessionProxy().catch(() => {})
  protocol.handle('zplayer-cache', handleCacheProtocol)
  // 先立启动画面：它是独立小 chunk（几 KB），几帧内就能出画面；
  // 主窗随后才去解析 4.85MB 主包，这段空白正好被启动画面盖住。
  createSplashWindow()
  createWindow()
  initAutoUpdater(() => mainWindow)
  createPetWindow()
  createTray()
  registerDeepLink()

  // ========== 全局快捷键 + Boss Key ==========
  // Boss Key (默认 Alt+`): 一键隐藏所有窗口 + 暂停播放 + 静音。再按一次恢复。
  // 窗口隐藏期间托盘常驻，双击托盘或再按 Boss Key 即可恢复。
  let bossKeyHidden = false
  globalShortcut.register('Alt+`', () => {
    bossKeyHidden = !bossKeyHidden
    const allWindows = BrowserWindow.getAllWindows()
    if (bossKeyHidden) {
      // 隐藏所有窗口 + 通知渲染进程暂停播放 + 静音
      for (const win of allWindows) {
        if (!win.isDestroyed()) {
          win.webContents.setAudioMuted(true)
          win.hide()
        }
      }
      mainWindow?.webContents.send('boss-key:toggle', true)
    } else {
      // 恢复主窗口 + 取消静音 + 通知渲染进程恢复播放
      for (const win of allWindows) {
        if (!win.isDestroyed()) {
          win.show()
          win.webContents.setAudioMuted(false)
        }
      }
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus()
      mainWindow?.webContents.send('boss-key:toggle', false)
    }
  })

  // 可配置媒体快捷键（独立于 Boss Key，服务内部只注销自己管理的 accelerator）
  initGlobalShortcuts(() => mainWindow).catch((err) => {
    console.warn('[shortcuts] init failed:', err)
  })
})

// 防止 globalShortcut 泄漏：退出时注销所有快捷键
// ========== IPC：WebDAV 媒体流代理（zplayer:webdav-media，<video> 无法带认证头）==========
// 凭据来自渲染层持久化的用户配置，经 register 进主进程内存表（不落盘）；流端点
// /dav?token=&acc=&path= 附加 Basic 认证转发 + Range 透传。
ipcMain.handle('zplayer:webdav-media:register', (_e, input) => {
  try {
    if (!input || typeof input.baseUrl !== 'string' || !/^https?:\/\//i.test(input.baseUrl)) {
      return { ok: false, error: 'WebDAV 地址需以 http(s):// 开头' }
    }
    if (!input.username || typeof input.password !== 'string') {
      return { ok: false, error: 'WebDAV 账号信息不完整' }
    }
    const r = registerWebDAVAccount({ baseUrl: input.baseUrl, username: input.username, password: input.password })
    return { ok: true, ...r }
  } catch (e) {
    return { ok: false, error: e.message }
  }
})
ipcMain.handle('zplayer:webdav-media:remove', (_e, accId) => {
  removeWebDAVAccount(String(accId || ''))
  return { ok: true }
})

// ========== IPC：缓存视频导出 mp4（zplayer-cache:mp4，ffmpeg-static remux）==========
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

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  stopPanService() // 内置网盘搜索服务（pansou 子进程）随应用退出
  stopDrpyGateway() // drpy 本地网关（引擎沙箱会话池）随应用退出
  stopLocalMediaService() // 本地媒体流服务（白名单随服务关闭清空）
  stopWebDAVMediaService() // WebDAV 媒体流代理（账号表随服务关闭清空）
})

// 酷狗移动端 API（mobilecdn.kugou.com / m.kugou.com 等）证书 CN/SAN 与请求域名不匹配，
// Chromium 默认拒绝（ERR_CERT_COMMON_NAME_INVALID）→ 跨源搜索全程失败。
// 仅对该特定错误 + kugou 已知 API/CDN 子域放行，不影响其他域名的证书校验。
app.on('certificate-error', (event, _webContents, url, error, _certificate, callback) => {
  if (error === 'ERR_CERT_COMMON_NAME_INVALID') {
    try {
      const ALLOWED_KUGOU_HOSTS = [
        'mobilecdn.kugou.com',
        'm.kugou.com',
        'imge.kugou.com',
        'trackercdn.kugou.com',
      ]
      if (ALLOWED_KUGOU_HOSTS.includes(new URL(url).hostname)) {
        event.preventDefault()
        callback(true)
        return
      }
    } catch {}
  }
  callback(false)
})

app.on('window-all-closed', () => {
  // 桌面宠物常驻：主窗口关闭时应用不退出（托盘菜单可退出）
  if (process.platform !== 'darwin' && (!petWindow || petWindow.isDestroyed())) {
    app.quit()
  }
})

app.on('before-quit', () => {
  isQuitting = true
  stopWatchRoomServer()
  stopTvboxServer()
  stopTvPairingServer()
  stopTorrentService()
  void closeAllNovelExportHandles()
})

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow()
  }
})
