// ========== 网盘媒体代理服务（Electron 主进程） ==========
// 网盘直链需要 Cookie / Referer / UA / x-urlp 等头，<video> 与 hls.js 的 XHR 都带不了
// （Cookie/Referer 是浏览器禁止头）。这里起一个只监听 127.0.0.1 的 HTTP 代理：
//   GET /drive?token=<会话token>&acc=<账号id>&u=<base64url(上游URL)>&s=<HMAC签名>
// 转发时注入该账号注册时给的完整请求头，Range / If-Range 透传，3xx 跟随（每跳都带头）。
// 上游是 m3u8 时把逐行 URI 重写成同格式的代理地址，分片请求才能继续带 Cookie。
//
// 安全模型（同 webdav-media-service，另加两道）：
//   - 只绑 127.0.0.1；token 每次服务拉起随机生成，退出即失效
//   - 签名密钥 secret 单独随机生成，**不出现在 URL 里**——拿到一条播放 URL 的人
//     无法用它伪造其它 URL 的签名（token 只做会话校验）
//   - 账号头只存在主进程内存，不落盘、不进 URL、不写日志
//   - Cookie/Authorization 只发给「与注册直链同注册域」的主机；播放列表或 302
//     指向第三方域时剥离，避免恶意 m3u8 把 Cookie 带去外站
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'
import { LOCAL_SERVICE_PORTS, bindFirstFree, createPendingEnsure } from './local-service-kit.js'

const PORT_WINDOW = LOCAL_SERVICE_PORTS.driveMedia
const MAX_REDIRECTS = 3
const UPSTREAM_TIMEOUT = 30_000
/** 代理自身不允许被覆盖的头（由 Node / 上游语义决定） */
const DROPPED_HEADERS = new Set(['host', 'connection', 'content-length'])
/** 只在受信域发送的凭据头 */
const CREDENTIAL_HEADERS = new Set(['cookie', 'authorization'])
/** 透传给客户端的上游响应头 */
const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']

/** 可注入的状态（测试直接构造；生产用模块级单例） */
export function createDriveMediaState() {
  return { token: '', secret: '', accounts: new Map() }
}

/** 签名 = HMAC-SHA256(secret, accId + '\n' + url) 前 16 hex；secret 只留主进程 */
export function signProxyUrl(secret, accountId, upstreamUrl) {
  return crypto.createHmac('sha256', secret).update(`${accountId}\n${upstreamUrl}`).digest('hex').slice(0, 16)
}

export function buildProxyUrl({ port, token, secret, accountId, upstreamUrl }) {
  const encoded = Buffer.from(upstreamUrl, 'utf8').toString('base64url')
  const sig = signProxyUrl(secret, accountId, upstreamUrl)
  return `http://127.0.0.1:${port}/drive?token=${token}&acc=${encodeURIComponent(accountId)}&u=${encoded}&s=${sig}`
}

/**
 * host 是否与任一受信 host 同注册域（最后两级标签相同）。
 * 用于决定是否发送 Cookie：同域子域放行，跨域一律剥离。
 */
export function isTrustedHost(host, trusted) {
  const target = String(host || '').toLowerCase()
  if (!target) return false
  const tail = target.split('.').filter(Boolean).slice(-2).join('.')
  for (const item of trusted) {
    const candidate = String(item || '').toLowerCase()
    if (!candidate) continue
    if (target === candidate) return true
    if (tail && tail === candidate.split('.').filter(Boolean).slice(-2).join('.')) return true
  }
  return false
}

/**
 * 解析播放列表里的 URI。相对引用自身不带 query 时继承列表的 query
 * （WHATWG `new URL(ref, base)` 不继承 base query，见 memory: vite-proxy-whatwg-query-no-inherit）。
 * 协议相对（//host/x）与绝对 URL 不继承，避免把签名带到第三方域。
 */
export function resolvePlaylistUri(ref, baseUrl) {
  const abs = new URL(ref, baseUrl)
  const isRelative = !/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith('//')
  if (isRelative && !ref.includes('?')) {
    const base = new URL(baseUrl)
    if (base.search) abs.search = base.search
  }
  return abs.href
}

