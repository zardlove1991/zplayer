// ========== IPC：HTTP fetch 服务（zplayer:fetch + fetch-stream，Electron 主进程） ==========
// 渲染层 fetch 受 Chromium 限制：forbidden header（Origin/Referer/Cookie 被强制改写）、
// 自动 Sec-Fetch-* 头、DNS 走系统 resolver。
// 委托主进程 Node fetch 一次性解决：Node fetch 无这些限制，可任意设 header，DNS 也可后续按需切 DoH。
// mobile 端 vite proxy 是同样的"渲染层委托 Node 端"模式，这里架构对齐。
// （原 main.js 内联 ~260 行，2026-10 桌面壳减重拆出；逐行搬运不改语义，纯函数已抽出供单测。
//  注：charset 正则用 String.match 而非 RegExp.exec——非全局正则下两者返回值完全一致。）
//
// 生命周期（照 pan-service 惯例）：
//   - registerIpcFetchService()：main.js 在模块加载期调用一次，注册三个 IPC 通道：
//       zplayer:fetch               一次性请求（文本/JSON/arraybuffer，charset 探测 + GBK 表单重编码）
//       zplayer:fetch-stream:start  AI SSE 流式转发（chunk 经事件通道增量回传）
//       zplayer:fetch-stream:abort  按 requestId 中止在途流
//   - 无子进程、无常驻定时器；fetch-stream 的 AbortController 表随请求进出。
//   - tmdbProxyProbe() / applyTmdbSessionProxy() 同时导出给 main.js 复用
//     （drpy 网关代理透传、app ready 预热渲染层 <img> 的 session PAC）。
//
// 安全：scheme 白名单（2026-09 审计 3.10）——主进程 fetch 不限 CORS 且可带任意 header，
// 不能让渲染层拿任意协议字符串发起请求（isHttpUrl，http/https only）。
import { ipcMain, session } from 'electron'
import { createRequire } from 'module'
import { execFileSync } from 'node:child_process'
import { buildResourceHeaders } from './cache-downloader.js'
import { getDohConnectOptions } from './doh-service.js'
import { hostNeedsProxy } from '../../../packages/desktop-ui/src/platform/host-policy.js'

// ========== 纯函数（vitest 直测，无 Electron 依赖） ==========

/** scheme 白名单（2026-09 审计 3.10）：主进程 fetch 仅放行 http/https。 */
export function isHttpUrl(url) {
  return !!url && typeof url === 'string' && /^https?:\/\//i.test(url)
}

/**
 * GBK 等 charset 的 POST 表单体重编码（原 zplayer:fetch 内联逻辑抽出）。
 * 渲染层无法 GBK 编码（TextEncoder 仅 UTF-8），主进程用 iconv-lite 将 form body
 * 从 UTF-8 重编码为目标 charset；iconv-lite 不可用时返回原文（GBK 站可能搜不到结果，但不崩溃）。
 */
export function encodeFormBodyCharset(body, targetCharset) {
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
    return parts.join('&')
  } catch {
    return body
  }
}

/**
 * 响应体解码（原 zplayer:fetch 内联逻辑抽出）：Node fetch resp.text() 仅按 Content-Type
 * charset 解码，大量中文站不返回 charset 头或声明 GBK。取原始 buffer → 检测 charset
 * （Content-Type 优先，缺省/UTF-8 时再嗅探 HTML meta 标签）→ 正确解码 + JSON 嗅探。
 */
