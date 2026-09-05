/**
 * Edge TTS 在线合成引擎（零依赖自实现）。
 *
 * 协议来自 rany2/edge-tts（MIT）与 lobehub/lobe-tts（MIT）浏览器实现：
 * - 端点：wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1
 * - 查询参数：TrustedClientToken + Sec-MS-GEC（5 分钟窗口 SHA-256，BigInt 计算）+ Sec-MS-GEC-Version + ConnectionId
 * - 连接后先发 Path:speech.config（JSON），再发 Path:ssml（XML）
 * - 文本帧：turn.start / audio.metadata / turn.end；二进制帧：2 字节大端 header 长度（含末尾 CRLF）+ header + MP3
 * - 鉴权：2026-09 起服务端校验 Origin/UA（无 Edge 系头一律 403），裸浏览器 WebSocket 已不可用。
 *   各端连接方式：Electron 走主进程桥（伪造头）；APP 走 uni.connectSocket（原生 socket 可自定义头）；
 *   H5 dev 走 vite /__ws-proxy/（服务端代握手）；H5 prod 无服务端，听书不可用
 *
 * 设计：
 * - speak() 同步火抛；内部异步管道（合成 → Blob → <audio> 播放）用 gen 计数取消旧任务
 * - 段落整段合成后播放，onEnded 驱动 useNovelTts 逐段推进；pause/resume 直接作用于 <audio>
 * - 纯函数独立导出，便于单元测试（token 向量 / SSML / 清洗 / 切分）
 */
import type { NovelTtsEngine, NovelTtsEngineCallbacks, NovelTtsVoice } from './types'

// ── 协议常量 ──
export const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
export const EDGE_WSS_BASE = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
export const SEC_MS_GEC_VERSION = '1-143.0.3650.75'
export const DEFAULT_EDGE_VOICE = 'zh-CN-XiaoxiaoNeural'
export const MAX_CHUNK_BYTES = 4096

/** Windows 文件时间纪元（1601-01-01 UTC）相对 Unix 纪元的秒数 */
const WIN_EPOCH = 11_644_473_600n
/** 1 秒 = 10,000,000 个 100ns tick */
const NS_PER_SEC = 10_000_000n
/** 5 分钟 = 300,000,000,000 个 100ns tick（token 时间窗口） */
const TICKS_5_MIN = 3_000_000_000n

// ── 内置语音列表（静态内置，无需网络；id 即 SSML voice name） ──
export const EDGE_VOICES: NovelTtsVoice[] = [
  // 中文普通话
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓（女）', lang: 'zh-CN', localService: false, default: true },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊（女）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-YunjianNeural', name: '云健（男·旁白）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-YunxiNeural', name: '云希（男）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-YunyangNeural', name: '云扬（男·新闻）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-YunyeNeural', name: '云野（男）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-YunxiaNeural', name: '云夏（男·童声）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-XiaohanNeural', name: '晓涵（女）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-XiaomoNeural', name: '晓墨（女）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-XiaoruiNeural', name: '晓睿（女）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-XiaoshuangNeural', name: '晓双（女·童声）', lang: 'zh-CN', localService: false, default: false },
  { id: 'zh-CN-XiaoyouNeural', name: '晓悠（女·童声）', lang: 'zh-CN', localService: false, default: false },
  // 粤语 / 台湾繁体
  { id: 'zh-HK-HiuGaaiNeural', name: '曉佳（女·粤语）', lang: 'zh-HK', localService: false, default: false },
  { id: 'zh-HK-HiuMaanNeural', name: '曉曼（女·粤语）', lang: 'zh-HK', localService: false, default: false },
  { id: 'zh-HK-WanLungNeural', name: '雲龍（男·粤语）', lang: 'zh-HK', localService: false, default: false },
  { id: 'zh-TW-HsiaoChenNeural', name: '曉臻（女·台湾）', lang: 'zh-TW', localService: false, default: false },
  { id: 'zh-TW-HsiaoYuNeural', name: '曉雨（女·台湾）', lang: 'zh-TW', localService: false, default: false },
  { id: 'zh-TW-YunJheNeural', name: '雲哲（男·台湾）', lang: 'zh-TW', localService: false, default: false },
  // 英语
  { id: 'en-US-AriaNeural', name: 'Aria（女）', lang: 'en-US', localService: false, default: false },
  { id: 'en-US-GuyNeural', name: 'Guy（男）', lang: 'en-US', localService: false, default: false },
  { id: 'en-US-JennyNeural', name: 'Jenny（女）', lang: 'en-US', localService: false, default: false },
  { id: 'en-US-ChristopherNeural', name: 'Christopher（男）', lang: 'en-US', localService: false, default: false },
  { id: 'en-US-MichelleNeural', name: 'Michelle（女）', lang: 'en-US', localService: false, default: false },
  { id: 'en-US-EricNeural', name: 'Eric（男）', lang: 'en-US', localService: false, default: false },
  // 日语 / 韩语
  { id: 'ja-JP-NanamiNeural', name: 'Nanami（女）', lang: 'ja-JP', localService: false, default: false },
  { id: 'ja-JP-KeitaNeural', name: 'Keita（男）', lang: 'ja-JP', localService: false, default: false },
  { id: 'ko-KR-SunHiNeural', name: 'SunHi（女）', lang: 'ko-KR', localService: false, default: false },
  { id: 'ko-KR-InJoonNeural', name: 'InJoon（男）', lang: 'ko-KR', localService: false, default: false },
]