/** 逐行重写播放列表：分片行与 URI="..." 属性都换成代理地址，其余行原样保留。 */
export function rewritePlaylist(text, { baseUrl, toProxyUrl }) {
  return text.split(/\r?\n/).map((line) => {
    const trimmed = line.trim()
    if (!trimmed) return line
    if (trimmed.startsWith('#')) {
      if (!trimmed.includes('URI="')) return line
      return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${toProxyUrl(resolvePlaylistUri(uri, baseUrl))}"`)
    }
    return toProxyUrl(resolvePlaylistUri(trimmed, baseUrl))
  }).join('\n')
}

export function isPlaylist(url, contentType = '') {
  if (/mpegurl|m3u8/i.test(contentType)) return true
  try {
    return /\.m3u8?$/i.test(new URL(url).pathname)
  }
  catch {
    return /\.m3u8?(\?|$)/i.test(url)
  }
}

/** 按目标 host 组装请求头：跨域剥离凭据头。 */
function headersForHost(account, hostname, extra) {
  const trusted = isTrustedHost(hostname, account.hosts)
  const headers = {}
  for (const [key, value] of Object.entries(account.headers)) {
    if (!trusted && CREDENTIAL_HEADERS.has(key.toLowerCase())) continue
    headers[key] = value
  }
  return { ...headers, ...extra }
}

/** 发上游请求并跟随重定向（每跳按目标 host 重新决定是否带凭据头）。 */
function requestUpstream(url, method, account, extraHeaders, redirectsLeft) {
  return new Promise((resolve, reject) => {
    let target
    try {
      target = new URL(url)
    }
    catch (err) {
      reject(err)
      return
    }
    const mod = target.protocol === 'https:' ? https : http
    const headers = headersForHost(account, target.hostname, extraHeaders)
    const upstreamReq = mod.request(target, { method, headers }, (upstream) => {
      const status = upstream.statusCode || 502
      if (status >= 300 && status < 400 && upstream.headers.location) {
        if (redirectsLeft <= 0) {
          upstream.resume()
          reject(new Error('重定向次数过多'))
          return
        }
        upstream.resume()
        resolve(requestUpstream(new URL(upstream.headers.location, target).href, method, account, extraHeaders, redirectsLeft - 1))
        return
      }
      resolve({ upstream, finalUrl: target.href })
    })
    upstreamReq.on('error', reject)
    upstreamReq.setTimeout(UPSTREAM_TIMEOUT, () => upstreamReq.destroy(new Error('上游请求超时')))
    upstreamReq.end()
  })
}

/**
 * 代理请求处理（纯函数，state 注入）。只处理 GET/HEAD /drive。
 * 注意子播放列表的代理地址必须用 req.socket.localPort（测试里是临时端口，不能写死 currentPort）。
 */
export async function handleDriveRequest(req, res, state) {
  const json = (code, obj) => {
    if (res.headersSent) return
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(obj))
  }
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (url.pathname !== '/drive') return json(404, { error: 'Not Found' })
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'method not allowed' })
  const gotToken = String(url.searchParams.get('token') || '')
  if (!state.token || gotToken !== state.token) return json(403, { error: 'invalid token' })

  const accountId = String(url.searchParams.get('acc') || '')
  const account = state.accounts.get(accountId)
  if (!account) return json(403, { error: 'unknown account' })

  let upstreamUrl = ''
  try {
    upstreamUrl = Buffer.from(String(url.searchParams.get('u') || ''), 'base64url').toString('utf8')
  }
  catch { /* 落到下面的 400 */ }
  if (!/^https?:\/\//i.test(upstreamUrl)) return json(400, { error: 'bad url' })
  if (String(url.searchParams.get('s') || '') !== signProxyUrl(state.secret, accountId, upstreamUrl)) {
    return json(403, { error: 'bad signature' })
  }

  const extraHeaders = { 'Accept-Encoding': 'identity' }
  if (req.headers.range) extraHeaders.Range = req.headers.range
  if (req.headers['if-range']) extraHeaders['If-Range'] = req.headers['if-range']

  let result
  try {
    result = await requestUpstream(upstreamUrl, req.method === 'HEAD' ? 'HEAD' : 'GET', account, extraHeaders, MAX_REDIRECTS)
  }
  catch (err) {
    return json(502, { error: `上游请求失败：${err instanceof Error ? err.message : String(err)}` })
  }

  const { upstream, finalUrl } = result
  const status = upstream.statusCode || 502
  const contentType = String(upstream.headers['content-type'] || '')

  // 播放列表：仅 200 且确认是 HLS 时缓冲 + 重写；上游错误（403 等）原样透传状态。
  // 基准 URL 必须用重定向后的 finalUrl（302 到 CDN 时相对分片按 CDN 目录解析）。
  if (status === 200 && req.method !== 'HEAD' && isPlaylist(finalUrl, contentType)) {
    const chunks = []
    try {
      for await (const chunk of upstream) chunks.push(chunk)
    }
    catch (err) {
      return json(502, { error: `上游读取失败：${err instanceof Error ? err.message : String(err)}` })
    }
    const body = rewritePlaylist(Buffer.concat(chunks).toString('utf8'), {
      baseUrl: finalUrl,
      toProxyUrl: abs => buildProxyUrl({
        port: req.socket.localPort,
        token: state.token,
        secret: state.secret,
        accountId,
        upstreamUrl: abs,
      }),
    })
    const buf = Buffer.from(body, 'utf8')
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': buf.length })
    res.end(buf)
    return
  }

  const respHeaders = {}
  for (const key of PASS_HEADERS) {
    if (upstream.headers[key]) respHeaders[key] = upstream.headers[key]
  }
  res.writeHead(status, respHeaders)
  if (req.method === 'HEAD') {
    upstream.resume()
    res.end()
    return
  }
  upstream.on('error', () => {
    try { res.destroy() } catch { /* 已断开 */ }
  })
  upstream.pipe(res)
}

