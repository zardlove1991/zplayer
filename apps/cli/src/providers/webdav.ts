// apps/cli/src/providers/webdav.ts
// App 同步快照 zplayer-sync.json → video 域（spec §6.4）。解密复用 shared
// decryptRemoteContent（明文直通 / v1 直接 / v2 gzip 三态，手工判定分支不必手写）。
// 已知限制（spec §13.2 决策）：SYNC_DOMAINS 无 iptv 域，live 恒空 + notes 明示。
import { decryptRemoteContent } from '@zplayer/shared/cli-kit'
import { NodeFetchHttpClient } from '../platform/node-fetch-client'
import type { ProviderLoadResult, SitePackEntry, SourcePack, SourceProvider } from './types'
import { ProviderError } from './types'

const SYNC_FILENAME = 'zplayer-sync.json' // = shared/sync/transport.ts::SYNC_FILENAME（不在 cli-kit 白名单，登记孪生）
const SITE_TYPES = ['t0', 't1', 't3-alist', 't3-appys-v2', 't4-drpys', 't4-drpyjs0', 't4-catvod', 'bilibili', 'emby']

export interface WebdavProviderConfig {
  endpoint: string
  remotePath: string
  username?: string
  password?: string
  syncPassword?: string
}

function snapshotUrl(cfg: WebdavProviderConfig): string {
  const join0 = (a: string, b: string) => (a.endsWith('/') ? `${a}${b.replace(/^\/+/, '')}` : `${a}/${b.replace(/^\/+/, '')}`)
  return join0(join0(cfg.endpoint, cfg.remotePath), SYNC_FILENAME)
}

export function createWebdavProvider(cfg: WebdavProviderConfig): SourceProvider {
  return {
    id: 'webdav',
    async load(opts): Promise<ProviderLoadResult> {
      const url = snapshotUrl(cfg)
      const client = new NodeFetchHttpClient()
      const headers: Record<string, string> = {}
      if (cfg.username) {
        headers.Authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.password ?? ''}`).toString('base64')}`
      }
      const res = await client.request<string>({ url, method: 'GET', headers, timeout: opts.timeoutMs, responseType: 'text' })
        .catch((err) => { throw new ProviderError('webdav', `快照下载失败：${err instanceof Error ? err.message : err}`) })
      if (res.statusCode === 401) throw new ProviderError('webdav', '快照下载失败：HTTP 401（用户名/密码错误）')
      if (res.statusCode === 404) throw new ProviderError('webdav', `快照不存在：HTTP 404（${SYNC_FILENAME} 未上传过？）`)
      if (res.statusCode < 200 || res.statusCode >= 300) throw new ProviderError('webdav', `快照下载失败：HTTP ${res.statusCode}`)

      const raw = typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
      let plain: string
      try {
        plain = await decryptRemoteContent(cfg.syncPassword, raw)
      }
      catch (err) {
        throw new ProviderError('webdav', `快照解密失败：${err instanceof Error ? err.message : err}`)
      }
      let snapshot: any
      try {
        snapshot = JSON.parse(plain)
      }
      catch (err) {
        throw new ProviderError('webdav', `快照不是合法 JSON：${err instanceof Error ? err.message : err}`)
      }

      const rawSites: any[] = Array.isArray(snapshot?.stores?.site?.sites) ? snapshot.stores.site.sites : []
      const video: SitePackEntry[] = []
      for (const s of rawSites) {
        if (!s
          || typeof s.id !== 'string' || !s.id
          || typeof s.name !== 'string' || !s.name
          || typeof s.url !== 'string' || !s.url
          || !(SITE_TYPES as string[]).includes(String(s.type))) continue
        video.push({ id: s.id, name: s.name, url: s.url, type: s.type, ext: s.ext, enabled: s.enabled !== false })
      }
      const pack: SourcePack = {
        schemaVersion: 1,
        packVersion: `sync-${new Date(Number(snapshot?.exportedAt) || Date.now()).toISOString()}`,
        generatedAt: new Date().toISOString(),
        domains: { video, live: [] },
      }
      return {
        pack,
        notes: [
          '直播源不在同步快照内（SYNC_DOMAINS 无 iptv 域，见 spec §13.2）',
          `快照 video 源 ${video.length} 个（脏条目 ${rawSites.length - video.length} 个丢弃）`,
        ],
      }
    },
  }
}
