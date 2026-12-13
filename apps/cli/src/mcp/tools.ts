// apps/cli/src/mcp/tools.ts
// MCP 工具的定义与实现（不依赖 SDK，可直接单测）；server.ts 只做 SDK 适配。
// 三条铁律：
//   1) 出参（含错误文本）一律过 redactDeep / safeString——工具返回的每个字节都会进模型上下文，
//      而观测里的 reason / error 带上游控制的 URL 与标题；
//   2) 每次调用压在调用级截止内（runWithDeadline）：到点或客户端取消立即中止在途请求；
//   3) 入参 URL 先过地址门禁预检（明确回「地址被拒绝」），传输层门禁兜住后续每一跳。
// 「源挂了」是探测结论（不置 isError）；只有调用本身失败（入参非法 / 地址被拒 / 被取消）才是 error。
import { BUILTIN_MUSIC_SOURCES, createAdapter, crossSourceSearch, scoreVideoMatch, type CrossSearchHit, type SourceSearchOutcome } from '@zplayer/shared/cli-kit'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { IptvSource, Site } from '@zplayer/shared/cli-kit'
import { z } from 'zod'
import { collectObservations } from '../core/collect-observations'
import { CancelledError, DeadlineError, runWithDeadline } from '../core/deadline'
import { readPlaybackProgress, readWatchlist, upsertWatchlist } from '../config/store'
import { putHandles, resolveSourceHandle } from '../core/handles'
import { catchupProgram, channelGuide, findChannels, hasChannel } from '../core/live-find'
import { searchComics } from '../core/comic-find'
import { searchMusic } from '../core/music-find'
import { searchNovel } from '../core/novel-find'
import { resolveSiteList } from '../core/site-list'
import { groupTitles } from '../core/title-groups'
import { redactDeep, safeString } from '../core/safe-output'
import { connectAssistant } from '../platform/assistant-client'
import { checkUrl } from '../platform/host-gate'
import type { HostCheck } from '../platform/host-gate'
import { probeLiveSource } from '../probe/live'
import type { LiveSourceObservation } from '../probe/live'
import { ProbeScheduler } from '../probe/scheduler'
import { hostOf } from '../probe/url'
import { probeVideoSource } from '../probe/video'
import type { VideoObservation } from '../probe/video'
import { mergePacks } from '../providers/merge'
import { createSubscriptionProvider } from '../providers/subscription'
import { SITE_TYPES } from '../providers/types'

/** 客户端的默认超时普遍是 30s，单次调用必须在此之前返回 */
export const MAX_TIMEOUT_SECONDS = 25
export const DEFAULT_TIMEOUT_SECONDS = MAX_TIMEOUT_SECONDS
/** 同时进行的工具调用上限：每次调用内部已并发 4–8，再叠加就是对上游的压测 */
export const MAX_PARALLEL_CALLS = 2
const SUBSCRIPTION_PAGE_DEFAULT = 20
const SUBSCRIPTION_PAGE_MAX = 50
const ISSUES_MAX = 30
const FAILED_CHANNELS_MAX = 20

export interface ToolOutcome {
  /** true = 调用本身失败（入参非法 / 地址被拒 / 被取消 / 内部错误） */
  isError?: boolean
  data: Record<string, unknown>
  /** 给模型看的摘要（已脱敏），进 content.text */
  text: string
}

export interface ToolContext {
  /** MCP 客户端的取消信号（notifications/cancelled） */
  signal?: AbortSignal
}

/** 注册表里的条目：入参 schema 与处理函数在定义处成对校验，之后按擦除类型存放。 */
export interface ToolDef {
  name: string
  title: string
  description: string
  inputSchema: z.ZodObject<z.ZodRawShape>
  handler: (args: any, ctx: ToolContext) => Promise<ToolOutcome>
  /** 少数工具有副作用（play_locally 起进程 / 开浏览器），标注必须如实 */
  annotations?: Record<string, boolean>
}

/** 定义工具：S 把 inputSchema 的输出类型绑到 handler 的入参（写错字段名在编译期就报）。 */
function tool<S extends z.ZodObject<z.ZodRawShape>>(def: {
  name: string
  title: string
  description: string
  inputSchema: S
  handler: (args: z.output<S>, ctx: ToolContext) => Promise<ToolOutcome>
  annotations?: Record<string, boolean>
}): ToolDef {
  return { ...def, handler: def.handler as ToolDef['handler'] }
}

// ---------------------------------------------------------------------------
// 出参收口
// ---------------------------------------------------------------------------

function finish(data: Record<string, unknown>, text: string): ToolOutcome {
  return { data: redactDeep(data), text: safeString(text, 1000) }
}

/**
 * 本机播放链接的专用出参出口：token 是 share-server 发给用户点击的本机能力凭证，
 * 不是上游凭据——地址由本机子进程生成，并被 startPlayerProcess 校验为 127.0.0.1 的 /watch 页。
 * 只对这个明确点名的字段绕过查询串抹除，其余字段仍走完整 redactDeep。
 */
export function finishWithLocalLink(data: Record<string, unknown>, text: string, url: string): ToolOutcome {
  const out = finish(data, text)
  return { ...out, data: { ...out.data, url } }
}

function failure(message: string, data: Record<string, unknown> = {}): ToolOutcome {
  const text = safeString(message, 500)
  return { isError: true, data: redactDeep({ ...data, message: text }), text }
}

function cancelled(): ToolOutcome {
  return { isError: true, data: { cancelled: true }, text: '调用已被客户端取消' }
}

/** 预检或传输层门禁拒绝：带明确原因与 CLI 指引，不让模型看到含糊的「fetch failed」 */
function blocked(check: Extract<HostCheck, { ok: false }>, url: string): ToolOutcome {
  return failure(check.message, { blocked: true, kind: check.kind, host: hostOf(url) })
}

function budgetMs(seconds: number | undefined): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return DEFAULT_TIMEOUT_SECONDS * 1000
  return Math.min(Math.max(seconds, 1), MAX_TIMEOUT_SECONDS) * 1000
}

/** 截止 / 取消的统一收尾：截止 = 「没探完」的正常结论；取消 = error；其余异常原样抛给 callTool 兜底 */
function onAbort(err: unknown, partial: Record<string, unknown>, text: string): ToolOutcome {
  if (err instanceof DeadlineError) return finish({ ...partial, timedOut: true }, `${text}（${MAX_TIMEOUT_SECONDS} 秒内没有探完：源响应太慢或网络不通，未得出结论）`)
  if (err instanceof CancelledError) return cancelled()
  throw err
}

function describeSkip(reason?: string): string {
  if (reason === 'local-gateway-required') return 'drpy 引擎源需要本机网关，MCP 无法探测'
  if (reason === 'credentials-required') return 'Emby 源需要登录凭据，凭据只在 App / CLI 本机，MCP 无法探测'
  if (reason === 'capability-not-declared') return '该源类型没有声明这项能力'
  return reason ?? '未知原因'
}

