// drpy 本地网关（主进程）：把 T4DrpysAdapter 的 mac-JSON 请求翻译成 drpy 引擎调用。
// 架构见 docs/superpowers/specs/2026-09-27-drpy-engine-executor-design.md §4：
//   渲染层 adapter（零改动）→ 本 HTTP 服务（主进程）→ 每脚本一个 utilityProcess 沙箱。
// 生命周期照 pan-service 惯例：127.0.0.1 端口窗口按需拉起、孤儿收养、显式 stop。
// 引擎缓存：cacheDir/drpy-engine/<sha256(engineUrl) 前缀>/，引擎 + 相对 import 兄弟文件。
import http from 'node:http'
import { execFile, fork } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SANDBOX_PATH = path.join(__dirname, 'drpy-sandbox.cjs')

/** 引擎默认地址：运行时基础设施（非内容源，同 pansou 二进制定位），用户可在设置改 */
export const DEFAULT_ENGINE_URL = 'https://cdn.jsdelivr.net/gh/qist/tvbox@master/lib/drpy2.min.js'
/** 壳子依赖库（drpy-shell 的 cheerio 来源）：全引擎共享一份 */
const SHELL_CORE_URL = 'https://cdn.jsdelivr.net/gh/hjdhnx/drpy-webpack@main/dist/drpy-core.min.js'

const PORT_WINDOW = { start: 28910, end: 28929 }
const GATEWAY_VERSION = 'drpy-gateway-1'
const SESSION_MAX = 6
const READY_TIMEOUT_MS = 45_000
const CALL_TIMEOUT_MS = 20_000

let httpServer = null
let currentPort = 0
let gatewayProxy = ''
let gatewayCacheDir = 'drpy-engine-cache'
let defaultEngineUrl = DEFAULT_ENGINE_URL

/** scriptUrl → 沙箱会话 */
const sessions = new Map()

// ─────────────────────────── 引擎缓存 ───────────────────────────

let curlDownloadSeq = 0
async function fetchText(url) {
  // 用异步 curl 而非 Node fetch：undici 走 IPv6 优先，本机坏 IPv6 时 "fetch failed"
  // （M2 实测踩坑）；curl 自带 happy-eyeballs 回落，且与壳子 req 的代理语义统一。
  // jsdelivr 大文件偶发 reset（实测），重试 3 次。execFile 参数数组形式，无 shell 解析。
  let lastErr = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    const args = ['-sS', '--compressed', '-L', '-m', '30']
    if (gatewayProxy) args.push('--proxy', gatewayProxy)
    args.push('--', url)
    const seq = ++curlDownloadSeq
    try {
      const { stdout } = await new Promise((resolve, reject) => {
        execFile('curl', args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
          if (err) reject(new Error(`下载失败(${seq}): ${stderr || err.message}`))
          else resolve({ stdout })
        })
      })
      return stdout
    } catch (e) {
      lastErr = e.message
      if (attempt < 3) await new Promise(r => setTimeout(r, 800 * attempt))
    }
  }
  throw new Error(lastErr)
}

/**
 * 引擎文件落盘：下载引擎 + 其相对 import 兄弟文件（drpy2.min.js → ./drpy-core-lite.min.js），
 * 目录 = cacheDir/drpy-engine/<sha256(engineUrl) 前 12 位>/。已存在（尺寸>0）直接复用。
 */
export async function ensureEngine(engineUrl, { cacheDir } = {}) {
  const dir = path.join(cacheDir, 'drpy-engine', crypto.createHash('sha256').update(engineUrl).digest('hex').slice(0, 12))
  await fsp.mkdir(dir, { recursive: true })
  const engineFile = path.join(dir, path.basename(new URL(engineUrl).pathname))
  if (!fs.existsSync(engineFile) || fs.statSync(engineFile).size === 0) {
    const text = await fetchText(engineUrl)
    await fsp.writeFile(engineFile, text, 'utf8')
    // 相对 import 兄弟文件（一层：drpy2.min.js → ./drpy-core-lite.min.js）
    const rels = [...text.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)].map(m => m[1])
    for (const rel of rels) {
      const siblingUrl = new URL(rel, engineUrl).href
      const siblingFile = path.join(dir, path.basename(new URL(siblingUrl).pathname))
      if (fs.existsSync(siblingFile) && fs.statSync(siblingFile).size > 0) continue
      try {
        await fsp.writeFile(siblingFile, await fetchText(siblingUrl), 'utf8')
      } catch (e) {
        throw new Error(`引擎兄弟文件下载失败 ${siblingUrl}: ${e.message}`)
      }
    }
  }
  return { dir, file: engineFile }
}

