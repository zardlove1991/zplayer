// service worker：聚合搜索编排 + adapter 宿主 + 集数解析（resolve-play）+ 自动选优（takeover Port）。
// SW 是临时的（~30s 无活动被杀）——按 chrome-extensions skill 规则 #7，状态不进全局变量，
// 每次搜索/解析从 chrome.storage 现读源列表。跨源并发语义：每源 20 条 / 逐源 5s 死线
// （超时只丢该源、保留其余源已完成结果——对齐 desktop 批次 B，2026-10-25 真爱奇艺页复现
// 旧「整体超时全弃」语义在 32 真源下清零快源结果）/ capabilities.search 门控 / 单源失败静默空。
//
// resolve-play 解析链与 desktop usePlaybackSource::resolvePlaybackSource 同源：
// DIRECT 直通 → adapter.getPlayUrl → resolveMediaFromPlayPage（shared，播放页抓流兜底）。
//
// takeover（批3）：自动选优走 chrome.runtime.connect Port 流式回传进度（候选 k/N）——
// 降级链逐候选试 detail→集数对齐→解析，首个成功开播；全失败如实回带分数候选列表供手动换源。
import { createAdapter, resolveMediaFromPlayPage } from '@zplayer/shared/video'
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
import { isBackgroundRequest, CONTEXT_MENU_IDS } from '../shared/messages'
import { DIRECT_MEDIA_URL, episodeNumberFromName, parseEpisodeCompound } from '../shared/episodes'
import { enabledSites, loadSites } from '../shared/sites'
import { syncDesktopSites, relayPlaybackToDesktop, pushCollectionToDesktop, fetchContinueWatch } from '../shared/desktop-sync'
import { collectCollectionPayload, markCollectionPushed, scheduleCollectionPush } from '../shared/watch-state'
import { createProgressiveSearch } from './progressive-search'

installExtensionHttp()

const PER_SOURCE_LIMIT = 20
/** 逐源死线（对齐 desktop 批次 B 语义）：超时只丢该源、保留其余源已完成的结果。
 *  搜索是廉价探针，5s 内答不上的 CMS 端点对「接管秒开」没有价值（detail/resolve 各有
 *  自己的超时不受此限）；配合 mergeSites 的端点去重把首次接管压回 ~5s（2026-10-25）。 */
const PER_SOURCE_TIMEOUT_MS = 5000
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
  const timers: ReturnType<typeof setTimeout>[] = []
  // 逐源死线 race：慢源被击落只损失自己（timedOut 标记），快源结果全部保留
  const results = await Promise.all(sites.map(s => Promise.race([
    searchOne(s, kw),
    new Promise<SearchHit[]>((resolve) => {
      timers.push(setTimeout(() => {
        timedOut = true
        resolve([])
      }, PER_SOURCE_TIMEOUT_MS))
    }),
  ])))
  for (const t of timers) clearTimeout(t)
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
      else if (req.type === 'sync-desktop-sites') {
        // 一键同步桌面源（options 页与接管空态共用）；必须在 resolve-play 兜底 else 之前
        const r = await syncDesktopSites()
        sendResponse({ ok: true, kind: 'sync-desktop-sites', count: r.count, skipped: r.skipped, syncedAt: r.syncedAt })
      }
      else if (req.type === 'open-options') {
        // content script 无 chrome.runtime.openOptionsPage，SW 代开
        await chrome.runtime.openOptionsPage()
        sendResponse({ ok: true, kind: 'open-options' })
      }
      else if (req.type === 'sync-collection-push') {
        // 收藏/观看记录推送：content/扩展页无法直连本机桥（CORS），SW fetch 豁免代发。
        // 无脏数据或桌面端未运行时如实返回，脏标记保留由调用方择机重试。
        const payload = await collectCollectionPayload()
        if (!payload) {
          sendResponse({ ok: true, kind: 'sync-collection-push', pushed: false })
          return
        }
        const pushed = await pushCollectionToDesktop(payload)
        if (pushed) await markCollectionPushed()
        sendResponse({ ok: true, kind: 'sync-collection-push', pushed })
      }
      else if (req.type === 'relay-desktop-play') {
        // 桌面端接力：源桥 HTTP 直连优先（无原生确认框），未运行回落协议冷启动
        const r = await relayPlaybackToDesktop(req.url, req.name)
        sendResponse(r.via === 'error'
          ? { ok: false, error: r.message }
          : { ok: true, kind: 'relay-desktop-play', via: r.via })
      }
      else if (req.type === 'fetch-continue-watch') {
        // 拉桌面在播条目（popup 反向接力）；桥不可达回空列表（调用方隐藏卡片）
        const items = await fetchContinueWatch()
        sendResponse({ ok: true, kind: 'fetch-continue-watch', items: items ?? [] })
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

// ---------- 右键菜单快捷入口 ----------
// SW 随时被杀，contextMenus.create 重复注册会抛错——整段 try/catch 幂等（每次 SW 冷启重跑）。
try {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_IDS.searchSelection,
      title: '用 zplayer 搜索「%s」',
      contexts: ['selection'],
    })
    chrome.contextMenus.create({
      id: CONTEXT_MENU_IDS.takeoverPage,
      title: '接管此页面的播放器',
      contexts: ['page', 'video', 'frame'],
    })
  })
}
catch { /* 已注册（SW 复活）/ API 不可用——非致命 */ }

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || tab.id == null || tab.id < 0) return
  const tabId = tab.id
  if (info.menuItemId === CONTEXT_MENU_IDS.searchSelection) {
    const kw = String(info.selectionText || '').trim().slice(0, 60)
    if (!kw) return
    // 选区搜索：词经 session storage 接力，openPopup 拉起 popup 自动搜
    chrome.storage.session.set({ 'zplayer:pending-search': kw })
      .then(() => chrome.action.openPopup?.())
      .catch(() => { /* openPopup 不可用（少数版本）——用户点工具栏图标时词仍在 */ })
  }
  else if (info.menuItemId === CONTEXT_MENU_IDS.takeoverPage) {
    // 与浮条「接管播放」同链路：content script 的 takeover 处理器自己判识别态
    chrome.tabs.sendMessage(tabId, { type: 'takeover' }).catch(() => {
      // 无 content script（chrome:// 页/扩展页）——静默
    })
  }
})

