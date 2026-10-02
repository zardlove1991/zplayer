/**
 * Edge TTS 常驻合成会话 —— 全仓库唯一的 Edge 协议状态机。
 *
 * 协议前提已实测（apps/mobile/scripts/test-edge-session.mjs，2026-09-06）：
 * - 服务器在 turn.end 后不主动断开连接（单段挂 10s 仍存活）
 * - 同一连接 turn.end 后立刻发下一条 ssml 正常出结果，第二段仅 ~0.3s（无第二次握手）
 * - 两条 ssml 预先连发服务器按序排队处理（pipelining 可行；本实现仍逐条发送，保守）
 *
 * 本类负责：Edge 帧解析（文本帧 Path / 二进制 audio 帧）、turn.end 顺序推进（多分片段内
 * 发下一条 ssml）、请求排队 / priority 只 unshift 队头 / 失败拒绝全部请求。传输层
 * （EdgeTransport，见 edge-transport.ts）只当哑管道 —— Electron 主进程 / uni socket /
 * 浏览器 WS 三条路径共用同一份状态机，不再有平行实现（旧 tts-service.js 在主进程数
 * turn.partIndex 漂移出过 bug，2026-10-02「bridge connect 后无下文」）。
 *
 * 连接失败/被服务器断开/30s 无进展（含连接阶段）：当前请求以 EdgeConnectError 拒绝
 * （引擎层可用新 token 重试一次），连接置空，下一次 request 时自动重连。请求完成后
 * 不关连接，供下一段复用。
 *
 * priority 请求（播放路径缓存未命中时）：只 unshift 队头 —— 不清排队预取、不掐在途请求
 * （真机 2026-09-06 教训：speak 的请求经微任务入队晚于同步入队的 prefetch，清队列会把
 * 刚预取的下两段全丢掉；掐断在途还会白白多付一次重连握手）。
 */
import {
  buildEdgeWsUrl, buildSpeechConfigMessage, generateSecMsGec, parseAudioFrame, parseTextFrame, randomUuid,
} from './edge-tts-engine'
import type { EdgeTransport } from './edge-transport'

/** 传输实例工厂：每次连接时嗅探当前环境创建传输（kind 仅供诊断日志/单测断言） */
export type EdgeTransportPicker = () => { transport: EdgeTransport, kind: string }

/** 连接建立阶段的失败（可安全地用新 token 重试） */
export class EdgeConnectError extends Error {}

/** 瞬时合成失败：换新连接（新 token）可解——连接失败/握手被拒/超时/服务器挂起没回音频/意外关闭 */
export function isTransientSynthError(err: Error): boolean {
  return err instanceof EdgeConnectError
    || /超时|未收到音频|意外关闭|握手被拒|连接失败|连接错误/.test(err.message)
}

/** 拼接音频分片（多分片段 / 多 run 拼接共用） */
function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}

interface SessionRequest {
  messages: string[]
  resolve: (bytes: Uint8Array) => void
  reject: (err: Error) => void
}

interface ActiveSessionRequest {
  req: SessionRequest
  partIndex: number
  chunks: Uint8Array[]
  startedAt: number
}

export class EdgeSynthesisSession {
  private createTransport: EdgeTransportPicker
  private transport: EdgeTransport | null = null
  private connecting = false
  private open = false
  private queue: SessionRequest[] = []
  private current: ActiveSessionRequest | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private dead = false
  /** 诊断计数：本会话第 N 次连接 / 第 N 段合成（日志用） */
  private connectCount = 0
  private turns = 0

  constructor(createTransport: EdgeTransportPicker) {
    this.createTransport = createTransport
  }

  /** 排队合成一段（messages = 逐条 SSML 请求帧，按 voice/rate 预构建）。priority = 播放路径，插到队头。
   *  不清排队预取、不掐在途请求（真机 2026-09-06 教训：speak 的请求经微任务入队晚于同步入队的
   *  prefetch，清队列会把刚预取的下两段全丢掉；掐断在途还会白白多付一次重连握手）。 */
  request(messages: string[], priority = false): Promise<Uint8Array> {
    if (this.dead) return Promise.reject(new Error('会话已关闭'))
    if (!messages.length) return Promise.resolve(new Uint8Array(0))
    return new Promise((resolve, reject) => {
      const req: SessionRequest = { messages, resolve, reject }
      if (priority) this.queue.unshift(req)
      else this.queue.push(req)
      this.pump()
    })
  }

  /** 关闭连接并清空全部请求（stop/destroy 时调用）。reset 后会话仍可复用（下次 request 自动重连） */
  reset(): void {
    for (const q of this.queue.splice(0)) q.reject(new Error('已取消'))
    if (this.current) {
      const cur = this.current
      this.current = null
      cur.req.reject(new Error('已取消'))
    }
    this.teardown()
  }

  destroy(): void {
    this.dead = true
    this.reset()
  }

  private pump(): void {
    if (this.dead || this.current || !this.queue.length) return
    if (this.open) {
      this.startCurrent()
      return
    }
    void this.connect()
  }

