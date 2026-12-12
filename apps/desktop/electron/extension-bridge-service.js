// ========== 浏览器插件源同步桥（zplayer extension bridge，Electron 主进程） ==========
// 给 zplayer 浏览器插件（apps/extension）「一键同步桌面源」用的 localhost 只读服务。
// 数据模型 = 推送缓存：渲染层 watch site store 把 Site[] 经 zplayer:ext-bridge:sites:set
// 推进主进程模块级缓存（启动即推 + deep watch），HTTP 层只读吐快照。刻意不用 share-server
// 那套 reqId 挂起表/超时桥——那是主进程向渲染层按需讨结果的模型；本服务数据全量、
// 「源列表只能在渲染层存活时被修改」天然保证缓存不过期，推送模型没有挂起点。
//
// 安全姿态（刻意无 token，与 share-server 不同）：
//   - 只绑 127.0.0.1（不出本机），纯只读 GET（/health + /api/sites），无任何写面；
//   - CORS/PNA 精准开口：扩展 SW fetch http://127.0.0.1 需要本服务回 PNA 同意头
//     （Access-Control-Allow-Private-Network / -Local-Network-Access，含 OPTIONS 预检），
//     无头服务会被浏览器的本机访问检查拦在门外（win-cdp-sync-probe.mts 真链路验证：
//     带头后 Chrome 155/156 扩展 SW→127.0.0.1 可通）。ACAO 只回显 chrome-extension://
//     origin——扩展本来就有读权限；普通网站 preflight 拿不到 ACAO → 响应不可读，
//     源清单不向任意网页外泄；
//   - token 会毁掉「一键同步」体验（用户不可能去桌面端抄 token 给插件），
//     localhost 只读 + 定向 CORS + Host 校验的风险面足够小；
//   - Host 头只认 127.0.0.1 / localhost（防 DNS rebinding：恶意页面把自有域名解析到
//     127.0.0.1 后发起同源请求，Host 会是它的域名，直接拒）。
//
// 端口窗口 29070-29089 与 service 标识的单一事实源在 @zplayer/shared/extension-bridge/contracts
//（插件探测侧同源 import，改动即两端同见；账本注释见 share-server.js 头部）。
// in-process 服务无子进程，无孤儿收养问题（对比 pan-service）；生命周期 = ensure 拉起 +
// will-quit 关闭，pendingEnsure 并发去重照 pan-service 惯例。
import http from 'node:http'
import net from 'node:net'
import { BRIDGE_PORT_BASE as PORT_BASE, BRIDGE_PORT_SPAN as PORT_SPAN, BRIDGE_SERVICE_ID as SERVICE_ID } from '@zplayer/shared/extension-bridge/contracts'

const HOSTNAME_RE = /^(localhost|127\.0\.0\.1)(:\d+)?$/i

let server = null
let serverPort = 0
let pendingEnsure = null
let cachedSites = []
/** 渲染层按需拉取器（pet-bridge 惯例：executeJavaScript 调主窗口全局函数）。推缓存是第一道，
 *  拉取是第二道——推送链路断（sites:0 疑团，2026-10-24）时同步仍可用。 */
let sitesProvider = null
/** 深链播放分发器（main.js 注入：ensureMainWindow → webContents.send('deep-link:play')）。
 *  插件「桌面端接力」走 HTTP 直连（无 zplayer:// 协议的原生确认框）。 */
let playHandler = null

/** 注册按需拉取器：getWebContents 返回主窗口 webContents（或 null=窗口未就绪/已销毁） */
function setExtBridgeSitesProvider(provider) {
  sitesProvider = provider
}

/** 注册播放分发器：返回 { ok } 或 { ok:false, error } */
function setExtBridgePlayHandler(handler) {
  playHandler = handler
}

/** 注册收藏/观看记录合并分发器：payload {history, favorites} → 渲染层合并进 store */
let collectionHandler = null
function setExtBridgeCollectionHandler(handler) {
  collectionHandler = handler
}

