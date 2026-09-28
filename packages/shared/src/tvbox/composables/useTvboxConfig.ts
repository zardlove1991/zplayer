// packages/shared/src/tvbox/composables/useTvboxConfig.ts
// 订阅同步编排：拉取 → 解析 → 映射 → 落 site/iptv 两个现有 store（importSites /
// importSources 都是按 id upsert，重复同步天然幂等）。
// 同步语义 v1：只增改不删——配置里消失的源保留在本机，避免误删用户数据。
import { useIptvStore } from '../../live/stores/iptv'
import { useSiteStore } from '../../video/stores/site'
import { fetchTvboxConfig } from '../client'
import { mapLivesToSources, mapSiteToSite, parseTvboxConfig } from '../parse'
import { useTvboxStore } from '../stores/tvbox'
import type { IptvSource, Site, TvboxSkippedEntry, TvboxSubscription, TvboxSyncResult } from '../types'

export function useTvboxConfig() {
  const tvboxStore = useTvboxStore()
  const siteStore = useSiteStore()
  const iptvStore = useIptvStore()
  const inFlight = new Map<string, Promise<TvboxSyncResult>>()

  /**
   * 同步一个订阅：拉取 → 解析 → 映射 → 落 site/iptv 两个现有 store（importSites /
   * importSources 都是按 id upsert，重复同步天然幂等）。
   * 同步语义 v1：只增改不删——配置里消失的源保留在本机，避免误删用户数据。
   *
   * @param opts.drpyGatewayUrl 本地引擎网关地址（含 drpy_token，desktop 在同步前经
   *   zplayer:drpy:ensure 获取；undefined 时 drpy 源跳过并标注——纯函数 mapper 无
   *   Electron 依赖，由调用方负责网关就绪）
   */
  function syncSubscription(
    sub: TvboxSubscription,
    opts: { drpyGatewayUrl?: string } = {},
  ): Promise<TvboxSyncResult> {
    const existing = inFlight.get(sub.id)
    if (existing) return existing
    const promise = doSync(sub, opts.drpyGatewayUrl || '').finally(() => {
      inFlight.delete(sub.id)
    })
    inFlight.set(sub.id, promise)
    return promise
  }

  async function doSync(sub: TvboxSubscription, drpyGatewayUrl: string): Promise<TvboxSyncResult> {
    const text = await fetchTvboxConfig(sub.url)
    const parsed = parseTvboxConfig(text, sub.url)
    if (parsed.kind === 'multi') {
      throw new Error('该地址是多仓配置，请展开选择子配置后再添加')
    }

    const skipped: TvboxSkippedEntry[] = []
    const sites: Site[] = []
    if (sub.importSites) {
      for (const rawSite of parsed.sites) {
        const mapped = mapSiteToSite(rawSite, sub.id, sub.url, drpyGatewayUrl)
        if (mapped.ok) sites.push(mapped.site)
        else skipped.push({ key: mapped.key, name: mapped.name, reason: mapped.reason })
      }
    }

    let lives: IptvSource[] = []
    if (sub.importLives) {
      const mappedLives = mapLivesToSources(parsed.lives, sub.id, sub.url)
      lives = mappedLives.sources
      skipped.push(...mappedLives.skipped)
    }

    // importSites/importSources 都是 incoming-wins：重同步前把用户手动停用过的源
    // 的 enabled 保留下来，否则每次同步都会把停用源复活回 true
    const sitesResult = siteStore.importSites(sites.map((s) => {
      const existing = siteStore.sites.find(x => x.id === s.id)
      return existing?.enabled === false ? { ...s, enabled: false } : s
    }))
    const livesResult = iptvStore.importSources(lives.map((src) => {
      const existing = iptvStore.sources.find(x => x.id === src.id)
      return existing?.enabled === false ? { ...src, enabled: false } : src
    }))
    const result: TvboxSyncResult = {
      sitesAdded: sitesResult.added,
      sitesUpdated: sitesResult.updated,
      livesAdded: livesResult.added,
      livesUpdated: livesResult.updated,
      skipped,
      syncedAt: Date.now(),
    }
    tvboxStore.markSynced(sub.id, result)
    return result
  }

  /**
   * 清理某订阅导入的全部点播/直播源（id 按 tvbox_<订阅id>_ 前缀命名空间隔离，
   * 不会误伤手动添加或其他订阅的源）。同步只增改不删；映射规则收紧后
   * （如 drpy 源改为跳过）已导入的旧源需要用它手动清掉。
   */
  function cleanupSubscription(sub: TvboxSubscription): { sites: number; lives: number } {
    const sitePrefix = `tvbox_${sub.id}_`
    const livePrefix = `tvbox_${sub.id}_live_`
    let sites = 0
    let lives = 0
    for (const s of [...siteStore.sites]) {
      if (s.id.startsWith(sitePrefix)) {
        siteStore.removeSite(s.id)
        sites++
      }
    }
    for (const src of [...iptvStore.sources]) {
      if (src.id.startsWith(livePrefix)) {
        iptvStore.removeSource(src.id)
        lives++
      }
    }
    return { sites, lives }
  }

  return { syncSubscription, cleanupSubscription }
}
