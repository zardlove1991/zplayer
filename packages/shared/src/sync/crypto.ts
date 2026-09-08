// 同步快照的端到端加密。
// 快照 JSON 用「同步密码 + PBKDF2 派生密钥 + AES-256-GCM」加密后再上传，
// 远端（WebDAV 服务商 / GitHub Gist）只能看到密文。密码丢失后没有找回机制。
//
// 信封版本：
//   v1 —— 明文直接加密（存量格式，永久可读）。
//   v2 —— 先 gzip 再加密（comp:'gzip'）。JSON 压缩率 70-90%，同时服务坚果云
//         月流量限额与 Gist 单文件 1MB 上限。压缩只存在于加密管线内，
//         无密码的旧版明文链路不引入新格式。
//
// 双实现：浏览器 / Electron 渲染层有原生 WebCrypto（crypto.subtle），直接用；
// uni-app APP 端逻辑层跑在独立 jscore/V8 里，crypto.subtle 是 undefined（btoa/atob、
// TextEncoder/TextDecoder 也不保证存在），回退到 @noble 纯 JS 实现。两者格式完全一致
// （AES-256-GCM，data = ciphertext || 16B tag，PBKDF2-SHA256），跨端互解。
import { gcm } from '@noble/ciphers/aes'
import { pbkdf2 } from '@noble/hashes/pbkdf2'
import { sha256 } from '@noble/hashes/sha256'
import { randomBytes } from '@noble/hashes/utils'
import { gzip, ungzip } from 'pako'

export interface EncryptedSyncPayload {
  /** 密文格式版本。当前只有 1。 */
  v: 1
  /** PBKDF2 迭代次数（加密时写入，解密时读取，兼容以后调参）。 */
  iter: number
  /** base64 salt */
  salt: string
  /** base64 AES-GCM IV */
  iv: string
  /** base64 密文 */
  data: string
}

/** v2 压缩信封：data = base64(AES-256-GCM(gzip(utf8(快照 JSON))))。 */
export interface CompressedSyncPayload {
  v: 2
  comp: 'gzip'
  iter: number
  salt: string
  iv: string
  data: string
}

const DEFAULT_ITERATIONS = 120_000

function hasSubtle(): boolean {
  return !!globalThis.crypto?.subtle
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('当前环境不支持 WebCrypto，无法启用同步加密')
  return subtle
}

// ---- base64 / UTF-8：全环境手写实现，不依赖 btoa/atob/TextEncoder（APP 逻辑层没有） ----

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = bytes[i + 1]
    const b2 = bytes[i + 2]
    out += B64_CHARS[b0 >> 2]
    out += B64_CHARS[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)]
    out += b1 === undefined ? '=' : B64_CHARS[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)]
    out += b2 === undefined ? '=' : B64_CHARS[b2 & 63]
  }
  return out
}

// base64 反查表(2026-09 审计 5.1):data 字段可达 ~1MB,逐字符 B64_CHARS.indexOf 是
// O(n×64) 线性扫(约数千万次比较),预建 256 长度表后 O(n) 查表
const B64_LOOKUP = (() => {
  const t = new Int8Array(256).fill(-1)
  for (let i = 0; i < B64_CHARS.length; i++) t[B64_CHARS.charCodeAt(i)] = i
  return t
})()

function base64ToBytes(b64: string): Uint8Array {
  const s = b64.replace(/[\s=]+$/, '')
  const out = new Uint8Array(Math.ceil((s.length * 3) / 4))
  let o = 0
  let buf = 0
  let bits = 0
  for (let i = 0; i < s.length; i++) {
    // ?? -1:被污染的 base64 可能含码点 > 255 的字符,charCodeAt 越界索引返回 undefined,
    // 不兜底会静默解出乱码字节(旧实现 indexOf 返回 -1 会抛错,语义对齐)
    const v = B64_LOOKUP[s.charCodeAt(i)] ?? -1
    if (v < 0) throw new Error('invalid base64')
    buf = (buf << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[o++] = (buf >> bits) & 0xff
    }
  }
  return out.subarray(0, o)
}

