// TV 局域网一键配对服务：HTTP 承载加密配置，UDP 广播用于 TV 自动发现。
// 服务只在一个配对窗口内存在，PIN 校验成功或超时后立即关闭。
//
// 安全模型：
// - payload 由渲染层用「配对 PIN 派生的密钥」加密（zpcfg3），PIN 走人工跨屏输入的
//   带外通道，本服务不接触任何密钥 —— 局域网窃听/中间人无法解密或伪造配置。
// - 本机不回 CORS 头（TV 原生态无 CORS；浏览器 dev 走 vite /__proxy/ 同源转发），
//   避免任意网页跨源读取配对状态或恶意消耗 PIN 尝试次数。
// - UDP 50123 同时支持「被动广播」与「应答 TV 主动发现查询」（单播回包，
//   穿透 AP 过滤定向广播 / 多网卡场景），详见 startBroadcast。
import { createServer } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createSocket } from 'node:dgram'
import os from 'node:os'

const SERVICE_NAME = 'zplayer-desktop-tv-pair'
// 300s：TV 开机慢/找遥控器都会吃掉窗口；安全门槛在 PIN 错 5 次自毁 + 10^6 PIN 空间，
// 窗口放宽不降低爆破成本（PBKDF2 30 万次迭代才是离线爆破的代价）
const DEFAULT_TTL_MS = 300 * 1000
const MAX_BODY_BYTES = 64 * 1024
const BODY_TIMEOUT_MS = 10 * 1000
const MAX_PIN_ATTEMPTS = 5
const DISCOVER_PORT = 50123

let activeServer = null

function responseHeaders() {
  return {
    // 刻意不带 Access-Control-Allow-*：浏览器端只允许同源/dev 代理访问
    'Cache-Control': 'no-store',
  }
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data)
  res.writeHead(statusCode, {
    ...responseHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readBody(req, timeoutMs = BODY_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    // 限时读取，防止慢速请求占住连接直到配对窗口结束
    const timer = setTimeout(() => {
      req.destroy()
      reject(new Error('请求超时'))
    }, timeoutMs)
    const settle = (fn, arg) => {
      clearTimeout(timer)
      fn(arg)
    }
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        req.destroy()
        settle(reject, new Error('请求体过大'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => settle(resolve, Buffer.concat(chunks).toString('utf8')))
    req.on('error', error => settle(reject, error))
  })
}

function samePin(input, expected) {
  if (typeof input !== 'string' || !/^\d{6}$/.test(input)) return false
  const a = Buffer.from(input)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function cleanDeviceName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) return 'ZPlayer TV'
  return name.slice(0, 40)
}

function ipv4ToLong(ip) {
  const parts = ip.split('.')
  if (parts.length !== 4 || parts.some(part => !/^\d+$/.test(part) || Number(part) > 255)) return null
  return parts.reduce((sum, part) => (sum << 8) + Number(part), 0) >>> 0
}

function isPrivateIpv4(ip) {
  // RFC1918：10/8、172.16/12、192.168/16（TV 配对面向家用局域网）
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
}

function lanAddresses() {
  const addresses = new Set()
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family !== 'IPv4' || item.internal) continue
      addresses.add(item.address)
    }
  }
  const all = [...addresses]
  // VPN/Docker 虚拟网卡（172.17 等）对 TV 不可达，优先展示私有网段
  const privateOnly = all.filter(isPrivateIpv4)
  return privateOnly.length ? privateOnly : all
}

function broadcastAddresses() {
  const addresses = new Set(['255.255.255.255'])
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family !== 'IPv4' || item.internal || !item.netmask) continue
      const ip = ipv4ToLong(item.address)
      const mask = ipv4ToLong(item.netmask)
      if (ip == null || mask == null) continue
      const broadcast = (ip | (~mask >>> 0)) >>> 0
      addresses.add([
        (broadcast >>> 24) & 255,
        (broadcast >>> 16) & 255,
        (broadcast >>> 8) & 255,
        broadcast & 255,
      ].join('.'))
    }
  }
  return [...addresses]
}

