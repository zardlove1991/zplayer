// service worker：聚合搜索编排 + adapter 宿主 + 集数解析（resolve-play）+ 自动选优（takeover Port）。
// SW 是临时的（~30s 无活动被杀）——按 chrome-extensions skill 规则 #7，状态不进全局变量，
// 每次搜索/解析从 chrome.storage 现读源列表。跨源并发语义照抄 desktop useFilm().crossSourceSearch：
// 每源 20 条 / 整体 8s 超时（超时丢弃部分结果，确定性语义）/ capabilities.search 门控 / 单源失败静默空。
//
// resolve-play 解析链与 desktop usePlaybackSource::resolvePlaybackSource 同源：
// DIRECT 直通 → adapter.getPlayUrl → resolveMediaFromPlayPage（shared，播放页抓流兜底）。
//
// takeover（批3）：自动选优走 chrome.runtime.connect Port 流式回传进度（候选 k/N）——
// 降级链逐候选试 detail→集数对齐→解析，首个成功开播；全失败如实回带分数候选列表供手动换源。
import { createAdapter, resolveMediaFromPlayPage, scoreVideoMatch } from '@zplayer/shared/video'
import { bytesToBase64 } from '@zplayer/shared/core'
import { installExtensionHttp } from '../shared/http'
import type {
  BackgroundRequest,
  BackgroundResponse,
  RelayFetchResponse,
  ResolvePlayEpisode,
  ScoredCandidate,
  SearchHit,
  TakeoverPortMessage,
  TakeoverRequest,
} from '../shared/messages'
import { isBackgroundRequest } from '../shared/messages'
import { DIRECT_MEDIA_URL, episodeNumberFromName, parseEpisodeCompound } from '../shared/episodes'
import { enabledSites, loadSites } from '../shared/sites'

installExtensionHttp()

const PER_SOURCE_LIMIT = 20
const SEARCH_TIMEOUT_MS = 8000
/** 自动选优最多尝试的候选数（按分数降序取前 N——全量试完太慢，8 个覆盖绝大多数场景） */
const TAKEOVER_MAX_CANDIDATES = 8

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

/** 集数下标对齐：集名里的集号 == 目标集号；对不上回退 0（调用方钳制） */
function alignEpisodeIndex(episodes: ResolvePlayEpisode[], episodeNumber?: number): number {
  if (!episodeNumber || episodeNumber <= 0) return 0
  for (let i = 0; i < episodes.length; i++) {
    if (episodeNumberFromName(episodes[i].name) === episodeNumber) return i
  }
  return 0
}

/**
 * 解析到可播地址：detail → 集列表（复合串拆解）→ 集对齐 → 直链判定链。
 * episodeIndex 为显式下标（选集网格点击）；episodeNumber 为集号对齐（识别出的「第N集」）。
 * 下标优先；都缺省第 1 集。多 playFlag 取第 0 个（换源面板可扩）。
 */
async function resolvePlay(siteId: string, videoId: string, episodeIndex?: number, episodeNumber?: number) {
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
  const idx = Math.min(
    episodeIndex !== undefined ? episodeIndex : alignEpisodeIndex(episodes, episodeNumber),
    episodes.length - 1,
  )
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
    url,
    name: detail?.name || '',
    episodes,
    currentIndex: idx,
    resolvedVia,
  }
}

/**
 * relay-fetch 流转发（P0-1 CORS 修复，spec docs/EXT-CORS-STREAM-RELAY-SPEC.md §3.2）：
 * content script 的 hls.js 拉流请求转发到 SW fetch（host_permissions 豁免 CORS/mixed content）。
 * 段可能较大（数 MB），超时宽于 API 的 12s；非 2xx 原样上抛保留 hls.js 自身重试语义。
 */