/** 「桌面在播」按需拉（executeJavaScript 调渲染层 __zpContinueWatchProvider）：3s 超时防挂起 */
async function pullContinueWatch() {
  if (!sitesProvider) return null
  try {
    const wc = sitesProvider()
    if (!wc || !wc.executeJavaScript) return null
    const json = await Promise.race([
      wc.executeJavaScript('window.__zpContinueWatchProvider ? window.__zpContinueWatchProvider() : null', true),
      new Promise(resolve => setTimeout(() => resolve(null), 3000)),
    ])
    if (typeof json !== 'string' || !json) return null
    const parsed = JSON.parse(json)
    if (!Array.isArray(parsed)) return null
    return parsed
  }
  catch {
    return null
  }
}

/** /api/continue-watch：桌面 history 最近在播（插件 popup 反向接力）。只吐插件需要的字段 */
async function handleContinueWatchRequest(req, res, send) {
  try {
    const host = req.headers.host || ''
    if (!HOSTNAME_RE.test(host)) return send(403, { ok: false, error: 'forbidden host' })
    const cors = corsHeadersFor(req)
    const list = await pullContinueWatch()
    const items = Array.isArray(list) ? list.slice(0, 8).map((h) => ({
      id: String(h?.id ?? '').slice(0, 200),
      name: String(h?.name ?? '').slice(0, 200),
      ...(typeof h?.pic === 'string' && /^https?:\/\//i.test(h.pic) ? { pic: h.pic.slice(0, 500) } : {}),
      siteId: String(h?.siteId ?? '').slice(0, 200),
      playFlag: String(h?.playFlag ?? '').slice(0, 50),
      episodeIndex: Number.isInteger(h?.episodeIndex) ? h.episodeIndex : 0,
      episodeName: String(h?.episodeName ?? '').slice(0, 100),
      progress: Number(h?.progress) || 0,
      duration: Number(h?.duration) || 0,
      updatedAt: Number(h?.updatedAt) || 0,
      // playUrls 是「第N集$url」复合串形态——按「含 http(s) URL 段」收（整串 ^https 校验
      // 会把全部复合串滤光，2026-10-25 桥测试实报），file:/javascript: 伪协议仍被拒
      playUrls: Array.isArray(h?.playUrls)
        ? h.playUrls.filter((u) => {
            const raw = String(u)
            if (/^(file|javascript|data|blob):/i.test(raw)) return false
            const seg = raw.includes('$') ? raw.slice(raw.indexOf('$') + 1) : raw
            return /^https?:\/\//i.test(seg)
          }).slice(0, 20).map(u => String(u))
        : [],
    })).filter(h => h.id && h.siteId) : []
    send(200, { ok: true, service: SERVICE_ID, items }, cors)
  }
  catch (err) {
    send(500, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

/** 收藏/观看记录白名单清洗：字段收敛 + 长度截断 + 容量上限，防任意字段注入桌面 store */
function sanitizeCollectionPayload(payload) {
  const out = {}
  if (Array.isArray(payload?.history)) {
    out.history = payload.history.slice(0, 100).map((h) => {
      const epMap = {}
      if (h?.episodeProgressMap && typeof h.episodeProgressMap === 'object') {
        for (const [k, v] of Object.entries(h.episodeProgressMap).slice(0, 200)) {
          const idx = Number(k)
          if (Number.isInteger(idx) && v && typeof v === 'object') {
            epMap[idx] = { progress: Number(v.progress) || 0, duration: Number(v.duration) || 0 }
          }
        }
      }
      return {
        id: String(h?.id ?? '').slice(0, 200),
        name: String(h?.name ?? '').slice(0, 200),
        // pic 只收 http(s)（渲染层 <img> 直载，防 javascript: 等伪协议注入）
        ...(typeof h?.pic === 'string' && /^https?:\/\//i.test(h.pic) ? { pic: h.pic.slice(0, 500) } : {}),
        siteId: String(h?.siteId ?? '').slice(0, 200),
        playFlag: String(h?.playFlag ?? '直链').slice(0, 50),
        episodeIndex: Number.isInteger(h?.episodeIndex) ? h.episodeIndex : 0,
        episodeName: String(h?.episodeName ?? '').slice(0, 100),
        playUrls: Array.isArray(h?.playUrls)
          ? h.playUrls.filter(u => /^https?:\/\//i.test(String(u))).slice(0, 20).map(u => String(u))
          : [],
        progress: Number(h?.progress) || 0,
        duration: Number(h?.duration) || 0,
        updatedAt: Number(h?.updatedAt) || 0,
        episodeProgressMap: epMap,
      }
    }).filter(h => h.id && h.siteId)
  }
  if (Array.isArray(payload?.favorites)) {
    out.favorites = payload.favorites.slice(0, 100).map((f) => {
      const item = f?.item ?? {}
      return {
        action: f?.action === 'remove' ? 'remove' : 'add',
        item: {
          id: String(item?.id ?? '').slice(0, 200),
          name: String(item?.name ?? '').slice(0, 200),
          ...(typeof item?.pic === 'string' && /^https?:\/\//i.test(item.pic) ? { pic: item.pic.slice(0, 500) } : {}),
          siteId: String(item?.siteId ?? '').slice(0, 200),
          addedAt: Number(item?.addedAt) || 0,
        },
      }
    }).filter(f => f.item.id && f.item.siteId)
  }
  return out
}

/** /api/collection 分发：清洗后交 collectionHandler（渲染层合并进 history/favorite store） */
async function handleCollectionRequest(req, res, send) {
  try {
    const host = req.headers.host || ''
    if (!HOSTNAME_RE.test(host)) return send(403, { ok: false, error: 'forbidden host' })
    const cors = corsHeadersFor(req)
    // 收紧 text/plain 简单请求：恶意网页可用它绕过预检直接打到写面（响应不可读但副作用生效）。
    // 合法插件固定发 application/json（desktop-sync.ts），按 Content-Type 拦不影响一键同步。
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      return send(415, { ok: false, error: '仅接受 application/json' }, cors)
    }
    if (!collectionHandler) return send(503, { ok: false, error: '合并分发器未就绪' }, cors)
    let body = ''
    for await (const chunk of req) body += chunk
    let payload
    try {
      payload = JSON.parse(body || '{}')
    }
    catch {
      return send(400, { ok: false, error: 'body 不是合法 JSON' }, cors)
    }
    const cleaned = sanitizeCollectionPayload(payload)
    const hasHistory = Array.isArray(cleaned.history) && cleaned.history.length > 0
    const hasFavorites = Array.isArray(cleaned.favorites) && cleaned.favorites.length > 0
    // 注意空数组是 truthy——必须按长度判定，否则清洗后为空载荷会 200 空转发
    if (!hasHistory && !hasFavorites) return send(400, { ok: false, error: '无有效的收藏/观看记录' }, cors)
    const result = await collectionHandler(cleaned)
    send(result?.ok ? 200 : 502, result?.ok ? { ok: true } : { ok: false, error: result?.error || '合并分发失败' }, cors)
  }
  catch (err) {
    send(500, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * 从主窗口渲染层现场拉 Site[]（JSON 字符串经 executeJavaScript 过 IPC，绕开 Vue proxy
 * 结构化克隆问题）。3s 超时防挂起；页面未就绪/异常返回 null（调用方回退缓存）。
 */
async function pullSitesFromRenderer() {
  if (!sitesProvider) return null
  try {
    const wc = sitesProvider()
    if (!wc || !wc.executeJavaScript) return null
    const json = await Promise.race([
      wc.executeJavaScript('window.__zpSitesProvider ? window.__zpSitesProvider() : null', true),
      new Promise(resolve => setTimeout(() => resolve(null), 3000)),
    ])
    if (typeof json !== 'string' || !json) return null
    const parsed = JSON.parse(json)
    if (!Array.isArray(parsed)) return null
    return parsed
  }
  catch {
    return null
  }
}

/** 形状校验 + 规范化（推送与按需拉共用核心）：数组 + id 为字符串的条目才收 */
function sanitizeSites(payload) {
  if (!Array.isArray(payload)) return null
  return payload.filter(s => s && typeof s === 'object' && typeof s.id === 'string').map(s => ({
    id: s.id,
    name: String(s.name ?? ''),
    url: String(s.url ?? ''),
    type: String(s.type ?? ''),
    enabled: s.enabled !== false,
    ...(s.ext !== undefined && (typeof s.ext === 'string' || (typeof s.ext === 'object' && s.ext !== null && !Array.isArray(s.ext))) ? { ext: s.ext } : {}),
  }))
}

/** 渲染层推送的 Site[] 落缓存 */
function setExtBridgeSites(payload) {
  const sites = sanitizeSites(payload)
  if (!sites) return { ok: false, error: 'payload 不是数组' }
  cachedSites = sites
  // 推送可观察性：sites:0 而源管理有源 = 渲染层推送链路断（2026-10-24 排查现场加，留着）
  console.log(`[ext-bridge] sites:set 收到 ${sites.length} 条`)
  return { ok: true, count: sites.length }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.once('listening', () => probe.close(() => resolve(true)))
    probe.listen(port, '127.0.0.1')
  })
}

/**
 * /api/sites 异步处理：优先按需拉渲染层（新鲜、推送断了也能用），拉不到回退推送缓存。
 * Host 校验与 PNA 头与同步路径同口径（抽 corsHeaders 共用）。
 */
function corsHeadersFor(req) {
  const pna = {
    'access-control-allow-private-network': 'true',
    'access-control-allow-local-network-access': 'true',
  }
  const origin = req.headers.origin
  return origin && String(origin).startsWith('chrome-extension://')
    ? { 'access-control-allow-origin': origin, ...pna }
    : pna
}

async function handleSitesRequest(req, res, send) {
  try {
    const host = req.headers.host || ''
    if (!HOSTNAME_RE.test(host)) return send(403, { ok: false, error: 'forbidden host' })
    const cors = corsHeadersFor(req)
    const pulled = await pullSitesFromRenderer()
    if (pulled) {
      const sites = sanitizeSites(pulled)
      if (sites) {
        cachedSites = sites
        console.log(`[ext-bridge] sites:pull 按需拉到 ${sites.length} 条（缓存已刷新）`)
      }
    }
    send(200, { ok: true, service: SERVICE_ID, sites: cachedSites }, cors)
  }
  catch (err) {
    send(500, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * /api/play 深链播放分发：body {url, name} → 校验 http/https（与 handleDeepLink 同口径）
 * → playHandler（main.js 注入，ensureMainWindow → webContents.send('deep-link:play')）。
 * 替代 zplayer:// 协议唤起：插件侧 HTTP 直连无浏览器原生确认框，且有真实送达反馈。
 */
async function handlePlayRequest(req, res, send) {
  try {
    const host = req.headers.host || ''
    if (!HOSTNAME_RE.test(host)) return send(403, { ok: false, error: 'forbidden host' })
    const cors = corsHeadersFor(req)
    // 同 /api/collection：text/plain 简单请求不触发预检，必须按 Content-Type 拦在副作用之前
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      return send(415, { ok: false, error: '仅接受 application/json' }, cors)
    }
    if (!playHandler) return send(503, { ok: false, error: '播放分发器未就绪' }, cors)
    let body = ''
    for await (const chunk of req) body += chunk
    let parsed
    try {
      parsed = JSON.parse(body || '{}')
    }
    catch {
      return send(400, { ok: false, error: 'body 不是合法 JSON' }, cors)
    }
    const targetUrl = typeof parsed.url === 'string' ? parsed.url : ''
    const name = typeof parsed.name === 'string' ? parsed.name : ''
    // 与 handleDeepLink 同口径：只放行 http/https，防 file:/javascript: 被播放器拉起
    if (!/^https?:\/\//i.test(targetUrl)) return send(400, { ok: false, error: 'url 缺失或非 http(s)://' }, cors)
    let result
    try {
      result = await playHandler(targetUrl, name.slice(0, 200))
    }
    catch (err) {
      // 分发器失败（主窗口未就绪等）按上游失败语义 502，与 500（框架异常）区分
      return send(502, { ok: false, error: err instanceof Error ? err.message : String(err) }, cors)
    }
    send(result?.ok ? 200 : 502, result?.ok ? { ok: true } : { ok: false, error: result?.error || '播放分发失败' }, cors)
  }
  catch (err) {
    send(500, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

function handleRequest(req, res) {
  const send = (code, body, extraHeaders) => {
    res.statusCode = code
    res.setHeader('content-type', 'application/json; charset=utf-8')
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v)
    }
    res.end(code === 204 ? undefined : JSON.stringify(body))
  }
  // /api/sites 异步化（按需拉渲染层），其余路径保持同步语义
  const url = req.url || '/'
  if (req.method === 'GET' && new URL(url, 'http://127.0.0.1').pathname === '/api/sites') {
    handleSitesRequest(req, res, send)
    return
  }
  // /api/play 异步化（深链播放分发：替代 zplayer:// 协议唤起，绕开浏览器原生确认框）
  if (req.method === 'POST' && new URL(url, 'http://127.0.0.1').pathname === '/api/play') {
    handlePlayRequest(req, res, send)
    return
  }
  // /api/collection 异步化（收藏/观看记录合并：清洗后分发渲染层 store）
  if (req.method === 'POST' && new URL(url, 'http://127.0.0.1').pathname === '/api/collection') {
    handleCollectionRequest(req, res, send)
    return
  }
  // /api/continue-watch 异步化（桌面在播：插件 popup 反向接力）
  if (req.method === 'GET' && new URL(url, 'http://127.0.0.1').pathname === '/api/continue-watch') {
    handleContinueWatchRequest(req, res, send)
    return
  }
  try {
    // DNS rebinding 防线：Host 不是本机回环域名直接拒（见头部安全姿态）
    const host = req.headers.host || ''
    if (!HOSTNAME_RE.test(host)) return send(403, { ok: false, error: 'forbidden host' })
    // Chrome Local/Private Network Access：扩展 SW fetch http://127.0.0.1 需要本服务对
    // 预检/响应回同意头，无头服务会被浏览器本机访问检查拦（2026-10-24 真链路验证）。
    const pna = {
      'access-control-allow-private-network': 'true',
      'access-control-allow-local-network-access': 'true',
    }
    // ACAO 只回显给扩展 origin：扩展本就有 host_permissions 读权限，回显零增益风险；
    // 普通网站 preflight 拿不到 ACAO → 不可读——源清单不向任意网页外泄
    const origin = req.headers.origin
    const cors = origin && String(origin).startsWith('chrome-extension://')
      ? { 'access-control-allow-origin': origin, ...pna }
      : pna
    if (req.method === 'OPTIONS') {
      return send(204, null, { ...cors, 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-max-age': '600' })
    }
    if (req.method !== 'GET') return send(405, { ok: false, error: 'GET only' })
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    if (pathname === '/health') {
      return send(200, { ok: true, service: SERVICE_ID, shell: 'electron', sites: cachedSites.length }, cors)
    }
    send(404, { ok: false, error: 'not found' }, cors)
  }
  catch (err) {
    // 顶层兜底：绝不让单请求异常沿 promise 链炸主进程（share-server 同款约定）
    send(500, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handleRequest)
    srv.once('error', reject)
    srv.listen(port, '127.0.0.1', () => resolve(srv))
  })
}

/**
 * 确保桥服务在监听，返回 { ok, url?, error? }。端口窗口内找空闲口；
 * 并发调用共用同一个 pending Promise（pan-service 惯例）。
 */
async function ensureExtBridgeService() {
  if (server && serverPort) {
    return { ok: true, url: `http://127.0.0.1:${serverPort}` }
  }
  if (pendingEnsure) return pendingEnsure
  pendingEnsure = (async () => {
    try {
      for (let offset = 0; offset < PORT_SPAN; offset++) {
        const port = PORT_BASE + offset
        if (!await isPortFree(port)) continue
        try {
          server = await listenOn(port)
          serverPort = port
          return { ok: true, url: `http://127.0.0.1:${port}` }
        }
        catch (err) {
          if (err && err.code === 'EADDRINUSE') continue // 探测与监听间被抢，试下一个
          throw err
        }
      }
      return { ok: false, error: `端口 ${PORT_BASE}-${PORT_BASE + PORT_SPAN - 1} 均被占用，无法启动插件同步服务` }
    }
    catch (err) {
      server = null
      serverPort = 0
      return { ok: false, error: err instanceof Error ? err.message : '插件同步服务启动失败' }
    }
    finally {
      pendingEnsure = null
    }
  })()
  return pendingEnsure
}

function stopExtBridgeService() {
  if (server) {
    try { server.close() } catch { /* 已关 */ }
    server = null
  }
  serverPort = 0
  // cachedSites 不清：will-quit 后无人消费，留着也无害；清了反而让 ensure 语义复杂化
}

function getExtBridgeStatus() {
  return {
    running: !!serverPort,
    url: serverPort ? `http://127.0.0.1:${serverPort}` : '',
    sites: cachedSites.length,
  }
}

export { ensureExtBridgeService, stopExtBridgeService, setExtBridgeSites, setExtBridgeSitesProvider, setExtBridgePlayHandler, setExtBridgeCollectionHandler, getExtBridgeStatus, SERVICE_ID }
