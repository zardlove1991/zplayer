// 配置传输（跨端一键导入）：desktop 生成二维码 → mobile 扫码导入。
// 传输 WebDAV 配置 + 聚合插件配置 + AI 配置 + TMDB Key，让手机端无需重复手动填写。
// 现有的 WebDAV 同步系统故意排除了这些"设备连接信息"，所以走独立的二维码通道。
import type { WebDAVConfig } from '../core/webdav'
import type { GitHubConfig, SyncBackendId } from '../core/github'
import { decryptSnapshot, encryptSnapshot } from './crypto'
/** 明文二维码 payload 的 magic prefix（未设置同步密码的兼容格式） */
const PLAIN_PREFIX = 'zpcfg1:'
/** AES-GCM 加密后的二维码 payload 的 magic prefix */
const ENCRYPTED_PREFIX = 'zpcfg2:'
/** TV 局域网配对专用：用配对 PIN 派生密钥加密（密钥不经网络传输，人工跨屏输入） */
const PIN_PREFIX = 'zpcfg3:'
/** 内置传输密钥。只用于防止配置在剪切板 / 二维码截图里直接以明文暴露，
 * 密钥随两端安装包分发，不提供防逆向的强安全保证。 */
const CONFIG_TRANSFER_KEY = 'zplayer-config-transfer-v1'
/** TV 配对 PIN 派生密钥的上下文前缀：把 6 位 PIN 拉离其他用途，防跨协议重放 */
const PIN_KEY_CONTEXT = 'zplayer-tv-pair:'
export interface ConfigTransferPayload {
  /** payload 版本号（当前固定 1） */
  v: 1
  /** WebDAV 同步配置 */
  webdav?: WebDAVConfig
  /** GitHub Gist 同步配置（token + gistId + syncPassword，敏感度与 webdav.password 同级） */
  github?: GitHubConfig
  /** 桌面端当前启用的同步后端；扫码端在 github 配置导入成功时镜像切换 */
  syncBackend?: SyncBackendId
  /** 聚合插件配置（enabled 决定扫码导入后是否自动拉取，filename 为远端文件名） */
  aggregatePlugin?: {
    enabled: boolean
    filename: string
  }
  /** AI 助手配置（服务商地址 + 模型 + Key + 预设 ID） */
  ai?: {
    presetId?: string
    baseURL: string
    model: string
    apiKey: string
  }
  /** TMDB API Key */
  tmdbApiKey?: string
}
/**
 * 编码配置为二维码内容字符串。
 * 用内置密钥 AES-256-GCM 加密（zpcfg2），手机端可自动解密，无需用户输入密码。
 */
export async function encodeConfigTransfer(payload: ConfigTransferPayload): Promise<string> {
  return ENCRYPTED_PREFIX + await encryptSnapshot(CONFIG_TRANSFER_KEY, JSON.stringify(payload))
}
/**
 * 解码二维码扫描结果。不是配置二维码抛错，格式错误也抛错。
 */
export async function decodeConfigTransfer(raw: string): Promise<ConfigTransferPayload> {
  let json: string
  if (raw.startsWith(ENCRYPTED_PREFIX)) {
    try {
      json = await decryptSnapshot(CONFIG_TRANSFER_KEY, raw.slice(ENCRYPTED_PREFIX.length))
    }
    catch (e) {
      // 带上底层原因：区分「环境不支持加密」（如 APP 逻辑层无 WebCrypto 的旧包）与「二维码内容损坏」
      throw new Error(`配置内容解密失败，请重新生成二维码（${e instanceof Error ? e.message : String(e)}）`)
    }
  }
  else if (raw.startsWith(PLAIN_PREFIX)) {
    json = raw.slice(PLAIN_PREFIX.length)
  }
  else if (raw.startsWith(PIN_PREFIX)) {
    // zpcfg3 是 TV 配对通道专用格式，密钥来自人工输入的 PIN，不走二维码解码
    throw new Error('该配置为 TV 配对内容，需要配对 PIN 才能导入')
  }
  else {
    throw new Error('这不是 ZPlayer 配置二维码')
  }
  let parsed: ConfigTransferPayload
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('配置数据格式损坏，无法解析')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('配置数据格式损坏，无法解析')
  }
  if (parsed.v !== 1) {
    throw new Error(`配置版本不兼容（期望 v1，实际 v${parsed.v ?? '?'}）`)
  }
  return parsed
}
/** 判断扫描结果是否为配置二维码（不抛异常，仅返回布尔值） */
export function isConfigTransferQR(raw: string): boolean {
  return raw.startsWith(PLAIN_PREFIX) || raw.startsWith(ENCRYPTED_PREFIX)
}
/** 判断配置内容是否为加密格式（手机端扫码/粘贴后会自动解密导入） */
export function isEncryptedConfigTransfer(raw: string): boolean {
  return raw.startsWith(ENCRYPTED_PREFIX)
}

// ==================== TV 局域网配对通道（PIN 派生密钥） ====================

/** 配对通道 PBKDF2 迭代次数：6 位 PIN 空间小（10^6），提高 KDF 成本抬升离线爆破门槛。
 * 解密端从密文读 iter 自适应，新旧两端双向兼容。 */
const PAIRING_PBKDF2_ITERATIONS = 300_000

/**
 * TV 配对专用编码：用「配对 PIN 派生的密钥」加密 payload（zpcfg3）。
 * PIN 由 desktop 生成、用户跨屏输入到 TV，走带外人工通道，密钥不在网络中出现 ——
 * 即使局域网被窃听/中间人劫持，没有正确 PIN 也无法解密或伪造配置。
 */
export async function encodeConfigTransferWithPin(payload: ConfigTransferPayload, pin: string): Promise<string> {
  if (!/^\d{6}$/.test(pin)) throw new Error('配对 PIN 格式无效')
  return PIN_PREFIX + await encryptSnapshot(PIN_KEY_CONTEXT + pin, JSON.stringify(payload), PAIRING_PBKDF2_ITERATIONS)
}

/**
 * TV 配对专用解码：只接受 zpcfg3（PIN 加密格式）。
 * 刻意不回退 zpcfg1/zpcfg2 —— 防止中间人降级注入明文/静态密钥配置。
 * PIN 错误、密文被篡改、中间人替换载荷统一报「PIN 不正确或配置被篡改」。
 */
export async function decodeConfigTransferWithPin(raw: string, pin: string): Promise<ConfigTransferPayload> {
  if (!/^\d{6}$/.test(pin) || !raw.startsWith(PIN_PREFIX)) {
    throw new Error('配置格式无效，请重新发起配对')
  }
  let json: string
  try {
    json = await decryptSnapshot(PIN_KEY_CONTEXT + pin, raw.slice(PIN_PREFIX.length))
  }
  catch {
    throw new Error('PIN 不正确或配置已被篡改')
  }
  let parsed: ConfigTransferPayload
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('配置数据格式损坏，无法解析')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('配置数据格式损坏，无法解析')
  }
  if (parsed.v !== 1) {
    throw new Error(`配置版本不兼容（期望 v1，实际 v${parsed.v ?? '?'}）`)
  }
  return parsed
}
