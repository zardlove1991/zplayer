// packages/shared/src/video/adapters/emby.ts
// Emby/Jellyfin 个人媒体服务器适配器（type: 'emby'，2026-09-29 M1）。
// 模型映射：getCategories=媒体库 Views、getVideoList=Items 分页、
// getVideoDetail=Item(+Series 季集组装)、getPlayUrl=PlaybackInfo DirectStream 直链。
// 凭据经 ext.serverId 从 emby store 读取（spec：2026-09-29-emby-client-design.md §2）。
import { cleanDesc } from '@zplayer/shared/core'
import { fullCmsCapabilities, normalizeScore } from './types'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'
import {
  embyImageUrl, embyStreamUrl, fetchEpisodes, fetchItemById, fetchItems, fetchPlaybackInfo, fetchSeasons, fetchViews,
} from '../../emby/client'
import { useEmbyStore } from '../../emby/stores/emby'
import { beginEmbyPlayback } from '../../emby/progress'
import type { EmbyItem } from '../../emby/types'

const PAGE_SIZE = 50

export class EmbyAdapter implements ICmsAdapter {
  readonly capabilities = fullCmsCapabilities()
  private serverId: string

  constructor(url: string, options?: { ext?: any }) {
    const ext = typeof options?.ext === 'object' && options.ext !== null ? options.ext : {}
    this.serverId = String(ext.serverId ?? '')
    if (!this.serverId) throw new Error('emby 源缺少 serverId（ext.serverId）')
  }

  private server() {
    const server = useEmbyStore().servers.find(s => s.id === this.serverId)
    if (!server) throw new Error('Emby 服务器不存在（已被移除？）')
    if (!server.accessToken || !server.userId) {
      throw new Error('Emby 服务器未登录或登录已失效，请到 设置→Emby 重新登录')
    }
    return server
  }

  /** 媒体库 Views → 分类 */
  async getCategories(): Promise<CmsCategory[]> {
    const server = this.server()
    const views = await fetchViews(server, server.userId!)
    return views.Items
      .map(v => ({ id: String(v.Id ?? ''), name: String(v.Name ?? '').trim() }))
      .filter(c => c.id && c.name)
  }

  /** 媒体库条目分页（Movies+Series 混排，按名排序） */
  async getVideoList(tid: string, page: number): Promise<CmsVideoList> {
    const server = this.server()
    const result = await fetchItems(server, server.userId!, {
      parentId: tid,
      includeItemTypes: 'Movie,Series',
      recursive: true,
      sortBy: 'SortName',
      startIndex: (Math.max(1, page) - 1) * PAGE_SIZE,
      limit: PAGE_SIZE,
      fields: 'ProductionYear,Overview,UserData',
    })
    return {
      page: Math.max(1, page),
      pageCount: Math.max(1, Math.ceil(result.TotalRecordCount / PAGE_SIZE)),
      total: result.TotalRecordCount,
      list: result.Items.map(item => this.itemToVideo(result.Items, item)),
    }
  }

  async getVideoDetail(id: string): Promise<CmsVideoDetail> {
    const server = this.server()
    const item = await fetchItemById(server, server.userId!, id)
    if (!item?.Id) throw new Error('Video not found')

    if (String(item.Type) === 'Series') {
      // Series：季 → playFlags；每季的集 → playUrls（CMS url 形态 `第N集$episodeId`）
      const seasons = await fetchSeasons(server, server.userId!, id)
      const playFlags: string[] = []
      const playUrls: string[][] = []
      for (const season of seasons) {
        const seasonId = String(season.Id ?? '')
        const seasonName = String(season.Name ?? '').trim() || `季${season.IndexNumber ?? playFlags.length + 1}`
        const episodes = await fetchEpisodes(server, server.userId!, id, seasonId)
        playFlags.push(seasonName)
        // 名称里的 $ 会腐蚀 CMS `名称$集id` 约定（Detail 按 $ split 取 id）——替换掉
        playUrls.push(episodes.map(ep => `${String(ep.Name ?? '集').replace(/\$/g, ' ')}$${ep.Id}`))
      }
      return this.itemToDetail(item, playFlags, playUrls)
    }

    // Movie（及其它单条类型）：单线路单集（名称 strip $，同上）
    return this.itemToDetail(item, ['正片'], [[`${String(item.Name ?? '正片').replace(/\$/g, ' ')}$${item.Id}`]])
  }

  /** PlaybackInfo → DirectStream 直链（v1 不做转码） */
  async getPlayUrl(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]> {
    const server = this.server()
    const itemId = playUrl.includes('$') ? playUrl.split('$').pop()! : playUrl
    const info = await fetchPlaybackInfo(server, server.userId!, itemId)
    const source = info.MediaSources?.[0]
    if (!source?.Id) throw new Error('该媒体无可用播放源（服务器未返回 MediaSources）')
    if (source.TranscodingUrl) {
      throw new Error('该媒体需要服务器转码，当前版本暂不支持（仅直连）')
    }
    // 起播回报会话：Player 进度收口经 embyReportProgress/endEmbyPlayback 上报服务端
    beginEmbyPlayback(this.serverId, itemId, info.PlaySessionId)
    return [{ url: embyStreamUrl(server, itemId, String(source.Id)), header: {} }]
  }

  async search(keyword: string, page: number): Promise<CmsVideoList> {
    const server = this.server()
    const result = await fetchItems(server, server.userId!, {
      searchTerm: keyword,
      includeItemTypes: 'Movie,Series',
      recursive: true,
      sortBy: 'SortName',
      startIndex: (Math.max(1, page) - 1) * PAGE_SIZE,
      limit: PAGE_SIZE,
      fields: 'ProductionYear,Overview,UserData',
    })
    return {
      page: Math.max(1, page),
      pageCount: Math.max(1, Math.ceil(result.TotalRecordCount / PAGE_SIZE)),
      total: result.TotalRecordCount,
      list: result.Items.map(item => this.itemToVideo(result.Items, item)),
    }
  }

  // ─── 模型映射 ───

  private itemToVideo(_siblings: EmbyItem[], item: EmbyItem) {
    const server = this.server()
    const rating = item.CommunityRating != null ? ` ${normalizeScore(item.CommunityRating)}分` : ''
    return {
      id: String(item.Id ?? ''),
      name: String(item.Name ?? ''),
      pic: embyImageUrl(server.baseUrl, String(item.Id ?? '')),
      year: item.ProductionYear != null ? String(item.ProductionYear) : '',
      last: [item.UserData?.Played ? '已看' : '', rating].filter(Boolean).join(' · '),
      updateTime: undefined,
      score: normalizeScore(item.CommunityRating),
    }
  }

  private itemToDetail(item: EmbyItem, playFlags: string[], playUrls: string[][]): CmsVideoDetail {
    const server = this.server()
    const rating = normalizeScore(item.CommunityRating)
    return {
      id: String(item.Id ?? ''),
      name: String(item.Name ?? ''),
      pic: embyImageUrl(server.baseUrl, String(item.Id ?? '')),
      type: String(item.Type ?? ''),
      year: item.ProductionYear != null ? String(item.ProductionYear) : '',
      area: '',
      actor: '',
      director: '',
      desc: cleanDesc(item.Overview ?? ''),
      last: item.ProductionYear != null ? String(item.ProductionYear) : '',
      score: rating,
      doubanScore: undefined,
      doubanId: undefined,
      originName: '',
      playFlags,
      playUrls,
    }
  }
}
