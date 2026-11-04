/**
 * Edge TTS 传输层抽象 —— 三条「哑管道」实现 + 环境嗅探。
 *
 * 协议状态机（Edge 帧解析 / turn.end 顺序推进 / 请求排队）唯一实现在 EdgeSynthesisSession
 * （edge-session.ts）；传输实现只负责把字节搬过环境边界：
 * - BridgeTransport：Electron 桌面。主进程只做 TLS 连接 + 伪造头握手 + WS 帧编解码（掩码 /
 *   opcode / ping-pong）+ 与协议无关的帧透传（electron/tts-service.js），渲染层经 IPC 收发帧。
 *   历史上主进程平行实现过协议状态机（旧 zplayer:tts:synthesize 在主进程数 turn.partIndex），
 *   与渲染层 Session 双份漂移出过 bug（2026-10-02「bridge connect 后无下文」），已收编为哑管道。
 * - UniSocketTransport：uni-app APP 逻辑层。原生 socket 可自定义 Origin/UA 头（浏览器
 *   WebSocket 会被 Edge 服务端 403）。回调契约有真机踩坑注释（2026-09-06），行为红线勿改语义。
 * - BrowserWsTransport：浏览器 WebSocket。H5 dev 走同源 vite /__ws-proxy/ 代握手（按
 *   UNI_PLATFORM 编译期替换判定分流 URL），其余浏览器环境直连 —— 两者属同一实现按 URL 分流，
 *   不再单列。
 */
import { SEC_MS_GEC_VERSION } from './edge-tts-engine'

/** 伪造的 Edge 握口头。Origin 取 lobe-tts 同款扩展 id；UA 的 Edg 版本派生自 SEC_MS_GEC_VERSION（保持一致） */
export const EDGE_FORGED_HEADERS = {
  Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
  get 'User-Agent'() {
    const ver = SEC_MS_GEC_VERSION.slice(2)
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver} Safari/537.36 Edg/${ver}`
  },
}

/**
 * Edge TTS 传输（哑管道）：一条已建立的 Edge WebSocket 连接的收发面。
 * - connect(url)：握手成功 resolve / 失败 reject（错误信息直接进 EdgeConnectError 上浮引擎重试）
 * - send(text)：发送一条文本帧（speech.config / ssml）
 * - close()：关闭连接（幂等）
 * - 帧回调：onText 文本帧 / onAudio 二进制帧（ArrayBuffer，canonical）/
 *   onError 连接级错误（如发送失败）/ onClose 连接关闭。
 *   onError / onClose 都可能在 connect 阶段触发（先于 connect promise 落定），Session 侧有
 *   transport 身份守卫，两侧事件同发不会双重 fail。
 */
export interface EdgeTransport {
  connect(url: string): Promise<void>
  send(text: string): void
  close(): void
  onText: ((text: string) => void) | null
  onAudio: ((data: ArrayBuffer) => void) | null
  onError: ((message: string) => void) | null
  onClose: ((message: string) => void) | null
}

/** 传输实现类别（诊断日志 + 单测打桩用） */
export type EdgeTransportKind = 'bridge' | 'uni-socket' | 'browser-ws' | 'h5-ws-proxy'

// ── 环境嗅探 ──

/**
 * uni-app APP 逻辑层：走 uni.connectSocket（原生 socket 可自定义头）。
 * Edge 服务端校验 Origin/UA，浏览器 WebSocket 无法伪造头必 403 —— 故判定为
 * 「非浏览器环境（无 window/document）且有 uni.connectSocket」，即使逻辑层出现
 * 全局 WebSocket polyfill 也优先 uni socket。
 */
export function uniSocketAvailable(): boolean {
  try {
    const uniApi = (globalThis as unknown as { uni?: { connectSocket?: unknown } }).uni
    const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined'
    return !isBrowser && typeof uniApi?.connectSocket === 'function'
  }
  catch {
    return false
  }
}

/** uni-app H5 构建（UNI_PLATFORM 编译期替换）。走同源 vite dev /__ws-proxy/ 代握手 */
export function isUniH5(): boolean {
  try {
    return typeof process !== 'undefined' && (process as unknown as { env?: Record<string, string> }).env?.UNI_PLATFORM === 'h5'
  }
  catch {
    return false
  }
}

/** H5 dev 代理 URL：同源 http ws → vite /__ws-proxy/（wss 目标经 encode 带在 query 上） */
export function h5ProxyWsUrl(url: string): string {
  const host = typeof location !== 'undefined' && location.host ? location.host : 'localhost:5173'
  return `ws://${host}/__ws-proxy/?target=${encodeURIComponent(url)}`
}