/** 多个源都撞 fake-ip 时给一句总结提示（逐条 error 里已有完整指引，这里只是让模型一眼看到） */
function fakeIpHint(issues: Array<{ error?: unknown }>): string {
  const withError = issues.filter(i => typeof i.error === 'string')
  return withError.length >= 2 && withError.every(i => (i.error as string).includes('fake-ip'))
    ? '；所有域名都被解析成 fake-ip 地址，请给 zplayer-mcp 加启动参数 --dns'
    : ''
}

// ---------------------------------------------------------------------------
// probe_video_source
// ---------------------------------------------------------------------------

const videoInput = z.object({
  url: z.string().trim().min(1).max(2048).describe('视频源的 CMS 接口地址（如 https://example.com/api.php/provide/vod）'),
  type: z.enum(SITE_TYPES).default('t1').describe('接口类型，默认 t1（MacCMS 10）。emby / t4-drpys 依赖本机凭据或网关，必然返回 skipped'),
  name: z.string().trim().min(1).max(100).optional().describe('源名称，只用于回显'),
  deep: z.boolean().default(false).describe('true = 再验证播放地址（多一两类请求，更慢）；默认只验到详情'),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}，超出按上限）`),
})

function videoText(host: string, obs: VideoObservation): string {
  const head = `视频源 ${host}（${obs.type}）`
  if (obs.status === 'ok') return `${head}可用，延迟 ${obs.latencyMs}ms${obs.checks.play?.ok ? '，播放地址可访问' : ''}`
  if (obs.status === 'skipped') return `${head}未探测：${describeSkip(obs.reason)}`
  return `${head}${obs.status === 'degraded' ? '部分可用' : '不可用'}：${obs.reason ?? ''}${obs.error ? `（${obs.error}）` : ''}`
}

async function probeVideo(args: z.output<typeof videoInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const pre = checkUrl(args.url)
  if (!pre.ok) return blocked(pre, args.url)
  const budget = budgetMs(args.timeoutSeconds)
  const site: Site = { id: 'mcp:video', name: args.name ?? pre.host, url: args.url, type: args.type, enabled: true }
  const started = Date.now()
  const partial = { host: pre.host, type: args.type, status: 'fail', reason: 'timeout' }
  try {
    const obs = await runWithDeadline(budget, () => probeVideoSource(site, {
      depth: args.deep ? 3 : 2,
      samples: 1,
      strictMobile: false,
      includeDisabled: false,
      // 单源工具的单请求超时 = 整个调用预算：一次请求慢就让它用满预算，到点由调用级截止收口成
      // timedOut——比 10s 就掐断再报成 parse-error 准确。订阅体检要探很多源，那边单请求钳 10s。
      timeoutMs: budget,
    }, new ProbeScheduler({ concurrency: 4, retries: 0 })), ctx)
    return finish({
      host: pre.host,
      type: args.type,
      status: obs.status,
      reason: obs.reason ?? null,
      latencyMs: obs.latencyMs,
      cleartext: obs.cleartext,
      checks: obs.checks,
      error: obs.error ?? null,
      timedOut: false,
      elapsedMs: Date.now() - started,
    }, videoText(pre.host, obs))
  }
  catch (err) {
    return onAbort(err, { ...partial, timedOut: true }, `视频源 ${pre.host}（${args.type}）：未探完（reason=timeout）`)
  }
}

// ---------------------------------------------------------------------------
// probe_live_source
// ---------------------------------------------------------------------------

const liveInput = z.object({
  url: z.string().trim().min(1).max(2048).describe('直播清单地址（m3u 或 txt）'),
  name: z.string().trim().min(1).max(100).optional().describe('源名称，只用于回显'),
  channelSample: z.number().int().min(1).max(20).default(5).describe('抽样探活的频道数（1–20，默认 5）'),
  checkChannels: z.boolean().default(true).describe('false = 只拉取并解析清单，不探活频道'),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}，超出按上限）`),
})

async function probeLive(args: z.output<typeof liveInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const pre = checkUrl(args.url)
  if (!pre.ok) return blocked(pre, args.url)
  const budget = budgetMs(args.timeoutSeconds)
  const source: IptvSource = { id: 'mcp:live', name: args.name ?? pre.host, url: args.url, type: 'remote', enabled: true }
  const started = Date.now()
  const partial = { host: pre.host, status: 'fail', reason: 'timeout' }
  try {
    const obs = await runWithDeadline(budget, () => probeLiveSource(source, {
      channelSample: args.channelSample,
      timeoutMs: budget,
      probeChannels: args.checkChannels,
    }, new ProbeScheduler({ concurrency: 4, retries: 0 })), ctx)
    const failed = obs.channels.filter(c => c.status === 'fail')
    const stats = obs.channelStats
    const verdict = obs.status === 'ok'
      ? '可用'
      : obs.status === 'degraded'
        ? '部分频道不可用'
        : obs.status === 'skipped' ? '未探测' : '不可用'
    const probed = (stats.ok ?? 0) + (stats.fail ?? 0)
    const failedText = failed.slice(0, 5).map(c => `${c.channelName}（${c.error ?? '探活失败'}）`).join('；')
    return finish({
      host: pre.host,
      status: obs.status,
      reason: obs.reason ?? null,
      latencyMs: obs.latencyMs,
      cleartext: obs.cleartext,
      channelStats: stats,
      failedChannels: failed.slice(0, FAILED_CHANNELS_MAX).map(c => ({ name: c.channelName, route: c.routeIndex + 1, error: c.error ?? null })),
      failedTruncated: failed.length > FAILED_CHANNELS_MAX,
      error: obs.error ?? null,
      timedOut: false,
      elapsedMs: Date.now() - started,
    }, `直播源 ${pre.host}：${verdict}${obs.reason ? `（${obs.reason}）` : ''}；清单 ${stats.total} 个频道，探活 ${probed} 个，通过 ${stats.ok ?? 0} 个`
      + (obs.error ? `；${obs.error}` : '')
      + (failedText ? `；失败频道：${failedText}` : ''))
  }
  catch (err) {
    return onAbort(err, { ...partial, timedOut: true }, `直播源 ${pre.host}：未探完（reason=timeout）`)
  }
}

// ---------------------------------------------------------------------------
// check_subscription
// ---------------------------------------------------------------------------

