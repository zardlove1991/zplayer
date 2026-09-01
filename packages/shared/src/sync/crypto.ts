// 同步快照的端到端加密。
// 快照 JSON 用「同步密码 + PBKDF2 派生密钥 + AES-256-GCM」加密后再上传，
// WebDAV 服务商（坚果云等）只能看到密文。密码丢失后没有找回机制。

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

const DEFAULT_ITERATIONS = 120_000

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('当前环境不支持 WebCrypto，无法启用同步加密')
  return subtle
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const subtle = getSubtle()
  const material = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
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

/** 加密快照 JSON，返回可上传的密文文本。iterations 可覆盖默认迭代次数（随密文写入，解密端自适应）。 */
export async function encryptSnapshot(password: string, plain: string, iterations: number = DEFAULT_ITERATIONS): Promise<string> {
  const subtle = getSubtle()
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt, iterations)
  const ciphertext = await subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plain),
  )
  const payload: EncryptedSyncPayload = {
    v: 1,
    iter: iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(ciphertext)),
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
  const subtle = getSubtle()
  try {
    const key = await deriveKey(password, base64ToBytes(payload.salt), payload.iter || DEFAULT_ITERATIONS)
    const plain = await subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(payload.iv) },
      key,
      base64ToBytes(payload.data),
    )
    return new TextDecoder().decode(plain)
  } catch {
    throw new Error('同步密码错误或远程数据已损坏，无法解密')
  }
}

/** 把下载内容转成明文快照文本：旧版明文直接放行，密文必须提供密码。 */
export async function decryptRemoteContent(password: string | undefined, raw: string): Promise<string> {
  if (!isEncryptedSnapshot(raw)) return raw
  if (!password) throw new Error('远程快照已加密，请在配置页填写同步密码')
  return decryptSnapshot(password, raw)
}
