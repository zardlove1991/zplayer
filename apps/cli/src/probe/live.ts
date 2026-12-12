// apps/cli/src/probe/live.ts
// live 域探针（spec §7.3）：fetch 清单 → detectIptvFormat → parseM3u/parseTxt →
// 频道逐个 httpProbe（多线路前 3 条逐条兜底，批次 F probeOne 同口径）→ 源级聚合。
// 不解析 EPG（v1：请求量另一数量级，不影响「能不能看」）。
import { detectIptvFormat, isErrorContentType, isM3u8Body, isM3u8Url, isPlaceholderUrl, parseM3uSource, parseTxtSource, useHttpClient } from '@zplayer/shared/cli-kit'
import type { Channel, IptvSource } from '@zplayer/shared/cli-kit'
import { httpProbe } from '../platform/node-fetch-client'
import type { ProbeStatus } from './judge'
import { judgeLiveSource } from './judge'
import type { ProbeScheduler } from './scheduler'
import { hostOf, isCleartext } from './url'

export interface LiveProbeOptions {
  /** null = 全部探；N = stride 均匀抽样（确定性，可 diff） */
  channelSample: number | null
  /** 单请求超时（--timeout）：清单拉取与频道探活共用 */
  timeoutMs: number
  /** false = 跳过频道探活（--no-channels：源级只走解析，频道数>0 记 ok；报告 options.channels 可归因） */
  probeChannels?: boolean
}

export interface ChannelObservation {
  entity: 'channel'
  domain: 'live'
  sourceId: string
  parentSourceId: string
  channelName: string
  routeIndex: number
  status: 'ok' | 'fail'
  cleartext: boolean
  latencyMs: number
  checkedAt: string
  error?: string | null
}

export interface LiveSourceObservation {
  entity: 'source'
  domain: 'live'
  sourceId: string
  name: string
  status: ProbeStatus
  reason?: string
  cleartext: boolean
  latencyMs: number
  checkedAt: string
  /** ok/fail 只在探过频道时填写；--no-channels 时只有 total（ok:0/N 会读成「全挂」） */
  channelStats: { total: number, ok?: number, fail?: number }
  /** 清单拉取 / 解析失败的具体原因（仅 reason='parse-error' 时填写） */
  error?: string | null
  channels: ChannelObservation[]
}