export function decodeIpcFetchBody(buffer, contentType) {
  let charset = 'utf-8'
  const ctMatch = contentType.match(/charset=["']?([^\s;"'>]+)/i)
  if (ctMatch) charset = ctMatch[1]
  if (!ctMatch || charset.toLowerCase() === 'utf-8' || charset.toLowerCase() === 'utf8') {
    // Content-Type 无 charset 或声明 UTF-8 → 检查 HTML meta 标签
    const head = buffer.subarray(0, 2048).toString('latin1')
    const metaMatch = head.match(/<meta[^>]+charset=["']?([^"'\s;>]+)/i)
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
  return data
}

// ========== 证书放行（酷狗等 CDN 域名不匹配） ==========
// CDN 证书域名不匹配的已知域名（酷狗 mobilecdn/m.kugou.com 等 → CN=*.cdn.myqcloud.com）。
// Chromium 渲染层 fetch + Node fetch 都会拒绝。走 IPC 时在此临时关闭 TLS 校验。
// （仅 zplayer:fetch 消费；per-request dispatcher 生效，非全局开关，不影响其他域名。
//  设置注入浏览器 UA 对 Cloudflare 站的 API 是自杀，新接入海外 API 时先 curl 验 UA 敏感性
//  ——历史案例见 AGENTS.md AniSkip 排查经验。）
const CERT_RELAXED_HOST_PATTERNS = [
  /(^|\.)kugou\.com$/,
]

export function shouldRelaxCert(url) {
  try {
    return CERT_RELAXED_HOST_PATTERNS.some(p => p.test(new URL(url).hostname))
  } catch {
    return false
  }
}

// per-request TLS relaxation via undici dispatcher（无全局 env 竞态）。
// 仅对 CERT_RELAXED_HOST_PATTERNS 命中的请求挂此 dispatcher，语义与原 main.js 实现一致：
// 已知酷狗族 CDN 证书 CN/SAN 与访问域名不匹配（CN=*.cdn.myqcloud.com），逐证书校验必然失败，
// 这里按请求粒度放行——既有行为决策（迁移自 main.js，非本次新增），不做全局关闭。
const RELAX_CERT_TLS_VERIFY = false
const RELAXED_TLS_CONNECT_OPTS = { rejectUnauthorized: RELAX_CERT_TLS_VERIFY }

const _rq = createRequire(import.meta.url)
const { Agent: UndiciAgent } = _rq('undici')
let _relaxedDispatcher = null
function getRelaxedDispatcher() {
  if (!_relaxedDispatcher) {
    // DoH 启用时 per-request dispatcher 也得挂同一 lookup（自定义 dispatcher 会绕过
    // global dispatcher，见 doh-service.js 文件头第 2 层说明）；启动期装配，配置只读一次
    const dohConnect = getDohConnectOptions()
    _relaxedDispatcher = new UndiciAgent({
      connect: dohConnect ? { ...RELAXED_TLS_CONNECT_OPTS, lookup: dohConnect.lookup } : RELAXED_TLS_CONNECT_OPTS,
    })
  }
  return _relaxedDispatcher
}

// ========== TMDB 本地代理支持 ==========
// 国内直连 api.themoviedb.org / image.tmdb.org 被墙（TCP 连接超时），用户通常开着
// Clash 等代理软件但系统代理未启用（ProxyEnable=0），Chromium / Node fetch 都不会自动走。
// 这里自动探测常见本地 HTTP 代理端口，命中后：
//   - zplayer:fetch（Node undici）→ ProxyAgent 走代理（API 请求）
//   - 渲染层 <img>（Chromium）→ session PAC 仅对 themoviedb.org 走代理（演员照片）
// 探测用 CONNECT 握手验证：端口必须能代理访问 api.themoviedb.org:443 才算可用。
// 代理域名清单在 packages/desktop-ui/src/platform/host-policy.js（needsProxy 行），此处只负责探测与接管。
const TMDB_PROXY_PORTS = [7890, 7897, 10809, 2080, 33210, 20171, 8889]

// Windows 注册表「Internet Settings」子键（读系统代理开关/地址用，固定常量）
const WIN_INET_SETTINGS_SUBKEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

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
  // Windows 系统代理（代理软件开了“系统代理”开关时 ProxyEnable=1）。
  // 只读固定子键的两个固定值：reg 命令 + 参数数组直传（无 shell），无任何用户输入参与。
  if (process.platform === 'win32') {
    try {
      const en = execFileSync('reg', ['query', WIN_INET_SETTINGS_SUBKEY, '/v', 'ProxyEnable'], { encoding: 'utf8', timeout: 2000 })
      if (/0x1/i.test(en)) {
        const sv = execFileSync('reg', ['query', WIN_INET_SETTINGS_SUBKEY, '/v', 'ProxyServer'], { encoding: 'utf8', timeout: 2000 })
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

export function tmdbProxyProbe() {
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

const { ProxyAgent: UndiciProxyAgent } = _rq('undici')
// 缓存 agent 复用连接池，但 key 必须跟随 host:port——探测切换到别的代理端口后旧 agent 还连着死端口
let _tmdbProxyAgent = null // { key, agent }
function getTmdbProxyAgent(host, port) {
  const key = `${host}:${port}`
  if (!_tmdbProxyAgent || _tmdbProxyAgent.key !== key)
    _tmdbProxyAgent = { key, agent: new UndiciProxyAgent(`http://${host}:${port}`) }
  return _tmdbProxyAgent.agent
}

/**
 * 渲染层 <img>（演员照片 / 海报）走 Chromium，用 session PAC 仅对 TMDB 两个域走代理，其余保持直连：
 * api.themoviedb.org（API）+ image.tmdb.org（图床，tmdb.org 后缀，原正则漏掉 → 海报直连被墙）。
 */
export async function applyTmdbSessionProxy() {
  const proxy = await tmdbProxyProbe()
  if (!proxy)
    return
  const pac = `function FindProxyForURL(url, host) {
  if (/(^|\\.)(themoviedb|tmdb)\\.org$/.test(host)) return 'PROXY ${proxy.host}:${proxy.port}';
  return 'DIRECT';
}`
  try {
    const pacUrl = `data:application/x-ns-proxy-autoconfig;charset=utf-8,${encodeURIComponent(pac)}`
    await session.defaultSession.setProxy({ mode: 'pac_script', pacScript: pacUrl })
    console.log(`[tmdb-proxy] session PAC -> PROXY ${proxy.host}:${proxy.port} (themoviedb.org + tmdb.org)`)
  }
  catch (e) {
    console.warn('[tmdb-proxy] setProxy failed:', e?.message || e)
  }
}

// ========== 注册 IPC 通道（main.js 薄注册入口） ==========
export function registerIpcFetchService() {
  ipcMain.handle('zplayer:fetch', (event, opts) => handleIpcFetch(event, opts))
  registerIpcFetchStream()
}

async function handleIpcFetch(_event, opts) {
  const { url, method = 'GET', headers = {}, body, timeout = 12000, responseType } = opts || {}
  // scheme 白名单(2026-09 审计 3.10):主进程 fetch 不限 CORS 且可带任意 header,
  // 不能让渲染层拿任意协议字符串发起请求
  if (!isHttpUrl(url)) {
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
    sendBody = encodeFormBodyCharset(body, targetCharset)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)

 // 酷狗等 CDN 证书域名不匹配（CN=*.cdn.myqcloud.com 套在 mobilecdn.kugou.com 上），
 // Node fetch 同样拒绝。对已知问题域名临时关闭 TLS 校验，fetch 完成后立即恢复。
 // 窗口内并发的其他请求（kuwo/migu/bilibili 等正规证书域名）不受实质影响。
 const relaxCert = shouldRelaxCert(url)

  // TMDB / GitHub：国内直连被墙（连接超时），探测到本地 HTTP 代理（Clash 等）就走代理；
  // 命中代理时顺带异步给渲染层 <img> 设 session PAC（image.tmdb.org 图片走同一代理）。
  let dispatcher
  if (relaxCert) {
    dispatcher = getRelaxedDispatcher()
  }
  else {
    const hostname = (() => { try { return new URL(url).hostname } catch { return '' } })()
    if (hostNeedsProxy(hostname)) {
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

    const buffer = Buffer.from(await resp.arrayBuffer())
    const data = decodeIpcFetchBody(buffer, contentType)
    // etag/date 透传给渲染层：WebDAV 条件请求（If-None-Match → 304 省下载流量）用
    // finalUrl：重定向后的最终地址，WebDAV 列目录要按它解析相对 href（集合可能被 301 到 /dav/）
    return { statusCode: resp.status, data, etag: resp.headers.get('etag'), date: resp.headers.get('date'), finalUrl: resp.url }
  } catch (e) {
    const msg = e?.name === 'AbortError' ? 'Request timeout' : (e?.message || 'Request failed')
    console.error(`[ipc-fetch] ERROR ${method} ${url.substring(0, 100)}: ${msg}`)
    throw new Error(msg)
  } finally {
    clearTimeout(timer)
  }
}

// ========== IPC：HTTP 流式 fetch（AI SSE） ==========
// 受限域名（opencode.ai 等 OpenAI 兼容端点）CORS preflight 返回非 2xx，渲染层 fetch 直接失败；
// 这里在主进程用 Node fetch 流式转发 SSE 文本，chunk 经事件通道增量回传渲染层。
const streamFetchRequests = new Map()

function registerIpcFetchStream() {
  ipcMain.on('zplayer:fetch-stream:start', (event, payload) => {
    const { requestId, options } = payload || {}
    if (!requestId) return
    const { url, method = 'POST', headers = {}, body, timeout = 120000 } = options || {}
    // scheme 白名单(2026-09 审计 3.10):主进程 fetch 不限 CORS,不能放任意协议
    if (!isHttpUrl(url)) {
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
}