const subscriptionInput = z.object({
  url: z.string().trim().min(1).max(2048).describe('订阅地址（TVBox 配置 / m3u / txt，自动识别）'),
  name: z.string().trim().min(1).max(100).optional().describe('订阅名称，只用于回显'),
  kind: z.enum(['auto', 'tvbox', 'm3u', 'txt']).default('auto').describe('强制按某种格式解析；默认自动识别'),
  domain: z.enum(['all', 'video', 'live']).default('all').describe('只体检视频源或直播源'),
  offset: z.number().int().min(0).default(0).describe('分页起点（第一次用 0；之后用上一次返回的 nextOffset）'),
  limit: z.number().int().min(1).max(SUBSCRIPTION_PAGE_MAX).default(SUBSCRIPTION_PAGE_DEFAULT).describe(`本页最多探测的源数（1–${SUBSCRIPTION_PAGE_MAX}）`),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}，超出按上限）`),
})

type StatusCounts = Record<'ok' | 'degraded' | 'fail' | 'skipped', number>

async function checkSubscription(args: z.output<typeof subscriptionInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const pre = checkUrl(args.url)
  if (!pre.ok) return blocked(pre, args.url)
  const budget = budgetMs(args.timeoutSeconds)
  const requestTimeout = Math.min(10_000, budget)
  const started = Date.now()
  const remaining = () => Math.max(budget - (Date.now() - started), 250)

  // 订阅沿用 CLI 的 30 分钟缓存：同一地址反复体检不重复打上游
  const provider = createSubscriptionProvider([{ id: 'mcp', name: args.name ?? pre.host, url: args.url, kind: args.kind }], { refresh: false, timeoutMs: requestTimeout })
  let notes: string[]
  let merged: ReturnType<typeof mergePacks>
  try {
    const loaded = await runWithDeadline(remaining(), () => provider.load({ refresh: false, timeoutMs: requestTimeout }), ctx)
    notes = loaded.notes
    merged = mergePacks([{ id: 'subscription', pack: loaded.pack }])
  }
  catch (err) {
    return onAbort(err, { host: pre.host, timedOut: true }, `订阅 ${pre.host}：拉取未完成（reason=timeout）`)
  }

  const video = args.domain === 'live' ? [] : merged.video
  const live = args.domain === 'video' ? [] : merged.live
  const entries: Array<{ domain: 'video' | 'live', src: Site | IptvSource }> = [
    ...video.map(src => ({ domain: 'video' as const, src: src as Site | IptvSource })),
    ...live.map(src => ({ domain: 'live' as const, src: src as Site | IptvSource })),
  ]
  const total = entries.length
  if (!total) {
    return failure(notes.length ? `订阅没有解析出任何源：${notes[0]}` : '订阅里没有任何源', { host: pre.host, total: 0, notes: notes.slice(0, 10) })
  }

  const offset = Math.min(Math.max(args.offset, 0), total - 1)
  const limit = Math.min(Math.max(args.limit, 1), SUBSCRIPTION_PAGE_MAX)
  const page = entries.slice(offset, offset + limit)
  const indexOf = new Map<unknown, number>()
  page.forEach((e, i) => indexOf.set(e.src, offset + i))
  // 每个源一探完就落账：硬截止打断时 collectObservations 的整体返回值拿不到，
  // 靠这张表保住已完成的部分，并算出下一次该从哪里继续
  const done = new Map<number, any>()
  let timedOut = false
  try {
    await runWithDeadline(remaining(), () => collectObservations(
      {
        video: page.filter(e => e.domain === 'video').map(e => e.src as Site),
        live: page.filter(e => e.domain === 'live').map(e => e.src as IptvSource),
      },
      'all',
      {
        depth: 1,
        samples: 1,
        channelSample: 3,
        includeDisabled: false,
        channels: true,
        strictMobile: false,
        timeoutMs: requestTimeout,
        concurrency: 8,
        retries: 0,
      },
      new ProbeScheduler({ concurrency: 8, retries: 0 }),
      (src, obs) => {
        const i = indexOf.get(src)
        if (i !== undefined) done.set(i, obs)
      },
    ), ctx)
  }
  catch (err) {
    if (err instanceof DeadlineError) timedOut = true
    else if (err instanceof CancelledError) return cancelled()
    else throw err
  }

  const summary: Record<'video' | 'live', StatusCounts> = { video: emptyCounts(), live: emptyCounts() }
  const issues: Array<Record<string, unknown>> = []
  for (const i of [...done.keys()].sort((a, b) => a - b)) {
    const entry = entries[i]!
    const obs = done.get(i)!
    summary[entry.domain][obs.status as keyof StatusCounts]++
    if (obs.status !== 'ok') {
      issues.push({
        domain: entry.domain,
        name: obs.name,
        host: hostOf((entry.src as Site).url),
        type: obs.type ?? 'live',
        status: obs.status,
        reason: obs.reason ?? null,
        error: obs.error ?? null,
        ...(entry.domain === 'live' && obs.channelStats ? { channelStats: obs.channelStats } : {}),
      })
    }
  }

  // 下一页起点：没探完 = 页内第一个没落账的位次；探完了 = 本页之后
  let nextOffset: number | null = null
  if (timedOut) {
    for (let i = offset; i < offset + page.length; i++) {
      if (!done.has(i)) {
        nextOffset = i
        break
      }
    }
  }
  if (nextOffset === null && offset + page.length < total) nextOffset = offset + page.length

  const truncated = issues.length > ISSUES_MAX
  const counts = (d: 'video' | 'live') => summary[d]
  const line = (d: 'video' | 'live') => `${d === 'video' ? '视频源' : '直播源'} ok ${counts(d).ok} / 降级 ${counts(d).degraded} / 失败 ${counts(d).fail} / 跳过 ${counts(d).skipped}`
  const shown = issues.slice(0, ISSUES_MAX)
  const issueText = shown.slice(0, 5).map(i => `${i.name}（${i.domain} ${i.type}）${i.status}${i.reason ? ` ${i.reason}` : ''}`).join('；')
  const data = {
    host: pre.host,
    kind: args.kind,
    domain: args.domain,
    total,
    offset,
    limit: page.length,
    probed: done.size,
    summary,
    issues: shown,
    truncated,
    notes: notes.slice(0, 10),
    nextOffset,
    timedOut,
    elapsedMs: Date.now() - started,
  }
  const text = `订阅 ${pre.host}：共 ${total} 个源，本页从 ${offset} 起探了 ${done.size} 个；${line('video')}；${line('live')}`
    + (issueText ? `；问题源：${issueText}` : '')
    + (truncated ? `（问题源共 ${issues.length} 个，只列前 ${ISSUES_MAX} 个）` : '')
    + (timedOut ? '；时间预算用完，本页没探完' : '')
    + fakeIpHint(shown as Array<{ error?: unknown }>)
    + (nextOffset !== null ? `；还有没探的，下一次用 offset=${nextOffset}` : '；已全部探完')
    + (notes.length && done.size === 0 ? `；${notes[0]}` : '')
  return finish(data, text)
}

function emptyCounts(): StatusCounts {
  return { ok: 0, degraded: 0, fail: 0, skipped: 0 }
}

// ---------------------------------------------------------------------------
// search_video（找片，Task 9）
// ---------------------------------------------------------------------------

const TITLE_PAGE_DEFAULT = 10
const TITLE_PAGE_MAX = 30

const searchVideoInput = z.object({
  keyword: z.string().trim().min(1).max(200).describe('片名 / 关键词'),
  year: z.string().trim().max(8).optional().describe('只保留这个年份的片（可选）'),
  limit: z.number().int().min(1).max(TITLE_PAGE_MAX).default(TITLE_PAGE_DEFAULT).describe(`最多返回几部片（1–${TITLE_PAGE_MAX}）`),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}，超出按上限）`),
})

