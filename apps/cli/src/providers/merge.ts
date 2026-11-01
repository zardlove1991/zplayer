// apps/cli/src/providers/merge.ts
// 合并去重（spec §6.5，纯函数）。优先级 = packs 传入顺序（调用方按 webdav > subscription > builtin）。
// video 去重键 = type + normalizeUrl(url)；live 去重键 = normalizeUrl(url)（订阅地址，不看 id）。
// 冲突不静默：同键不同 name → 记 conflicts；id 撞但 url 不同 → 两条都留，低优先级 id 加后缀。
import type { IptvSource, Site } from '@zplayer/shared/cli-kit'
import type { LivePackEntry, ProviderId, SitePackEntry, SourcePack } from './types'

export interface ConflictRecord {
  domain: 'video' | 'live'
  key: string
  kept: ProviderId
  dropped: ProviderId
  detail: string
}

export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url)
    const defaultPort = (u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')
    return `${u.protocol}//${u.hostname.toLowerCase()}${defaultPort ? '' : u.port ? `:${u.port}` : ''}${u.pathname.replace(/\/+$/, '')}${u.search}`
  }
  catch {
    return url.trim()
  }
}

interface WithProvider<T> {
  providerId: ProviderId
  value: T
}

export function mergePacks(
  packs: Array<{ id: ProviderId, pack: SourcePack }>,
): { video: Site[], live: IptvSource[], conflicts: ConflictRecord[] } {
  const conflicts: ConflictRecord[] = []
  const video = new Map<string, WithProvider<Site>>()
  const usedVideoIds = new Set<string>()
  const live = new Map<string, WithProvider<IptvSource>>()
  const usedLiveIds = new Set<string>()

  for (const { id: providerId, pack } of packs) {
    for (const entry of pack.domains.video ?? []) {
      mergeVideoEntry(providerId, entry)
    }
    for (const entry of pack.domains.live ?? []) {
      mergeLiveEntry(providerId, entry)
    }
  }

  return {
    video: [...video.values()].map(v => v.value),
    live: [...live.values()].map(v => v.value),
    conflicts,
  }

  function mergeVideoEntry(providerId: ProviderId, entry: SitePackEntry): void {
    const key = `${entry.type}|${normalizeUrl(entry.url)}`
    const existing = video.get(key)
    if (existing) {
      if (existing.value.name !== entry.name) {
        conflicts.push({
          domain: 'video',
          key,
          kept: existing.providerId,
          dropped: providerId,
          detail: `name: ${existing.value.name} ≠ ${entry.name}`,
        })
      }
      return
    }
    let siteId = entry.id
    if (usedVideoIds.has(siteId)) siteId = `${siteId}@${providerId}`
    usedVideoIds.add(siteId)
    video.set(key, {
      providerId,
      value: {
        id: siteId,
        name: entry.name,
        url: entry.url,
        type: entry.type,
        enabled: entry.enabled ?? true,
        ext: entry.ext as Site['ext'],
        updatedAt: Date.now(),
      },
    })
  }

  function mergeLiveEntry(providerId: ProviderId, entry: LivePackEntry): void {
    const key = normalizeUrl(entry.url)
    const existing = live.get(key)
    if (existing) {
      if (existing.value.name !== entry.name) {
        conflicts.push({
          domain: 'live',
          key,
          kept: existing.providerId,
          dropped: providerId,
          detail: `name: ${existing.value.name} ≠ ${entry.name}`,
        })
      }
      return
    }
    let liveId = entry.id
    if (usedLiveIds.has(liveId)) liveId = `${liveId}@${providerId}`
    usedLiveIds.add(liveId)
    live.set(key, {
      providerId,
      value: {
        // id 撞名与 video 同守卫（最终 id 入集合）：不同 provider 产出不同 URL 但同 id 时都保留，低优先级 id 加后缀
        id: liveId,
        name: entry.name,
        url: entry.url,
        type: 'remote',
        enabled: true,
        epgUrl: entry.epgUrl,
      },
    })
  }
}
