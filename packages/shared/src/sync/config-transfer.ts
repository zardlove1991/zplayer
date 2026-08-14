// 配置传输（跨端一键导入）：desktop 生成二维码 → mobile 扫码导入。
// 传输 WebDAV 配置 + 聚合插件配置 + AI 配置 + TMDB Key，让手机端无需重复手动填写。
// 现有的 WebDAV 同步系统故意排除了这些"设备连接信息"，所以走独立的二维码通道。
import type { WebDAVConfig } from '../core/webdav'
import { decryptSnapshot, encryptSnapshot } from './crypto'
/** 明文二维码 payload 的 magic prefix（未设置同步密码的兼容格式） */
const PLAIN_PREFIX = 'zpcfg1:'
/** AES-GCM 加密后的二维码 payload 的 magic prefix */
const ENCRYPTED_PREFIX = 'zpcfg2:'
/**
 * 内置传输密钥。只用于防止配置在剪切板 / 二维码截图里直接以明文暴露，
 * 密钥随两端安装包分发，不提供防逆向的强安全保证。
 */
const CONFIG_TRANSFER_KEY = 'zplayer-config-transfer-v1'
export interface ConfigTransferPayload {
  /** payload 版本号（当前固定 1） */
  v: 1
  /** WebDAV 同步配置 */
  webdav?: WebDAVConfig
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
    catch {
      throw new Error('配置内容解密失败，请重新生成二维码')
    }
  }
  else if (raw.startsWith(PLAIN_PREFIX)) {
    json = raw.slice(PLAIN_PREFIX.length)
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