/** 相对时间人话（spec §5 的 listFetchedAt），同时给毫秒值供精确客户端使用。 */
function relativeTime(ts: number | null): string | null {
  if (ts === null) return null
  const diff = Math.max(0, Date.now() - ts)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${Math.floor(diff / 86_400_000)} 天前`
}

async function searchVideo(args: z.output<typeof searchVideoInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const budget = budgetMs(args.timeoutSeconds)
  const started = Date.now()
  const remaining = () => Math.max(budget - (Date.now() - started), 250)
  const list = await resolveSiteList({ timeoutMs: Math.min(remaining(), 8000), probeTimeoutMs: 400 })

  if (!list.sites.length) {
    return finish({
      listOrigin: list.origin,
      listFetchedAt: relativeTime(list.fetchedAt),
      coverage: { sources: 0, answered: 0, timedOut: 0, skipped: list.skipped },
      titles: [],
      handoff: { search: `zplayer://search?q=${encodeURIComponent(args.keyword)}` },
      timedOut: false,
      elapsedMs: Date.now() - started,
    }, `没有可用片单（${list.origin === 'none' ? '未配置' : '全被过滤'}）：请先在桌面端添加源，或用 zplayer source add 登记订阅`)
  }

  const byId = new Map(list.sites.map(s => [s.id, s]))
  const getAdapter = (id: string) => {
    const site = byId.get(id)
    if (!site) return null
    try { return createAdapter(site) }
    catch { return null }
  }
  const partial = {
    listOrigin: list.origin,
    listFetchedAt: relativeTime(list.fetchedAt),
    coverage: { sources: list.sites.length, answered: 0, timedOut: 0, skipped: list.skipped },
    titles: [],
    handoff: { search: `zplayer://search?q=${encodeURIComponent(args.keyword)}` },
    timedOut: true,
  }

  let outcomes: SourceSearchOutcome[] = []
  let hits: CrossSearchHit[]
  try {
    hits = await runWithDeadline(remaining(), () => crossSourceSearch(args.keyword, {
      perSourceTimeoutMs: Math.min(remaining(), 10_000),
      signal: ctx.signal,
      onSummary: (s) => { outcomes = s.outcomes },
    }, { sites: list.sites, getAdapter }), ctx)
  }
  catch (err) {
    return onAbort(err, partial, `找片「${args.keyword}」：未搜完`)
  }

  if (args.year) hits = hits.filter(h => String(h.video?.year ?? '').trim() === args.year)
  const groups = groupTitles(hits, h => scoreVideoMatch(args.keyword, h.video, args.year))
    .slice(0, Math.min(args.limit, TITLE_PAGE_MAX))

  // 句柄写表：只写定位信息，不含播放地址
  putHandles(groups.flatMap(g => [
    { handle: g.handle, kind: 'title' as const, name: g.name, year: g.year },
    ...g.sources.map(s => ({
      handle: s.handle, kind: 'source' as const, name: s.siteName,
      siteId: s.siteId, siteName: s.siteName, videoId: s.videoId, year: g.year,
    })),
  ]))

  const first = groups[0]?.sources[0]
  const handoff = {
    search: `zplayer://search?q=${encodeURIComponent(args.keyword)}`,
    ...(first ? { open: `zplayer://open?id=${encodeURIComponent(first.videoId)}&site=${encodeURIComponent(first.siteId)}` } : {}),
  }
  const answered = outcomes.filter(o => o.ok).length
  const timedOutCount = outcomes.filter(o => o.timedOut).length
  const data = {
    listOrigin: list.origin,
    listFetchedAt: relativeTime(list.fetchedAt),
    listFetchedAtMs: list.fetchedAt,
    coverage: { sources: list.sites.length, answered, timedOut: timedOutCount, skipped: list.skipped },
    titles: groups,
    handoff,
    timedOut: timedOutCount > 0,
    elapsedMs: Date.now() - started,
  }
  const text = `找片「${args.keyword}」：${list.origin === 'desktop' ? '桌面端在线片单' : list.origin === 'cache' ? '本机缓存片单' : 'CLI 自配片单'}，${list.sites.length} 个源，${groups.length} 部片`
    + (timedOutCount ? `；${timedOutCount} 个源超时（不代表源挂了，可重试或缩小范围）` : '')
    + (first ? `；打开首条用 zplayer://open?id=…&site=…` : '；没找到，试试别名或去掉季数再搜')
  return finish(data, text)
}

// ---------------------------------------------------------------------------
// check_my_sources（体检已配片单，Task 9）
// ---------------------------------------------------------------------------