class TvPairingServer {
  constructor(options, onEvent) {
    // PIN 由渲染层生成并参与 payload 加密，服务端只负责校验与展示
    if (typeof options.pin !== 'string' || !/^\d{6}$/.test(options.pin)) {
      throw new Error('配对 PIN 无效，请重新发起')
    }
    this.pin = options.pin
    this.payload = options.payload
    this.ttlMs = Math.min(Math.max(Number(options.ttlMs) || DEFAULT_TTL_MS, 30 * 1000), 300 * 1000)
    this.onEvent = onEvent || (() => {})
    this.instanceId = randomUUID()
    this.port = 0
    this.expiresAt = Date.now() + this.ttlMs
    this.failedAttempts = 0
    this.stopped = false
    this.stopReason = ''
    this.broadcastError = ''
    this.httpServer = null
    this.udpSocket = null
    this.broadcastTimer = null
    this.expireTimer = null
  }

  status() {
    return {
      running: !this.stopped,
      pin: this.pin,
      port: this.port,
      instanceId: this.instanceId,
      expiresAt: this.expiresAt,
      ttlMs: this.ttlMs,
      addresses: lanAddresses(),
      broadcastError: this.broadcastError || undefined,
      stopReason: this.stopReason || undefined,
    }
  }

  emit(event) {
    try {
      this.onEvent({ ...event, status: this.status() })
    }
    catch (error) {
      console.warn('[tv-pairing] event handler failed:', error)
    }
  }

  async start() {
    await new Promise((resolve, reject) => {
      this.httpServer = createServer((req, res) => this.handleRequest(req, res))
      this.httpServer.on('error', reject)
      this.httpServer.listen(0, '0.0.0.0', () => {
        this.port = this.httpServer.address().port
        resolve()
      })
    })

    this.expireTimer = setTimeout(() => this.stop('expired'), this.ttlMs)
    this.startBroadcast()
    this.emit({ type: 'started' })
    return this.status()
  }

  handleRequest(req, res) {
    if (this.stopped) {
      // stop() 后 keep-alive 上的残余连接不再吐 payload
      sendJson(res, 503, { error: '配对已结束' })
      return
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, responseHeaders())
      res.end()
      return
    }

    const url = new URL(req.url || '/', 'http://localhost')
    if (req.method === 'GET' && url.pathname === '/zplayer-tv/info') {
      sendJson(res, 200, {
        service: SERVICE_NAME,
        instanceId: this.instanceId,
        expiresAt: this.expiresAt,
      })
      return
    }

    if (req.method === 'POST' && url.pathname === '/zplayer-tv/pair') {
      void this.handlePair(req, res)
      return
    }