/**
 * 检测是否可走 Electron 主进程 TTS 桥（桌面端）。需要 invoke + onTtsFrame 两个桥方法
 * 都在（preload 未升级到帧桥形态的旧壳不算，避免半接线状态静默退化）。
 * 非 Electron / 浏览器 H5 无桥，回退浏览器 WebSocket / uni socket。
 */
export function bridgeAvailable(): boolean {
  try {
    return !!edgeTtsBridge
  }
  catch {
    return false
  }
}

/** 当前环境是否有任一可用的 Edge 传输（引擎 speak/prefetch 的总闸门） */
export function edgeTransportAvailable(): boolean {
  const kind = detectEdgeTransportKind()
  if (kind === 'bridge' || kind === 'uni-socket') return true
  // browser-ws / h5-ws-proxy：浏览器实现需要全局 WebSocket
  return typeof WebSocket !== 'undefined'
}

/** 按环境选传输：桌面桥 > uni socket（可伪造头）> 浏览器 WS（H5 dev 分流代理 URL） */
export function detectEdgeTransportKind(): EdgeTransportKind {
  if (bridgeAvailable()) return 'bridge'
  if (uniSocketAvailable()) return 'uni-socket'
  return isUniH5() ? 'h5-ws-proxy' : 'browser-ws'
}

/** 创建当前环境的传输实例（kind 供 Session 日志与单测断言） */
export function createEdgeTransport(kind: EdgeTransportKind = detectEdgeTransportKind()): { transport: EdgeTransport, kind: EdgeTransportKind } {
  if (kind === 'bridge') return { transport: new BridgeTransport(), kind }
  if (kind === 'uni-socket') return { transport: new UniSocketTransport(), kind }
  return { transport: new BrowserWsTransport(), kind }
}

// ── BridgeTransport（Electron 桌面：主进程当哑管道） ──

/** preload onTtsFrame 推送的载荷形态（main.js webContents.send 'zplayer:tts:frame'） */
export interface BridgeFramePayload {
  channelId: string
  frame:
    | { type: 'text', text: string }
    | { type: 'audio', data: string }
    | { type: 'close', reason: string }
}

interface ElectronTtsApi {
  invoke: (channel: string, data?: unknown) => Promise<unknown>
  onTtsFrame: (cb: (payload: BridgeFramePayload) => void) => () => void
}

/**
 * Edge TTS 显式桥（P1 Task 5）：shared 不再嗅探 window.electronAPI——桌面壳启动期注入，
 * 其他端不注入则自然回退 uni-socket / browser-ws。Electron 实现映射原 zplayer:tts:open/send/close
 * 与 onTtsFrame（主进程零改动）。
 */
export interface EdgeTtsBridge {
  open(url: string): Promise<{ ok?: boolean, channelId?: string, error?: string }>
  send(channelId: string, text: string): Promise<{ ok?: boolean, error?: string } | void>
  close(channelId: string): Promise<unknown>
  onFrame(callback: (payload: BridgeFramePayload) => void): () => void
}

let edgeTtsBridge: EdgeTtsBridge | null = null
export function setEdgeTtsBridge(bridge: EdgeTtsBridge | null): void { edgeTtsBridge = bridge }

/** base64 → 字节（desktop 渲染层是完整 Chromium，atob 必有；APP 逻辑层不走此传输） */
function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * 桌面传输：把 Electron 主进程（tts-service.js）当哑管道用。
 * open（invoke）→ channelId；帧推送（onTtsFrame）按 channelId 过滤；
 * send/close 走 invoke。音频载荷主进程给 base64（字符串过 ipc + contextBridge 全链路
 * 零风险，旧 synthesize 桥已验证形态；MP3 帧仅 2~8KB，base64 的 1/3 体积开销可忽略）。
 */
export class BridgeTransport implements EdgeTransport {
  onText: ((text: string) => void) | null = null
  onAudio: ((data: ArrayBuffer) => void) | null = null
  onError: ((message: string) => void) | null = null
  onClose: ((message: string) => void) | null = null
  private channelId: string | null = null
  /** open resolve 前到达的帧先缓存：主进程 webContents.send 与 invoke reply 的到达序无强保证，兜底防丢帧 */
  private pending: BridgeFramePayload[] = []
  private unsubscribe: (() => void) | null = null