const mySourcesInput = z.object({
  offset: z.number().int().min(0).default(0).describe('分页起点（第一次用 0；之后用上一次返回的 nextOffset）'),
  limit: z.number().int().min(1).max(SUBSCRIPTION_PAGE_MAX).default(SUBSCRIPTION_PAGE_DEFAULT).describe(`本页最多探测的源数（1–${SUBSCRIPTION_PAGE_MAX}）`),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}，超出按上限）`),
})

async function checkMySources(args: z.output<typeof mySourcesInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const budget = budgetMs(args.timeoutSeconds)
  const started = Date.now()
  const remaining = () => Math.max(budget - (Date.now() - started), 250)
  const list = await resolveSiteList({ timeoutMs: Math.min(remaining(), 8000), probeTimeoutMs: 400 })
  if (!list.sites.length) {
    return failure(`没有可用片单（${list.origin === 'none' ? '未配置' : '全被过滤'}）`, {
      listOrigin: list.origin, listFetchedAt: relativeTime(list.fetchedAt), total: 0, skipped: list.skipped,
    })
  }

  const total = list.sites.length
  const offset = Math.min(Math.max(args.offset, 0), total - 1)
  const limit = Math.min(Math.max(args.limit, 1), SUBSCRIPTION_PAGE_MAX)
  const page = list.sites.slice(offset, offset + limit)
  const done = new Map<number, any>()
  let timedOut = false
  try {
    await runWithDeadline(remaining(), () => collectObservations(
      { video: page, live: [] },
      'video',
      {
        depth: 1,
        samples: 1,
        channelSample: 3,
        includeDisabled: false,
        channels: false,
        strictMobile: false,
        timeoutMs: Math.min(remaining(), 10_000),
        concurrency: 8,
        retries: 0,
      },
      new ProbeScheduler({ concurrency: 8, retries: 0 }),
      (src, obs) => {
        const i = page.findIndex(s => s === src)
        if (i >= 0) done.set(offset + i, obs)
      },
    ), ctx)
  }
  catch (err) {
    if (err instanceof DeadlineError) timedOut = true
    else if (err instanceof CancelledError) return cancelled()
    else throw err
  }

  const summary = emptyCounts()
  const issues: Array<Record<string, unknown>> = []
  for (const i of [...done.keys()].sort((a, b) => a - b)) {
    const src = list.sites[i]!
    const obs = done.get(i)!
    summary[obs.status as keyof StatusCounts]++
    if (obs.status !== 'ok') {
      issues.push({ name: obs.name, host: hostOf(src.url), type: obs.type ?? 'video', status: obs.status, reason: obs.reason ?? null, error: obs.error ?? null })
    }
  }
  let nextOffset: number | null = null
  if (timedOut) {
    for (let i = offset; i < offset + page.length; i++) {
      if (!done.has(i)) { nextOffset = i; break }
    }
  }
  if (nextOffset === null && offset + page.length < total) nextOffset = offset + page.length

  const shown = issues.slice(0, ISSUES_MAX)
  const data = {
    listOrigin: list.origin,
    listFetchedAt: relativeTime(list.fetchedAt),
    total,
    offset,
    limit: page.length,
    probed: done.size,
    summary,
    issues: shown,
    truncated: issues.length > ISSUES_MAX,
    nextOffset,
    timedOut,
    elapsedMs: Date.now() - started,
  }
  const text = `已配片单体检：共 ${total} 个源，本页从 ${offset} 起探了 ${done.size} 个；ok ${summary.ok} / 降级 ${summary.degraded} / 失败 ${summary.fail} / 跳过 ${summary.skipped}`
    + (timedOut ? '；时间预算用完，本页没探完' : '')
    + (nextOffset !== null ? `；下一次用 offset=${nextOffset}` : '；已全部探完')
  return finish(data, text)
}

// ---------------------------------------------------------------------------
// play_locally（本机网页播放器，Task 16）
// ---------------------------------------------------------------------------

const playLocallyInput = z.object({
  /** search_video 返回的源句柄（t1s2 形状） */
  handle: z.string().trim().regex(/^t\d+s\d+$/, '需要 search_video 返回的源句柄（如 t1s2）'),
  ep: z.number().int().min(0).max(9999).default(0).describe('集号（从 0 计，默认 0）'),
  timeoutSeconds: z.number().finite().default(20).describe(`等待播放器启动的秒数（1–${MAX_TIMEOUT_SECONDS}）`),
})

/** 找 CLI bundle：MCP 与 CLI 两个 bundle 同目录发布；源码态没有 cli.js 就明示用户。 */
function cliBundlePath(): string | null {
  const entry = process.argv[1]
  if (!entry) return null
  const candidate = join(dirname(entry), 'cli.js')
  return existsSync(candidate) ? candidate : null
}

/** 起独立的 zplayer play 子进程（MCP 退出后播放页仍能活），从 stdout 抓分享页链接。 */
function startPlayerProcess(
  cliPath: string,
  entry: { siteId: string, videoId: string, ep: number },
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      cliPath, 'play',
      '--site', entry.siteId,
      '--id', entry.videoId,
      '--ep', String(entry.ep),
      '--json',
    ], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let done = false
    const finish = (fn: () => void) => { if (!done) { done = true; fn() } }
    const timer = setTimeout(() => finish(() => reject(new Error('播放器启动超时'))), timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/watch\/[^\s"]+/)
      if (m) {
        // 防御：只接受本机 share-server 生成的 /watch 页，绝不放行子进程可能吐出的外部 URL
        try {
          const parsed = new URL(m[0])
          if (parsed.hostname !== '127.0.0.1' || !parsed.pathname.startsWith('/watch/')) return
        }
        catch { return }
        clearTimeout(timer)
        finish(() => resolve(m[0]))
      }
    })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8').slice(0, 500) })
    child.on('error', (err) => { clearTimeout(timer); finish(() => reject(err)) })
    child.on('exit', (code) => {
      clearTimeout(timer)
      finish(() => reject(new Error(`播放器进程退出（${code}）：${stderr.slice(-200)}`)))
    })
    // 父进程退出不连带杀掉播放器：子进程自成进程组
    child.unref()
  })
}

/** 用参数数组打开浏览器，不经 shell（URL 由本机服务生成，不由模型控制）。 */
function openBrowser(url: string): boolean {
  const [cmd, args] = process.platform === 'win32'
    ? ['explorer.exe', [url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]]
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
    child.on('error', () => {})
    child.unref()
    return true
  }
  catch {
    return false
  }
}

async function playLocally(args: z.output<typeof playLocallyInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const source = resolveSourceHandle(args.handle)
  if (!source?.siteId || !source.videoId) {
    return failure('句柄无效或已过期，请先调用 search_video 拿到 t1s2 形状的源句柄', { handle: args.handle })
  }
  const cliPath = cliBundlePath()
  if (!cliPath) return failure('未找到 zplayer CLI 程序（cli.js），请先安装或用 zplayer play 手动启动')

  const budget = budgetMs(args.timeoutSeconds)
  const partial = { handle: args.handle, ep: args.ep, opened: false, timedOut: true }
  let url: string
  try {
    url = await runWithDeadline(budget, () => startPlayerProcess(cliPath, {
      siteId: source.siteId!, videoId: source.videoId!, ep: args.ep,
    }, budget), ctx)
  }
  catch (err) {
    return onAbort(err, partial, `本机播放「${source.name}」第 ${args.ep + 1} 集：未启动`)
  }
  const opened = openBrowser(url)
  // 回给模型的是本机分享页链接（H5 选集页），不是媒体播放地址。
  // token 必须原样保留在链接里，否则用户点开会被 share-server 拒绝，所以走专用出口。
  return finishWithLocalLink(
    { url, opened, handle: args.handle, ep: args.ep, timedOut: false },
    `本机播放器已启动，链接见 data.url${opened ? '，已尝试打开浏览器' : '，请手动打开链接'}`,
    url,
  )
}

// ---------------------------------------------------------------------------
// 直播：find_channel / channel_guide / catchup（第 3 步）
// ---------------------------------------------------------------------------

const findChannelInput = z.object({
  name: z.string().trim().min(1).max(100).describe('频道名（支持部分匹配，如 CCTV1 / 湖南卫视）'),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}）`),
})

const channelGuideInput = z.object({
  channel: z.string().trim().regex(/^c\d+$/, '需要 find_channel 返回的频道句柄（如 c1）'),
  when: z.number().int().optional().describe('查询时刻的毫秒时间戳（缺省当前时间）'),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}）`),
})

const catchupInput = z.object({
  channel: z.string().trim().regex(/^c\d+$/, '需要 find_channel 返回的频道句柄（如 c1）'),
  program: z.string().trim().min(1).max(200).describe('节目名（支持部分匹配）'),
  when: z.number().int().optional().describe('节目所在时刻的毫秒时间戳（缺省当前时间）'),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}）`),
})

async function findChannelTool(args: z.output<typeof findChannelInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const budget = budgetMs(args.timeoutSeconds)
  const started = Date.now()
  try {
    const result = await runWithDeadline(budget, () => findChannels(args.name), ctx)
    return finish({
      channels: result.channels,
      totalSources: result.totalSources,
      timedOut: false,
      elapsedMs: Date.now() - started,
    }, `找台「${args.name}」：${result.channels.length} 个匹配频道（来自 ${result.totalSources} 个直播源）`)
  }
  catch (err) {
    return onAbort(err, { channels: [], totalSources: 0, timedOut: true }, `找台「${args.name}」：未搜完`)
  }
}