// ── 纯函数 ──

/** 生成 Sec-MS-GEC token（Edge TTS 鉴权，5 分钟窗口，Windows 文件时间 + SHA-256） */
export async function generateSecMsGec(nowMs = Date.now()): Promise<string> {
  const unixSec = BigInt(Math.floor(nowMs / 1000))
  const ticks = (unixSec + WIN_EPOCH) * NS_PER_SEC
  const rounded = ticks - (ticks % TICKS_5_MIN)
  const data = new TextEncoder().encode(`${rounded}${TRUSTED_CLIENT_TOKEN}`)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
}

/** 0.1~10 的语速 → Edge prosody rate（-50% ~ +100%） */
export function rateToPercent(rate: number): string {
  const r = Math.max(0.1, Math.min(10, rate))
  const percent = Math.max(-50, Math.min(100, Math.round((r - 1) * 100)))
  return percent > 0 ? `+${percent}%` : `${percent}%`
}

/** 生成 Edge 服务要求的 JS Date 字符串（GMT+0000 格式） */
export function edgeDateString(date = new Date()): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const pad = (n: number) => String(n).padStart(2, '0')
  const y = date.getUTCFullYear()
  const mo = months[date.getUTCMonth()]
  const d = pad(date.getUTCDate())
  const h = pad(date.getUTCHours())
  const mi = pad(date.getUTCMinutes())
  const s = pad(date.getUTCSeconds())
  return `${days[date.getUTCDay()]} ${mo} ${d} ${y} ${h}:${mi}:${s} GMT+0000 (Coordinated Universal Time)`
}