async function fetchPlaylistText(url: string, timeoutMs: number, scheduler: ProbeScheduler): Promise<string> {
  const res = await scheduler.withRetry(hostOf(url), () => useHttpClient().request<string>({ url, method: 'GET', timeout: timeoutMs }))
  if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTTP ${res.statusCode}`)
  const raw = res.data
  // desktop FetchHttpClient 对 JSON 形态响应会预 parse；清单必是文本，对象形态回转
  return typeof raw === 'string' ? raw : raw == null ? '' : typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
}

export async function probeLiveSource(
  source: IptvSource,
  opts: LiveProbeOptions,
  scheduler: ProbeScheduler,
): Promise<LiveSourceObservation> {
  const checkedAt = new Date().toISOString()
  const started = Date.now()
  const cleartext = isCleartext(source.url)

  let parseError: string | undefined
  let channels: Channel[] = []
  try {
    const text = await fetchPlaylistText(source.url, opts.timeoutMs, scheduler)
    const format = detectIptvFormat(text)
    channels = format === 'm3u'
      ? parseM3uSource(text, source.id).channels
      : parseTxtSource(text, source.id)
  }
  catch (err) {
    parseError = err instanceof Error ? err.message : String(err)
  }

  // early 门槛只查「解析失败 / 0 频道」——比例聚合（judgeLiveSource）只在探完频道后有意义
  // （探测前 okCount 恒 0，0/N 会被误判 fail）
  if (parseError) {
    return {
      entity: 'source', domain: 'live', sourceId: source.id, name: source.name,
      status: 'fail', reason: 'parse-error', cleartext, latencyMs: Date.now() - started, checkedAt,
      channelStats: { total: 0, ok: 0, fail: 0 }, channels: [],
      // 具体原因（HTTP 状态 / 超时 / 地址被门禁拒绝 / 解析异常）：只有 reason='parse-error' 时看不出是哪一种
      error: parseError,
    }
  }
  if (channels.length === 0) {
    return {
      entity: 'source', domain: 'live', sourceId: source.id, name: source.name,
      status: 'fail', reason: 'no-channels', cleartext, latencyMs: Date.now() - started, checkedAt,
      channelStats: { total: 0, ok: 0, fail: 0 }, channels: [],
    }
  }

  const total = channels.length
  // --no-channels 早退须在抽样计算之前——跳过路径只读 total，不该为 5000 频道白跑 filter
  if (opts.probeChannels === false) {
    return {
      entity: 'source', domain: 'live', sourceId: source.id, name: source.name,
      status: 'ok', reason: 'channels-skipped', cleartext,
      latencyMs: Date.now() - started, checkedAt,
      channelStats: { total },
      channels: [],
    }
  }

  // stride 均匀抽样（确定性，可 diff）：step = ceil(total/N)，取 i*step 位序
  const step = opts.channelSample && opts.channelSample > 0 && opts.channelSample < total
    ? Math.ceil(total / opts.channelSample)
    : 1
  const sampled = step > 1 ? channels.filter((_, i) => i % step === 0) : channels

  const channelObs: ChannelObservation[] = []
  let okCount = 0
  await scheduler.mapSources(sampled, async (channel) => {
    const obs = await probeChannel(channel, source.id, opts, scheduler)
    if (obs.status === 'ok') okCount++
    channelObs.push(obs)
  })
  channelObs.sort((a, b) => a.channelName.localeCompare(b.channelName) || a.routeIndex - b.routeIndex)

  const verdict = judgeLiveSource({ channelCount: total, probed: sampled.length, okCount })
  return {
    entity: 'source', domain: 'live', sourceId: source.id, name: source.name,
    status: verdict.status, reason: verdict.reason, cleartext,
    latencyMs: Date.now() - started, checkedAt,
    channelStats: { total, ok: okCount, fail: sampled.length - okCount },
    channels: channelObs,
  }
}

async function probeChannel(
  channel: Channel,
  sourceId: string,
  opts: LiveProbeOptions,
  scheduler: ProbeScheduler,
): Promise<ChannelObservation> {
  const routes = channel.routes.slice(0, 3) // 多线路前 3 条逐条兜底（批次 F probeOne 同口径）
  let lastError: string | null = null
  for (let i = 0; i < routes.length; i++) {
    const route = routes[i]!
    try {
      // range:false：清单不带 Range（批次 F 结论——严格截断把 m3u8 回成 1-2 字节嗅探失效），
      // 内存由首块即断流兜住。判定四件套与 shared/live/channel-probe.ts 同一实现（cli-kit
      // 复用零漂移）：2xx + 占位重定向拦截 + content-type 拒 HTML/JSON + 清单形态 #EXTM3U 前缀嗅探
      const r = await scheduler.withRetry(hostOf(route.url), () => httpProbe(route.url, { timeoutMs: opts.timeoutMs, range: false }))
      if (r.status < 200 || r.status >= 300) {
        lastError = `HTTP ${r.status}`
        continue
      }
      if (isPlaceholderUrl(r.finalUrl, route.url)) {
        // token 失效 302 到 error_*.mp4 等 200 合法媒体（批次 F：仅重定向时判，同路径不误伤）
        lastError = `placeholder-redirect(${r.finalUrl})`
        continue
      }
      if (isErrorContentType(r.contentType)) {
        lastError = `error-content-type(HTTP ${r.status})`
        continue
      }
      // firstChunk undefined = 读体失败（头到手后超时/重置）：无法嗅探，按 httpProbe 契约仅凭头判定，不伪装成内容错误
      if ((isM3u8Url(route.url) || r.contentType.includes('mpegurl')) && r.firstChunk !== undefined) {
        const body = new TextDecoder().decode(r.firstChunk)
        if (!isM3u8Body(body)) {
          // 200 + mpegurl 头但正文是 HTML 错误页/空——不少源这么干，只看头会假 ok
          lastError = `not-m3u8-body(HTTP ${r.status})`
          continue
        }
      }
      return {
        entity: 'channel', domain: 'live', sourceId, parentSourceId: sourceId,
        channelName: channel.name, routeIndex: i, status: 'ok',
        cleartext: isCleartext(route.url), latencyMs: r.latencyMs, checkedAt: new Date().toISOString(), error: null,
      }
    }
    catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  const lastRoute = routes[routes.length - 1]
  return {
    entity: 'channel', domain: 'live', sourceId, parentSourceId: sourceId,
    channelName: channel.name, routeIndex: Math.max(0, routes.length - 1), status: 'fail',
    // cleartext 与 routeIndex/lastError 同指末次尝试线路，字段间自洽
    cleartext: isCleartext(lastRoute?.url ?? ''), latencyMs: 0, checkedAt: new Date().toISOString(), error: lastError,
  }
}
