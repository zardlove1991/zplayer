// apps/desktop/src/subtitle/providers/types.ts
// 在线字幕源 provider 抽象（设计：FEATURE-SUBTITLE-TORRENT-DESKTOP-DESIGN.md §1.3）。
// 诚实原则：只做「用户配了 key 的源」；isConfigured()=false 的源不出现，绝不 mock 数据。

import type { SubtitleFormat } from '../convert'

export type { SubtitleFormat }

export interface SubtitleQuery {
  title: string
  episode?: number
  season?: number
  year?: number
  /** 偏好语言，['zh','en'] 形式 */
  languages: string[]
}

export interface SubtitleItem {
  providerId: string
  remoteId: string
  /** 展示名（含语言/格式后缀） */
  name: string
  language: string
  format: SubtitleFormat
  score?: number
  downloads?: number
}

export interface SubtitleFile {
  name: string
  format: SubtitleFormat
  bytes: Uint8Array
}

export interface SubtitleProvider {
  readonly id: 'opensubtitles' | 'assrt'
  readonly label: string
  readonly requiresKey: true
  /** 设置里填了 key 才 true；false = 源列表不出现 */
  isConfigured(): boolean
  search(query: SubtitleQuery, signal?: AbortSignal): Promise<SubtitleItem[]>
  /** 下载并解包，返回 1..n 个字幕文件（zip 内多条目时全返回，UI 让用户挑） */
  download(item: SubtitleItem, signal?: AbortSignal): Promise<SubtitleFile[]>
}

/** 会话级负缓存：仅「HTTP 200 且业务空结果」落档；网络错/鉴权错绝不落（AGENTS「权威无数据 vs 网络垃圾」教训）。 */
export class NegativeCache {
  private entries = new Set<string>()
  has(key: string): boolean {
    return this.entries.has(key)
  }
  add(key: string): void {
    this.entries.add(key)
  }
}

/** HTTP 错误语义化：401/403 = key 问题；429 = 限流；其余带状态码 */
export function httpErrorMessage(status: number, providerLabel: string): string {
  if (status === 401 || status === 403) return `${providerLabel}：密钥无效或未授权（${status}）`
  if (status === 429) return `${providerLabel}：请求过于频繁（429），稍后再试`
  if (status >= 500) return `${providerLabel}：服务端错误（${status}）`
  return `${providerLabel}：请求失败（${status}）`
}
