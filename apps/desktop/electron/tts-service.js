/**
 * Edge TTS WebSocket 传输服务（Electron 主进程，纯 Node 实现，零依赖）。
 *
 * 为什么需要它：Edge TTS 服务器对 WebSocket 握手做了 Origin / User-Agent 白名单校验，
 * 只有 chrome-extension Origin + Edg UA 组合返回 101，其余（localhost / file:// / Electron UA）
 * 一律 403。Electron renderer 的浏览器 WebSocket 无法自定义这两个头，因此必须在主进程
 * 用 Node 直连（自定义头），音频通过 IPC 回传 renderer。
 *
 * 职责边界：本模块只做「传输」——给定 URL 与消息帧（speech.config / ssml），
 * 建立连接、发送、收集音频帧、返回 base64。GEC token / SSML 构建 / 文本切分
 * 全部在 renderer 侧 shared 包完成（edge-tts-engine.ts），避免协议逻辑双份漂移。
 */
import tls from 'node:tls'
import crypto from 'node:crypto'

export const EDGE_TTS_HOST = 'speech.platform.bing.com'
export const EDGE_TTS_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold'
export const EDGE_TTS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0'
export const EDGE_TTS_PORT = 443

/** 帧：2 字节大端 header 长度（含末尾 CRLF）+ header + body */
function parseBinaryFrame(payload) {
  if (payload.length < 2) return null
  const headerLen = payload.readUInt16BE(0)
  if (headerLen > payload.length - 2) return null
  const header = payload.slice(2, 2 + headerLen).toString('utf8')
  const path = /^Path:(.*)$/m.exec(header)?.[1]?.trim() ?? ''
  const contentType = /^Content-Type:(.*)$/m.exec(header)?.[1]?.trim() ?? null
  const bodyStart = 2 + headerLen
  const data = payload.length > bodyStart ? payload.slice(bodyStart) : Buffer.alloc(0)
  return { path, contentType, data }
}

/** 客户端 → 服务器文本帧（必须掩码） */
function encodeTextFrame(text) {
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

function pongFrame() {
  return Buffer.from([0x8a, 0x00])
}

/**
 * 执行一次 Edge TTS 合成会话。
 * @param {{ url: string, messages: string[] }} opts
 *   url: renderer 构建的 wss 地址（含 TrustedClientToken/Sec-MS-GEC/ConnectionId）
 *   messages: [speech.config 帧, ssml 帧, ssml 帧, ...]
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} extra
 * @returns {Promise<{ ok: true, audio: string } | { ok: false, error: string, retryable: boolean }>}
 */
export function synthesizeEdgeTts({ url, messages }, { signal, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve) => {
    const u = new URL(url)
    const requestPath = u.pathname + u.search
    const wsKey = crypto.randomBytes(16).toString('base64')
    const headLines = [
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
    ]

    let settled = false
    let timer = null
    let buf = Buffer.alloc(0)
    let handshaken = false
    let started = false
    let partIndex = 1 // 0 是 speech.config，无 turn 响应
    let audioParts = []
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try { sock.destroy() } catch { /* noop */ }
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const onAbort = () => finish({ ok: false, error: '已取消', retryable: false })
    const resetTimer = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => finish({ ok: false, error: 'Edge TTS 连接超时', retryable: false }), timeoutMs)
    }
    const failConn = (error) => finish({ ok: false, error, retryable: !started })
    const sendMessage = (text) => {
      if (settled) return
      sock.write(encodeTextFrame(text))
      resetTimer()
    }

    // 兜底计时器必须在 TLS 连接前就武装：tls.connect 无默认超时，TCP 黑洞时
    // connect 回调永远不来，若此时才起 timer 就是无穿无限挂起（renderer 卡死无报错）
    resetTimer()
    const sock = tls.connect({ host: EDGE_TTS_HOST, port: EDGE_TTS_PORT, servername: EDGE_TTS_HOST }, () => {
      sock.write(headLines.join('\r\n'))
      resetTimer()
    })
    if (signal) {
      if (signal.aborted) { onAbort(); return }
      signal.addEventListener('abort', onAbort)
    }

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      if (!handshaken) {
        const idx = buf.indexOf('\r\n\r\n')
        if (idx < 0) return
        const header = buf.slice(0, idx).toString('utf8')
        buf = buf.slice(idx + 4)
        const statusLine = header.split('\r\n')[0] || ''
        if (!statusLine.includes('101')) {
          finish({ ok: false, error: 'Edge TTS 握手被拒绝：' + statusLine, retryable: true })
          return
        }
        handshaken = true
        // 握手成功：发 config + 第一条 ssml
        sendMessage(messages[0] || '')
        if (messages.length > 1) sendMessage(messages[1])
        else finish({ ok: false, error: '缺少 SSML 消息', retryable: false })
        return
      }
      // 解析帧
      while (buf.length >= 2) {
        const b0 = buf[0]
        const b1 = buf[1]
        const opcode = b0 & 0x0f
        let len = b1 & 0x7f
        let off = 2
        if (len === 126) {
          if (buf.length < 4) break
          len = buf.readUInt16BE(2)
          off = 4
        }
        else if (len === 127) {
          if (buf.length < 10) break
          len = Number(buf.readBigUInt64BE(2))
          off = 10
        }
        if (buf.length < off + len) break
        const payload = buf.slice(off, off + len)
        buf = buf.slice(off + len)

        if (opcode === 0x8) {
          const code = payload.length >= 2 ? payload.readUInt16BE(0) : -1
          const reason = payload.length > 2 ? payload.slice(2).toString('utf8') : ''
          failConn('Edge TTS 连接关闭 (code=' + code + (reason ? ' ' + reason : '') + ')')
          return
        }
        if (opcode === 0x9) {
          sock.write(pongFrame())
          continue
        }
        if (opcode === 0x1) {
          const text = payload.toString('utf8')
          const path = /^Path:(.*)$/m.exec(text)?.[1]?.trim() ?? ''
          started = true
          resetTimer()
          if (path === 'turn.end') {
            partIndex++
            if (partIndex < messages.length) {
              sendMessage(messages[partIndex])
            }
            else {
              const audio = Buffer.concat(audioParts)
              if (audio.length) finish({ ok: true, audio: audio.toString('base64') })
              else finish({ ok: false, error: '未收到音频数据', retryable: false })
            }
          }
          continue
        }
        if (opcode === 0x2) {
          const frame = parseBinaryFrame(payload)
          if (frame && frame.path === 'audio' && frame.data.length) {
            audioParts.push(frame.data)
            started = true
            resetTimer()
          }
        }
      }
    })
    sock.on('error', (err) => {
      if (handshaken) failConn('Edge TTS 连接错误：' + err.message)
      else finish({ ok: false, error: 'Edge TTS 连接失败：' + err.message, retryable: true })
    })
    sock.on('close', () => {
      // 握手前关闭 = 连接失败（可重试）；握手后无 close 帧的意外关闭也立即收尾，
      // 已收到首帧后不再重试（可能重复合成），未收到则标记可重试。
      if (!settled) finish({ ok: false, error: 'Edge TTS 连接意外关闭', retryable: !started })
    })
  })
}
