// ========== 本地 drpy/TVBox 脚本目录 HTTP 服务（Electron 主进程） ==========
// 把用户选择的脚本目录暴露为 http://127.0.0.1:<port>/tvbox/<相对路径>。
// .js 脚本注册为远程 drpy2 API + 本地 ext；.py 脚本直接把本地文件 API 当 api。
// 仅监听回环地址，且做路径穿越防护，避免渲染层/外部访问目录外文件。
import { createServer } from 'http'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { createSerialGate, closeServer } from './local-service-kit.js'

const SCAN_EXTENSIONS = new Set(['.js', '.py'])
const SERVED_EXTENSIONS = new Set(['.js', '.py', '.json'])

let httpServer = null
let currentDir = ''
let currentPort = 0
// start 串行化（N5 修竞态）：并发 startTvboxServer 旧实现会各自 listen(0) 淘汰赛，
// 落败的 server 无句柄泄漏监听——串行门保证「先 stop 旧实例再建新实例」不并发执行。
// 用串行不用 pendingEnsure 去重：每次 start 参数（目录）可能不同，去重会吞掉参数更新的启动。
const startGate = createSerialGate()

function mimeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.js') return 'application/javascript; charset=utf-8'
  if (ext === '.py') return 'text/plain; charset=utf-8'
  if (ext === '.json') return 'application/json; charset=utf-8'
  return 'application/octet-stream'
}

function safeResolve(root, requestPath) {
  let rel
  try {
    rel = decodeURIComponent(requestPath.replace(/^\/tvbox\//, ''))
  } catch {
    return null
  }
  if (!rel || rel.includes('\0')) return null
  const target = path.resolve(root, rel)
  const relative = path.relative(root, target)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null
  return target
}

export function startTvboxServer(dir) {
  return startGate.run(() => doStartTvboxServer(dir))
}

async function doStartTvboxServer(dir) {
  await stopTvboxServer()
  const root = path.resolve(String(dir || ''))
  try {
    const stat = await fsp.stat(root)
    if (!stat.isDirectory()) throw new Error('不是目录')
  } catch {
    throw new Error('目录不存在或不可读')
  }

  return await new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        if (!url.pathname.startsWith('/tvbox/')) {
          res.writeHead(404, { 'Access-Control-Allow-Origin': '*' })
          res.end('Not Found')
          return
        }
        const target = safeResolve(root, url.pathname)
        if (!target) {
          res.writeHead(403, { 'Access-Control-Allow-Origin': '*' })
          res.end('Forbidden')
          return
        }
        const ext = path.extname(target).toLowerCase()
        if (!SERVED_EXTENSIONS.has(ext) || !fs.statSync(target).isFile()) {
          res.writeHead(404, { 'Access-Control-Allow-Origin': '*' })
          res.end('Not Found')
          return
        }
        res.writeHead(200, {
          'Content-Type': mimeFor(target),
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        })
        fs.createReadStream(target).pipe(res)
      } catch {
        if (!res.headersSent) {
          res.writeHead(500, { 'Access-Control-Allow-Origin': '*' })
          res.end('Internal Error')
        } else {
          res.destroy()
        }
      }
    })

    const onError = (err) => {
      server.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      const address = server.address()
      httpServer = server
      currentDir = root
      currentPort = typeof address === 'object' && address ? address.port : 0
      resolve(getTvboxServerInfo())
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })
}

export async function stopTvboxServer() {
  const server = httpServer
  httpServer = null
  currentDir = ''
  currentPort = 0
  if (!server) return getTvboxServerInfo()
  // close 三态（回调 / 主动断连 / 超时兜底）经 local-service-kit，原语义不变
  await closeServer(server, 1000)
  return getTvboxServerInfo()
}

export function getTvboxServerInfo() {
  if (!httpServer || !currentPort) {
    return { running: false, dir: '', port: 0, baseUrl: '' }
  }
  return {
    running: true,
    dir: currentDir,
    port: currentPort,
    baseUrl: `http://127.0.0.1:${currentPort}`,
  }
}

export async function scanTvboxScripts(dir, maxDepth = 3) {
  const root = path.resolve(String(dir || ''))
  const depth = Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : 3
  const results = []

  async function walk(current, relative) {
    const depthParts = relative ? relative.split(path.sep).filter(Boolean) : []
    if (depthParts.length > depth) return

    let entries
    try {
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = path.join(current, entry.name)
      const rel = relative ? path.join(relative, entry.name) : entry.name
      if (entry.isDirectory()) {
        await walk(full, rel)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (SCAN_EXTENSIONS.has(ext)) {
          results.push({
            name: path.basename(entry.name, ext),
            relativePath: rel.split(path.sep).join('/'),
            ext,
          })
        }
      }
    }
  }

  await walk(root, '')
  return results
}