async function relayFetch(url: string, responseType: 'text' | 'arraybuffer'): Promise<RelayFetchResponse> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    let resp: Response
    try {
      resp = await fetch(url, { signal: controller.signal })
    }
    catch (err) {
      // SW fetch 无用户 abort 面，AbortError ≡ 20s 超时；原始文本保留给 loader 侧诊断
      const raw = err instanceof Error ? err.message : String(err)
      return { ok: false, status: 0, error: raw || 'fetch failed' }
    }
    if (!resp.ok) {
      return { ok: false, status: resp.status, error: `HTTP ${resp.status}` }
    }
    // MV3 消息通道 JSON 序列化：ArrayBuffer 直接回传会被化成 {}，段数据以 base64 过通道
    const data = responseType === 'text'
      ? await resp.text()
      : bytesToBase64(new Uint8Array(await resp.arrayBuffer()))
    return { ok: true, status: resp.status, data }
  }
  finally {
    clearTimeout(timer)
  }
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: BackgroundResponse | RelayFetchResponse) => void) => {
  if (!isBackgroundRequest(msg)) return
  const req = msg as BackgroundRequest
  ;(async () => {
    try {
      if (req.type === 'search') {
        const { hits, sourceCount, timedOut } = await crossSearch(req.keyword)
        sendResponse({ ok: true, hits, sourceCount, timedOut })
      }
      else if (req.type === 'relay-fetch') {
        sendResponse(await relayFetch(req.url, req.responseType))
      }
      else {
        const r = await resolvePlay(req.siteId, req.videoId, req.episodeIndex, req.episodeNumber)
        sendResponse({ ok: true, kind: 'resolve-play', ...r })
      }
    }
    catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  })()
  return true // 异步 sendResponse，保活消息通道
})

// ---------- takeover Port：自动选优 + 降级链（流式进度） ----------
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'takeover') return
  port.onMessage.addListener((req: TakeoverRequest) => {
    ;(async () => {
      try {
        await autoSelect(port, req)
      }
      catch (err) {
        post(port, { type: 'done', ok: false, error: err instanceof Error ? err.message : String(err), candidates: [] })
      }
    })()
  })
})

function post(port: chrome.runtime.Port, msg: TakeoverPortMessage): void {
  try {
    port.postMessage(msg)
  }
  catch { /* 对端已断开（用户提前关覆盖层）——静默 */ }
}

async function autoSelect(port: chrome.runtime.Port, req: TakeoverRequest): Promise<void> {
  const keyword = (req.keyword || '').trim()
  if (!keyword) {
    post(port, { type: 'done', ok: false, error: '识别结果为空，无法接管', candidates: [] })
    return
  }

  const { hits, timedOut } = await crossSearch(keyword)
  // 打分过滤 0 分、按分数降序、每站每片去重（语义照抄 useSourceSwitch().searchAlternatives）
  const seen = new Set<string>()
  const candidates: ScoredCandidate[] = hits
    .filter(h => h.video?.name)
    .map(h => ({
      siteId: h.siteId,
      siteName: h.siteName,
      videoId: h.video.id,
      videoName: h.video.name,
      year: h.video.year,
      last: h.video.last,
      score: scoreVideoMatch(keyword, h.video as any),
    }))
    .filter(c => c.score > 0)
    .filter((c) => {
      const key = `${c.siteId}|${c.videoId}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => b.score - a.score)

  post(port, { type: 'candidates', candidates })

  const trying = candidates.slice(0, TAKEOVER_MAX_CANDIDATES)
  for (let i = 0; i < trying.length; i++) {
    const cand = trying[i]
    post(port, { type: 'progress', tried: i + 1, total: trying.length, siteName: cand.siteName })
    try {
      const r = await resolvePlay(cand.siteId, cand.videoId, undefined, req.episode)
      post(port, {
        type: 'done',
        ok: true,
        url: r.url,
        name: r.name,
        episodes: r.episodes,
        currentIndex: r.currentIndex,
        resolvedVia: r.resolvedVia,
        chosen: cand,
        candidates,
      })
      return
    }
    catch {
      // 该候选不可用（详情挂/无集/解析失败）——降级下一个，不中断
    }
  }

  const why = timedOut
    ? '搜索整体超时（最慢源拖死，可重试）。'
    : !hits.length
      ? '源里没有这部内容。试试在源管理里加源，或换个关键词。'
      : !candidates.length
        ? `搜到 ${hits.length} 条结果但没有标题匹配的（0 分候选全部过滤）。`
        : `已试 ${trying.length} 个候选都不可用（详情失败或无集）。可手动从候选列表选择。`
  post(port, { type: 'done', ok: false, error: why, candidates })
}