    sendJson(res, 404, { error: 'not found' })
  }

  async handlePair(req, res) {
    let body
    try {
      body = JSON.parse(await readBody(req))
    }
    catch (error) {
      sendJson(res, 400, { error: error && error.message ? error.message : '配对请求无效' })
      return
    }

    // 以下无 await、同步执行：检查与自增之间不存在并发窗口，
    // 并发请求无法把实际尝试次数推过 MAX_PIN_ATTEMPTS
    if (this.failedAttempts >= MAX_PIN_ATTEMPTS) {
      sendJson(res, 429, { error: '尝试次数过多，请重新发起配对' })
      return
    }
    if (!samePin(body && body.pin, this.pin)) {
      this.failedAttempts += 1
      sendJson(res, 401, { error: 'PIN 不正确' })
      if (this.failedAttempts >= MAX_PIN_ATTEMPTS) {
        this.stop('too-many-attempts')
      }
      return
    }

    const deviceName = cleanDeviceName(body && body.deviceName)
    const remoteAddress = req.socket.remoteAddress || ''
    sendJson(res, 200, { payload: this.payload })
    this.emit({ type: 'completed', deviceName, address: remoteAddress })
    this.stop('completed')
  }

  buildAnnounce() {
    // ttlMs 为剩余窗口（相对时长）：TV/桌面任一方时钟不准都不会导致假过期/假存活
    return Buffer.from(JSON.stringify({
      service: SERVICE_NAME,
      version: 1,
      port: this.port,
      instanceId: this.instanceId,
      expiresAt: this.expiresAt,
      ttlMs: Math.max(0, this.expiresAt - Date.now()),
    }))
  }

  startBroadcast() {
    // 优先绑定固定端口以应答 TV 的主动发现查询；被占用则退化为纯广播模式
    this.setupBroadcastSocket(DISCOVER_PORT).catch(() => {
      console.warn('[tv-pairing] discover port busy, passive broadcast only')
      return this.setupBroadcastSocket(0).catch((error) => {
        this.broadcastError = error.message
        console.warn('[tv-pairing] UDP broadcast disabled:', error.message)
      })
    })
  }

  setupBroadcastSocket(port) {
    return new Promise((resolve, reject) => {
      const socket = createSocket('udp4')
      socket.on('error', (error) => {
        if (!this.udpSocket) {
          try { socket.close(() => {}) } catch {}
          reject(error)
          return
        }
        this.broadcastError = error.message
        console.warn('[tv-pairing] UDP error:', error.message)
        this.closeUdp()
      })

      socket.bind({ port, reuseAddr: true }, () => {
        try {
          socket.setBroadcast(true)
          const message = this.buildAnnounce()

          // 应答 TV 主动发现：单播回包给查询方，绕过 AP 对定向广播的过滤，
          // 多网卡下内核自动选择到请求方的路由/源地址
          socket.on('message', (msg, rinfo) => {
            if (this.stopped || !this.udpSocket) return
            try {
              const parsed = JSON.parse(msg.toString('utf8'))
              if (parsed && parsed.service === SERVICE_NAME && parsed.type === 'discover') {
                this.udpSocket.send(message, rinfo.port, rinfo.address, () => {})
              }
            }
            catch {}
          })

          const send = () => {
            if (this.stopped || !this.udpSocket) return
            const announce = this.buildAnnounce()
            for (const address of broadcastAddresses()) {
              this.udpSocket.send(announce, 0, announce.length, DISCOVER_PORT, address, () => {})
            }
          }

          this.udpSocket = socket
          send()
          this.broadcastTimer = setInterval(send, 1000)
          resolve()
        }
        catch (error) {
          try { socket.close(() => {}) } catch {}
          reject(error)
        }
      })
    })
  }

  closeUdp() {
    if (!this.udpSocket) return
    const socket = this.udpSocket
    this.udpSocket = null
    if (this.broadcastTimer) clearInterval(this.broadcastTimer)
    this.broadcastTimer = null
    socket.close(() => {})
  }

  stop(reason = 'stopped') {
    if (this.stopped) return this.status()
    this.stopped = true
    this.stopReason = reason
    if (this.expireTimer) clearTimeout(this.expireTimer)
    this.expireTimer = null
    this.closeUdp()
    if (this.httpServer) {
      const server = this.httpServer
      this.httpServer = null
      server.close(() => {})
      // 立即断掉 keep-alive 残留连接，避免 stop 后仍有请求拿到响应
      server.closeAllConnections?.()
    }
    const status = this.status()
    this.emit({ type: 'stopped', reason })
    return status
  }
}

export async function startTvPairingServer(options, onEvent) {
  const payload = options && options.payload
  // zpcfg3 = PIN 派生密钥加密格式；与 64KB 请求体上限保持同一契约
  if (typeof payload !== 'string' || !payload.startsWith('zpcfg3:') || payload.length > MAX_BODY_BYTES) {
    throw new Error('配对配置无效，请重新发起')
  }
  if (activeServer) activeServer.stop('restarted')
  activeServer = new TvPairingServer(options, onEvent)
  try {
    return await activeServer.start()
  }
  catch (error) {
    activeServer.stop('start-failed')
    activeServer = null
    throw error
  }
}

export async function stopTvPairingServer() {
  const status = activeServer?.stop('stopped')
  activeServer = null
  return status || { running: false }
}

export function getTvPairingServerInfo() {
  return activeServer?.status() || { running: false }
}
