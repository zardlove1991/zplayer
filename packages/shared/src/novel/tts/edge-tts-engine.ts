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
 * - speak() 同步火抛；内部异步管道（合成 → 音频字节 → 播放）用 gen 计数取消旧任务
 * - 段落整段合成后播放，onEnded 驱动 useNovelTts 逐段推进；pause/resume 直接作用于播放器
 * - 段间停顿优化：prefetch(text) 在当前段播放期间经常驻会话后台合成下一段并缓存（按段落
 *   全文为 key，记录语速/语音，变更后弃用），speak() 命中即播，消除等连接+合成的停顿
 * - EdgeSynthesisSession：整场听书共用一条 WebSocket 顺序合成（协议前提已实测，
 *   见 apps/mobile/scripts/test-edge-session.mjs），断线自动重连，播放请求可插队
 * - 播放按环境分流：浏览器（H5 / desktop 渲染层）Blob → objectURL → <audio>；
 *   uni-app APP 逻辑层（V8 isolate，无 DOM/BOM）临时文件 → innerAudioContext（app-audio.ts）
 * - APP 逻辑层没有 TextEncoder/TextDecoder/crypto.subtle，utf8 编解码与 SHA-256 全部
 *   优先原生、降级手写/@noble（见 utf8Encode / sha256HexUpper）
 * - 纯函数独立导出，便于单元测试（token 向量 / SSML / 清洗 / 切分）
 */
import { sha256 } from '@noble/hashes/sha256'
import {
  createUniAudioPlayer, createUniAudioPlayerFromFile, uniAudioAvailable, writeTempMp3File,
  type UniAudioPlayer,
} from './app-audio'
import { resolveRunVoice, splitSpeakerRuns } from './speaker-split'
import type { NovelTtsEngine, NovelTtsEngineCallbacks, NovelTtsSpeakerPlan, NovelTtsVoice } from './types'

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

/** 内置语音表按性别（name 标签含「（女」）判定；unknown 对话取旁白对立声部时用 */
export function edgeVoiceIsFemale(id: string): boolean {
  return /（女/.test(EDGE_VOICES.find(v => v.id === id)?.name ?? '')
}

// ── UTF-8 编解码：优先原生，APP 逻辑层（V8 isolate 无 Web API）降级手写（sync/crypto.ts 同款）──

/** UTF-8 编码。APP 逻辑层没有 TextEncoder，降级手写实现（含代理对）。 */
export function utf8Encode(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text)
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const c2 = text.charCodeAt(i + 1)
      if (c2 >= 0xdc00 && c2 <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00)
        i++
      }
    }
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  return new Uint8Array(out)
}

/** UTF-8 解码。APP 逻辑层没有 TextDecoder，降级手写实现。 */
export function utf8Decode(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes)
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]!
    let cp: number
    if (b < 0x80) {
      cp = b
      i += 1
    }
    else if (b < 0xe0) {
      cp = ((b & 0x1f) << 6) | (bytes[i + 1]! & 63)
      i += 2
    }
    else if (b < 0xf0) {
      cp = ((b & 0x0f) << 12) | ((bytes[i + 1]! & 63) << 6) | (bytes[i + 2]! & 63)
      i += 3
    }
    else {
      cp = ((b & 0x07) << 18) | ((bytes[i + 1]! & 63) << 12) | ((bytes[i + 2]! & 63) << 6) | (bytes[i + 3]! & 63)
      i += 4
    }
    if (cp > 0xffff) {
      cp -= 0x10000
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
    }
    else {
      out += String.fromCharCode(cp)
    }
  }
  return out
}

/** SHA-256 → 大写 hex。优先 WebCrypto；APP 逻辑层无 crypto.subtle（H5 非 https 也没有）→ @noble 纯 JS。 */
async function sha256HexUpper(data: Uint8Array): Promise<string> {
  const digest = globalThis.crypto?.subtle
    ? new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data))
    : sha256(data)
  return Array.from(digest)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
}

