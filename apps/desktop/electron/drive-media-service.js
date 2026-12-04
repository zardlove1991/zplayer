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
import { isBlockedUpstreamHostname, safeTokenEqual } from './share-server.js'

const PORT_WINDOW = LOCAL_SERVICE_PORTS.driveMedia
const MAX_REDIRECTS = 3
const UPSTREAM_TIMEOUT = 30_000
/** 播放列表缓冲上限：防止恶意超大 m3u8 吃满内存 */
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024
/** 代理自身不允许被覆盖的头（由 Node / 上游语义决定） */
const DROPPED_HEADERS = new Set(['host', 'connection', 'content-length'])
/** 只在受信域发送的凭据头 */
const CREDENTIAL_HEADERS = new Set(['cookie', 'authorization'])
/** 透传给客户端的上游响应头 */
const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']

/** 可注入的状态（测试直接构造；生产用模块级单例） */
export function createDriveMediaState() {
  return { token: '', secret: '', accounts: new Map(), guardUpstream: isBlockedUpstreamHostname }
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
 * host 是否与任一受信 host 匹配。域名按「精确或子域后缀」判定；IP 字面量只认精确匹配，
 * 防止最后两段启发式把 10.0.0.1 / 多段公共后缀下的无关主机误判为同域而泄露 Cookie。
 */
export function isTrustedHost(host, trusted) {
  const target = String(host || '').toLowerCase()
  if (!target) return false
  // IP 字面量（含方括号 IPv6）不能当域名做后缀比较
  const isIp = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(target) || target.startsWith('[') || target.includes(':')
  for (const item of trusted) {
    const candidate = String(item || '').toLowerCase()
    if (!candidate) continue
    if (isIp) {
      if (target === candidate) return true // IP 只认精确
      continue
    }
    if (target === candidate || target.endsWith(`.${candidate}`)) return true
  }
  return false
}

/**
 * 解析播放列表里的 URI。同源相对引用自身不带 query 时继承列表的 query
 * （WHATWG `new URL(ref, base)` 不继承 base query，见 memory: vite-proxy-whatwg-query-no-inherit）。
 * 协议相对（//host/x）、反斜杠写法（\\host/x）与绝对 URL 解析到别的 origin 时不继承，
 * 避免把签名带到第三方域。
 */
export function resolvePlaylistUri(ref, baseUrl) {
  const abs = new URL(ref, baseUrl)
  const base = new URL(baseUrl)
  // 用 origin 判据兜底反斜杠协议相对地址（WHATWG 把 \ 当 / 解析）
  const isRelative = abs.origin === base.origin && !/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith('//')
  if (isRelative && !ref.includes('?') && base.search) abs.search = base.search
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

/** 发上游请求并跟随重定向（每跳按目标 host 重新决定是否带凭据头，并检查内网门禁）。 */
function requestUpstream(url, method, account, extraHeaders, redirectsLeft, guard) {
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
        upstream.resume() // 先消费响应体，否则 socket 挂着
        if (redirectsLeft <= 0) {
          reject(new Error('重定向次数过多'))
          return
        }
        let nextUrl
        try {
          // 畸形 Location 会在这里同步抛错，必须转成 reject，不能逃出 Promise
          nextUrl = new URL(upstream.headers.location, target).href
        }
        catch (err) {
          reject(new Error(`重定向地址无效：${err instanceof Error ? err.message : String(err)}`))
          return
        }
        if (guard && guard(new URL(nextUrl).hostname)) {
          reject(new Error('重定向目标被内网门禁拒绝'))
          return
        }
        resolve(requestUpstream(nextUrl, method, account, extraHeaders, redirectsLeft - 1, guard))
        return
      }
      resolve({ upstream, finalUrl: target.href, req: upstreamReq })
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
  if (!state.token || !safeTokenEqual(gotToken, state.token)) return json(403, { error: 'invalid token' })

  const accountId = String(url.searchParams.get('acc') || '')
  const account = state.accounts.get(accountId)
  if (!account) return json(403, { error: 'unknown account' })

  let upstreamUrl = ''
  try {
    upstreamUrl = Buffer.from(String(url.searchParams.get('u') || ''), 'base64url').toString('utf8')
  }
  catch { /* 落到下面的 400 */ }
  if (!/^https?:\/\//i.test(upstreamUrl)) return json(400, { error: 'bad url' })
  if (!safeTokenEqual(String(url.searchParams.get('s') || ''), signProxyUrl(state.secret, accountId, upstreamUrl))) {
    return json(403, { error: 'bad signature' })
  }

  const extraHeaders = { 'Accept-Encoding': 'identity' }
  if (req.headers.range) extraHeaders.Range = req.headers.range
  if (req.headers['if-range']) extraHeaders['If-Range'] = req.headers['if-range']

  let result
  try {
    result = await requestUpstream(upstreamUrl, req.method === 'HEAD' ? 'HEAD' : 'GET', account, extraHeaders, MAX_REDIRECTS, state.guardUpstream)
  }
  catch (err) {
    return json(502, { error: `上游请求失败：${err instanceof Error ? err.message : String(err)}` })
  }

  const { upstream, finalUrl, req: upstreamReq } = result
  // 客户端断开时销毁上游请求，避免连接挂到 30s 超时；正常结束时 writableEnded 为真不触发
  res.on('close', () => {
    if (!res.writableEnded) {
      try { upstreamReq.destroy() } catch { /* 已结束 */ }
    }
  })
  const status = upstream.statusCode || 502
  const contentType = String(upstream.headers['content-type'] || '')

  // 播放列表：仅 200 且确认是 HLS 时缓冲 + 重写；上游错误（403 等）原样透传状态。
  // 基准 URL 必须用重定向后的 finalUrl（302 到 CDN 时相对分片按 CDN 目录解析）。
  if (status === 200 && req.method !== 'HEAD' && isPlaylist(finalUrl, contentType)) {
    const chunks = []
    let total = 0
    try {
      for await (const chunk of upstream) {
        total += chunk.length
        if (total > MAX_PLAYLIST_BYTES) {
          upstream.destroy()
          return json(502, { error: '播放列表过大' })
        }
        chunks.push(chunk)
      }
    }
    catch (err) {
      return json(502, { error: `上游读取失败：${err instanceof Error ? err.message : String(err)}` })
    }
    const finalHost = new URL(finalUrl).hostname
    const body = rewritePlaylist(Buffer.concat(chunks).toString('utf8'), {
      baseUrl: finalUrl,
      toProxyUrl: (abs) => {
        // 跨 host 且命中内网门禁的 URI 原样保留，避免把播放列表里的内网地址变成可被浏览器请求的代理地址
        const targetHost = new URL(abs).hostname
        if (targetHost !== finalHost && state.guardUpstream && state.guardUpstream(targetHost)) return abs
        return buildProxyUrl({
          port: req.socket.localPort,
          token: state.token,
          secret: state.secret,
          accountId,
          upstreamUrl: abs,
        })
      },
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
 * hosts 用注册直链的 host 作为受信基准，跨域的播放列表/重定向不带 Cookie；
 * provider 可用 cookieHosts 显式声明凭据主机白名单。同一账号多条流的 hosts 累加，互不覆盖。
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
    // hosts 累加：同一账号注册多条流时，先注册流的受信域不能被后注册覆盖
    const prev = state.accounts.get(accountId)
    const hosts = new Set(prev?.hosts || [])
    hosts.add(host)
    for (const item of Array.isArray(input?.cookieHosts) ? input.cookieHosts : []) {
      if (typeof item === 'string' && item.trim()) hosts.add(item.trim().toLowerCase())
    }
    state.accounts.set(accountId, { headers, hosts })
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