// ─────────────────────────── 沙箱会话池 ───────────────────────────

let shellCoreDirCache = ''
/** 壳子依赖库落盘（全引擎共享）：drpy-core.min.js 提供 pdf 壳子的 cheerio */
async function ensureShellCore() {
  if (shellCoreDirCache) return shellCoreDirCache
  const dir = path.join(gatewayCacheDir, 'drpy-engine', '_shell')
  await fsp.mkdir(dir, { recursive: true })
  const file = path.join(dir, 'drpy-core.min.js')
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
    await fsp.writeFile(file, await fetchText(SHELL_CORE_URL), 'utf8')
  }
  shellCoreDirCache = dir
  return dir
}

function spawnSandboxChild() {
  if (process.versions.electron) {
    // Electron 主进程：utilityProcess（独立进程，崩溃/死循环可 kill，spec §6）
    // 动态 require 避免纯 node 测试环境炸掉——本文件仅被 main.js（Electron 内）或测试
    // （node）导入，electron 模块只在真 Electron 里可解析
    // eslint-disable-next-line no-undef
    return import('electron').then(({ utilityProcess }) => {
      const child = utilityProcess.fork(SANDBOX_PATH, [], { stdio: 'pipe', serviceName: 'drpy-sandbox' })
      return { child, post: (m) => child.postMessage(m), onMsg: (fn) => child.on('message', fn) }
    })
  }
  // 纯 node（测试）：fork 自带 IPC（child.send/on('message')），.cjs 完全支持；
  // SANDBOX_PATH 为编译期常量路径（本目录 drpy-sandbox.cjs），无用户输入参与
  const child = fork(SANDBOX_PATH, [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  return Promise.resolve({
    child,
    post: (m) => child.send(m),
    onMsg: (fn) => child.on('message', fn),
  })
}

async function createSession(scriptUrl) {
  const { dir: engineDir, file: engineFile } = await ensureEngine(defaultEngineUrl, { cacheDir: gatewayCacheDir })
  const coreDir = await ensureShellCore()

  const { child, post, onMsg } = await spawnSandboxChild()

  const session = { child, ready: false, queue: Promise.resolve(), lastUsed: Date.now(), pending: new Map() }
  sessions.set(scriptUrl, session)

  // post 安全包装：会话被超时击杀/淘汰后仍可能有排队中的 send 触达已退出子进程
  // （node fork 分支 send-after-exit 会抛），静默即可——等待者由 exit→failPending 清理
  const safePost = (m) => { try { post(m) } catch { /* 已退出 */ } }

  // 退出清理：该会话全部等待者报错并移除
  const failPending = (why) => {
    for (const [id, p] of session.pending) {
      clearTimeout(p.timer)
      p.reject(new Error(`沙箱退出(${why})`))
      session.pending.delete(id)
    }
    if (sessions.get(scriptUrl) === session) sessions.delete(scriptUrl)
  }
  child.on('exit', (code) => failPending(`code=${code}`))

  const call = (op, args, timeoutMs) => new Promise((resolve, reject) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const timer = setTimeout(() => {
      // 超时击杀：脚本死循环的唯一手段（spec §6）。顺序必须是先 failPending（会
      // reject 并移除 map 里的全部等待者，含本次超时调用——2026-09-28 审查 Critical 2：
      // 先 delete 会让触发调用的 reject 永远不被调用，session.queue 永久冻结）
      try { child.kill() } catch { /* 忽略 */ }
      failPending(`call ${op} 超时(${timeoutMs}ms)，会话已击杀`)
      session.pending.delete(id)
    }, timeoutMs)
    session.pending.set(id, { resolve, reject, timer })
    safePost({ type: 'call', id, op, args })
  })

  // 串行化：同会话请求排队（引擎 rule 状态非并发安全）
  session.run = (op, args, timeoutMs = CALL_TIMEOUT_MS) => {
    session.lastUsed = Date.now()
    const exec = () => call(op, args, timeoutMs)
    session.queue = session.queue.then(exec, exec)
    return session.queue
  }

  onMsg((msg) => {
    if (msg && msg.type === 'result' && session.pending.has(msg.id)) {
      const p = session.pending.get(msg.id)
      session.pending.delete(msg.id)
      clearTimeout(p.timer)
      msg.ok ? p.resolve(msg.data) : p.reject(new Error(msg.error || '沙箱执行失败'))
    }
  })

  safePost({ type: 'config', engineDir, coreDir, scriptUrl, proxy: gatewayProxy, engineFile: path.basename(engineFile) })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`沙箱就绪超时(${READY_TIMEOUT_MS}ms)`)), READY_TIMEOUT_MS)
    onMsg((msg) => {
      if (msg && msg.type === 'ready') { clearTimeout(timer); resolve() }
      else if (msg && msg.type === 'error') { clearTimeout(timer); reject(new Error(msg.error)) }
    })
  })
  session.ready = true

  evictIfNeeded()
  return session
}

