// service worker：聚合搜索编排 + adapter 宿主 + 集数解析（resolve-play）。
// SW 是临时的（~30s 无活动被杀）——按 chrome-extensions skill 规则 #7，状态不进全局变量，
// 每次搜索/解析从 chrome.storage 现读源列表。跨源并发语义照抄 desktop useFilm().crossSourceSearch：
// 每源 20 条 / 整体 8s 超时（超时丢弃部分结果，确定性语义）/ capabilities.search 门控 / 单源失败静默空。
//
// resolve-play 解析链与 desktop usePlaybackSource::resolvePlaybackSource 同源：
// DIRECT 直通 → adapter.getPlayUrl → resolveMediaFromPlayPage（shared，播放页抓流兜底）。
import { createAdapter, resolveMediaFromPlayPage } from '@zplayer/shared/video'
import { installExtensionHttp } from '../shared/http'
import type { BackgroundRequest, BackgroundResponse, ResolvePlayEpisode, SearchHit } from '../shared/messages'
import { isBackgroundRequest } from '../shared/messages'
import { DIRECT_MEDIA_URL, parseEpisodeCompound } from '../shared/episodes'
import { enabledSites, loadSites } from '../shared/sites'

installExtensionHttp()

const PER_SOURCE_LIMIT = 20
const SEARCH_TIMEOUT_MS = 8000

async function searchOne(site: { id: string, name: string, url: string, type: string, ext?: unknown }, keyword: string): Promise<SearchHit[]> {
  try {
    const adapter = createAdapter(site as any)
    if (!adapter?.capabilities?.search || !adapter.search) return []
    const res = await adapter.search(keyword, 1)
    return (res?.list || []).slice(0, PER_SOURCE_LIMIT).map(v => ({
      siteId: site.id,
      siteName: site.name,
      video: { id: v.id, name: v.name, pic: v.pic, year: v.year, last: v.last },
    }))
  }
  catch {
    return []
  }
}

async function crossSearch(keyword: string): Promise<{ hits: SearchHit[], sourceCount: number, timedOut: boolean }> {
  const kw = keyword.trim()
  if (!kw) return { hits: [], sourceCount: 0, timedOut: false }
  const sites = enabledSites(await loadSites())

  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const results = await Promise.race([
    Promise.all(sites.map(s => searchOne(s, kw))),
    new Promise<SearchHit[][]>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        resolve(sites.map(() => [] as SearchHit[]))
      }, SEARCH_TIMEOUT_MS)
    }),
  ])
  if (timer) clearTimeout(timer)
  return { hits: results.flat(), sourceCount: sites.length, timedOut }
}

/**
 * 解析到可播地址：detail → 集列表（复合串拆解）→ 指定集 → 直链判定链。
 * episodeIndex 为 0 基下标；缺省第 1 集。多 playFlag 取第 0 个（批2 简化，批3 换源面板可扩）。
 */
async function resolvePlay(siteId: string, videoId: string, episodeIndex?: number) {
  const site = (await loadSites()).find(s => s.id === siteId)
  if (!site) throw new Error('源不存在或已删除')
  const adapter = createAdapter(site as any)
  if (!adapter?.capabilities?.detail || !adapter.getVideoDetail) throw new Error('该源不支持详情')

  const detail = await adapter.getVideoDetail(videoId)
  const playUrls = detail?.playUrls?.[0] || []
  if (!playUrls.length) throw new Error('该内容没有可播放的集')

  const episodes: ResolvePlayEpisode[] = playUrls.map((raw, i) => {
    const { name, url } = parseEpisodeCompound(raw, i)
    return { name, rawUrl: url }
  })
  const idx = Math.min(Math.max(episodeIndex ?? 0, 0), episodes.length - 1)
  const chosen = episodes[idx]

  // 解析链（与 desktop resolvePlaybackSource 同口径）
  let url = chosen.rawUrl
  let resolvedVia: 'direct' | 'playUrl' | 'playPage' | 'raw' = 'raw'
  if (DIRECT_MEDIA_URL.test(url)) {
    resolvedVia = 'direct'
  }
  else {
    if (adapter.capabilities.playUrl && adapter.getPlayUrl) {
      const results = await adapter.getPlayUrl(detail.playFlags?.[0] || '', url)
      url = results.find(item => item.url)?.url || ''
    }
    if (!url) throw new Error('播放地址解析失败')
    if (DIRECT_MEDIA_URL.test(url)) {
      resolvedVia = 'playUrl'
    }
    else {
      // jisu 系「播放页」形态：抓页提取真实流；提取不到维持原地址（调用方按 HLS 尝试）
      const resolved = await resolveMediaFromPlayPage(url)
      if (resolved) {
        url = resolved
        resolvedVia = 'playPage'
      }
    }
  }

  return {
    ok: true as const,
    kind: 'resolve-play' as const,
    url,
    name: detail?.name || '',
    episodes,
    currentIndex: idx,
    resolvedVia,
  }
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: BackgroundResponse) => void) => {
  if (!isBackgroundRequest(msg)) return
  const req = msg as BackgroundRequest
  ;(async () => {
    try {
      if (req.type === 'search') {
        const { hits, sourceCount, timedOut } = await crossSearch(req.keyword)
        sendResponse({ ok: true, hits, sourceCount, timedOut })
      }
      else {
        sendResponse(await resolvePlay(req.siteId, req.videoId, req.episodeIndex))
      }
    }
    catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  })()
  return true // 异步 sendResponse，保活消息通道
})
