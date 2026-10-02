// apps/desktop/electron/tts-service.test.js
// 纯函数层（WS 帧编解码 / 握手请求与状态解析 / close 帧原因）+ 通道生命周期
// （假 socket 注入跑全流程：握手 / 帧透传 / ping-pong / close / 超时 / 错误）。
// 零真实网络：openEdgeTtsChannel 的 connect 注入点换成 EventEmitter 假 socket。

import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import {
  EDGE_TTS_HOST, HANDSHAKE_TIMEOUT_MS,
  buildHandshakeRequest, parseHandshakeStatus, encodeTextFrame, encodePong,
  tryReadWsFrame, closeReasonFromPayload, openEdgeTtsChannel,
} from './tts-service.js'

const EDGE_URL = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=T&ConnectionId=abc'

/** 服务器 → 客户端帧（不掩码），测试用 */
function serverFrame(opcode, payload) {
  const len = payload.length
  let head
  if (len <= 125) {
    head = Buffer.from([0x80 | opcode, len])
  }
  else if (len <= 0xffff) {
    head = Buffer.alloc(4)
    head[0] = 0x80 | opcode
    head[1] = 126
    head.writeUInt16BE(len, 2)
  }
  else {
    head = Buffer.alloc(10)
    head[0] = 0x80 | opcode
    head[1] = 127
    head.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([head, payload])
}

/** 假 TLS socket：write 收集、测试手动 emit data/error/close/secureConnect */
function createFakeSocket() {
  const sock = new EventEmitter()
  sock.writes = []
  sock.destroyed = false
  sock.write = (buf) => {
    sock.writes.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf))
    return true
  }
  sock.destroy = () => {
    sock.destroyed = true
  }
  return sock
}

function handshakeResponse(extra = '') {
  // 标准 HTTP 响应：状态行 + 头行 + 单个空行（\r\n\r）结尾。多一个空行会让
  // idx+4 消费后残留 2 字节，被误当 WS 帧解析 —— 别改回双空行。
  return Buffer.from('HTTP/1.1 101 Switching Protocols\r\n' + extra + 'Upgrade: websocket\r\n\r\n')
}