export function utf8Encode(s: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s)
  const out: number[] = []
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const c2 = s.charCodeAt(i + 1)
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

/** UTF-8 字节串转 base64。APP 逻辑层没有 btoa/TextEncoder，sync 链路统一用这里的手写实现。 */
export function utf8ToBase64(s: string): string {
  return bytesToBase64(utf8Encode(s))
}

/** 字符串的 UTF-8 字节长度（同步流量估算用）。 */
export function utf8ByteLength(s: string): number {
  return utf8Encode(s).length
}

function utf8Decode(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes)
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]
    let cp: number
    if (b < 0x80) {
      cp = b
      i += 1
    }
    else if (b < 0xe0) {
      cp = ((b & 0x1f) << 6) | (bytes[i + 1] & 63)
      i += 2
    }
    else if (b < 0xf0) {
      cp = ((b & 0x0f) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63)
      i += 3
    }
    else {
      cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63)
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

// ---- 密钥派生：原生 WebCrypto / @noble 纯 JS，两者对同一输入产出相同密钥 ----

async function deriveKeyWebCrypto(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const subtle = getSubtle()
  const material = await subtle.importKey('raw', utf8Encode(password), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function deriveKeyPure(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  return pbkdf2(sha256, utf8Encode(password), salt, { c: iterations, dkLen: 32 })
}

/** 随机字节（优先 crypto.getRandomValues，APP 逻辑层降级 @noble）。 */
function randomBytesOf(n: number): Uint8Array {
  return hasSubtle() ? crypto.getRandomValues(new Uint8Array(n)) : randomBytes(n)
}

async function aesEncryptBytes(
  password: string,
  salt: Uint8Array,
  iv: Uint8Array,
  plainBytes: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  return hasSubtle()
    ? new Uint8Array(
        await getSubtle().encrypt(
          { name: 'AES-GCM', iv },
          await deriveKeyWebCrypto(password, salt, iterations),
          plainBytes,
        ),
      )
    : gcm(await deriveKeyPure(password, salt, iterations), iv).encrypt(plainBytes)
}

async function aesDecryptBytes(
  password: string,
  salt: Uint8Array,
  iv: Uint8Array,
  data: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  return hasSubtle()
    ? new Uint8Array(
        await getSubtle().decrypt(
          { name: 'AES-GCM', iv },
          await deriveKeyWebCrypto(password, salt, iterations),
          data,
        ),
      )
    : gcm(await deriveKeyPure(password, salt, iterations), iv).decrypt(data)
}

/** 判断下载内容是否为加密快照（旧版明文快照返回 false）。 */
export function isEncryptedSnapshot(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as Partial<EncryptedSyncPayload>
    return parsed?.v === 1
      && typeof parsed.iter === 'number'
      && typeof parsed.salt === 'string'
      && typeof parsed.iv === 'string'
      && typeof parsed.data === 'string'
  } catch {
    return false
  }
}

/** 加密快照 JSON，返回可上传的密文文本（v1 信封，存量格式）。iterations 可覆盖默认迭代次数（随密文写入，解密端自适应）。 */
export async function encryptSnapshot(password: string, plain: string, iterations: number = DEFAULT_ITERATIONS): Promise<string> {
  const salt = randomBytesOf(16)
  const iv = randomBytesOf(12)
  const cipherBytes = await aesEncryptBytes(password, salt, iv, utf8Encode(plain), iterations)
  const payload: EncryptedSyncPayload = {
    v: 1,
    iter: iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    data: bytesToBase64(cipherBytes),
  }
  return JSON.stringify(payload)
}

/** 解密快照密文。密码错误或数据损坏时抛错（不区分，避免泄露信息）。 */
export async function decryptSnapshot(password: string, raw: string): Promise<string> {
  let payload: EncryptedSyncPayload
  try {
    payload = JSON.parse(raw) as EncryptedSyncPayload
  } catch {
    throw new Error('远程快照加密格式损坏，无法解密')
  }
  const salt = base64ToBytes(payload.salt)
  const iv = base64ToBytes(payload.iv)
  const data = base64ToBytes(payload.data)
  const iterations = payload.iter || DEFAULT_ITERATIONS
  try {
    return utf8Decode(await aesDecryptBytes(password, salt, iv, data, iterations))
  } catch {
    throw new Error('同步密码错误或远程数据已损坏，无法解密')
  }
}

/** 判断下载内容是否为 v2 gzip 加密快照（v1 信封与旧版明文返回 false）。 */
export function isCompressedSnapshot(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as Partial<CompressedSyncPayload>
    return parsed?.v === 2
      && parsed?.comp === 'gzip'
      && typeof parsed.iter === 'number'
      && typeof parsed.salt === 'string'
      && typeof parsed.iv === 'string'
      && typeof parsed.data === 'string'
  } catch {
    return false
  }
}

