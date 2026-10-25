// ========== 本地媒体播放服务（Electron 主进程） ==========
// 把用户显式选择的本地视频文件暴露为 http://127.0.0.1:<port>/media 流（渲染层
// <video> 无法直接播 file://，需要 http + Range 支持）。
// 安全模型：
//   - 仅监听 127.0.0.1，随机 token 每次服务拉起重新生成（内存态，应用关闭即失效）
//   - 路径白名单：只服务「用户通过系统对话框显式选择」的文件（选择动作即授权），
//     白名单外的任何路径一律 404——即使 token 泄露，网页也无法枚举文件系统
import http from 'http'
import crypto from 'node:crypto'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { LOCAL_SERVICE_PORTS, bindFirstFree, createPendingEnsure } from './local-service-kit.js'

const PORT_WINDOW = LOCAL_SERVICE_PORTS.localMedia
const TOKEN_RE = /^[0-9a-f]{32}$/

let httpServer = null
let currentPort = 0
let token = ''
const ensureGuard = createPendingEnsure()

/** 用户显式选择过的文件路径白名单（选择动作即授权） */
const allowedPaths = new Set()

const MIME_MAP = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime', '.avi': 'video/x-msvideo', '.flv': 'video/x-flv', '.ts': 'video/mp2t',
  '.wmv': 'video/x-ms-wmv', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.srt': 'text/plain; charset=utf-8',
}

export const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.webm', '.mkv', '.mov', '.avi', '.flv', '.ts', '.wmv'])

function mimeFor(filePath) {
  return MIME_MAP[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
}

function handleRequest(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const json = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(obj))
  }
  if (url.pathname !== '/media') return json(404, { error: 'Not Found' })
  // 只服务 GET/HEAD（媒体元素用）；HEAD 返回空体（协议合规）
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'method not allowed' })
  const gotToken = String(url.searchParams.get('token') || '')
  if (!TOKEN_RE.test(gotToken) || gotToken !== token) return json(403, { error: 'invalid token' })

  const filePath = String(url.searchParams.get('path') || '')
  let resolved
  try {
    resolved = path.resolve(filePath)
  } catch {
    return json(404, { error: 'bad path' })
  }
  // 白名单校验：只服务用户显式选择过的文件（resolve 归一后精确匹配）
  if (!allowedPaths.has(resolved)) return json(404, { error: 'not allowed' })

  fsp.stat(resolved).then((stat) => {
    if (!stat.isFile()) return json(404, { error: 'not a file' })
    const total = stat.size
    const contentType = mimeFor(resolved)
    const range = String(req.headers.range || '')
    const m = range.match(/bytes=(\d*)-(\d*)/)
    if (m && (m[1] || m[2])) {
      // Range 拖动必需：返回 206 分片流。两种形态：bytes=start-end / bytes=-suffix（末尾 N 字节）
      let start
      let end
      if (m[1]) {
        start = parseInt(m[1], 10)
        end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1
      } else {
        start = Math.max(0, total - parseInt(m[2], 10))
        end = total - 1
      }
      if (start > end || start >= total) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` })
        return res.end()
      }
      res.writeHead(206, {
        'Content-Type': contentType,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
      })
      fs.createReadStream(resolved, { start, end }).pipe(res)
    } else {
      res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': total, 'Accept-Ranges': 'bytes' })
      fs.createReadStream(resolved).pipe(res)
    }
  }).catch(() => json(404, { error: 'stat failed' }))
}

/** 注册文件到白名单（调用方必须确保路径来自用户系统对话框选择） */
export function allowLocalPaths(paths) {
  for (const p of Array.isArray(paths) ? paths : [paths]) {
    try {
      allowedPaths.add(path.resolve(String(p)))
    } catch { /* 忽略非法输入 */ }
  }
}

/** 按需拉起服务（端口窗口），返回 { port, token }。并发去重经 kit（修双绑竞态）。 */
export async function ensureLocalMediaService() {
  if (httpServer) return { port: currentPort, token }
  return ensureGuard.guardedRun(async () => {
    const bound = await bindFirstFree({
      createServer: () => http.createServer(handleRequest),
      window: PORT_WINDOW,
    })
    if (!bound) throw new Error(`端口窗口 ${PORT_WINDOW.start}-${PORT_WINDOW.end} 全被占用`)
    httpServer = bound.server
    currentPort = bound.port
    token = crypto.randomBytes(16).toString('hex')
    return { port: bound.port, token }
  })
}

export function stopLocalMediaService() {
  allowedPaths.clear()
  if (httpServer) {
    try { httpServer.close() } catch { /* 忽略 */ }
    httpServer = null
    currentPort = 0
    token = ''
  }
}
