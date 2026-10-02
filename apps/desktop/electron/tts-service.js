/**
 * Edge TTS 传输服务（Electron 主进程，纯 Node 实现，零依赖）——哑管道。
 *
 * 为什么需要它：Edge TTS 服务器对 WebSocket 握手做了 Origin / User-Agent 白名单校验，
 * 只有 chrome-extension Origin + Edg UA 组合返回 101，其余（localhost / file:// / Electron UA）
 * 一律 403。Electron renderer 的浏览器 WebSocket 无法自定义这两个头，因此握手必须在主进程
 * 完成（Node tls 直连 + 自定义头）。
 *
 * 职责边界（2026-10 传输缝重构）：本模块只做「传输」——TLS 连接 + 伪造头握手 +
 * WS 帧编解码（掩码 / opcode / ping-pong）+ 与协议无关的帧透传。Edge 协议状态机
 * （帧 header 解析 / turn.end 顺序推进 / 请求排队）唯一实现在渲染层 shared 包
 * EdgeSynthesisSession（edge-session.ts）。旧 synthesizeEdgeTts 在主进程数 turn.partIndex
 * 是平行实现的协议状态机，与渲染层漂移出过 bug（2026-10-02「bridge connect 后无下文」），
 * 已随一次性 zplayer:tts:synthesize 通道一并退役。
 *
 * 超时分层：主进程只兜握手阶段（计时器必须在 tls.connect 前武装——tls.connect 无默认
 * 超时，TCP 黑洞时 connect 回调永远不来，2026-10-02 渲染层无限等待的根因之一）；
 * 握手成功后的协议级超时（30s 无进展）归渲染层 Session。
 */
import tls from 'node:tls'
import crypto from 'node:crypto'

export const EDGE_TTS_HOST = 'speech.platform.bing.com'
export const EDGE_TTS_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold'
export const EDGE_TTS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0'
export const EDGE_TTS_PORT = 443

/** 握手阶段超时（ms）：覆盖 TCP 连接 + TLS + HTTP 101（主进程兜底，见文件头「超时分层」） */
export const HANDSHAKE_TIMEOUT_MS = 30_000

// ── 纯函数（单测覆盖，零网络） ──

/** 客户端握手请求头（WS Upgrade + 伪造 Origin/UA）。url 的 host 必须已是 Edge 端点（openEdgeTtsChannel 校验） */
export function buildHandshakeRequest(url, wsKey) {
  const u = new URL(url)
  const requestPath = u.pathname + u.search
  return [
    'GET ' + requestPath + ' HTTP/1.1',
    'Host: ' + u.host,
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Key: ' + wsKey,
    'Sec-WebSocket-Version: 13',
    'Pragma: no-cache',
    'Cache-Control: no-cache',
    'User-Agent: ' + EDGE_TTS_UA,
    'Accept-Encoding: gzip, deflate, br, zstd',
    'Accept-Language: zh-CN,zh;q=0.9,en;q=0.8',
    'Origin: ' + EDGE_TTS_ORIGIN,
    '',
    '',
  ].join('\r\n')
}

/** 解析握手响应状态行：101 → ok */
export function parseHandshakeStatus(headerText) {
  const statusLine = (headerText.split('\r\n')[0]) || ''
  return { ok: statusLine.includes('101'), statusLine }
}

/** 客户端 → 服务器文本帧（RFC 6455：客户端帧必须掩码） */
export function encodeTextFrame(text) {
  const payload = Buffer.from(text, 'utf8')
  const mask = crypto.randomBytes(4)
  const masked = Buffer.from(payload)
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4]
  let head
  if (payload.length <= 125) {
    head = Buffer.alloc(6)
    head[0] = 0x81
    head[1] = 0x80 | payload.length
    mask.copy(head, 2)
    return Buffer.concat([head, masked])
  }
  head = Buffer.alloc(8)
  head[0] = 0x81
  head[1] = 0x80 | 126
  head.writeUInt16BE(payload.length, 2)
  mask.copy(head, 4)
  return Buffer.concat([head, masked])
}

