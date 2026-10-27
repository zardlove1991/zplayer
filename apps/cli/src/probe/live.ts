// apps/cli/src/probe/live.ts
// live 域探针（spec §7.3）：fetch 清单 → detectIptvFormat → parseM3u/parseTxt →
// 频道逐个 httpProbe（多线路前 3 条逐条兜底，批次 F probeOne 同口径）→ 源级聚合。
// 不解析 EPG（v1：请求量另一数量级，不影响「能不能看」）。
import { detectIptvFormat, parseM3uSource, parseTxtSource, useHttpClient } from '@zplayer/shared/cli-kit'
import type { Channel, IptvSource } from '@zplayer/shared/cli-kit'
import { httpProbe } from '../platform/node-fetch-client'
import type { ProbeStatus } from './judge'
import { judgeLiveSource } from './judge'
import type { ProbeScheduler } from './scheduler'

export interface LiveProbeOptions {
  /** null = 全部探；N = stride 均匀抽样（确定性，可 diff） */
  channelSample: number | null
  timeoutChannelMs: number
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
  channelStats: { total: number, ok: number, fail: number }
  channels: ChannelObservation[]
}

function isCleartext(url: string): boolean {
  try {
    return new URL(url).protocol === 'http:'
  }
  catch {
    return false
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  }
  catch {
    return url
  }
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
    const text = await fetchPlaylistText(source.url, 10_000, scheduler)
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
    }
  }
  if (channels.length === 0) {
    return {
      entity: 'source', domain: 'live', sourceId: source.id, name: source.name,
      status: 'fail', reason: 'no-channels', cleartext, latencyMs: Date.now() - started, checkedAt,
      channelStats: { total: 0, ok: 0, fail: 0 }, channels: [],
    }
  }

  // stride 均匀抽样（确定性，可 diff）：step = ceil(total/N)，取 i*step 位序
  const total = channels.length
  const step = opts.channelSample && opts.channelSample > 0 && opts.channelSample < total
    ? Math.ceil(total / opts.channelSample)
    : 1
  const sampled = step > 1 ? channels.filter((_, i) => i % step === 0) : channels

  if (opts.probeChannels === false) {
    return {
      entity: 'source', domain: 'live', sourceId: source.id, name: source.name,
      status: 'ok', cleartext,
      latencyMs: Date.now() - started, checkedAt,
      channelStats: { total, ok: 0, fail: 0 },
      channels: [],
    }
  }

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
      const r = await scheduler.withRetry(hostOf(route.url), () => httpProbe(route.url, { timeoutMs: opts.timeoutChannelMs }))
      const playable = r.status >= 200 && r.status < 300
        && (r.contentType ? !/text\/html|application\/json/i.test(r.contentType) : true)
      if (playable) {
        return {
          entity: 'channel', domain: 'live', sourceId, parentSourceId: sourceId,
          channelName: channel.name, routeIndex: i, status: 'ok',
          cleartext: isCleartext(route.url), latencyMs: r.latencyMs, checkedAt: new Date().toISOString(), error: null,
        }
      }
      lastError = `HTTP ${r.status}`
    }
    catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  return {
    entity: 'channel', domain: 'live', sourceId, parentSourceId: sourceId,
    channelName: channel.name, routeIndex: 0, status: 'fail',
    cleartext: isCleartext(routes[0]?.url ?? ''), latencyMs: 0, checkedAt: new Date().toISOString(), error: lastError,
  }
}