/** 生成 Sec-MS-GEC token（Edge TTS 鉴权，5 分钟窗口，Windows 文件时间 + SHA-256） */
export async function generateSecMsGec(nowMs = Date.now()): Promise<string> {
  const unixSec = BigInt(Math.floor(nowMs / 1000))
  const ticks = (unixSec + WIN_EPOCH) * NS_PER_SEC
  const rounded = ticks - (ticks % TICKS_5_MIN)
  return sha256HexUpper(utf8Encode(`${rounded}${TRUSTED_CLIENT_TOKEN}`))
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
 * uni.connectSocket 的 WebSocket 形状适配（引擎只用到 onopen/onmessage/onerror/onclose/send/close）。
 * 回调参数传普通对象（APP 逻辑层无 DOM Event）；二进制帧 APP 端原生给 ArrayBuffer，
 * 与 ws.binaryType='arraybuffer' 路径一致。
 */
export function createUniEdgeSocket(url: string): unknown {
  const uniApi = (globalThis as unknown as { uni: { connectSocket: (o: unknown) => any } }).uni
  // 必须带 success/fail/complete 空回调：uni runtime 的 promisify 约定（uni-app-plus
  // uni.runtime.esm.js::promisify）——不带回调时 uni.connectSocket 返回 Promise（内部
  // resolve() 无值，拿不到 SocketTask），带回调时 invokeApi 才透传内部创建的 SocketTask。
  // 真机实测不带回调 → "task.onOpen is not a function"（2026-09-06）。
  const task = uniApi.connectSocket({
    url,
    header: { ...EDGE_FORGED_HEADERS },
    multiple: true,
    success: () => { /* 空回调仅为触发返回 SocketTask 本体 */ },
    fail: () => { /* 连接失败走 onError 回调 */ },
    complete: () => { /* noop */ },
  })
  if (!task || typeof (task as any).onOpen !== 'function' || typeof (task as any).onMessage !== 'function') {
    throw new Error('uni.connectSocket 未返回 SocketTask（runtime 契约变化）')
  }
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
  const bytes = utf8Encode(text)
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
    chunks.push(utf8Decode(bytes.subarray(start, end)).trim())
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
  const headerText = utf8Decode(new Uint8Array(buf, 2, headerLength))
  const path = /^Path:(.*)$/m.exec(headerText)?.[1]?.trim() ?? ''
  const contentType = /^Content-Type:(.*)$/m.exec(headerText)?.[1]?.trim() ?? null
  const bodyStart = 2 + headerLength
  const data = buf.byteLength > bodyStart ? new Uint8Array(buf.slice(bodyStart)) : new Uint8Array(0)
  return { path, contentType, data }
}

// ── 引擎 ──

/** 连接建立阶段的失败（可安全地用新 token 重试） */
class EdgeConnectError extends Error {}

/** 瞬时合成失败：换新连接（新 token）可解——连接失败/握手被拒/超时/服务器挂起没回音频/意外关闭 */
function isTransientSynthError(err: Error): boolean {
  return err instanceof EdgeConnectError
    || /超时|未收到音频|意外关闭|握手被拒|连接失败|连接错误/.test(err.message)
}

/** 拼接音频分片（浏览器路径包 Blob、APP 路径写临时文件共用） */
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

/** 浏览器播放能力（H5 / desktop 渲染层 = 完整 Chromium；APP 逻辑层无 Audio/Blob） */
function canUseBrowserAudio(): boolean {
  try {
    return typeof Audio === 'function'
      && typeof URL !== 'undefined'
      && typeof URL.createObjectURL === 'function'
  }
  catch {
    return false
  }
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

/**
 * Edge TTS 常驻合成会话：整场听书共用一条 WebSocket，顺序排队合成多段文本。
 *
 * 协议前提已实测（apps/mobile/scripts/test-edge-session.mjs，2026-09-06）：
 * - 服务器在 turn.end 后不主动断开连接（单段挂 10s 仍存活）
 * - 同一连接 turn.end 后立刻发下一条 ssml 正常出结果，第二段仅 ~0.3s（无第二次握手）
 * - 两条 ssml 预先连发服务器按序排队处理（pipelining 可行；本实现仍逐条发送，保守）
 *
 * 连接失败/被服务器断开/30s 无进展：当前请求以 EdgeConnectError 拒绝（引擎层可用新
 * token 重试一次），连接置空，下一次 request 时自动重连。请求完成后不关连接，供下一段复用。
 *
 * priority 请求（播放路径缓存未命中时）：清掉还没开始的预取、掐断在途预取（关连接重连），
 * 避免直播请求被排队的预取阻塞。预取请求不接管任何 engine 级资源，与播放互不干扰。
 */
export class EdgeSynthesisSession {
  private connectFn: (url: string) => WebSocket
  private ws: WebSocket | null = null
  private connecting = false
  private open = false
  private queue: SessionRequest[] = []
  private current: ActiveSessionRequest | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private dead = false
  /** 诊断计数：本会话第 N 次连接 / 第 N 段合成（日志用） */
  private connectCount = 0
  private turns = 0

  constructor(connectFn: (url: string) => WebSocket) {
    this.connectFn = connectFn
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
    this.teardownSocket()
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
    const transport = uniSocketAvailable() ? 'uni-socket' : (isUniH5() ? 'h5-ws-proxy' : 'browser-ws')
    this.connectCount++
    console.log(`[tts:edge] session connect #${this.connectCount} (${transport}), 队列 ${this.queue.length} 段`)
    try {
      const secMsGec = await generateSecMsGec()
      if (this.dead || !this.queue.length) {
        this.connecting = false
        return
      }
      const ws = this.connectFn(buildEdgeWsUrl(randomUuid(), secMsGec))
      this.ws = ws
      this.turns = 0
      try { ws.binaryType = 'arraybuffer' } catch { /* uni-socket wrapper 无此属性 */ }
      ws.onopen = () => {
        if (this.ws !== ws) return
        this.connecting = false
        this.open = true
        console.log(`[tts:edge] session open (${Date.now() - t0}ms)`)
        this.resetTimer()
        try {
          ws.send(buildSpeechConfigMessage())
        }
        catch (err) {
          this.failConnection(err instanceof Error ? err.message : String(err))
          return
        }
        this.startCurrent()
      }
      ws.onmessage = (ev: MessageEvent) => {
        if (this.ws !== ws) return
        this.handleMessage(ws, ev)
      }
      ws.onerror = () => {
        if (this.ws !== ws) return
        console.warn(`[tts:edge] session error (${Date.now() - t0}ms)`)
        this.failConnection('Edge TTS 连接失败（源站限流时请稍后再试）')
      }
      ws.onclose = () => {
        if (this.ws !== ws) return
        console.warn(`[tts:edge] session closed by server (${Date.now() - t0}ms, 已合成 ${this.turns} 段)`)
        this.failConnection('Edge TTS 连接意外关闭')
      }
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
    const ws = this.ws
    this.ws = null
    this.open = false
    this.connecting = false
    if (ws) {
      // 先置空再 close，onclose 里 this.ws !== ws 守卫会忽略这次主动关闭
      try { ws.close() } catch { /* noop */ }
    }
    const err = new EdgeConnectError(msg)
    if (this.current) {
      const cur = this.current
      this.current = null
      cur.req.reject(err)
    }
    for (const q of this.queue.splice(0)) q.reject(err)
  }

  private teardownSocket(): void {
    if (this.timer) clearTimeout(this.timer)
    const ws = this.ws
    this.ws = null
    this.open = false
    this.connecting = false
    if (ws) {
      try { ws.close() } catch { /* noop */ }
    }
  }

  private startCurrent(): void {
    const req = this.queue.shift()
    if (!req) return
    if (!this.ws || !this.open) {
      this.queue.unshift(req)
      void this.connect()
      return
    }
    this.current = { req, partIndex: 0, chunks: [], startedAt: Date.now() }
    try {
      this.ws.send(req.messages[0])
      this.resetTimer()
    }
    catch (err) {
      this.failConnection(err instanceof Error ? err.message : String(err))
    }
  }

  private handleMessage(ws: WebSocket, ev: MessageEvent): void {
    const cur = this.current
    if (!cur) return
    if (typeof ev.data === 'string') {
      const { path } = parseTextFrame(ev.data)
      if (path !== 'turn.end') return
      this.turns++
      cur.partIndex++
      if (cur.partIndex < cur.req.messages.length) {
        // 同一段文本的超长分片：turn.end 后在同一连接发下一条 ssml
        try {
          ws.send(cur.req.messages[cur.partIndex])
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
      return
    }
    if (ev.data instanceof ArrayBuffer) {
      const frame = parseAudioFrame(ev.data)
      if (frame && frame.path === 'audio' && frame.data.length) {
        cur.chunks.push(frame.data)
        this.resetTimer()
      }
    }
  }

  /** 每个活动阶段（连接/每条 ssml/音频流）之间 30s 无进展判超时 */
  private resetTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.failConnection('Edge TTS 连接超时'), 30_000)
  }
}

/**
 * Edge TTS 在线合成引擎。
 * speak() 同步火抛：常驻会话合成（优先命中预取缓存）→ 音频字节 → 播放（browser / app 双路径）→ onEnded。
 */
export class EdgeTtsEngine implements NovelTtsEngine {
  private callbacks: NovelTtsEngineCallbacks
  private voice = DEFAULT_EDGE_VOICE
  private ratePercent = '+0%'
  /** 多角色音色方案（null = 单声模式）；enabled 时段内按说话人切 run 逐帧换声 */
  private plan: NovelTtsSpeakerPlan | null = null
  private maxChunkBytes = MAX_CHUNK_BYTES
  private gen = 0
  /** 常驻合成会话（非 bridge 传输）：整场听书一条连接，段间零握手 */
  private session: EdgeSynthesisSession | null = null
  /** 预取缓存：key = 段落全文，记录合成时的参数签名（语速/主语音/多角色方案，任一变更后弃用）；
   *  file = APP 端预写盘路径 */
  private prefetches = new Map<string, {
    sig: string
    promise: Promise<Uint8Array | null>
    file?: Promise<string>
  }>()
  private bridgeAbort: (() => void) | null = null
  private audio: HTMLAudioElement | null = null
  private uniAudio: UniAudioPlayer | null = null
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
    this.prefetches.clear()
  }

  setRate(rate: number): void {
    this.ratePercent = rateToPercent(rate)
    this.prefetches.clear()
  }

  /** 设置多角色音色方案（分声听书）。方案变更即作废全部预取（旧音频按旧方案合成） */
  setSpeakerPlan(plan: NovelTtsSpeakerPlan): void {
    this.plan = { ...plan, overrides: { ...plan.overrides } }
    this.prefetches.clear()
  }

  /** 合成参数签名：语速 / 主语音 / 多角色方案任一变化即失效预取缓存 */
  private voiceSig(): string {
    return JSON.stringify([this.ratePercent, this.voice, this.plan])
  }

  speak(text: string): void {
    if (!text || (!this.bridgeAvailable() && typeof WebSocket === 'undefined' && !uniSocketAvailable())) return
    this.paused = false
    const myGen = ++this.gen
    const isStale = () => myGen !== this.gen
    // 注意：不 closeWs / 不重置 session —— 常驻连接跨段落存活，这是段间零握手的前提
    this.abortBridge()
    this.clearAudio()
    void this.synthesizeAndPlay(text, isStale)
  }

  /**
   * 预取下一段的合成（当前段播放期间由控制器调用）。结果缓存在引擎内，
   * speak() 到这段时直接命中，段间只剩起播。
   * APP 端合成完成后立刻预写盘（真机实测 bridge 写盘 ~18KB/s，占段间停顿大头；
   * 预写把它藏进上一段播放时间里，播放时直接播文件）。
   * bridge 路径每条预取都是一次新的 TLS 握手（无常驻会话），深度限 1——
   * 播放 + 2 并发预取 = 每段 3 次突发握手，实测会触发 Edge 反突发限流让预取静默失败。
   */
  prefetch(text: string): void {
    if (!text || this.prefetches.has(text) || this.prefetches.size >= 3) return
    if (!this.bridgeAvailable() && typeof WebSocket === 'undefined' && !uniSocketAvailable()) return
    if (this.bridgeAvailable() && this.prefetches.size >= 1) return
    const entry: { sig: string, promise: Promise<Uint8Array | null>, file?: Promise<string> } = {
      sig: this.voiceSig(),
      promise: Promise.resolve(null),
    }
    entry.promise = this.synthesizeText(text, { priority: false, retry: false })
      .then((bytes) => {
        if (!bytes || !bytes.length) {
          this.prefetches.delete(text)
          return bytes
        }
        // APP 端预写盘：合成完立即写，播放路径只等文件路径（通常已写完）
        if (!canUseBrowserAudio() && uniAudioAvailable()) {
          const filePromise = writeTempMp3File(bytes).catch((err) => {
            console.warn(`[tts:edge] 预写盘失败，退回播放前写: ${err instanceof Error ? err.message : err}`)
            this.prefetches.delete(text)
            throw err
          })
          // entry 被中途清掉（setRate/stop）时无人消费，吞掉 rejection 防未处理警告
          filePromise.catch(() => { /* noop */ })
          entry.file = filePromise
        }
        return bytes
      })
      .catch((err) => {
        this.prefetches.delete(text)
        // 静默失败会让「卡住没声音」无从排查：预取失败必须留日志（播放路径会现场合成兜底）
        console.warn(`[tts:edge] 预取合成失败（播放时现场兜底）: ${err instanceof Error ? err.message : err}`)
        throw err
      })
    // 无人消费时吞掉 rejection（消费方 takePrefetched 对同一个 promise 有自己的 catch）
    entry.promise.catch(() => { /* noop */ })
    this.prefetches.set(text, entry)
  }

  pause(): void {
    this.paused = true
    this.uniAudio?.pause()
    this.audio?.pause()
  }

  resume(): void {
    this.paused = false
    if (this.uniAudio) {
      this.uniAudio.resume()
      return
    }
    if (this.audio) void this.audio.play().catch(() => {})
  }

  stop(): void {
    this.paused = false
    this.gen++
    this.prefetches.clear()
    this.session?.reset()
    this.abortBridge()
    this.clearAudio()
  }

  destroy(): void {
    this.stop()
    this.session?.destroy()
    this.session = null
  }

  private async synthesizeAndPlay(text: string, isStale: () => boolean): Promise<void> {
    try {
      // 段间停顿优化：命中预取缓存直接播（下一段在上一段播放期间已合成+预写盘完成）；
      // 未命中或预取失败再现场合成（priority 插到队头）
      const t0 = Date.now()
      const hit = await this.takePrefetched(text)
      console.log(hit
        ? `[tts:edge] 命中预取缓存 (等 ${Date.now() - t0}ms${hit.filePath ? ', 文件已预写盘' : ''})`
        : '[tts:edge] 未命中预取，现场合成（priority 插队）')
      if (isStale()) return
      if (!hit) {
        // 播放路径硬超时：主进程桥 30s/次 × 重试 2 次之外再兜一层，防渲染层被
        // 挂起的 IPC 永久卡死（真机 2026-10-02：bridge connect 后无下文的无限等待）
        const bytes = await this.withDeadline(
          this.synthesizeText(text, { priority: true }),
          75_000,
          () => this.abortBridge(),
        )
        if (isStale()) return
        if (!bytes || !bytes.length) {
          // 文本清洗后为空（防御）：当作本段已读完，直接推进下一段
          this.callbacks.onEnded?.()
          return
        }
        this.playBytes(bytes, isStale)
        return
      }
      if (hit.filePath) {
        this.playFile(hit.filePath, isStale)
        return
      }
      if (!hit.bytes || !hit.bytes.length) {
        this.callbacks.onEnded?.()
        return
      }
      this.playBytes(hit.bytes, isStale)
    }
    catch (err) {
      if (isStale()) return
      this.callbacks.onError?.(err instanceof Error ? err.message : String(err))
    }
  }

  /** 硬超时包装：到点后执行 cleanup（如 abort 挂起的桥请求）并以错误拒绝，绝不永久挂起 */
  private withDeadline<T>(promise: Promise<T>, ms: number, cleanup: () => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        try { cleanup() } catch { /* noop */ }
        reject(new Error('Edge TTS 合成超时（已取消挂起请求）'))
      }, ms)
      promise.then(
        (v) => { clearTimeout(timer); resolve(v) },
        (err) => { clearTimeout(timer); reject(err) },
      )
    })
  }

  /** 取出并消费该文本的预取结果；预取失败（reject）返回 null，由现场合成兜底 */
  private async takePrefetched(text: string): Promise<{ bytes: Uint8Array | null, filePath: string | null } | null> {
    const entry = this.prefetches.get(text)
    if (!entry) return null
    this.prefetches.delete(text)
    // 合成参数（语速/主语音/多角色方案）已变更：预取音频过期，弃用（现场按新参数重合成）
    if (entry.sig !== this.voiceSig()) return null
    try {
      const bytes = await entry.promise
      let filePath: string | null = null
      if (entry.file) {
        try {
          filePath = await entry.file
        }
        catch { /* 预写盘失败 → 走 bytes 现场写盘路径 */ }
      }
      return { bytes, filePath }
    }
    catch {
      return null
    }
  }

  /**
   * 段落 → SSML 请求帧序列。单声模式：按 4KB 字节分片（主语音）。
   * 多角色模式：按说话人切 run，每个 run 一条帧（各自 voice），仍在一个请求里
   * 顺序合成、按序拼接音频 —— onEnded 仍在段落末尾触发一次，控制器无感知。
   */
  private buildMessages(text: string): string[] {
    const clean = removeIncompatibleCharacters(text)
    if (!this.plan?.enabled) {
      return splitTextByByteLength(clean, this.maxChunkBytes)
        .map(p => buildSsmlRequest(p, this.voice, this.ratePercent))
    }
    const plan = this.plan
    const narrationFemale = edgeVoiceIsFemale(this.voice)
    const messages: string[] = []
    const runs = splitSpeakerRuns(clean, plan.overrides)
    const runLabels: string[] = []
    for (const run of runs) {
      const voice = resolveRunVoice(run, plan, this.voice, narrationFemale)
      runLabels.push(`${run.kind}${run.speaker ? `(${run.speaker})` : ''}→${voice.replace(/^zh-CN-/, '').replace(/Neural$/, '')}`)
      for (const part of splitTextByByteLength(run.text, this.maxChunkBytes)) {
        messages.push(buildSsmlRequest(part, voice, this.ratePercent))
      }
    }
    // 诊断：分声「男女不分」时看这行——每个 run 的档位(角色名)→实际音色一目了然
    console.log(`[tts:edge] 多角色分段: ${runs.length} run / ${messages.length} 帧（旁白=${this.voice.replace(/^zh-CN-/, '').replace(/Neural$/, '')}）: ${runLabels.join(' | ')}`)
    return messages
  }

  /**
   * 合成一段文本为音频字节。null 仅表示文本清洗后为空；合成失败一律抛错
   * （返回 null 会被播放路径误当成「本段读完」静默跳过/卡住，2026-10-02 真机教训）。
   * bridge（desktop 主进程桥）→ 每次一次性 IPC 合成；否则 → 常驻会话排队
   * （priority = 播放路径插队）。瞬时失败（连接失败/握手被拒/超时/没收到音频）
   * 用重连（新 token 新连接）重试一次。
   */
  private async synthesizeText(text: string, opts: { priority?: boolean, retry?: boolean } = {}): Promise<Uint8Array | null> {
    const messages = this.buildMessages(text)
    if (!messages.length) return null
    const maxAttempts = opts.retry === false ? 1 : 2
    let lastErr: Error | null = null
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        if (this.bridgeAvailable()) {
          const secMsGec = await generateSecMsGec()
          return await this.synthesizeViaBridge(messages, secMsGec, !!opts.priority)
        }
        return await this.ensureSession().request(messages, !!opts.priority)
      }
      catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err))
        // 超时/没收到音频/意外关闭历史上不算「连接阶段失败」，但同样是换连接可解的
        // 瞬时故障（服务器挂起、限流），不重试会让段落静默卡住或被跳过
        if (!isTransientSynthError(lastErr) || attempt + 1 >= maxAttempts) throw lastErr
      }
    }
    throw lastErr ?? new Error('Edge TTS 合成失败')
  }

  private ensureSession(): EdgeSynthesisSession {
    if (!this.session) {
      this.session = new EdgeSynthesisSession((url) => {
        if (uniSocketAvailable()) return createUniEdgeSocket(url) as unknown as WebSocket
        return new WebSocket(isUniH5() ? h5ProxyWsUrl(url) : url)
      })
    }
    return this.session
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

  /**
   * 经主进程 Node tls 直连合成（Electron 专属）。
   * 浏览器 WebSocket 在 Electron 中无法伪造 Origin/UA，被 Edge TTS 服务器 403；
   * 主进程（tts-service.js）可自定义头，音频以 base64 经 IPC 回传。
   * registerAbort：仅播放路径接管 bridgeAbort（speak()/stop() 会 abort 当前会话）；
   * 预取不接管，避免播放启动时把在途预取误杀。
   */
  private synthesizeViaBridge(messages: string[], secMsGec: string, registerAbort: boolean): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      const requestId = randomUuid()
      const api = (window as any).electronAPI
      console.log(`[tts:edge] bridge(electron main) connect: ${messages.length} 段, voice=${this.voice}`)
      let settled = false
      const abortFn = () => {
        if (settled) return
        settled = true
        if (this.bridgeAbort === abortFn) this.bridgeAbort = null
        // preload 专用桥(2026-09 审查:通用 send 透传已删除,改走 abortTts 白名单方法)
        try { api.abortTts?.(requestId) } catch { /* noop */ }
        reject(new Error('已取消'))
      }
      if (registerAbort) this.bridgeAbort = abortFn
      const fail = (msg: string, retryable: boolean) => {
        if (settled) return
        settled = true
        if (this.bridgeAbort === abortFn) this.bridgeAbort = null
        reject(retryable ? new EdgeConnectError(msg) : new Error(msg))
      }
      const frames = [
        buildSpeechConfigMessage(),
        ...messages,
      ]
      void api.invoke('zplayer:tts:synthesize', {
        requestId,
        url: buildEdgeWsUrl(randomUuid(), secMsGec),
        messages: frames,
      }).then((res: any) => {
        if (settled) return
        if (res && res.ok && typeof res.audio === 'string' && res.audio.length) {
          settled = true
          if (this.bridgeAbort === abortFn) this.bridgeAbort = null
          try {
            resolve(Uint8Array.from(atob(res.audio), c => c.charCodeAt(0)))
          }
          catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)))
          }
          return
        }
        // 失败路径必须经 fail() 落定（fail 自己管 settled）——先前在进入前就置
        // settled=true，fail 的守卫直接吞掉 reject，主进程返回 {ok:false} 时渲染层
        // 永久挂起（2026-10-02 真机「bridge connect 后无下文卡住」的根因）
        fail(res?.error || 'Edge TTS 合成失败', !!(res && res.retryable))
      }).catch((err: unknown) => {
        // IPC 调用本身失败（主进程服务未注册 / 序列化错误）→ 连接阶段失败，允许用新 token 重试
        fail(err instanceof Error ? err.message : String(err), true)
      })
    })
  }

  /** 播放合成音频：浏览器（H5 / desktop 渲染层）走 <audio>；APP 逻辑层走临时文件 + innerAudioContext */
  private playBytes(bytes: Uint8Array, isStale: () => boolean): void {
    if (canUseBrowserAudio()) {
      this.playInBrowser(bytes, isStale)
      return
    }
    if (uniAudioAvailable()) {
      void this.playViaUniAudio(bytes, isStale)
      return
    }
    this.callbacks.onError?.('当前环境不支持音频播放')
  }

  private playInBrowser(bytes: Uint8Array, isStale: () => boolean): void {
    let url = ''
    try { url = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' })) } catch { /* noop */ }
    if (!url) {
      this.callbacks.onError?.('无法创建音频')
      return
    }
    const audio = new Audio(url)
    this.blobUrl = url
    this.audio = audio
    audio.onended = () => {
      if (isStale()) return
      this.clearAudio()
      this.callbacks.onEnded?.()
    }
    audio.onerror = () => {
      if (isStale()) return
      this.clearAudio()
      this.callbacks.onError?.('音频播放失败')
    }
    const start = () => {
      if (isStale()) return
      if (this.paused) {
        audio.pause()
        return
      }
      void audio.play().catch(() => {
        if (isStale()) return
        this.clearAudio()
        this.callbacks.onError?.('音频播放被浏览器拦截')
      })
    }
    if (audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) start()
    else audio.oncanplaythrough = () => start()
  }

  /** APP 逻辑层：MP3 字节写临时文件（Android java bridge）→ uni.createInnerAudioContext 播本地路径。
   *  现场合成路径用（预取路径走预写盘的 playFile，不等写盘）。 */
  private async playViaUniAudio(bytes: Uint8Array, isStale: () => boolean): Promise<void> {
    try {
      const player = await createUniAudioPlayer(bytes, {
        onEnded: () => {
          if (isStale()) return
          this.clearAudio()
          this.callbacks.onEnded?.()
        },
        onError: (msg) => {
          if (isStale()) return
          this.clearAudio()
          this.callbacks.onError?.(`音频播放失败（${msg}）`)
        },
      })
      this.startUniPlayer(player, isStale)
    }
    catch (err) {
      if (isStale()) return
      this.callbacks.onError?.(err instanceof Error ? err.message : String(err))
    }
  }

  /** APP 逻辑层：直接播预写盘好的临时文件（段间零写盘等待的关键路径） */
  private playFile(filePath: string, isStale: () => boolean): void {
    const player = createUniAudioPlayerFromFile(filePath, {
      onEnded: () => {
        if (isStale()) return
        this.clearAudio()
        this.callbacks.onEnded?.()
      },
      onError: (msg) => {
        if (isStale()) return
        this.clearAudio()
        this.callbacks.onError?.(`音频播放失败（${msg}）`)
      },
    })
    this.startUniPlayer(player, isStale)
  }

  private startUniPlayer(player: UniAudioPlayer, isStale: () => boolean): void {
    if (isStale()) {
      player.destroy()
      return
    }
    this.uniAudio = player
    if (this.paused) {
      player.pause()
      return
    }
    player.play()
  }

  private clearAudio(): void {
    const player = this.uniAudio
    this.uniAudio = null
    // destroy 内部会停掉 innerAudioContext 并删临时文件
    if (player) player.destroy()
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
}
