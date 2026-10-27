// apps/cli/src/providers/types.ts
// SourcePack 契约（spec §6.1）：三种 SourceProvider 输出同一种 SourcePack，
// 下游 mergePacks 合并去重后进同一条探针管线。
import type { Site } from '@zplayer/shared/cli-kit'

export type ProviderId = 'builtin' | 'subscription' | 'webdav'

export interface LoadOptions {
  refresh: boolean
  timeoutMs: number
  credentials: Record<string, string>
}

export interface SourcePack {
  schemaVersion: 1
  packVersion: string
  generatedAt: string
  maintainer?: string
  domains: {
    video?: SitePackEntry[]
    live?: LivePackEntry[]
  }
  /** domains 的 canonical JSON 的 sha256（inject-builtin-pack.mjs 注入时计算）。 */
  checksum?: string
}

export interface SitePackEntry {
  id: string
  name: string
  url: string
  type: Site['type']
  ext?: string | Record<string, unknown>
  /** 仅允许策展口味词（受控词表）；禁止会被探针证伪的标签。 */
  tags?: string[]
  note?: string
  /** webdav 快照透传（builtin/subscription 清单恒 true）；停用源由引擎按 includeDisabled 过滤 */
  enabled?: boolean
}

export interface LivePackEntry {
  id: string
  name: string
  url: string
  type: 'remote'
  epgUrl?: string
  tags?: string[]
  note?: string
}

export interface ProviderLoadResult {
  pack: SourcePack
  notes: string[]
}

export interface SourceProvider {
  readonly id: ProviderId
  /** 加载失败时抛 ProviderError；单个 provider 失败不应拖垮整次运行。 */
  load(opts: LoadOptions): Promise<ProviderLoadResult>
}

export class ProviderError extends Error {
  readonly providerId: ProviderId

  constructor(providerId: ProviderId, message: string) {
    super(message)
    this.name = 'ProviderError'
    this.providerId = providerId
  }
}

export const SITE_TYPES = ['t0', 't1', 't3-alist', 't3-appys-v2', 't4-drpys', 't4-drpyjs0', 't4-catvod', 'bilibili', 'emby'] as const

/** SourcePack video 校验：脏条目丢弃并返回丢弃数（builtin/注入脚本/webdav 共用）。 */
export function sanitizeSiteEntries(raw: unknown): { entries: SitePackEntry[], dropped: number } {
  if (!Array.isArray(raw)) return { entries: [], dropped: 0 }
  const entries: SitePackEntry[] = []
  let dropped = 0
  for (const item of raw) {
    const e = item as Partial<SitePackEntry>
    if (!e
      || typeof e.id !== 'string' || !e.id.trim()
      || typeof e.name !== 'string' || !e.name.trim()
      || typeof e.url !== 'string' || !/^https?:\/\//i.test(e.url)
      || !(SITE_TYPES as readonly string[]).includes(String(e.type))) {
      dropped++
      continue
    }
    entries.push({
      id: e.id.trim(),
      name: e.name.trim(),
      url: e.url,
      type: e.type as Site['type'],
      ext: e.ext,
      note: e.note,
      enabled: typeof e.enabled === 'boolean' ? e.enabled : undefined,
    })
  }
  return { entries, dropped }
}

/** SourcePack live 校验。 */
export function sanitizeLiveEntries(raw: unknown): { entries: LivePackEntry[], dropped: number } {
  if (!Array.isArray(raw)) return { entries: [], dropped: 0 }
  const entries: LivePackEntry[] = []
  let dropped = 0
  for (const item of raw) {
    const e = item as Partial<LivePackEntry>
    if (!e
      || typeof e.id !== 'string' || !e.id.trim()
      || typeof e.name !== 'string' || !e.name.trim()
      || typeof e.url !== 'string' || !/^https?:\/\//i.test(e.url)) {
      dropped++
      continue
    }
    entries.push({ id: e.id.trim(), name: e.name.trim(), url: e.url, type: 'remote', epgUrl: e.epgUrl, note: e.note })
  }
  return { entries, dropped }
}