async function channelGuideTool(args: z.output<typeof channelGuideInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const budget = budgetMs(args.timeoutSeconds)
  try {
    const result = await runWithDeadline(budget, () => channelGuide(args.channel, args.when ?? Date.now()), ctx)
    if (!result) return failure('频道句柄无效或已过期，请先调用 find_channel', { channel: args.channel })
    return finish({
      channel: result.channel,
      programs: result.programs,
      timedOut: false,
    }, `${result.channel}：前后 6 小时 ${result.programs.length} 个节目`)
  }
  catch (err) {
    return onAbort(err, { channel: args.channel, programs: [], timedOut: true }, `节目单 ${args.channel}：未取到`)
  }
}

async function catchupTool(args: z.output<typeof catchupInput>, ctx: ToolContext): Promise<ToolOutcome> {
  if (!hasChannel(args.channel)) return failure('频道句柄无效或已过期，请先调用 find_channel', { channel: args.channel })
  const budget = budgetMs(args.timeoutSeconds)
  try {
    const result = await runWithDeadline(budget, () => catchupProgram(args.channel, args.program, args.when ?? Date.now()), ctx)
    if (!result) return failure('该频道不支持回看，或未找到对应节目（只有源声明了 catchup 模板才能回看）', { channel: args.channel })
    return finish({
      ...result,
      timedOut: false,
    }, `${result.title}：可用 zplayer://play?url=… 回看（仅声明回看模板的源有效）`)
  }
  catch (err) {
    return onAbort(err, { channel: args.channel, timedOut: true }, `回看 ${args.channel}：未取到`)
  }
}

// ---------------------------------------------------------------------------
// 追更与接着看（第 5 步）：track_title 是唯一带写入性质的工具
// ---------------------------------------------------------------------------

const trackTitleInput = z.object({
  /** search_video 返回的源句柄（t1s2），定位到片 + 源 */
  handle: z.string().trim().regex(/^t\d+s\d+$/, '需要 search_video 返回的源句柄（如 t1s2）'),
  name: z.string().trim().min(1).max(200).optional().describe('片名（可选，默认用句柄关联的源名）'),
})

const checkUpdatesInput = z.object({
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}）`),
})

const continueWatchingInput = z.object({})

async function trackTitleTool(args: z.output<typeof trackTitleInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const source = resolveSourceHandle(args.handle)
  if (!source?.siteId || !source.videoId) {
    return failure('句柄无效或已过期，请先调用 search_video', { handle: args.handle })
  }
  const entry = upsertWatchlist({
    siteId: source.siteId!,
    videoId: source.videoId!,
    name: args.name ?? source.name,
    lastEpisodes: 0,
  })
  return finish({
    tracked: true,
    siteId: entry.siteId,
    videoId: entry.videoId,
    name: entry.name,
  }, `已加入追更：${entry.name}（后续用 check_updates 查更新）`)
}

async function checkUpdatesTool(args: z.output<typeof checkUpdatesInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const budget = budgetMs(args.timeoutSeconds)
  const tracked = readWatchlist()
  if (!tracked.length) return finish({ updates: [], total: 0 }, '追更清单为空；用 track_title 添加，且只在用户明确要求时添加')
  const list = await resolveSiteList({ timeoutMs: Math.min(budget, 8000) })
  const byId = new Map(list.sites.map(s => [s.id, s]))
  const updates: Array<Record<string, unknown>> = []
  try {
    await runWithDeadline(budget, async () => {
      for (const entry of tracked) {
        const site = byId.get(entry.siteId)
        if (!site) continue
        try {
          const adapter = createAdapter(site)
          const detail = await adapter.getVideoDetail?.(entry.videoId)
          const episodes = Math.max(...(detail?.playUrls ?? []).map(u => u.length), 0)
          if (episodes > entry.lastEpisodes) {
            updates.push({ name: entry.name, siteId: entry.siteId, videoId: entry.videoId, episodes, previous: entry.lastEpisodes })
            upsertWatchlist({ ...entry, lastEpisodes: episodes })
          }
        }
        catch { /* 单个源失败不影响其它条目 */ }
      }
    }, ctx)
  }
  catch (err) {
    return onAbort(err, { updates, total: tracked.length, timedOut: true }, `追更检查：未查完（已查 ${updates.length} 条）`)
  }
  return finish({ updates, total: tracked.length, timedOut: false }, updates.length
    ? `${updates.length} 部有更新：${updates.slice(0, 5).map(u => `${u.name}（${u.episodes} 集）`).join('；')}`
    : `追更 ${tracked.length} 部，暂无更新`)
}

async function continueWatchingTool(_args: z.output<typeof continueWatchingInput>, _ctx: ToolContext): Promise<ToolOutcome> {
  const progress = readPlaybackProgress()
  const names = new Map(readWatchlist().map(e => [`${e.siteId}|${e.videoId}`, e.name]))
  const entries = Object.values(progress)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 30)
    .map(p => ({
      siteId: p.siteId,
      videoId: p.videoId,
      name: names.get(`${p.siteId}|${p.videoId}`) ?? '',
      ep: p.epIndex,
      position: p.position,
      duration: p.duration,
      updatedAt: p.updatedAt,
    }))
  return finish({ entries, total: entries.length }, entries.length
    ? `${entries.length} 条未看完的进度，最近一条第 ${entries[0].ep + 1} 集 ${Math.round(entries[0].position)}s`
    : '没有本机播放进度；用 play_locally 播放后会自动记录')
}

// ---------------------------------------------------------------------------
// search_music（第 6 步 CLI 兜底；桌面端在线时音乐搜索也可走 App 引擎）
// ---------------------------------------------------------------------------

const searchMusicInput = z.object({
  keyword: z.string().trim().min(1).max(200).describe('歌名 / 歌手名'),
  limit: z.number().int().min(1).max(50).default(20).describe('最多返回几首（1–50）'),
  platforms: z.array(z.enum(BUILTIN_MUSIC_SOURCES)).optional().describe('只搜指定平台（默认全部内置平台）'),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}）`),
})

async function searchMusicTool(args: z.output<typeof searchMusicInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const budget = budgetMs(args.timeoutSeconds)
  const partial = { songs: [], coverage: { platforms: 0, answered: 0, failed: 0 }, timedOut: true }
  try {
    const result = await runWithDeadline(budget, () => searchMusic(args.keyword, {
      limit: args.limit,
      platforms: args.platforms,
      timeoutMs: Math.min(budget, 10_000),
    }), ctx)
    return finish({
      ...result,
      timedOut: false,
    }, `找歌「${args.keyword}」：${result.songs.length} 首（${result.coverage.platforms} 个平台，${result.coverage.answered} 个有结果）`)
  }
  catch (err) {
    return onAbort(err, partial, `找歌「${args.keyword}」：未搜完`)
  }
}

// ---------------------------------------------------------------------------
// search_reading（第 7/8 步：小说 + 漫画共用，domain 区分）
// ---------------------------------------------------------------------------