/** 服务器 ping → 客户端 pong（不带 payload 的最小 pong 帧） */
export function encodePong() {
  return Buffer.from([0x8a, 0x00])
}

/**
 * 从缓冲区头部尝试解析一个 WS 帧（增量解析一步）。
 * 返回 { opcode, payload, total }；数据不足返回 null（等下一个 chunk）。
 */
export function tryReadWsFrame(buf) {
  if (buf.length < 2) return null
  const b0 = buf[0]
  const b1 = buf[1]
  const opcode = b0 & 0x0f
  let len = b1 & 0x7f
  let off = 2
  if (len === 126) {
    if (buf.length < 4) return null
    len = buf.readUInt16BE(2)
    off = 4
  }
  else if (len === 127) {
    if (buf.length < 10) return null
    len = Number(buf.readBigUInt64BE(2))
    off = 10
  }
  if (buf.length < off + len) return null
  return { opcode, payload: buf.slice(off, off + len), total: off + len }
}

/** WS close 帧载荷 → 协议无关的原因文本（code + reason） */
export function closeReasonFromPayload(payload) {
  const code = payload.length >= 2 ? payload.readUInt16BE(0) : -1
  const reason = payload.length > 2 ? payload.slice(2).toString('utf8') : ''
  return 'Edge TTS 连接关闭 (code=' + code + (reason ? ' ' + reason : '') + ')'
}

// ── 通道 ──

/**
 * 建立一条 Edge TTS 通道（TLS + 伪造头握手 + 帧循环）。主进程不解析 Edge 协议头 ——
 * Path:/turn 语义全在渲染层，这里只按 WS opcode 分类转发。
 *
 * @param {string} url 渲染层构建的 wss 地址（含 TrustedClientToken/Sec-MS-GEC/ConnectionId）
 * @param {{ onFrame?: (frame: { type: 'text', text: string } | { type: 'audio', data: Buffer }) => void,
 *           onDone?: (reason: string) => void,
 *           timeoutMs?: number }} handlers
 *   onFrame：与协议无关的帧（text=opcode 0x1 / audio=opcode 0x2 原始载荷）；
 *   onDone：终态（恰好一次），reason 为协议无关的关闭原因
 * @param {{ connect?: () => import('node:tls').TLSSocket }} deps
 *   connect 注入点：单测用假 socket 跑全生命周期（零真实网络）。生产默认 tls.connect 到
 *   EDGE_TTS_HOST（URL host 也必须匹配，见下方校验——伪造头只对 Edge 端点使用）。
 * @returns {{ ready: Promise<void>, sendText: (text: string) => void, close: () => void }}
 */