async function autoSelect(port: chrome.runtime.Port, req: TakeoverRequest): Promise<void> {
  const keyword = (req.keyword || '').trim()
  if (!keyword) {
    post(port, { type: 'done', ok: false, error: '识别结果为空，无法接管', candidates: [] })
    return
  }

  const sites = enabledSites(await loadSites())
  const ps = createProgressiveSearch(sites, keyword, {
    deadlineMs: PER_SOURCE_TIMEOUT_MS,
    searchOne,
    onCandidates: cands => post(port, { type: 'candidates', candidates: [...cands] }),
  })

  // 尝试循环：firstViable 后按分数开试（takeNext 与 waitForNew 同步相邻，无丢信号窗口）
  await ps.firstViable()
  const tried = new Set<string>()
  let chosen: ScoredCandidate | null = null
  let result: Awaited<ReturnType<typeof resolvePlay>> | null = null
  while (!result) {
    const cand = ps.takeNext(tried)
    if (!cand) {
      if (ps.searchOver) break
      await ps.waitForNew()
      continue
    }
    if (tried.size >= TAKEOVER_MAX_CANDIDATES) break
    tried.add(`${cand.siteId}|${cand.videoId}`)
    const remaining = ps.candidates.filter(c => !tried.has(`${c.siteId}|${c.videoId}`)).length
    post(port, { type: 'progress', tried: tried.size, total: tried.size + remaining, siteName: cand.siteName })
    try {
      const r = await resolvePlay(cand.siteId, cand.videoId, undefined, req.episode)
      result = r
      chosen = cand
    }
    catch {
      // 该候选不可用（详情挂/无集/解析失败）——降级下一个，不中断
    }
  }
  ps.destroy()

  if (result && chosen) {
    post(port, {
      type: 'done',
      ok: true,
      url: result.url,
      name: result.name,
      episodes: result.episodes,
      currentIndex: result.currentIndex,
      resolvedVia: result.resolvedVia,
      chosen,
      candidates: [...ps.candidates],
    })
    return
  }

  const why = ps.timedOut && !ps.hitCount
    ? '部分源超时且没有可用结果（可重试）。'
    : ps.timedOut
      ? '部分源超时（已用其余源的可用结果，可重试）。'
      : !ps.hitCount
        ? '源里没有这部内容，或还没有配置源。可点「同步桌面源」从桌面端一键拉取。'
        : !ps.candidates.length
          ? `搜到 ${ps.hitCount} 条结果但没有标题匹配的（0 分候选全部过滤）。`
          : `已试 ${tried.size} 个候选都不可用（详情失败或无集）。可手动从候选列表选择。`
  post(port, { type: 'done', ok: false, error: why, candidates: [...ps.candidates] })
}