/** 建立一条已握手的通道（返回 { ch, sock, frames }），零网络 */
async function openFakeChannel({ url = EDGE_URL, timeoutMs } = {}) {
  const sock = createFakeSocket()
  const frames = []
  const done = []
  const ch = openEdgeTtsChannel(
    url,
    {
      onFrame: f => frames.push(f),
      onDone: r => done.push(r),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    },
    { connect: () => sock },
  )
  sock.emit('secureConnect')
  sock.emit('data', handshakeResponse())
  await ch.ready
  return { ch, sock, frames, done }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('buildHandshakeRequest（伪造头握手，纯函数）', () => {
  it('GET 路径带 query + Host + Sec-WebSocket-Key + Origin/UA，双 CRLF 结尾', () => {
    const req = buildHandshakeRequest(EDGE_URL, 'WSKEY=')
    const lines = req.split('\r\n')
    expect(lines[0]).toBe('GET /consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=T&ConnectionId=abc HTTP/1.1')
    expect(lines[1]).toBe('Host: ' + EDGE_TTS_HOST)
    expect(lines).toContain('Upgrade: websocket')
    expect(lines).toContain('Sec-WebSocket-Key: WSKEY=')
    expect(lines).toContain('Sec-WebSocket-Version: 13')
    expect(lines.some(l => l.startsWith('User-Agent: '))).toBe(true)
    expect(lines.some(l => l.startsWith('Origin: chrome-extension://'))).toBe(true)
    expect(req.endsWith('\r\n\r\n')).toBe(true)
  })
})

describe('parseHandshakeStatus', () => {
  it('101 → ok', () => {
    expect(parseHandshakeStatus('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket').ok).toBe(true)
  })
  it('403 / 空头 → 拒绝且带状态行', () => {
    const r = parseHandshakeStatus('HTTP/1.1 403 Forbidden\r\nServer: nginx')
    expect(r.ok).toBe(false)
    expect(r.statusLine).toContain('403')
    expect(parseHandshakeStatus('').ok).toBe(false)
  })
})

describe('encodeTextFrame（客户端帧必须掩码）', () => {
  it('小帧：FIN+text opcode、mask 位、6 字节头，去掩码还原 payload', () => {
    const frame = encodeTextFrame('Path:ssml\r\n\r\n<x>')
    expect(frame[0]).toBe(0x81)
    expect(frame[1] & 0x80).toBe(0x80) // mask bit
    expect(frame[1] & 0x7f).toBe(Buffer.byteLength('Path:ssml\r\n\r\n<x>'))
    const mask = frame.subarray(2, 6)
    const masked = frame.subarray(6)
    const out = Buffer.from(masked)
    for (let i = 0; i < out.length; i++) out[i] ^= mask[i % 4]
    expect(out.toString('utf8')).toBe('Path:ssml\r\n\r\n<x>')
  })

  it('125 < 长度 ≤ 65535：扩展 16 位长度、8 字节头，roundtrip 一致', () => {
    const text = 'x'.repeat(300)
    const frame = encodeTextFrame(text)
    expect(frame[1] & 0x7f).toBe(126)
    expect(frame.readUInt16BE(2)).toBe(300)
    const mask = frame.subarray(4, 8)
    const masked = frame.subarray(8)
    const out = Buffer.from(masked)
    for (let i = 0; i < out.length; i++) out[i] ^= mask[i % 4]
    expect(out.toString('utf8')).toBe(text)
  })

  it('多字节中文按 utf8 编码且同一帧不截断', () => {
    const text = '中文甲乙'
    const frame = encodeTextFrame(text)
    expect(frame[1] & 0x7f).toBe(Buffer.byteLength(text))
  })
})

describe('tryReadWsFrame（增量解析一步）', () => {
  it('数据不足返回 null（头不完整 / 载荷不完整）', () => {
    expect(tryReadWsFrame(Buffer.alloc(0))).toBe(null)
    expect(tryReadWsFrame(Buffer.from([0x81]))).toBe(null)
    const f = serverFrame(0x1, Buffer.from('abc'))
    expect(tryReadWsFrame(f.subarray(0, 3))).toBe(null) // 载荷差 1 字节
    expect(tryReadWsFrame(f)).toEqual({ opcode: 0x1, payload: Buffer.from('abc'), total: 5 })
  })

  it('126 / 127 扩展长度', () => {
    const big = serverFrame(0x2, Buffer.alloc(300, 7))
    const r = tryReadWsFrame(big)
    expect(r.opcode).toBe(0x2)
    expect(r.payload.length).toBe(300)
    const huge = serverFrame(0x2, Buffer.alloc(70_000, 7))
    const r2 = tryReadWsFrame(huge)
    expect(r2.payload.length).toBe(70_000)
  })

  it('粘包逐帧读出', () => {
    const a = serverFrame(0x1, Buffer.from('one'))
    const b = serverFrame(0x1, Buffer.from('two'))
    const joined = Buffer.concat([a, b])
    const r1 = tryReadWsFrame(joined)
    expect(r1.payload.toString()).toBe('one')
    const r2 = tryReadWsFrame(joined.subarray(r1.total))
    expect(r2.payload.toString()).toBe('two')
  })
})

describe('encodePong / closeReasonFromPayload', () => {
  it('pong = FIN+opcode 0xA 无载荷', () => {
    expect(Array.from(encodePong())).toEqual([0x8a, 0x00])
  })

  it('close 帧载荷 → code + reason', () => {
    const payload = Buffer.from([0x03, 0xe8]) // 1000
    expect(closeReasonFromPayload(payload)).toBe('Edge TTS 连接关闭 (code=1000)')
    const withReason = Buffer.concat([payload, Buffer.from('bcaus', 'utf8')])
    expect(closeReasonFromPayload(withReason)).toBe('Edge TTS 连接关闭 (code=1000 bcaus)')
    expect(closeReasonFromPayload(Buffer.alloc(0))).toBe('Edge TTS 连接关闭 (code=-1)')
  })
})

describe('openEdgeTtsChannel：URL 校验（伪造头只对 Edge 端点使用）', () => {
  it('非 wss / 非 Edge host 直接拒绝且不触碰 socket', async () => {
    let sockCreated = false
    const ch = openEdgeTtsChannel('wss://evil.example.com/x', {}, {
      connect: () => {
        sockCreated = true
        return createFakeSocket()
      },
    })
    await expect(ch.ready).rejects.toThrow('wss://' + EDGE_TTS_HOST)
    expect(sockCreated).toBe(false)
    await expect(openEdgeTtsChannel('http://' + EDGE_TTS_HOST + '/x', {}, { connect: () => createFakeSocket() }).ready).rejects.toThrow('wss')
    await expect(openEdgeTtsChannel('not a url', {}, { connect: () => createFakeSocket() }).ready).rejects.toThrow('url')
  })
})

describe('openEdgeTtsChannel：通道生命周期（假 socket，零真实网络）', () => {
  it('握手成功：secureConnect 写握手请求，ready resolve，无 onDone', async () => {
    const { ch, sock, done } = await openFakeChannel()
    expect(sock.writes[0].toString('utf8').startsWith('GET /consumer/speech/')).toBe(true)
    expect(sock.writes[0].toString('utf8')).toContain('Origin: chrome-extension://')
    expect(done).toEqual([])
    ch.close()
  })

  it('握手被拒：ready reject + onDone 恰好一次，socket 销毁', async () => {
    const sock = createFakeSocket()
    const done = []
    const ch = openEdgeTtsChannel(EDGE_URL, { onDone: r => done.push(r) }, { connect: () => sock })
    const pending = ch.ready.catch(e => e)
    sock.emit('secureConnect')
    sock.emit('data', Buffer.from('HTTP/1.1 403 Forbidden\r\nServer: nginx\r\n\r\n'))
    const err = await pending
    expect(err.message).toContain('握手被拒')
    expect(err.message).toContain('403')
    expect(done.length).toBe(1)
    expect(sock.destroyed).toBe(true)
  })

  it('帧透传按 opcode 分类：text → {type:text}，audio → {type,data:Buffer}', async () => {
    const { ch, sock, frames } = await openFakeChannel()
    sock.emit('data', serverFrame(0x1, Buffer.from('Path:turn.start\r\n\r\n{}')))
    sock.emit('data', serverFrame(0x2, Buffer.from([1, 2, 3])))
    expect(frames[0]).toEqual({ type: 'text', text: 'Path:turn.start\r\n\r\n{}' })
    expect(frames[1].type).toBe('audio')
    expect(Array.from(frames[1].data)).toEqual([1, 2, 3])
    ch.close()
  })

  it('半包到达：payload 跨 chunk 不丢帧（增量拼接）', async () => {
    const { ch, sock, frames } = await openFakeChannel()
    const whole = serverFrame(0x1, Buffer.from('Path:turn.end\r\n\r\n'))
    sock.emit('data', whole.subarray(0, 3))
    sock.emit('data', whole.subarray(3))
    expect(frames.length).toBe(1)
    expect(frames[0].text).toContain('turn.end')
    ch.close()
  })

  it('ping → pong 回写；close 帧 → onDone 带 code；socket 销毁', async () => {
    const { ch, sock, done } = await openFakeChannel()
    sock.emit('data', serverFrame(0x9, Buffer.alloc(0)))
    expect(Array.from(sock.writes.at(-1))).toEqual([0x8a, 0x00])
    const closePayload = Buffer.alloc(2)
    closePayload.writeUInt16BE(1001, 0)
    sock.emit('data', serverFrame(0x8, closePayload))
    expect(done).toEqual(['Edge TTS 连接关闭 (code=1001)'])
    expect(sock.destroyed).toBe(true)
  })

  it('sendText 掩码写出；终态后 sendText/close 幂等（onDone 只一次）', async () => {
    const { ch, sock, done } = await openFakeChannel()
    const before = sock.writes.length
    ch.sendText('Path:ssml\r\n\r\n<x>')
    expect(sock.writes.length).toBe(before + 1)
    ch.close()
    ch.close()
    ch.sendText('after close')
    expect(sock.writes.length).toBe(before + 1) // 终态后不再写
    expect(done.length).toBe(1)
  })

  it('握手后 error 事件 → onDone「连接错误」；close 事件 → onDone「意外关闭」，不重复', async () => {
    const sock = createFakeSocket()
    const done = []
    const ch = openEdgeTtsChannel(EDGE_URL, { onDone: r => done.push(r) }, { connect: () => sock })
    sock.emit('secureConnect')
    sock.emit('data', handshakeResponse())
    await ch.ready
    const err = new Error('ECONNRESET')
    sock.emit('error', err)
    sock.emit('close')
    expect(done).toEqual(['Edge TTS 连接错误：ECONNRESET'])
    expect(sock.destroyed).toBe(true)
  })

  it('握手前 close 事件 → ready reject「连接失败」', async () => {
    const sock = createFakeSocket()
    const ch = openEdgeTtsChannel(EDGE_URL, {}, { connect: () => sock })
    const pending = ch.ready.catch(e => e)
    sock.emit('close')
    const err = await pending
    expect(err.message).toContain('连接失败')
  })

  it('握手超时：计时器在 TLS 连接前武装（TCP 黑洞兜底），ready reject + onDone', async () => {
    vi.useFakeTimers()
    const sock = createFakeSocket()
    let connectCalled = false
    const done = []
    const ch = openEdgeTtsChannel(EDGE_URL, { onDone: r => done.push(r), timeoutMs: HANDSHAKE_TIMEOUT_MS }, { connect: () => (connectCalled = true, sock) })
    const pending = ch.ready.catch(e => e)
    expect(connectCalled).toBe(true) // connect 已发起
    vi.advanceTimersByTime(HANDSHAKE_TIMEOUT_MS)
    const err = await pending
    expect(err.message).toBe('Edge TTS 连接超时')
    expect(done).toEqual(['Edge TTS 连接超时'])
    expect(sock.destroyed).toBe(true)
  })

  it('握手成功后计时器清除：协议级超时归渲染层，主进程不再管', async () => {
    vi.useFakeTimers()
    const { ch, done } = await openFakeChannel()
    vi.advanceTimersByTime(HANDSHAKE_TIMEOUT_MS * 10)
    expect(done).toEqual([])
    ch.close()
  })
})

// ── main.js 接线 tripwire ──
// 2026-10-02 真机翻车教训：open handler 的通道表存了 { senderId, close } 却漏存 sendText，
// 渲染层首帧 send 即 TypeError（invoke reject → 「Edge TTS 连接失败」），而门禁四道
// （lint/typecheck/test/build）全部照不进 main.js 装配层——单测覆盖 tts-service 纯函数与
// 通道逻辑，handler 装配只有源码级 tripwire 能钉死。
describe('main.js TTS 通道接线（源码 tripwire，防装配漂移）', () => {
  it('通道表条目含 sendText + close；open/send/close 三 handler 齐全', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const mainSrc = readFileSync(fileURLToPath(new URL('./main.js', import.meta.url)), 'utf8')
    expect(mainSrc).toMatch(/ttsChannels\.set\(channelId,\s*\{\s*senderId:\s*sender\.id,\s*close:\s*ch\.close,\s*sendText:\s*ch\.sendText\s*\}\)/)
    expect(mainSrc).toMatch(/ipcMain\.handle\('zplayer:tts:open'/)
    expect(mainSrc).toMatch(/ipcMain\.handle\('zplayer:tts:send'/)
    expect(mainSrc).toMatch(/ipcMain\.handle\('zplayer:tts:close'/)
    expect(mainSrc).toMatch(/ch\.sendText\(/)
  })
})
