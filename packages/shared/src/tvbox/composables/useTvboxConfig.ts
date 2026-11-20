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

    // enabled 保留语义已下沉到 importSites/importSources 的 preserveDisabled 选项：
    // 重同步不复活用户手动停用过的源（其余导入方仍 incoming-wins）。
    const sitesResult = siteStore.importSites(sites, { preserveDisabled: true })
    const livesResult = iptvStore.importSources(lives, { preserveDisabled: true })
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
   * 统计某订阅当前实际导入的源数量（删除/清理确认弹窗预览用）。
   * 前缀口径与 cleanupSubscription 同源——按真实库存计数，而非 lastResult
   * 的历史新增数（多次同步/手动删源后 lastResult 会失真）。
   */
  function countSubscriptionSources(sub: TvboxSubscription): { sites: number; lives: number } {
    const sitePrefix = `tvbox_${sub.id}_`
    const livePrefix = `tvbox_${sub.id}_live_`
    let sites = 0
    let lives = 0
    for (const s of siteStore.sites) {
      if (s.id.startsWith(sitePrefix)) sites++
    }
    for (const src of iptvStore.sources) {
      if (src.id.startsWith(livePrefix)) lives++
    }
    return { sites, lives }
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

  return { syncSubscription, cleanupSubscription, countSubscriptionSources }
}
