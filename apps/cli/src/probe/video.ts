// apps/cli/src/probe/video.ts
// video 域探针（spec §7.2）：L0 可达 → L1 分类 → L2 自洽搜索+详情 → L3 播放地址。
// capabilities 是唯一判据（缺能力 = skipped，不靠 try/catch 猜）；
// 特判簇：t4-drpys 无本地网关 skipped / emby 凭据不可达 skipped / bilibili 钳 L1 且失败降级。
import {
  createAdapter, describeHttpError, filterRelevantResults, isSearchRelevant, resolveMediaFromPlayPage,
} from '@zplayer/shared/cli-kit'
import type { CmsCategory, CmsVideoList, ICmsAdapter, Site } from '@zplayer/shared/cli-kit'
import { boundedFetch, httpProbe } from '../platform/node-fetch-client'
import { parseEpisodeCompound } from './episode'
import { applyStrictMobile, judgeVideo } from './judge'
import type { ProbeStatus } from './judge'
import type { ProbeScheduler } from './scheduler'
import { hostOf, isCleartext } from './url'

export interface VideoProbeOptions {
  depth: 0 | 1 | 2 | 3
  samples: number
  strictMobile: boolean
  includeDisabled: boolean
  /** 单请求超时（--timeout）：L0 采样 / L3 播放探测 / 播放页兜底共用 */
  timeoutMs: number
}

export interface VideoObservation {
  entity: 'source'
  domain: 'video'
  sourceId: string
  name: string
  type: string
  status: ProbeStatus
  reason?: string
  cleartext: boolean
  disabled?: boolean
  latencyMs: number
  checkedAt: string
  depth: number
  samples: number
  checks: {
    categories?: { ok: boolean | null, count?: number, reason?: string }
    search?: { ok: boolean | null, probeName?: string, hits?: number, selfHit?: boolean }
    detail?: { ok: boolean | null, playUrlCount?: number, lineCount?: number }
    play?: { ok: boolean | null, reason?: string }
  }
  error?: string | null
}