function evictIfNeeded() {
  const live = [...sessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)
  while (live.length > SESSION_MAX) {
    const [key, oldest] = live.shift()
    try { oldest.child.kill() } catch { /* 忽略 */ }
    sessions.delete(key)
  }
}

async function getSession(scriptUrl) {
  const existing = sessions.get(scriptUrl)
  if (existing && existing.ready) return existing
  if (existing) {
    try { existing.child.kill() } catch { /* 忽略 */ }
    sessions.delete(scriptUrl)
  }
  return createSession(scriptUrl)
}

// ─────────────────────────── mac-JSON 分派 ───────────────────────────

async function handleDrpyQuery(query) {
  const extend = query.get('extend')
  if (!extend) throw new Error('缺少 extend 参数（源脚本地址）')
  if (query.get('engine')) {
    // engine 参数用户可控（HTTP query），白名单协议后再流入落盘/加载路径
    const candidate = query.get('engine')
    if (!/^https:\/\//i.test(candidate)) throw new Error('engine 仅支持 https 地址')
    defaultEngineUrl = candidate
  }
  const session = await getSession(extend)
  const ac = query.get('ac') || ''
  let data
  if (query.get('flag') && query.get('play')) {
    data = await session.run('play', { flag: query.get('flag'), play: query.get('play'), flags: '' })
  } else if (query.get('wd')) {
    data = await session.run('search', { wd: query.get('wd'), pg: query.get('pg') || 1 })
  } else if (ac === 'videolist') {
    data = await session.run('category', { tid: query.get('t') || '', pg: query.get('pg') || 1, filter: !!query.get('filter'), extend: '' })
  } else if (ac === 'detail') {
    data = await session.run('detail', { ids: query.get('ids') || '' })
  } else {
    data = await session.run('home', {})
  }
  // mac-JSON 外壳（T4DrpysAdapter 只读 class/list/page* 字段，信封字段为生态兼容）
  if (data && typeof data === 'object' && data.code === undefined) {
    data.code = 1
    data.msg = '数据列表'
  }
  return data
}

// ─────────────────────────── HTTP 服务 ───────────────────────────

/** 每次网关拉起随机生成的访问 token：/drpy 请求必须携带（审查 Important 4——
 *  无鉴权 GET 会触发「下载并执行任意脚本」，任何网页都能跨源打它 = drive-by 形状）。
 *  渲染层经 zplayer:drpy:ensure 拿到 token 后随请求带 drpy_token。 */
let gatewayToken = ''

function requestHandler(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const json = (code, obj) => {
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
    })
    res.end(JSON.stringify(obj))
  }
  if (url.pathname === '/health') {
    return json(200, { ok: true, ver: GATEWAY_VERSION, sessions: sessions.size, port: currentPort })
  }
  if (!url.pathname.startsWith('/drpy')) {
    return json(404, { error: 'Not Found' })
  }
  // 常量时间比较防时序侧信道（token 每次拉起随机 32 字节 hex）
  const got = String(url.searchParams.get('drpy_token') || '')
  const expect = gatewayToken
  const okToken = expect.length > 0 && got.length === expect.length
    && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expect))
  if (!okToken) {
    return json(403, { error: '无效的网关令牌（需经 zplayer:drpy:ensure 获取）' })
  }
  handleDrpyQuery(url.searchParams)
    .then((data) => json(200, data))
    .catch((e) => json(502, { error: e.message, code: -1 }))
}

let pendingEnsure = null

