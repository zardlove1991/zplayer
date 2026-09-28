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
      session.pending.delete(id)
      // 超时击杀：脚本死循环的唯一手段（spec §6）
      try { child.kill() } catch { /* 忽略 */ }
      failPending(`call ${op} 超时(${timeoutMs}ms)，会话已击杀`)
    }, timeoutMs)
    session.pending.set(id, { resolve, reject, timer })
    post({ type: 'call', id, op, args })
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

  post({ type: 'config', engineDir, coreDir, scriptUrl, proxy: gatewayProxy, engineFile: path.basename(engineFile) })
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

function requestHandler(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const json = (code, obj) => {
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    })
    res.end(JSON.stringify(obj))
  }
  if (url.pathname === '/health') {
    return json(200, { ok: true, ver: GATEWAY_VERSION, sessions: sessions.size, port: currentPort })
  }
  if (!url.pathname.startsWith('/drpy')) {
    return json(404, { error: 'Not Found' })
  }
  handleDrpyQuery(url.searchParams)
    .then((data) => json(200, data))
    .catch((e) => json(502, { error: e.message, code: -1 }))
}

async function tryAdopt(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 300 }, (res) => {
      let body = ''
      res.on('data', (c) => { body += c })
      res.on('end', () => {
        try {
          const j = JSON.parse(body)
          resolve(j.ok && j.ver === GATEWAY_VERSION)
        } catch {
          resolve(false)
        }
      })
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

/** 按需拉起网关（孤儿收养 + 端口窗口），返回 { port, adopted } */
export async function ensureDrpyGateway({ proxy = '', cacheDir, engineUrl } = {}) {
  if (httpServer) return { port: currentPort, adopted: false }
  gatewayProxy = proxy
  gatewayCacheDir = cacheDir || gatewayCacheDir
  if (engineUrl) defaultEngineUrl = engineUrl

  for (let p = PORT_WINDOW.start; p <= PORT_WINDOW.end; p++) {
    if (await tryAdopt(p)) {
      currentPort = p
      return { port: p, adopted: true }
    }
  }

  for (let p = PORT_WINDOW.start; p <= PORT_WINDOW.end; p++) {
    const free = await new Promise((resolve) => {
      const srv = http.createServer()
      srv.once('error', () => resolve(false))
      srv.listen(p, '127.0.0.1', () => {
        srv.close(() => resolve(true))
      })
    })
    if (free) {
      httpServer = http.createServer(requestHandler)
      await new Promise((resolve, reject) => {
        httpServer.once('error', reject)
        httpServer.listen(p, '127.0.0.1', resolve)
      })
      currentPort = p
      return { port: p, adopted: false }
    }
  }
  throw new Error(`端口窗口 ${PORT_WINDOW.start}-${PORT_WINDOW.end} 全被占用`)
}

export function stopDrpyGateway() {
  for (const [, s] of sessions) {
    try { s.child.kill() } catch { /* 忽略 */ }
  }
  sessions.clear()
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
    engineUrl: defaultEngineUrl,
    proxy: gatewayProxy,
    sessions: [...sessions.keys()],
  }
}