  private async connect(): Promise<void> {
    if (this.connecting || this.open || this.dead || !this.queue.length) return
    this.connecting = true
    const t0 = Date.now()
    this.connectCount++
    try {
      const secMsGec = await generateSecMsGec()
      if (this.dead || !this.queue.length) {
        this.connecting = false
        return
      }
      const { transport, kind } = this.createTransport()
      this.transport = transport
      this.turns = 0
      transport.onText = (text) => {
        if (this.transport !== transport) return
        this.handleText(text)
      }
      transport.onAudio = (data) => {
        if (this.transport !== transport) return
        this.handleAudio(data)
      }
      transport.onError = (msg) => {
        if (this.transport !== transport) return
        console.warn(`[tts:edge] session error (${Date.now() - t0}ms): ${msg}`)
        this.failConnection(msg)
      }
      transport.onClose = (msg) => {
        if (this.transport !== transport) return
        console.warn(`[tts:edge] session closed by server (${Date.now() - t0}ms, 已合成 ${this.turns} 段): ${msg}`)
        this.failConnection(msg)
      }
      // 连接阶段也纳入 30s 兜底：浏览器 / uni socket 没有主进程超时掩护，connect 挂死
      // 会永久卡住会话（桌面桥的主进程握手超时只护自己那条路）
      this.resetTimer()
      console.log(`[tts:edge] session connect #${this.connectCount} (${kind}), 队列 ${this.queue.length} 段`)
      await transport.connect(buildEdgeWsUrl(randomUuid(), secMsGec))
      if (this.transport !== transport || this.dead) {
        // await 期间已 failConnection/reset：状态已清理，别再发 speech.config
        this.connecting = false
        return
      }
      this.connecting = false
      this.open = true
      console.log(`[tts:edge] session open (${Date.now() - t0}ms)`)
      this.resetTimer()
      try {
        transport.send(buildSpeechConfigMessage())
      }
      catch (err) {
        this.failConnection(err instanceof Error ? err.message : String(err))
        return
      }
      this.startCurrent()
    }
    catch (err) {
      this.connecting = false
      this.failConnection(err instanceof Error ? err.message : String(err))
    }
  }

  /** 连接失败/断开/超时：当前请求 + 排队请求全部以可重试错误拒绝，由调用方决定重试；
   *  不自动重连（避免网络不可用时热循环），下一次 request() 触发重连 */
  private failConnection(msg: string): void {
    if (this.timer) clearTimeout(this.timer)
    const transport = this.transport
    this.transport = null
    this.open = false
    this.connecting = false
    if (transport) {
      // 先置空再 close，onClose 回调里 this.transport !== transport 守卫会忽略这次主动关闭
      try { transport.close() } catch { /* noop */ }
    }
    const err = new EdgeConnectError(msg)
    if (this.current) {
      const cur = this.current
      this.current = null
      cur.req.reject(err)
    }
    for (const q of this.queue.splice(0)) q.reject(err)
  }

  private teardown(): void {
    if (this.timer) clearTimeout(this.timer)
    const transport = this.transport
    this.transport = null
    this.open = false
    this.connecting = false
    if (transport) {
      try { transport.close() } catch { /* noop */ }
    }
  }

  private startCurrent(): void {
    const req = this.queue.shift()
    if (!req) return
    if (!this.transport || !this.open) {
      this.queue.unshift(req)
      void this.connect()
      return
    }
    this.current = { req, partIndex: 0, chunks: [], startedAt: Date.now() }
    try {
      this.transport.send(req.messages[0])
      this.resetTimer()
    }
    catch (err) {
      this.failConnection(err instanceof Error ? err.message : String(err))
    }
  }

  /** 文本帧：只关心 turn.end —— 多分片段在同一连接发下一条 ssml；整段完成则 resolve 并推进队列 */
  private handleText(text: string): void {
    const cur = this.current
    if (!cur) return
    const { path } = parseTextFrame(text)
    if (path !== 'turn.end') return
    this.turns++
    cur.partIndex++
    if (cur.partIndex < cur.req.messages.length) {
      // 同一段文本的超长分片：turn.end 后在同一连接发下一条 ssml
      try {
        this.transport?.send(cur.req.messages[cur.partIndex])
        this.resetTimer()
      }
      catch (err) {
        this.failConnection(err instanceof Error ? err.message : String(err))
      }
      return
    }
    this.current = null
    this.resetTimer()
    console.log(`[tts:edge] 段合成完成: ${cur.chunks.reduce((n, c) => n + c.length, 0)} bytes / ${Date.now() - cur.startedAt}ms（本连接第 ${this.turns} 段, 队列剩 ${this.queue.length}）`)
    if (cur.chunks.length) cur.req.resolve(concatBytes(cur.chunks))
    else cur.req.reject(new Error('未收到音频数据'))
    // 关键：不关连接，供下一段复用（实验 2 实测可行）
    this.pump()
  }

  /** 二进制帧：Edge 音频帧（2 字节大端 header 长度 + header + MP3），追加进当前段 */
  private handleAudio(data: ArrayBuffer): void {
    const cur = this.current
    if (!cur) return
    const frame = parseAudioFrame(data)
    if (frame && frame.path === 'audio' && frame.data.length) {
      cur.chunks.push(frame.data)
      this.resetTimer()
    }
  }

  /** 每个活动阶段（连接/每条 ssml/音频流）之间 30s 无进展判超时 */
  private resetTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.failConnection('Edge TTS 连接超时'), 30_000)
  }
}