const searchReadingInput = z.object({
  domain: z.enum(['novel', 'comic']).describe('内容类型：novel=小说，comic=漫画'),
  keyword: z.string().trim().min(1).max(200).describe('书名 / 漫画名 / 作者名'),
  limit: z.number().int().min(1).max(50).default(20).describe(`最多返回几条（1–50，默认 20）`),
  timeoutSeconds: z.number().finite().default(DEFAULT_TIMEOUT_SECONDS).describe(`时间预算（秒，1–${MAX_TIMEOUT_SECONDS}）`),
})

async function searchReadingTool(args: z.output<typeof searchReadingInput>, ctx: ToolContext): Promise<ToolOutcome> {
  const budget = budgetMs(args.timeoutSeconds)
  const timeoutMs = Math.min(budget, 10_000)
  // 超时收尾的形状与成功路径一致：小说只给 books，漫画只给 comics。
  const coverage = { sources: 0, answered: 0, failed: 0, skipped: 0 }
  const partial = args.domain === 'comic'
    ? { domain: 'comic', supported: true, comics: [], total: 0, coverage, timedOut: true }
    : { domain: 'novel', supported: true, books: [], total: 0, coverage, timedOut: true }
  try {
    if (args.domain === 'comic') {
      const result = await runWithDeadline(budget, () => searchComics(args.keyword, {
        limit: args.limit, timeoutMs,
      }), ctx)
      return finish({
        domain: 'comic', supported: true, comics: result.comics, total: result.total,
        coverage: result.coverage, timedOut: false,
      }, result.coverage.sources === 0
        ? '没有可用漫画源：自定义规则用 zplayer comic source import <json文件或url> 导入后再搜'
        : `找漫画「${args.keyword}」：${result.comics.length} 部（${result.coverage.sources} 个源，${result.coverage.answered} 个有结果）`)
    }
    const result = await runWithDeadline(budget, () => searchNovel(args.keyword, {
      limit: args.limit, timeoutMs,
    }), ctx)
    return finish({
      domain: 'novel', supported: true, books: result.books, total: result.total,
      coverage: result.coverage, timedOut: false,
    }, result.coverage.sources === 0
      ? '没有配置小说书源：先用 zplayer novel source import <json文件或url> 导入规则后再搜'
      : `找书「${args.keyword}」：${result.books.length} 本（${result.coverage.sources} 个书源，${result.coverage.answered} 个有结果）`)
  }
  catch (err) {
    const what = args.domain === 'comic' ? '找漫画' : '找书'
    return onAbort(err, partial, `${what}「${args.keyword}」：未搜完`)
  }
}

// ---------------------------------------------------------------------------
// 桌面端助手接口（第 4 步）：open_in_app / create_share_link / assistant 历史
// ---------------------------------------------------------------------------

const domainInput = z.enum(['video', 'live', 'music', 'novel', 'comic'])

const openInAppInput = z.object({
  domain: domainInput.describe('内容类型'),
  id: z.string().trim().min(1).max(300).describe('片 / 书 / 台 id'),
  siteId: z.string().trim().max(200).optional().describe('源 id（可选）'),
  ep: z.number().int().min(0).max(9999).optional().describe('集号（从 0 计）'),
})

const shareLinkInput = z.object({
  domain: domainInput,
  id: z.string().trim().min(1).max(300),
  siteId: z.string().trim().max(200).optional(),
})

/** 助手接口分享链接含本机/局域网 token，必须原样交付（同 play_locally 专用出口）。 */
function finishAssistantLink(result: Record<string, unknown>, url: string): ToolOutcome {
  return finishWithLocalLink(result, '分享链接已生成，见 data.url', url)
}

async function openInAppTool(args: z.output<typeof openInAppInput>, _ctx: ToolContext): Promise<ToolOutcome> {
  const session = await connectAssistant()
  if (!session) return failure('桌面端助手未就绪或未配对；请打开桌面端并在设置里允许 MCP 接入')
  try {
    const res = await session.request('POST', '/open', args)
    if (res.status >= 400 || res.json?.ok === false) {
      return failure(res.json?.error || '桌面端打开失败', { domain: args.domain })
    }
    return finish({ opened: true, domain: args.domain, id: args.id }, `已在桌面端打开${args.domain}：${args.id}`)
  }
  catch (err) {
    return failure(`助手请求失败：${err instanceof Error ? err.message : String(err)}`, { domain: args.domain })
  }
}

async function createShareLinkTool(args: z.output<typeof shareLinkInput>, _ctx: ToolContext): Promise<ToolOutcome> {
  const session = await connectAssistant()
  if (!session) return failure('桌面端助手未就绪或未配对；请在桌面端设置里允许 MCP 接入')
  try {
    const res = await session.request('POST', '/share', args)
    const url = res.json?.url
    if (res.status >= 400 || typeof url !== 'string') {
      return failure(res.json?.error || '桌面端未生成分享链接', { domain: args.domain })
    }
    let parsed: URL
    try { parsed = new URL(url) } catch { return failure('桌面端返回了非法链接') }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return failure('桌面端返回了非 http(s) 链接')
    return finishAssistantLink({ domain: args.domain, shareId: res.json?.shareId ?? null }, url)
  }
  catch (err) {
    return failure(`助手请求失败：${err instanceof Error ? err.message : String(err)}`, { domain: args.domain })
  }
}

// ---------------------------------------------------------------------------
// 注册表 + 调用入口
// ---------------------------------------------------------------------------

/** 只读探测：不写任何东西，同参数重复调用结论一致，会访问公网上游。 */
export const TOOL_ANNOTATIONS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const

