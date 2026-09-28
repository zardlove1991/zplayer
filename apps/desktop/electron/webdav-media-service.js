// ========== WebDAV 媒体流代理服务（Electron 主进程） ==========
// <video> 无法携带 Authorization 头，WebDAV 直链播放必须经主进程代理：
//   GET /dav?token=&acc=&path= → 向 WebDAV 服务器 GET 同路径（附加 Basic 认证），
//   客户端 Range 头透传上游、上游 206/200 与流体原样回传（双向 pipe）。
// 安全模型（同 local-media-service）：
//   - 仅监听 127.0.0.1，token 每次服务拉起随机
//   - 账号表（accId → { baseUrl, auth }) 只经 zplayer:webdav:register IPC 注册
//     （凭据来自渲染层持久化的用户自己配置），主进程不落盘
//   - path 仅允许同账号 baseUrl 下的相对路径（拼回 base 后必须以其开头）
import http from 'http'
import crypto from 'node:crypto'

const PORT_WINDOW = { start: 29030, end: 29049 }
const TOKEN_RE = /^[0-9a-f]{32}$/

let httpServer = null
let currentPort = 0
let token = ''

/** accId → { baseUrl, auth }（auth 为 Basic 凭据字符串） */
const accounts = new Map()

function handleRequest(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const json = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(obj))
  }
  if (url.pathname !== '/dav') return json(404, { error: 'Not Found' })
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'method not allowed' })
  const gotToken = String(url.searchParams.get('token') || '')
  if (!TOKEN_RE.test(gotToken) || gotToken !== token) return json(403, { error: 'invalid token' })

  const acc = accounts.get(String(url.searchParams.get('acc') || ''))
  const relPath = String(url.searchParams.get('path') || '')
  if (!acc || !relPath || !relPath.startsWith('/')) return json(404, { error: 'bad account or path' })

  const upstreamUrl = `${acc.baseUrl.replace(/\/+$/, '')}${relPath}`
  // 上游 URL 必须仍在该账号 base 下（防拼接外站）
  if (!upstreamUrl.startsWith(acc.baseUrl)) return json(404, { error: 'path outside account base' })

  const headers = { Authorization: `Basic ${acc.auth}` }
  const range = String(req.headers.range || '')
  if (range) headers.Range = range

  const upstream = http.request(upstreamUrl, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers }, (up) => {
    const respHeaders = {
      'Content-Type': up.headers['content-type'] || 'application/octet-stream',
      'Accept-Ranges': up.headers['accept-ranges'] || 'bytes',
    }
    if (up.headers['content-length']) respHeaders['Content-Length'] = up.headers['content-length']
    if (up.headers['content-range']) respHeaders['Content-Range'] = up.headers['content-range']
    res.writeHead(up.statusCode || 502, respHeaders)
    if (req.method === 'HEAD' || !up.headers['content-length'] && up.statusCode !== 200) {
      // HEAD 或无长度声明（chunked）也直接 pipe——pipe 对 HEAD 无体流是安全的
    }
    up.pipe(res)
  })
  upstream.on('error', (e) => json(502, { error: `上游请求失败：${e.message}` }))
  upstream.end()
}

/** 注册/更新账号（凭据来自渲染层持久化的用户配置），返回流服务句柄 { port, token, accId } */
export async function registerWebDAVAccount(input) {
  if (httpServer) {
    // 已在跑：直接注册账号
  } else {
    let bound = null
    for (let p = PORT_WINDOW.start; p <= PORT_WINDOW.end && !bound; p++) {
      bound = await new Promise((resolve) => {
        const srv = http.createServer(handleRequest)
        srv.once('error', () => resolve(null))
        srv.listen(p, '127.0.0.1', () => resolve(srv))
      })
    }
    if (!bound) throw new Error(`端口窗口 ${PORT_WINDOW.start}-${PORT_WINDOW.end} 全被占用`)
    httpServer = bound
    currentPort = bound.address().port
    token = crypto.randomBytes(16).toString('hex')
  }
  const accId = crypto.createHash('sha256').update(`${input.baseUrl}|${input.username}`).digest('hex').slice(0, 16)
  const auth = Buffer.from(`${input.username}:${input.password}`, 'utf8').toString('base64')
  accounts.set(accId, { baseUrl: input.baseUrl.replace(/\/+$/, ''), auth })
  return { port: currentPort, token, accId }
}

export function removeWebDAVAccount(accId) {
  accounts.delete(accId)
}

export function stopWebDAVMediaService() {
  accounts.clear()
  if (httpServer) {
    try { httpServer.close() } catch { /* 忽略 */ }
    httpServer = null
    currentPort = 0
    token = ''
  }
}