export function openEdgeTtsChannel(url, { onFrame, onDone, timeoutMs = HANDSHAKE_TIMEOUT_MS } = {}, deps = {}) {
  // URL 形态校验：只接受 Edge TTS 端点的 wss（wss 本质是 https 的 WS upgrade，目标 host
  // 固定为公开的 speech.platform.bing.com；拒绝其他 host 防伪造头被挪用到任意端点）
  let parsed
  try {
    parsed = new URL(url)
  }
  catch {
    return { ready: Promise.reject(new Error('Edge TTS 通道：url 不是合法 URL')), sendText: () => {}, close: () => {} }
  }
  if (parsed.protocol !== 'wss:' || parsed.host !== EDGE_TTS_HOST) {
    return { ready: Promise.reject(new Error('Edge TTS 通道：url 必须是 wss://' + EDGE_TTS_HOST)), sendText: () => {}, close: () => {} }
  }

  const tlsConnect = deps.connect ?? (() => tls.connect({ host: EDGE_TTS_HOST, port: EDGE_TTS_PORT, servername: EDGE_TTS_HOST }))
  const wsKey = crypto.randomBytes(16).toString('base64')
  let handshaken = false
  let done = false
  let timer = null
  let buf = Buffer.alloc(0)
  let readyResolve
  let readyReject
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve
    readyReject = reject
  })
  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const finish = (reason) => {
    clearTimer()
    if (!done) {
      done = true
      try { onDone?.(reason) } catch { /* 回调异常不影响清理 */ }
    }
    try { sock.destroy() } catch { /* noop */ }
  }

  // 兜底计时器必须在 TLS 连接前武装：tls.connect 无默认超时，TCP 黑洞时 connect 回调
  // 永远不来，若此时才起 timer 就是无穿无限挂起（渲染层「connect 后无下文」的根因之一）。
  // 仅覆盖握手阶段；握手后的协议级超时归渲染层 EdgeSynthesisSession（30s 无进展）。
  timer = setTimeout(() => {
    if (handshaken || done) return
    readyReject(new Error('Edge TTS 连接超时'))
    finish('Edge TTS 连接超时')
  }, timeoutMs)

  const sock = tlsConnect()
  sock.once('secureConnect', () => {
    try { sock.write(buildHandshakeRequest(url, wsKey)) }
    catch (err) {
      readyReject(err instanceof Error ? err : new Error(String(err)))
      finish('Edge TTS 握手请求写入失败：' + (err && err.message ? err.message : err))
    }
  })

  sock.on('data', (chunk) => {
    if (done) return
    buf = Buffer.concat([buf, chunk])
    if (!handshaken) {
      const idx = buf.indexOf('\r\n\r\n')
      if (idx < 0) return
      const headerText = buf.slice(0, idx).toString('utf8')
      const status = parseHandshakeStatus(headerText)
      if (!status.ok) {
        const msg = 'Edge TTS 握手被拒：' + status.statusLine
        readyReject(new Error(msg))
        finish(msg)
        return
      }
      // 先消费掉握手响应头字节，再落帧循环（同一 TCP 段里可能已跟了首帧）
      buf = buf.slice(idx + 4)
      handshaken = true
      clearTimer()
      readyResolve()
    }
    while (buf.length >= 2) {
      const f = tryReadWsFrame(buf)
      if (!f) break
      buf = buf.slice(f.total)
      if (f.opcode === 0x8) {
        finish(closeReasonFromPayload(f.payload))
        return
      }
      if (f.opcode === 0x9) {
        try { sock.write(encodePong()) } catch { /* noop */ }
        continue
      }
      if (f.opcode === 0x1) {
        try { onFrame?.({ type: 'text', text: f.payload.toString('utf8') }) } catch { /* noop */ }
        continue
      }
      if (f.opcode === 0x2) {
        try { onFrame?.({ type: 'audio', data: f.payload }) } catch { /* noop */ }
      }
    }
  })

  sock.on('error', (err) => {
    if (!handshaken && !done) readyReject(new Error('Edge TTS 连接失败：' + err.message))
    finish(handshaken ? 'Edge TTS 连接错误：' + err.message : 'Edge TTS 连接失败：' + err.message)
  })

  sock.on('close', () => {
    if (!handshaken && !done) readyReject(new Error('Edge TTS 连接失败：socket 提前关闭'))
    finish(handshaken ? 'Edge TTS 连接意外关闭' : 'Edge TTS 连接失败：socket 提前关闭')
  })

  return {
    ready,
    /** 渲染层 → 主进程文本帧（掩码编码后写 socket）；已终态则静默丢弃 */
    sendText: (text) => {
      if (done) return
      try { sock.write(encodeTextFrame(text)) }
      catch (err) {
        finish('Edge TTS 连接错误：' + (err && err.message ? err.message : err))
      }
    },
    /** 渲染层主动关闭（销毁 socket，不发 close 帧 —— 与旧一次性桥 abort 语义一致） */
    close: () => finish('已关闭'),
  }
}