/** 随机 hex（通用，无需 UUID 语义） */
export function randomHex(length = 16): string {
  const arr = new Uint8Array(length)
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(arr)
  }
  else {
    for (let i = 0; i < length; i++) arr[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('')
}

/** 生成 32 位无横线 UUID（Edge 服务要求 X-RequestId / ConnectionId 为 no-dash UUID：32 位 hex，否则 1002 关闭） */
export function randomUuid(): string {
  return randomHex(16)
}

/** 构造 WebSocket 连接 URL（浏览器无法自定义 Origin/UA，鉴权全靠查询参数） */
export function buildEdgeWsUrl(connectionId: string, secMsGec: string, version = SEC_MS_GEC_VERSION): string {
  return `${EDGE_WSS_BASE}?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=${version}&ConnectionId=${connectionId}`
}

// ── 移动端连接策略（2026-09：服务端校验 Origin/UA 后浏览器裸 ws 必 403）──

/** 伪造的 Edge 握口头。Origin 取 lobe-tts 同款扩展 id；UA 的 Edg 版本派生自 SEC_MS_GEC_VERSION（保持一致） */
export const EDGE_FORGED_HEADERS = {
  Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
  get 'User-Agent'() {
    const ver = SEC_MS_GEC_VERSION.slice(2)
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver} Safari/537.36 Edg/${ver}`
  },
}

/** uni-app APP 逻辑层：无 WebSocket 全局，但有 uni.connectSocket（原生 socket 可自定义头） */
export function uniSocketAvailable(): boolean {
  try {
    const uniApi = (globalThis as unknown as { uni?: { connectSocket?: unknown } }).uni
    return typeof WebSocket === 'undefined' && typeof uniApi?.connectSocket === 'function'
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
 * uni.connectSocket 的 WebSocket 形状适配（引擎只用到 onopen/onmessage/onerror/onclose/send/close）。
 * 回调参数传普通对象（APP 逻辑层无 DOM Event）；二进制帧 APP 端原生给 ArrayBuffer，
 * 与 ws.binaryType='arraybuffer' 路径一致。
 */
export function createUniEdgeSocket(url: string): unknown {
  const uniApi = (globalThis as unknown as { uni: { connectSocket: (o: unknown) => any } }).uni
  const task = uniApi.connectSocket({
    url,
    header: { ...EDGE_FORGED_HEADERS },
    multiple: true,
  })
  const like: Record<string, unknown> = {
    send: (data: string) => task.send({ data }),
    close: () => {
      try { task.close({}) } catch { /* noop */ }
    },
  }
  task.onOpen(() => (like.onopen as ((e?: unknown) => void) | undefined)?.({}))
  task.onMessage((ev: { data: string | ArrayBuffer }) => (like.onmessage as ((e: { data: string | ArrayBuffer }) => void) | undefined)?.({ data: ev.data }))
  task.onError(() => (like.onerror as ((e?: unknown) => void) | undefined)?.({}))
  task.onClose(() => (like.onclose as ((e?: unknown) => void) | undefined)?.({ wasClean: true }))
  return like
}

/** 服务不支持的控制字符替换为空格（OCR 竖表符等），换行/制表符保留 */
export function removeIncompatibleCharacters(input: string): string {
  let out = ''
  for (const ch of input) {
    const code = ch.codePointAt(0) ?? 0
    if ((code >= 0 && code <= 8) || (code >= 11 && code <= 12) || (code >= 14 && code <= 31)) out += ' '
    else out += ch
  }
  return out
}

/** XML 转义（& < >） */
export function escapeXml(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 按字节长度切分 SSML 文本：优先换行/空格，其次不切断多字节 UTF-8 字符 */
export function splitTextByByteLength(text: string, byteLength = MAX_CHUNK_BYTES): string[] {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= byteLength) return [text]
  const chunks: string[] = []
  let start = 0
  while (start < bytes.length) {
    let end = Math.min(start + byteLength, bytes.length)
    for (let i = end - 1; i > start; i--) {
      if (bytes[i] === 0x0a || bytes[i] === 0x20) {
        end = i
        break
      }
    }
    end = safeUtf8End(bytes, start, end)
    if (end <= start) end = Math.min(start + byteLength, bytes.length)
    chunks.push(new TextDecoder().decode(bytes.subarray(start, end)).trim())
    start = end
  }
  return chunks.filter(Boolean)
}

function safeUtf8End(bytes: Uint8Array, start: number, end: number): number {
  let i = end
  while (i > start && (bytes[i - 1] & 0xc0) === 0x80) i--
  if (i === start) return end
  const b = bytes[i - 1]
  let len = 1
  if ((b & 0xe0) === 0xc0) len = 2
  else if ((b & 0xf0) === 0xe0) len = 3
  else if ((b & 0xf8) === 0xf0) len = 4
  const charEnd = i - 1 + len
  return charEnd <= end ? charEnd : i - 1
}

/** speech.config 首帧（输出 24kHz 48kbps MP3） */
export function buildSpeechConfigMessage(date = new Date()): string {
  const body = JSON.stringify({
    context: {
      synthesis: {
        audio: {
          metadataoptions: { sentenceBoundaryEnabled: 'true', wordBoundaryEnabled: 'false' },
          outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
        },
      },
    },
  })
  return `X-Timestamp:${edgeDateString(date)}Z\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${body}\r\n`
}

/** SSML 请求帧（X-Timestamp 末尾的 Z 是上游行为，勿删） */
export function buildSsmlRequest(text: string, voice = DEFAULT_EDGE_VOICE, rate = '+0%', date = new Date()): string {
  const body = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${voice}'><prosody pitch='+0Hz' rate='${rate}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`
  return `X-RequestId:${randomUuid()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${edgeDateString(date)}Z\r\nPath:ssml\r\n\r\n${body}`
}

export interface EdgeTextFrame {
  path: string
  data: string
}

/** 解析文本帧（header 与 body 以 \r\n\r\n 分隔） */
export function parseTextFrame(text: string): EdgeTextFrame {
  const sep = text.indexOf('\r\n\r\n')
  const header = sep >= 0 ? text.slice(0, sep) : text
  const path = /^Path:(.*)$/m.exec(header)?.[1]?.trim() ?? ''
  return { path, data: sep >= 0 ? text.slice(sep + 4) : '' }
}

export interface EdgeAudioFrame {
  path: string
  contentType: string | null
  data: Uint8Array
}

/** 解析二进制音频帧：2 字节大端 header 长度（含末尾 CRLF）+ header + MP3 */
export function parseAudioFrame(buf: ArrayBuffer): EdgeAudioFrame | null {
  if (buf.byteLength < 2) return null
  const dv = new DataView(buf)
  const headerLength = dv.getUint16(0)
  if (headerLength > buf.byteLength - 2) return null
  const headerText = new TextDecoder().decode(new Uint8Array(buf, 2, headerLength))
  const path = /^Path:(.*)$/m.exec(headerText)?.[1]?.trim() ?? ''
  const contentType = /^Content-Type:(.*)$/m.exec(headerText)?.[1]?.trim() ?? null
  const bodyStart = 2 + headerLength
  const data = buf.byteLength > bodyStart ? new Uint8Array(buf.slice(bodyStart)) : new Uint8Array(0)
  return { path, contentType, data }
}

// ── 引擎 ──

/** 连接建立阶段的失败（可安全地用新 token 重试） */
class EdgeConnectError extends Error {}

/**
 * Edge TTS 在线合成引擎。
 * speak() 同步火抛：生成 token → WebSocket 合成 → Blob → <audio> 播放 → onEnded。
 */
export class EdgeTtsEngine implements NovelTtsEngine {
  private callbacks: NovelTtsEngineCallbacks
  private voice = DEFAULT_EDGE_VOICE
  private ratePercent = '+0%'
  private maxChunkBytes = MAX_CHUNK_BYTES
  private gen = 0
  private ws: WebSocket | null = null
  private bridgeAbort: (() => void) | null = null
  private audio: HTMLAudioElement | null = null
  private blobUrl = ''
  private paused = false

  constructor(callbacks: NovelTtsEngineCallbacks = {}) {
    this.callbacks = callbacks
  }

  getVoices(): NovelTtsVoice[] {
    return EDGE_VOICES.slice()
  }

  setVoice(id: string): void {
    if (EDGE_VOICES.some(v => v.id === id)) this.voice = id
  }

  setRate(rate: number): void {
    this.ratePercent = rateToPercent(rate)
  }

  speak(text: string): void {
    if (!text || (!this.bridgeAvailable() && typeof WebSocket === 'undefined' && !uniSocketAvailable())) return
    this.paused = false
    const myGen = ++this.gen
    this.closeWs()
    this.abortBridge()
    this.clearAudio()
    void this.synthesizeAndPlay(text, myGen)
  }

  pause(): void {
    this.paused = true
    this.audio?.pause()
  }

  resume(): void {
    this.paused = false
    if (this.audio) void this.audio.play().catch(() => {})
  }

  stop(): void {
    this.paused = false
    this.gen++
    this.closeWs()
    this.abortBridge()
    this.clearAudio()
  }

  destroy(): void {
    this.stop()
  }

  private async synthesizeAndPlay(text: string, myGen: number): Promise<void> {
    try {
      const blob = await this.synthesize(text, myGen)
      if (myGen !== this.gen) return
      if (!blob) {
        // 文本清洗后为空（防御）：当作本段已读完，直接推进下一段
        this.callbacks.onEnded?.()
        return
      }
      this.playBlob(blob, myGen)
    }
    catch (err) {
      if (myGen !== this.gen) return
      this.callbacks.onError?.(err instanceof Error ? err.message : String(err))
    }
  }

  private async synthesize(text: string, myGen: number): Promise<Blob | null> {
    const parts = splitTextByByteLength(removeIncompatibleCharacters(text), this.maxChunkBytes)
    if (!parts.length) return null
    // 最多尝试 2 次：首次连接建立阶段失败（token 恰在 5 分钟窗口边界过期 / 时钟偏差 / 瞬时网络抖动）时，
    // 用重新生成的 token 重试一次。收到服务器首帧后的失败不重试，避免重复合成。
    for (let attempt = 0; attempt < 2; attempt++) {
      const secMsGec = await generateSecMsGec()
      if (myGen !== this.gen) return null
      try {
        return await this.runSynthesis(parts, secMsGec, myGen)
      }
      catch (err) {
        const retryable = err instanceof EdgeConnectError
        if (attempt === 0 && retryable && myGen === this.gen) continue
        throw err
      }
    }
    return null
  }

  /** 检测是否可走主进程 Edge TTS 桥（Electron 桌面端）。非 Electron / 浏览器 H5 无桥，回退浏览器 WebSocket。 */
  private bridgeAvailable(): boolean {
    try {
      return typeof window !== 'undefined' && !!(window as any).electronAPI?.invoke
    }
    catch {
      return false
    }
  }

  /** 取消当前主进程合成会话（stop/换段时调用，防止旧音频继续占用网络与资源） */
  private abortBridge(): void {
    const fn = this.bridgeAbort
    this.bridgeAbort = null
    if (fn) {
      try { fn() } catch { /* noop */ }
    }
  }

  private async runSynthesis(parts: string[], secMsGec: string, myGen: number): Promise<Blob> {
    if (this.bridgeAvailable()) return this.synthesizeViaBridge(parts, secMsGec, myGen)
    return this.openAndSynthesize(parts, secMsGec, myGen)
  }

  /**
   * 经主进程 Node tls 直连合成（Electron 专属）。
   * 浏览器 WebSocket 在 Electron 中无法伪造 Origin/UA，被 Edge TTS 服务器 403；
   * 主进程（tts-service.js）可自定义头，音频以 base64 经 IPC 回传。
   */
  private synthesizeViaBridge(parts: string[], secMsGec: string, myGen: number): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const requestId = randomUuid()
      const api = (window as any).electronAPI
      console.log(`[tts:edge] bridge(electron main) connect: ${parts.length} 段, voice=${this.voice}`)
      let settled = false
      const abortFn = () => {
        if (settled) return
        settled = true
        if (this.bridgeAbort === abortFn) this.bridgeAbort = null
        try { api.send('zplayer:tts:abort', requestId) } catch { /* noop */ }
        reject(new Error('已取消'))
      }
      this.bridgeAbort = abortFn
      const fail = (msg: string, retryable: boolean) => {
        if (settled) return
        settled = true
        if (this.bridgeAbort === abortFn) this.bridgeAbort = null
        reject(retryable ? new EdgeConnectError(msg) : new Error(msg))
      }
      const messages = [
        buildSpeechConfigMessage(),
        ...parts.map(p => buildSsmlRequest(p, this.voice, this.ratePercent)),
      ]
      void api.invoke('zplayer:tts:synthesize', {
        requestId,
        url: buildEdgeWsUrl(randomUuid(), secMsGec),
        messages,
      }).then((res: any) => {
        if (settled) return
        settled = true
        if (this.bridgeAbort === abortFn) this.bridgeAbort = null
        if (myGen !== this.gen) return
        if (res && res.ok && typeof res.audio === 'string' && res.audio.length) {
          try {
            const bin = Uint8Array.from(atob(res.audio), c => c.charCodeAt(0))
            resolve(new Blob([bin], { type: 'audio/mpeg' }))
          }
          catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)))
          }
          return
        }
        fail(res?.error || 'Edge TTS 合成失败', !!(res && res.retryable))
      }).catch((err: unknown) => {
        // IPC 调用本身失败（主进程服务未注册 / 序列化错误）→ 连接阶段失败，允许用新 token 重试
        fail(err instanceof Error ? err.message : String(err), true)
      })
    })
  }

  private openAndSynthesize(parts: string[], secMsGec: string, myGen: number): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const t0 = Date.now()
      const chunks: Uint8Array[] = []
      let partIndex = 0
      let settled = false
      let started = false
      let audioBytes = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      let ws: WebSocket
      try {
        // 连接策略：APP 原生 uni.connectSocket（可伪造 Origin/UA 头）→
        // uni H5 dev 走同源 /__ws-proxy/（vite 服务端代握手）→ 其余裸 WebSocket（electron 有桥不会到这）
        const transport = uniSocketAvailable() ? 'uni-socket' : (isUniH5() ? 'h5-ws-proxy' : 'browser-ws')
        console.log(`[tts:edge] ${transport} connect: ${parts.length} 段, voice=${this.voice}`)
        if (uniSocketAvailable()) {
          ws = createUniEdgeSocket(buildEdgeWsUrl(randomUuid(), secMsGec)) as unknown as WebSocket
        }
        else {
          const target = buildEdgeWsUrl(randomUuid(), secMsGec)
          ws = new WebSocket(isUniH5() ? h5ProxyWsUrl(target) : target)
        }
      }
      catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
        return
      }
      this.ws = ws
      ws.binaryType = 'arraybuffer'

      const fail = (msg: string, retryable = false) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (this.ws === ws) this.ws = null
        try { ws.close() } catch { /* noop */ }
        reject(retryable ? new EdgeConnectError(msg) : new Error(msg))
      }
      // 每个活动阶段（连接/每 chunk/音频流）之间 30s 无进展则判超时
      const resetTimer = () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => fail('Edge TTS 连接超时'), 30_000)
      }
      const sendNextPart = () => {
        if (partIndex >= parts.length || settled) return
        ws.send(buildSsmlRequest(parts[partIndex], this.voice, this.ratePercent))
        resetTimer()
      }

      ws.onopen = () => {
        console.log(`[tts:edge] ws open (${Date.now() - t0}ms)`)
        if (myGen !== this.gen) {
          try { ws.close() } catch { /* noop */ }
          return
        }
        try {
          ws.send(buildSpeechConfigMessage())
          resetTimer()
          sendNextPart()
        }
        catch (err) {
          fail(err instanceof Error ? err.message : String(err))
        }
      }

      ws.onmessage = (ev: MessageEvent) => {
        if (myGen !== this.gen || settled) return
        started = true
        if (typeof ev.data === 'string') {
          const { path } = parseTextFrame(ev.data)
          if (path === 'turn.end') {
            console.log(`[tts:edge] 段 ${partIndex + 1}/${parts.length} 合成完，音频 ${audioBytes} bytes (${Date.now() - t0}ms)`)
            partIndex++
            if (partIndex < parts.length) {
              sendNextPart()
            }
            else {
              settled = true
              if (timer) clearTimeout(timer)
              if (this.ws === ws) this.ws = null
              try { ws.close() } catch { /* noop */ }
              if (chunks.length) {
                console.log(`[tts:edge] 合成完成 ${chunks.reduce((n, c) => n + c.length, 0)} bytes / ${Date.now() - t0}ms`)
                resolve(new Blob(chunks.map(c => new Uint8Array(c)), { type: 'audio/mpeg' }))
              }
              else reject(new Error('未收到音频数据'))
            }
          }
        }
        else if (ev.data instanceof ArrayBuffer) {
          const frame = parseAudioFrame(ev.data)
          if (frame && frame.path === 'audio' && frame.data.length) {
            chunks.push(frame.data)
            audioBytes += frame.data.length
            resetTimer()
          }
        }
      }

      ws.onerror = () => {
        console.warn(`[tts:edge] ws error (${Date.now() - t0}ms, ${started ? '已开始收流' : '未收到数据'})`)
        fail('Edge TTS 连接失败（源站限流时请稍后再试）', true)
      }
      ws.onclose = () => {
        if (settled) return
        console.warn(`[tts:edge] ws 意外关闭 (${Date.now() - t0}ms, ${started ? '已开始收流' : '未收到数据'})`)
        // 已收到首帧后的意外关闭不重试（可能重复合成）
        fail('Edge TTS 连接意外关闭', !started)
      }
    })
  }

  private playBlob(blob: Blob, myGen: number): void {
    let url = ''
    try { url = URL.createObjectURL(blob) } catch { /* noop */ }
    if (!url) {
      this.callbacks.onError?.('无法创建音频')
      return
    }
    const audio = new Audio(url)
    this.blobUrl = url
    this.audio = audio
    audio.onended = () => {
      if (myGen !== this.gen) return
      this.clearAudio()
      this.callbacks.onEnded?.()
    }
    audio.onerror = () => {
      if (myGen !== this.gen) return
      this.clearAudio()
      this.callbacks.onError?.('音频播放失败')
    }
    const start = () => {
      if (myGen !== this.gen) return
      if (this.paused) {
        audio.pause()
        return
      }
      void audio.play().catch(() => {
        if (myGen !== this.gen) return
        this.clearAudio()
        this.callbacks.onError?.('音频播放被浏览器拦截')
      })
    }
    if (audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) start()
    else audio.oncanplaythrough = () => start()
  }

  private clearAudio(): void {
    const a = this.audio
    this.audio = null
    if (a) {
      a.onended = null
      a.onerror = null
      a.oncanplaythrough = null
      try { a.pause() } catch { /* noop */ }
      a.removeAttribute('src')
      try { a.load() } catch { /* noop */ }
    }
    if (this.blobUrl) {
      try { URL.revokeObjectURL(this.blobUrl) } catch { /* noop */ }
      this.blobUrl = ''
    }
  }

  private closeWs(): void {
    if (this.ws) {
      const ws = this.ws
      this.ws = null
      try { ws.close() } catch { /* noop */ }
    }
  }
}
