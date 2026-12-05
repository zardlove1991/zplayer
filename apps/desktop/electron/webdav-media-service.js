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
import { LOCAL_SERVICE_PORTS, bindFirstFree, createPendingEnsure } from './local-service-kit.js'

const PORT_WINDOW = LOCAL_SERVICE_PORTS.webdav
const TOKEN_RE = /^[0-9a-f]{32}$/

let httpServer = null
let currentPort = 0
let token = ''
const ensureGuard = createPendingEnsure()

/** accId → { baseUrl, auth }（auth 为 Basic 凭据字符串） */
const accounts = new Map()

/**
 * 缓存策略：图片给 1h 新鲜期 + 必须重验证（配 ETag，重验证只回 304 不带体）；
 * 媒体流一律不缓存 —— Range 分片复用容易出问题，且视频体积大没必要落盘。
 */
export function davCacheControl(contentType) {
  return /^image\//i.test(String(contentType || '')) ? 'private, max-age=3600, must-revalidate' : 'private, no-store'
}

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
  else {
    // 条件请求透传：让上游判定 304，命中时整份字节都不用回（缩略图/预览重看走这条路）
    if (req.headers['if-none-match']) headers['If-None-Match'] = req.headers['if-none-match']
    if (req.headers['if-modified-since']) headers['If-Modified-Since'] = req.headers['if-modified-since']
  }

  const upstream = http.request(upstreamUrl, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers }, (up) => {
    const contentType = up.headers['content-type'] || 'application/octet-stream'
    const respHeaders = {
      'Content-Type': contentType,
      'Accept-Ranges': up.headers['accept-ranges'] || 'bytes',
      // 抽帧要在 canvas 读像素；仅 127.0.0.1 + token + 路径前缀校验，风险受控
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': davCacheControl(contentType),
    }
    // 校验器原样回传：浏览器据此发 If-None-Match，重验证只回 304
    if (up.headers.etag) respHeaders.ETag = up.headers.etag
    if (up.headers['last-modified']) respHeaders['Last-Modified'] = up.headers['last-modified']
    if (up.statusCode === 304) {
      // 上游判定未变更：只回 304 头不带体（upstream 要排空，否则连接挂住）
      res.writeHead(304, respHeaders)
      res.end()
      up.resume()
      return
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
  if (!httpServer) {
    // 懒拉起经 kit（并发去重修双绑竞态）
    await ensureGuard.guardedRun(async () => {
      if (httpServer) return
      const bound = await bindFirstFree({
        createServer: () => http.createServer(handleRequest),
        window: PORT_WINDOW,
      })
      if (!bound) throw new Error(`端口窗口 ${PORT_WINDOW.start}-${PORT_WINDOW.end} 全被占用`)
      httpServer = bound.server
      currentPort = bound.port
      token = crypto.randomBytes(16).toString('hex')
    })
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