export const TOOLS: ToolDef[] = [
  tool({
    name: 'probe_video_source',
    title: '探测视频源',
    description: [
      '探测一个视频源（采集站 CMS 接口）当前是否可用：可达性、分类、搜索与详情是否自洽；deep=true 时再验证播放地址。',
      '只发只读请求。本机 / 内网 / 保留地址会被拒绝——那类源请改用 CLI（zplayer probe）。',
    ].join(''),
    inputSchema: videoInput,
    handler: probeVideo,
  }),
  tool({
    name: 'probe_live_source',
    title: '探测直播源',
    description: [
      '探测一个直播源（m3u / txt 清单地址）：拉取并解析清单，再抽样探活若干频道的流地址。',
      '只发只读请求。本机 / 内网 / 保留地址会被拒绝——那类源请改用 CLI（zplayer probe）。',
    ].join(''),
    inputSchema: liveInput,
    handler: probeLive,
  }),
  tool({
    name: 'check_subscription',
    title: '订阅体检',
    description: [
      '对一个订阅地址做快速体检（TVBox 配置 / m3u / txt 自动识别）：逐个探测其中的视频源与直播源，只列出有问题的。',
      '源多时分页：把返回的 nextOffset 作为下一次的 offset，直到它为 null。只发只读请求。',
      '本机 / 内网 / 保留地址的源会被拒绝（那类源请改用 CLI）。',
    ].join(''),
    inputSchema: subscriptionInput,
    handler: checkSubscription,
  }),
  tool({
    name: 'search_video',
    title: '找片',
    description: [
      '按片名找：哪些源有这部片、年份、更新到哪、匹配分，每部片给一个短句柄供后续工具引用。',
      '自动用桌面端在线片单（开着桌面端时）→ 本机缓存 → CLI 自配片单；出参只回片名/年份/来源名/句柄，不含播放地址。',
      'timedOut 只表示有源响应慢，不等于源挂了；coverage 说明搜了哪些源、跳过了哪些源。',
    ].join(''),
    inputSchema: searchVideoInput,
    handler: searchVideo,
  }),
  tool({
    name: 'check_my_sources',
    title: '体检已配片单',
    description: [
      '对已配置的片单（桌面端 / 缓存 / CLI 自配）逐个体检，不用贴地址。源多时分页，把 nextOffset 作为下一次的 offset。',
      '只发只读请求；跳过的源会注明原因（无凭据 / 需本机网关 / 非公网）。',
    ].join(''),
    inputSchema: mySourcesInput,
    handler: checkMySources,
  }),
  tool({
    name: 'play_locally',
    title: '本机播放',
    description: [
      '把 search_video 返回的一个源句柄交给本机网页播放器（独立子进程承载，MCP 退出后播放页仍可用），返回本机选集页链接并尝试打开浏览器。',
      '只回本机 H5 选集页链接，不回媒体播放地址；媒体流由本机 /stream 代理在内部取回。',
      '默认只监听 127.0.0.1；需要手机同 Wi-Fi 观看时用 zplayer play --lan。',
    ].join(''),
    inputSchema: playLocallyInput,
    handler: playLocally,
    annotations: { readOnlyHint: false, idempotentHint: false },
  }),
  tool({
    name: 'find_channel',
    title: '找台',
    description: '在已登记的直播清单里按名称找频道，对前几条线路探活，返回频道句柄与交付深链。',
    inputSchema: findChannelInput,
    handler: findChannelTool,
  }),
  tool({
    name: 'channel_guide',
    title: '节目单',
    description: '查某频道当前与前后 6 小时的节目单（XMLTV / DIYP，支持 .xml.gz）。频道句柄来自 find_channel。',
    inputSchema: channelGuideInput,
    handler: channelGuideTool,
  }),
  tool({
    name: 'catchup',
    title: '回看',
    description: '回看某频道已播节目。只有直播源声明了 catchup 模板时才有效；没有模板如实返回不支持。',
    inputSchema: catchupInput,
    handler: catchupTool,
  }),
  tool({
    name: 'track_title',
    title: '加入追更',
    description: '把 search_video 的源句柄加入追更清单。唯一带写入性质的工具——只在用户明确要求时调用。',
    inputSchema: trackTitleInput,
    handler: trackTitleTool,
    annotations: { readOnlyHint: false, idempotentHint: true },
  }),
  tool({
    name: 'check_updates',
    title: '检查追更',
    description: '对追更清单逐个取详情，比对集数，列出有更新的片。',
    inputSchema: checkUpdatesInput,
    handler: checkUpdatesTool,
  }),
  tool({
    name: 'continue_watching',
    title: '接着看',
    description: '读取本机网页播放器写回的播放进度，列出未看完的片与集数。',
    inputSchema: continueWatchingInput,
    handler: continueWatchingTool,
  }),
  tool({
    name: 'open_in_app',
    title: '在桌面端打开',
    description: '桌面端在线时把内容交给 App 打开（覆盖 drpy / Emby / 音乐登录态等 CLI 做不到的源）。需要先在桌面端配对。',
    inputSchema: openInAppInput,
    handler: openInAppTool,
    annotations: { readOnlyHint: false, idempotentHint: false },
  }),
  tool({
    name: 'create_share_link',
    title: '生成分享链接',
    description: '让桌面端生成局域网分享链接（视频 / 音乐 / 小说 / 漫画），返回带 token 的本机链接供用户点击。需要先配对。',
    inputSchema: shareLinkInput,
    handler: createShareLinkTool,
    annotations: { readOnlyHint: false, idempotentHint: false },
  }),
  tool({
    name: 'search_music',
    title: '找歌',
    description: [
      '按歌名 / 歌手名找歌：跨内置音乐平台（网易 / 酷我 / 酷狗 / QQ / 咪咕 / B站 / 千千）搜索并去重。',
      '桌面端没开时也能用（CLI 兜底）；出参只有歌名 / 歌手 / 专辑 / 平台，不含播放地址与歌词。',
      '没桌面端时音乐登录态不可用，VIP / 付费歌曲只回元数据，不要尝试猜播放地址。',
    ].join(''),
    inputSchema: searchMusicInput,
    handler: searchMusicTool,
  }),
  tool({
    name: 'search_reading',
    title: '找书',
    description: [
      '按书名 / 漫画名 / 作者名找书：domain=novel 搜小说（本机导入的规则书源），domain=comic 搜漫画（内置拷贝漫画 + 热辣镜像 + 本机导入的规则漫画源）；都按书名+作者跨源合并。',
      '自定义规则需先执行 zplayer novel source import 或 zplayer comic source import <json文件或url>；出参只有书名 / 作者 / 来源 / 书 id / 最新章节，不含阅读地址、图片与正文。',
      'timedOut 只表示有源响应慢，不等于源挂了；coverage 说明搜了哪些源、跳过了哪些源。',
    ].join(''),
    inputSchema: searchReadingInput,
    handler: searchReadingTool,
  }),
]

export const TOOL_NAMES = TOOLS.map(t => t.name)

let activeCalls = 0

function describeIssues(error: z.ZodError): string {
  return error.issues.slice(0, 5).map(i => `${i.path.join('.') || '(根)'}：${i.message}`).join('；')
}

/** 工具调用的唯一入口：入参校验 → 并发闸 → 处理函数（任何抛出的异常都收口成已脱敏的 error 结果）。 */
export async function callTool(name: string, rawArgs: unknown, ctx: ToolContext = {}): Promise<ToolOutcome> {
  const tool = TOOLS.find(t => t.name === name)
  if (!tool) return failure(`未知工具：${String(name)}`)
  const parsed = tool.inputSchema.safeParse(rawArgs ?? {})
  if (!parsed.success) return failure(`入参不合法：${describeIssues(parsed.error)}`)
  if (ctx.signal?.aborted) return cancelled()
  if (activeCalls >= MAX_PARALLEL_CALLS) {
    return failure(`已有 ${activeCalls} 个探测在进行（上限 ${MAX_PARALLEL_CALLS}），等它们返回后再试`, { busy: true })
  }
  activeCalls++
  try {
    return await tool.handler(parsed.data as never, ctx)
  }
  catch (err) {
    if (err instanceof CancelledError) return cancelled()
    // 兜底：处理函数抛出的任何文本都不得原样进模型上下文
    return failure(`探测时发生内部错误：${err instanceof Error ? err.message : String(err)}`)
  }
  finally {
    activeCalls--
  }
}