  connect(url: string): Promise<void> {
    const bridge = edgeTtsBridge
    if (!bridge) return Promise.reject(new Error('Edge TTS 桥未注入'))
    return new Promise((resolve, reject) => {
      let settled = false
      const fail = (msg: string) => {
        if (settled) return
        settled = true
        this.cleanup()
        reject(new Error(msg))
      }
      // 先订阅帧推送再发起 open：握手成功后主进程立即开始推帧，晚订阅会丢 speech.config 响应
      this.unsubscribe = bridge.onFrame(payload => this.handleFrame(payload))
      void bridge.open(url).then((res) => {
        if (settled) return
        const r = res as { ok?: boolean, channelId?: string, error?: string }
        if (r?.ok && typeof r.channelId === 'string' && r.channelId) {
          settled = true
          this.channelId = r.channelId
          for (const p of this.pending.splice(0)) this.dispatch(p)
          resolve()
          return
        }
        fail(r?.error || 'Edge TTS 连接失败')
      }).catch((err: unknown) => {
        // IPC 调用本身失败（主进程服务未注册 / 序列化错误）
        fail(err instanceof Error ? err.message : String(err))
      })
    })
  }

  send(text: string): void {
    const bridge = edgeTtsBridge
    const id = this.channelId
    if (!bridge || !id) return
    void bridge.send(id, text)
      .then((res) => {
        // 主进程返回 ok:false（通道已关 / 不属于本窗口）也要 failConnection，否则 Session 挂到 30s 超时
        const r = res as { ok?: boolean, error?: string } | undefined
        if (r && r.ok === false) {
          console.warn(`[tts:edge] bridge send 被拒: ${r.error || 'unknown'}`)
          this.onError?.('Edge TTS 连接失败')
        }
      })
      .catch((err: unknown) => {
        // 发送失败 = 通道已死：把真实原因打进日志（本次 2026-10-02 排障教训——吞掉 reason 会把
        // 「sendText is not a function」这类接线 bug 伪装成「连接失败」），再按连接失败上报
        console.warn(`[tts:edge] bridge send 失败: ${err instanceof Error ? err.message : String(err)}`)
        this.onError?.('Edge TTS 连接失败')
      })
  }

  close(): void {
    const bridge = edgeTtsBridge
    const id = this.channelId
    this.channelId = null
    if (bridge && id) {
      try {
        void bridge.close(id).catch(() => { /* 通道可能已没了 */ })
      }
      catch { /* noop */ }
    }
    this.cleanup()
  }

  /** 退订帧推送并清空缓存（connect 失败 / close 时调用） */
  private cleanup(): void {
    this.pending.splice(0)
    const un = this.unsubscribe
    this.unsubscribe = null
    try { un?.() } catch { /* noop */ }
  }

  private handleFrame(payload: BridgeFramePayload): void {
    if (!this.channelId) {
      this.pending.push(payload)
      return
    }
    this.dispatch(payload)
  }

  private dispatch(payload: BridgeFramePayload): void {
    if (!payload || payload.channelId !== this.channelId) return
    const f = payload.frame
    if (f.type === 'text') {
      this.onText?.(f.text)
    }
    else if (f.type === 'audio') {
      this.onAudio?.(base64ToUint8(f.data).buffer)
    }
    else if (f.type === 'close') {
      // 关闭原因只进日志；上报文案与浏览器路径统一为「意外关闭」——引擎的瞬时错误重试
      // 判据按 message 匹配，原样透传「连接关闭 (code=...)」会绕过重试语义
      console.warn(`[tts:edge] bridge 通道关闭: ${f.reason}`)
      this.onClose?.('Edge TTS 连接意外关闭')
    }
  }
}

// ── UniSocketTransport（uni-app APP 逻辑层） ──

/**
 * uni.connectSocket 的传输适配。回调契约有真机踩坑结论（2026-09-06），是行为红线：
 * - 必须带 success/fail/complete 空回调调用 uni.connectSocket：uni runtime（uni-app-plus
 *   uni.runtime.esm.js::promisify）的约定 —— 不带回调时返回 Promise（内部 resolve() 无值，
 *   SocketTask 根本没交给调用方），带任一回调时 invokeApi 才透传内部创建的 SocketTask。
 *   真机实测不带回调 → "task.onOpen is not a function"。
 * - 回调参数传普通对象（APP 逻辑层无 DOM Event）；二进制帧原生给 ArrayBuffer。
 * - multiple: true 在该 runtime 里不被解构（并发本就是 socketTasks 数组内建），保留仅为兼容。
 */
