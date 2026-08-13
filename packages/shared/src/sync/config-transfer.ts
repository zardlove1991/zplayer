// 配置传输（跨端一键导入）：desktop 生成二维码 → mobile 扫码导入。
// 传输 WebDAV 配置 + 聚合插件配置 + AI 配置 + TMDB Key，让手机端无需重复手动填写。
// 现有的 WebDAV 同步系统故意排除了这些"设备连接信息"，所以走独立的二维码通道。
import type { WebDAVConfig } from '../core/webdav'
/** 二维码 payload 的 magic prefix，用于区分普通二维码和配置二维码 */
const MAGIC_PREFIX = 'zpcfg1:'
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
 * 加 magic prefix 让扫描器快速判断是否为配置二维码。
 */
export function encodeConfigTransfer(payload: ConfigTransferPayload): string {
  return MAGIC_PREFIX + JSON.stringify(payload)
}
/**
 * 解码二维码扫描结果。不是配置二维码抛错，格式错误也抛错。
 */
export function decodeConfigTransfer(raw: string): ConfigTransferPayload {
  if (!raw.startsWith(MAGIC_PREFIX)) {
    throw new Error('这不是 ZPlayer 配置二维码')
  }
  const json = raw.slice(MAGIC_PREFIX.length)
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
  return raw.startsWith(MAGIC_PREFIX)
}