/**
 * 压缩 + 加密快照：gzip(utf8(plain)) → AES-256-GCM → v2 信封。
 * 与 v1 的唯一差异是加密前先 gzip；两个同步后端（WebDAV / Gist）通用。
 */
export async function encryptSnapshotGzip(password: string, plain: string, iterations: number = DEFAULT_ITERATIONS): Promise<string> {
  const salt = randomBytesOf(16)
  const iv = randomBytesOf(12)
  const compressed = gzip(utf8Encode(plain))
  const cipherBytes = await aesEncryptBytes(password, salt, iv, compressed, iterations)
  const payload: CompressedSyncPayload = {
    v: 2,
    comp: 'gzip',
    iter: iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    data: bytesToBase64(cipherBytes),
  }
  return JSON.stringify(payload)
}

async function decryptCompressedSnapshot(password: string, raw: string): Promise<string> {
  let payload: CompressedSyncPayload
  try {
    payload = JSON.parse(raw) as CompressedSyncPayload
  } catch {
    throw new Error('远程快照加密格式损坏，无法解密')
  }
  const salt = base64ToBytes(payload.salt)
  const iv = base64ToBytes(payload.iv)
  const data = base64ToBytes(payload.data)
  const iterations = payload.iter || DEFAULT_ITERATIONS
  let plainBytes: Uint8Array
  try {
    plainBytes = await aesDecryptBytes(password, salt, iv, data, iterations)
  } catch {
    throw new Error('同步密码错误或远程数据已损坏，无法解密')
  }
  try {
    return utf8Decode(ungzip(plainBytes))
  } catch {
    // 密码正确但解压失败：密文被第三方篡改或版本 bug，明确报错不静默
    throw new Error('远程快照解压失败，数据可能已损坏')
  }
}

/**
 * 信封分型嗅探(2026-09 审计 5.1):只看头部前 48 字符,不 parse 整个快照。
 * 信封由本模块构造,键序固定: v1 以 `{"v":1,` 开头、v2 以 `{"v":2,"comp":"gzip"` 开头、
 * 明文快照以 `{"version":` 开头。字段完整性校验仍由解密函数内部的 JSON.parse 负责,
 * 这里只决定"走哪条解密路径" —— 旧实现为分型对 1MB 快照整包 parse 两次。
 */
function sniffEnvelope(raw: string): 'v1' | 'v2' | 'plain' {
  if (!raw.startsWith('{"v":')) return 'plain'
  const head = raw.slice(0, 48)
  if (head.includes('"comp":"gzip"')) return 'v2'
  return head.includes('"v":1') ? 'v1' : 'plain'
}

/** 把下载内容转成明文快照文本：v1/v2 密文必须提供密码，旧版明文直接放行。 */
export async function decryptRemoteContent(password: string | undefined, raw: string): Promise<string> {
  const kind = sniffEnvelope(raw)
  if (kind === 'plain') return raw
  if (!password) throw new Error('远程快照已加密，请在配置页填写同步密码')
  return kind === 'v2' ? decryptCompressedSnapshot(password, raw) : decryptSnapshot(password, raw)
}