// ─── 模块级单例（生产路径） ───
const state = createDriveMediaState()
let httpServer = null
let currentPort = 0
const ensureGuard = createPendingEnsure()

async function ensureService() {
  if (httpServer) return
  await ensureGuard.guardedRun(async () => {
    if (httpServer) return
    const bound = await bindFirstFree({
      createServer: () => http.createServer((req, res) => {
        // handler 内部错误不能打挂进程：兜底断流，客户端得到连接关闭
        handleDriveRequest(req, res, state).catch(() => {
          try { res.destroy() } catch { /* 已断开 */ }
        })
      }),
      window: PORT_WINDOW,
    })
    if (!bound) throw new Error(`端口窗口 ${PORT_WINDOW.start}-${PORT_WINDOW.end} 全被占用`)
    httpServer = bound.server
    currentPort = bound.port
    state.token = crypto.randomBytes(16).toString('hex')
    state.secret = crypto.randomBytes(32).toString('hex')
  })
}

/**
 * 注册一条可播放流：账号头进内存表，返回带签名的本地代理地址。
 * headers 为 provider.resolveStream 的完整返回（含 Cookie）；只存在内存。
 * hosts 用注册直链的 host 作为受信基准，跨域的播放列表/重定向不带 Cookie。
 */
export async function registerDriveStream(input) {
  try {
    const accountId = String(input?.accountId || '')
    if (!/^[a-z0-9-]{1,64}$/i.test(accountId)) return { ok: false, error: '账号 id 非法' }
    const upstreamUrl = String(input?.url || '')
    if (!/^https?:\/\//i.test(upstreamUrl)) return { ok: false, error: '播放地址必须是 http(s)' }
    const raw = input?.headers
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '请求头格式非法' }
    const entries = Object.entries(raw)
    if (entries.length > 24) return { ok: false, error: '请求头数量过多' }
    const headers = {}
    for (const [key, value] of entries) {
      if (typeof value !== 'string') return { ok: false, error: '请求头值必须是字符串' }
      if (DROPPED_HEADERS.has(key.toLowerCase())) continue
      headers[key] = value
    }

    await ensureService()
    const host = new URL(upstreamUrl).hostname
    state.accounts.set(accountId, { headers, hosts: new Set([host]) })
    return {
      ok: true,
      mediaUrl: buildProxyUrl({
        port: currentPort,
        token: state.token,
        secret: state.secret,
        accountId,
        upstreamUrl,
      }),
    }
  }
  catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '注册播放流失败' }
  }
}

export function removeDriveAccount(accountId) {
  state.accounts.delete(String(accountId || ''))
}

export function stopDriveMediaService() {
  state.accounts.clear()
  state.token = ''
  state.secret = ''
  if (httpServer) {
    try { httpServer.close() } catch { /* 忽略 */ }
    httpServer = null
    currentPort = 0
  }
}