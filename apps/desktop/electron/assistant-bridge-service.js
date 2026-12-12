// ========== MCP 桌面助手接口（Electron 主进程，只绑 127.0.0.1 + token） ==========
// 给 zplayer-mcp 用：桌面端在线时由 App 自己的引擎出搜索结果，覆盖 drpy、Emby、
// 音乐登录态等 CLI 进程做不到的场景。端口段 28930–28949（local-service-kit 账本）。
//
// 安全模型（与插件桥刻意不同）：
//   - 只绑 127.0.0.1，Host 只认 localhost / 127.0.0.1（防 DNS rebinding）；
//   - 除 /health 与 /pair/request 外全部路由 token 门控（timingSafeEqual）；
//   - /pair/request 第一次由桌面弹确认框，用户同意才下发 token；
//   - 不回 CORS 头：只有本机 CLI 进程消费，任意网页跨源读不到。
//
// 渲染层能力通过 setAssistantHandlers 注入（main.js 把 IPC 转发包装成 handler）；
// 本文件零 electron import，可纯 Node 真 socket 单测。
import http from 'node:http'
import crypto from 'node:crypto'
import { LOCAL_SERVICE_PORTS, bindFirstFree, closeServer, createPendingEnsure } from './local-service-kit.js'

const HOSTNAME_RE = /^(localhost|127\.0\.0\.1)(:\d+)?$/i
export const ASSISTANT_SERVICE_ID = 'zplayer-assistant-bridge'
const TOKEN_HEADER = 'x-zplayer-assistant-token'
const MAX_BODY = 2 * 1024 * 1024

let token = null
/** () => Promise<boolean>：桌面弹窗确认，true 才发 token。 */
let pairHandler = null
/** { sources, search, open, share, history }：渲染层能力，由 main.js 注入。 */
let handlers = {}

export function setAssistantPairHandler(fn) { pairHandler = fn }
export function setAssistantHandlers(map) { handlers = { ...handlers, ...map } }
export function getAssistantToken() { return token }
/** 设置页 / CLI 撤销配对：token 立即失效 */
export function clearAssistantToken() { token = null }

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

function send(res, status, body, extra = {}) {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload), ...extra })
  res.end(payload)
}

function isJson(req) {
  return /^application\/json\b/i.test(String(req.headers['content-type'] || ''))
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch { reject(new Error('body 不是合法 JSON')) }
    })
    req.on('error', reject)
  })
}

function tokenOf(req) {
  const raw = req.headers[TOKEN_HEADER]
  if (Array.isArray(raw)) return raw[0] ?? ''
  if (typeof raw === 'string') return raw
  const auth = String(req.headers.authorization || '')
  return auth.startsWith('Bearer ') ? auth.slice(7) : ''
}

function isAuthorized(req) {
  return token !== null && safeEqual(tokenOf(req), token)
}

export function createAssistantBridgeService(options = {}) {
  let server = null
  let port = 0

  async function handle(req, res) {
    try {
      const host = String(req.headers.host || '')
      if (!HOSTNAME_RE.test(host)) return send(res, 403, { ok: false, error: 'forbidden host' })
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      if (url.pathname === '/health' && req.method === 'GET') {
        return send(res, 200, { ok: true, service: ASSISTANT_SERVICE_ID, shell: 'electron', paired: token !== null })
      }
      if (url.pathname === '/pair/request' && req.method === 'POST') {
        if (!isJson(req)) return send(res, 415, { ok: false, error: '仅接受 application/json' })
        let approved = false
        try { approved = !!(await pairHandler?.()) } catch { approved = false }
        if (!approved) return send(res, 403, { ok: false, error: '用户拒绝配对' })
        token = crypto.randomBytes(24).toString('hex')
        return send(res, 200, { ok: true, token })
      }
      if (!isAuthorized(req)) return send(res, 401, { ok: false, error: 'not paired' })

      if (url.pathname === '/sources' && req.method === 'GET') {
        const sources = await handlers.sources?.() ?? { video: [], live: [], novel: [], comic: [] }
        return send(res, 200, { ok: true, sources })
      }
      if (url.pathname === '/search' && req.method === 'POST') {
        if (!isJson(req)) return send(res, 415, { ok: false, error: '仅接受 application/json' })
        const body = await readJson(req)
        const result = await handlers.search?.(String(body.domain || 'video'), String(body.keyword || ''))
        return send(res, 200, { ok: true, result: result ?? { titles: [] } })
      }
      if (url.pathname === '/open' && req.method === 'POST') {
        if (!isJson(req)) return send(res, 415, { ok: false, error: '仅接受 application/json' })
        const body = await readJson(req)
        const result = await handlers.open?.(body)
        return send(res, result?.ok === false ? 400 : 200, { ok: result?.ok !== false, ...(result ?? {}) })
      }
      if (url.pathname === '/share' && req.method === 'POST') {
        if (!isJson(req)) return send(res, 415, { ok: false, error: '仅接受 application/json' })
        const body = await readJson(req)
        const result = await handlers.share?.(body)
        return send(res, result?.url ? 200 : 502, { ok: !!result?.url, ...(result ?? {}) })
      }
      if (url.pathname === '/history' && req.method === 'GET') {
        const history = await handlers.history?.() ?? []
        return send(res, 200, { ok: true, history })
      }
      return send(res, 404, { ok: false, error: 'not found' })
    }
    catch (err) {
      return send(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }

  return {
    get token() { return token },
    get port() { return port },
    async start() {
      if (server) return port
      if (options.port !== undefined) {
        server = http.createServer(handle)
        await new Promise((resolve, reject) => {
          server.once('error', reject)
          server.listen(options.port, '127.0.0.1', resolve)
        })
      }
      else {
        const bound = await bindFirstFree({
          createServer: () => http.createServer(handle),
          window: LOCAL_SERVICE_PORTS.assistantBridge,
          host: '127.0.0.1',
        })
        if (!bound) throw new Error('助手接口端口窗口 28930-28949 均被占用')
        server = bound.server
      }
      port = server.address().port
      return port
    },
    stop() {
      const s = server
      server = null
      port = 0
      token = null
      if (s) closeServer(s)
    },
  }
}

const ensureGuard = createPendingEnsure()
let instance = null

/** 按需拉起（并发调用共用同一个 promise，不重复监听）。 */
export async function ensureAssistantBridge() {
  if (instance) return instance
  return ensureGuard.guardedRun(async () => {
    const created = createAssistantBridgeService()
    await created.start()
    instance = created
    return created
  })
}

export function stopAssistantBridge() {
  instance?.stop()
  instance = null
}