const HTML_CT_RE = /text\/html/i
const DIRECT_MEDIA_RE = /\.(?:m3u8|mpd|mp4|flv|mkv|webm)(?:[?#]|$)/i

export async function probeVideoSource(site: Site, opts: VideoProbeOptions, scheduler: ProbeScheduler): Promise<VideoObservation> {
  const base: VideoObservation = {
    entity: 'source',
    domain: 'video',
    sourceId: site.id,
    name: site.name,
    type: site.type,
    status: 'fail',
    cleartext: isCleartext(site.url),
    latencyMs: 0,
    checkedAt: new Date().toISOString(),
    depth: opts.depth,
    samples: opts.samples,
    checks: {},
    error: null,
  }
  if (opts.includeDisabled && site.enabled === false) base.disabled = true

  // 特判簇（spec §7.2 表格）：能力/凭据边界先于任何网络请求
  if (site.type === 't4-drpys') return { ...base, status: 'skipped', reason: 'local-gateway-required' }
  if (site.type === 'emby') return { ...base, status: 'skipped', reason: 'credentials-required' }
  // bilibili：只发 1 次请求防风控 → 钳到 L1；失败一律 degraded（judge 后强制降级）
  const depth: 0 | 1 | 2 | 3 = site.type === 'bilibili' ? Math.min(opts.depth, 1) as 0 | 1 : opts.depth

  const started = Date.now()
  // L0：samples 次取中位（AbortSignal.timeout 已在 httpProbe 内）
  const latencies: number[] = []
  let l0Error: string | undefined
  let l0Status: number | undefined
  for (let i = 0; i < Math.max(1, opts.samples); i++) {
    try {
      const r = await scheduler.withRetry(hostOf(site.url), () => httpProbe(site.url, { timeoutMs: opts.timeoutMs }))
      latencies.push(r.latencyMs)
      l0Status = r.status
    }
    catch (err) {
      l0Error = err instanceof Error ? err.message : String(err)
      break
    }
  }
  latencies.sort((a, b) => a - b)
  const latencyMs = latencies.length ? latencies[Math.floor(latencies.length / 2)] : 0

  let adapter: ICmsAdapter
  try {
    adapter = createAdapter(site)
  }
  catch (err) {
    // createAdapter 抛（如 emby 缺 serverId）= 源配置不完整，如实记 fail
    return { ...base, status: 'fail', error: err instanceof Error ? err.message : String(err), latencyMs }
  }

  const caps = adapter.capabilities
  const facts: Parameters<typeof judgeVideo>[0] = {
    depth,
    l0Error,
    l0Status,
    capabilities: { categories: caps.categories, search: caps.search, detail: caps.detail, playUrl: caps.playUrl },
  }

  let categories: CmsCategory[] = []
  if (depth >= 1) {
    if (!caps.categories || !adapter.getCategories) {
      facts.capabilities!.categories = false
    }
    else {
      try {
        categories = await scheduler.withRetry(hostOf(site.url), () => adapter.getCategories!())
        facts.categories = { count: categories.length }
      }
      catch (err) {
        facts.categories = { error: describeHttpError(err) }
      }
    }
  }

  if (depth >= 2 && facts.categories?.count) {
    // 能力「声明了」但方法不在 = 能力不可用，同样置 false（judgeVideo 判 skipped）。
    // 只认 caps 声明的话，caps.search=true 而方法缺失会落进「无事实 = ok」的绿色误报。
    if (!caps.search || !adapter.search) facts.capabilities!.search = false
    if (!caps.detail || !adapter.getVideoDetail || !adapter.getVideoList) facts.capabilities!.detail = false
    if (facts.capabilities!.search !== false && facts.capabilities!.detail !== false) {
      // L2 全程共用一次 getVideoList：搜索锚点与详情锚点必须同源，
      // 重复请求既多一次往返，两次列表刷新还会让锚点错位
      let anchorList: CmsVideoList | undefined
      try {
        // 锚点必须取非空分类：不少源的首个分类就是空列表（如 ffzy 电影片 total=0，
        // 后面分类上千条）。只认 categories[0] 会把健康源误判成 search-error。
        // 最多扫 10 个分类（空目录源不必无限试），取首个非空的作为锚点。
        // 10 的依据：无尽资源前 5 个分类全空、第 6 个才有内容（实测 2026-10-28）。
        for (const cat of categories.slice(0, 10)) {
          const list = await scheduler.withRetry(hostOf(site.url), () => adapter.getVideoList!(cat.id, 1))
          if (list.list.length) {
            anchorList = list
            break
          }
          anchorList ??= list
        }
        const first = anchorList?.list[0]
        if (!first?.name) {
          facts.search = { error: 'no-anchor' }
        }
        else {
          // 自洽搜索（spec §7.2）：用源自己的第一条内容标题搜它自己，必须能搜回来；
          // 口径复用 shared 的 search-relevance（App 跨源搜索/换源同款）
          const hits = await scheduler.withRetry(hostOf(site.url), () => adapter.search!(first.name, 1))
          const relevant = filterRelevantResults(hits.list, first.name)
          const selfHit = relevant.some(v => isSearchRelevant(v.name ?? '', first.name))
          facts.search = { probeName: first.name, hits: hits.list.length, selfHit }
        }
      }
      catch (err) {
        facts.search = { error: describeHttpError(err) }
      }

      if (!facts.search?.error && anchorList) {
        try {
          const first = anchorList.list[0]
          if (first) {
            const detail = await scheduler.withRetry(hostOf(site.url), () => adapter.getVideoDetail!(first.id))
            facts.detail = { playUrlCount: detail.playUrls?.length ?? 0, lineCount: detail.playFlags?.length ?? 0 }
            if (depth >= 3) facts.play = await probePlay(detail, adapter, scheduler, opts.timeoutMs)
          }
        }
        catch (err) {
          facts.detail = { error: describeHttpError(err) }
        }
      }
    }
  }

  let verdict = judgeVideo(facts)
  if (site.type === 'bilibili' && verdict.status === 'fail') verdict = { status: 'degraded', reason: verdict.reason }
  if (opts.strictMobile) verdict = applyStrictMobile(verdict, base.cleartext)
  // depth 记实际执行档位：bilibili 被钳到 L1 时如实反映，不回显用户原始 --deep
  // error 记第一条失败原因：reason 只是机器分类（network-error / http-error / no-categories），看不出
  // 具体是超时、403、还是地址被门禁拒绝；L0 拿到非 2xx 而后续步骤没有更具体的原因时，回 HTTP 状态码
  const error = l0Error ?? facts.categories?.error ?? facts.search?.error ?? facts.detail?.error ?? facts.play?.error
    ?? (l0Status !== undefined && (l0Status < 200 || l0Status >= 300) ? `HTTP ${l0Status}` : null)
  return { ...base, status: verdict.status, reason: verdict.reason, latencyMs, checks: buildChecks(facts), depth, error }
}

/**
 * L3（spec §7.2 两处易错点）：playUrls 是「线路×剧集」复合串（第N集$url），
 * 必须先 parseEpisodeCompound 拆（App Player.vue 同口径）再经 getPlayUrl 解析；
 * 解析不出回退 resolveMediaFromPlayPage；探测请求带 CmsPlayUrl.header 防 CDN 403。
 */
async function probePlay(
  detail: { playFlags: string[], playUrls: string[][] },
  adapter: ICmsAdapter,
  scheduler: ProbeScheduler,
  timeoutMs: number,
): Promise<{ ok?: boolean, status?: number, error?: string }> {
  const raw = detail.playUrls?.[0]?.[0]
  if (!raw) return { ok: false, error: 'no-play-url' }
  const parsed = parseEpisodeCompound(raw)
  let target = parsed.url
  let header: Record<string, string> | undefined
  if (adapter.capabilities.playUrl && adapter.getPlayUrl && !DIRECT_MEDIA_RE.test(parsed.url)) {
    try {
      const resolved = await scheduler.withRetry(hostOf(parsed.url), () => adapter.getPlayUrl!(detail.playFlags[0] ?? '', parsed.url))
      if (resolved.length) {
        target = resolved[0]!.url
        header = resolved[0]!.header
      }
    }
    catch {
      /* 解析失败回退原地址（App 同款：维持原地址走既有路径） */
    }
  }
  if (!DIRECT_MEDIA_RE.test(target)) {
    // 播放页整包读进内存：走带响应体上限的 fetch（MCP 进程才有上限，CLI 下就是全局 fetch）
    const viaPage = await resolveMediaFromPlayPage(parsed.url, { timeoutMs, fetchImpl: boundedFetch() })
    if (viaPage) {
      target = viaPage
      header = undefined
    }
  }
  try {
    const r = await scheduler.withRetry(hostOf(target), () => httpProbe(target, { headers: header, timeoutMs }))
    const ok = r.status >= 200 && r.status < 300
      && (r.contentType ? !HTML_CT_RE.test(r.contentType) : true)
    return { ok, status: r.status }
  }
  catch (err) {
    return { ok: false, error: describeHttpError(err) }
  }
}

function buildChecks(facts: Parameters<typeof judgeVideo>[0]): VideoObservation['checks'] {
  const checks: VideoObservation['checks'] = {}
  if (facts.depth >= 1) {
    // capability-not-declared 路径 facts.categories 为 undefined：ok 记 null（未探），
    // 与 search/detail 的 null 口径一致，不给 skipped 源挂绿色 checks
    checks.categories = {
      ok: facts.categories ? (facts.categories.error ? false : true) : null,
      count: facts.categories?.count,
      reason: facts.categories?.error,
    }
  }
  if (facts.depth >= 2) {
    checks.search = {
      ok: facts.search?.error ? false : (facts.search?.selfHit ?? null),
      probeName: facts.search?.probeName,
      hits: facts.search?.hits,
      selfHit: facts.search?.selfHit,
    }
    checks.detail = {
      ok: facts.detail?.error ? false : (facts.detail?.playUrlCount != null ? true : null),
      playUrlCount: facts.detail?.playUrlCount,
      lineCount: facts.detail?.lineCount,
    }
  }
  if (facts.depth >= 3) {
    checks.play = { ok: facts.play?.ok ?? null, reason: facts.play?.error }
  }
  return checks
}