export class UniSocketTransport implements EdgeTransport {
  onText: ((text: string) => void) | null = null
  onAudio: ((data: ArrayBuffer) => void) | null = null
  onError: ((message: string) => void) | null = null
  onClose: ((message: string) => void) | null = null
  private task: {
    send: (o: { data: string }) => void
    close: (o: unknown) => void
  } | null = null

  connect(url: string): Promise<void> {
    const uniApi = (globalThis as unknown as { uni: { connectSocket: (o: unknown) => any } }).uni
    return new Promise<void>((resolve, reject) => {
      try {
        const task = uniApi.connectSocket({
          url,
          header: { ...EDGE_FORGED_HEADERS },
          multiple: true,
          success: () => { /* 空回调仅为触发返回 SocketTask 本体 */ },
          fail: () => { /* 连接失败走 onError 回调 */ },
          complete: () => { /* noop */ },
        })
        if (!task || typeof task.onOpen !== 'function' || typeof task.onMessage !== 'function') {
          throw new Error('uni.connectSocket 未返回 SocketTask（runtime 契约变化）')
        }
        this.task = task
        let opened = false
        task.onOpen(() => {
          if (opened) return
          opened = true
          resolve()
        })
        task.onMessage((ev: { data: string | ArrayBuffer }) => {
          if (typeof ev.data === 'string') this.onText?.(ev.data)
          else if (ev.data instanceof ArrayBuffer) this.onAudio?.(ev.data)
        })
        task.onError(() => {
          const msg = 'Edge TTS 连接失败（源站限流时请稍后再试）'
          if (!opened) reject(new Error(msg))
          else this.onError?.(msg)
        })
        task.onClose(() => this.onClose?.('Edge TTS 连接意外关闭'))
      }
      catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  send(data: string): void {
    try { this.task?.send({ data }) } catch (err) {
      // uni send 抛错 = socket 已死：按连接失败上报（Session failConnection）
      console.warn(`[tts:edge] uni-socket send 失败: ${err instanceof Error ? err.message : err}`)
      this.onError?.('Edge TTS 连接失败')
    }
  }

  close(): void {
    const task = this.task
    this.task = null
    if (task) {
      try { task.close({}) } catch { /* noop */ }
    }
  }
}

// ── BrowserWsTransport（浏览器：H5 dev 代理 / 直连同一实现按 URL 分流） ──

export class BrowserWsTransport implements EdgeTransport {
  onText: ((text: string) => void) | null = null
  onAudio: ((data: ArrayBuffer) => void) | null = null
  onError: ((message: string) => void) | null = null
  onClose: ((message: string) => void) | null = null
  private ws: WebSocket | null = null

  connect(url: string): Promise<void> {
    // H5 dev（UNI_PLATFORM 编译期替换判定）走同源 vite /__ws-proxy/ 代握手（浏览器无法
    // 伪造 Origin/UA，由 dev server 服务端代签）；其余浏览器环境直连。
    const target = isUniH5() ? h5ProxyWsUrl(url) : url
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(target)
      this.ws = ws
      try { ws.binaryType = 'arraybuffer' } catch { /* uni 等环境无此属性 */ }
      let opened = false
      ws.onopen = () => {
        if (opened) return
        opened = true
        resolve()
      }
      ws.onmessage = (ev: MessageEvent) => {
        if (typeof ev.data === 'string') this.onText?.(ev.data)
        else if (ev.data instanceof ArrayBuffer) this.onAudio?.(ev.data)
      }
      ws.onerror = () => {
        const msg = 'Edge TTS 连接失败（源站限流时请稍后再试）'
        if (!opened) reject(new Error(msg))
        else this.onError?.(msg)
      }
      ws.onclose = () => this.onClose?.('Edge TTS 连接意外关闭')
    })
  }

  send(text: string): void {
    try { this.ws?.send(text) } catch (err) {
      console.warn(`[tts:edge] browser-ws send 失败: ${err instanceof Error ? err.message : err}`)
      this.onError?.('Edge TTS 连接失败')
    }
  }

  close(): void {
    const ws = this.ws
    this.ws = null
    if (ws) {
      try { ws.close() } catch { /* noop */ }
    }
  }
}