/**
 * 按需拉起网关（端口窗口），返回 { port, token, adopted: false }。
 * token 与端口均**持久化**在 cacheDir/drpy-engine/（gateway-token.txt /
 * gateway-port.txt）——导入的 site.url 内嵌两者，必须跨重启稳定；扫描时优先试
 * 持久化端口，漂移（端口被占）才顺延窗口。
 * /drpy 请求必须携带 token（无鉴权 GET 触发「下载并执行任意脚本」= drive-by
 * 形状，2026-09-28 审查 Important 4）。
 * 并发去重照 pan-service 的 pendingEnsure 模式（两个订阅快速连点同步会并发触发
 * ensure，无去重会竞态出双监听/脏状态——2026-09-29 审查 Important 1）。
 * 网关是 in-process server，随进程退出即关：**不存在孤儿实例**（v2 注释里
 * 「孤儿自然淘汰」的说法有误，2026-09-29 审查修正）；真正的漂移来源是双实例
 * （dev+正式版 userData 不同、token 不同）与端口被无关软件占用。
 */
export async function ensureDrpyGateway({ proxy = '', cacheDir, engineUrl } = {}) {
  if (httpServer) return { port: currentPort, token: gatewayToken, adopted: false }
  if (pendingEnsure) return pendingEnsure
  pendingEnsure = (async () => {
    try {
      return await doEnsure({ proxy, cacheDir, engineUrl })
    } finally {
      pendingEnsure = null
    }
  })()
  return pendingEnsure
}

async function doEnsure({ proxy = '', cacheDir, engineUrl } = {}) {
  gatewayProxy = proxy
  gatewayCacheDir = cacheDir || gatewayCacheDir
  if (engineUrl) defaultEngineUrl = engineUrl
  const metaDir = path.join(gatewayCacheDir, 'drpy-engine')

  // 持久化 token：同一 cacheDir 的所有拉起共享（site.url 内嵌 token 长期有效）
  const tokenFile = path.join(metaDir, 'gateway-token.txt')
  try {
    const saved = (await fsp.readFile(tokenFile, 'utf8')).trim()
    if (/^[0-9a-f]{32}$/i.test(saved)) gatewayToken = saved
  } catch { /* 无存档，下面生成 */ }
  if (!gatewayToken) {
    gatewayToken = crypto.randomBytes(16).toString('hex')
    try {
      await fsp.mkdir(metaDir, { recursive: true })
      await fsp.writeFile(tokenFile, gatewayToken, 'utf8')
    } catch { /* 写失败则本次会话内仍有效（临时 token） */ }
  }

  // 持久化端口优先：漂移（被占）才顺延窗口顺延
  let preferred = 0
  try {
    const savedPort = parseInt((await fsp.readFile(path.join(metaDir, 'gateway-port.txt'), 'utf8')).trim(), 10)
    if (savedPort >= PORT_WINDOW.start && savedPort <= PORT_WINDOW.end) preferred = savedPort
  } catch { /* 无存档 */ }
  const order = []
  if (preferred) order.push(preferred)
  for (let p = PORT_WINDOW.start; p <= PORT_WINDOW.end; p++) {
    if (p !== preferred) order.push(p)
  }

  for (const p of order) {
    const bound = await new Promise((resolve) => {
      // listen 成功后才赋值 httpServer——绑定失败（竞态/被占）时保持 null，
      // 否则后续 ensure 会早返回 { port: 0 } 把 port 0 持久化进 site store
      // （2026-09-29 审查 Important 1）
      const srv = http.createServer(requestHandler)
      srv.once('error', () => resolve(null))
      srv.listen(p, '127.0.0.1', () => resolve(srv))
    })
    if (bound) {
      httpServer = bound
      currentPort = p
      try {
        await fsp.mkdir(metaDir, { recursive: true })
        await fsp.writeFile(path.join(metaDir, 'gateway-port.txt'), String(p), 'utf8')
      } catch { /* 端口存档失败不影响运行 */ }
      return { port: p, token: gatewayToken, adopted: false }
    }
  }
  gatewayToken = ''
  throw new Error(`端口窗口 ${PORT_WINDOW.start}-${PORT_WINDOW.end} 全被占用`)
}

export function stopDrpyGateway() {
  for (const [, s] of sessions) {
    try { s.child.kill() } catch { /* 忽略 */ }
  }
  sessions.clear()
  gatewayToken = ''
  if (httpServer) {
    try { httpServer.close() } catch { /* 忽略 */ }
    httpServer = null
    currentPort = 0
  }
}

export function getDrpyGatewayStatus() {
  return {
    running: !!httpServer,
    port: currentPort,
    token: gatewayToken,
    engineUrl: defaultEngineUrl,
    proxy: gatewayProxy,
    sessions: [...sessions.keys()],
  }
}
