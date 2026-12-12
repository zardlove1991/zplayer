// apps/cli/src/core/live-find.ts
// 找台 / 节目单 / 回看（spec §1 第 3 步）。片单来自 CLI 登记的直播订阅；
// 解析一律 import @zplayer/shared/cli-kit，不复制 M3U/XMGGTV 解析逻辑。
//
// 出参不把裸流地址放进 structured data；交付走 zplayer://play?url= 深链（用户点击用），
// 句柄只在进程内解析。

import {
  decodeEpgText,
  detectIptvFormat,
  parseEpg,
  parseM3uSource,
  parseTxtSource,
  renderCatchupUrl,
  useHttpClient,
  type Channel,
  type EpgProgram,
  type IptvSource,
} from '@zplayer/shared/cli-kit'
import { loadConfig } from '../config/store'
import { httpProbe } from '../platform/node-fetch-client'
import { mergePacks } from '../providers/merge'
import { createSubscriptionProvider } from '../providers/subscription'
import { ProbeScheduler } from '../probe/scheduler'

export interface FoundChannel {
  handle: string
  name: string
  group: string
  sourceName: string
  routeCount: number
  status: 'ok' | 'fail' | 'unchecked'
  /** 交付深链，裸流地址只在 deep link 里，不单列字段 */
  handoff: { open: string }
}

interface StoredChannel {
  channel: Channel
  sourceName: string
  epgUrl?: string
}

const channels = new Map<string, StoredChannel>()
let channelSeq = 0
const CHANNEL_TTL_MS = 30 * 60 * 1000

/** 句柄是否有效（工具层用它区分「句柄错」与「源不支持回看」）。 */
export function hasChannel(handle: string): boolean {
  clearExpired()
  return channels.has(handle)
}

function clearExpired(): void {
  const now = Date.now()
  for (const [key, value] of channels) {
    if (now - (value as StoredChannel & { storedAt?: number }).storedAt! > CHANNEL_TTL_MS) channels.delete(key)
  }
}

async function liveSources(): Promise<IptvSource[]> {
  const cfg = loadConfig()
  if (!cfg.subscriptions.length) return []
  const provider = createSubscriptionProvider(cfg.subscriptions, { refresh: false, timeoutMs: 10_000 })
  const loaded = await provider.load({ refresh: false, timeoutMs: 10_000 })
  return mergePacks([{ id: 'subscription', pack: loaded.pack }]).live
}

async function parseSource(source: IptvSource): Promise<{ channels: Channel[], epgUrl?: string }> {
  const res = await useHttpClient().request<string>({ url: source.url, method: 'GET', timeout: 10_000 })
  const text = typeof res.data === 'string' ? res.data : String(res.data ?? '')
  const format = detectIptvFormat(text)
  return format === 'm3u'
    ? parseM3uSource(text, source.id)
    : { channels: parseTxtSource(text, source.id) }
}

function normName(s: string): string {
  return (s ?? '').toLowerCase().replace(/[\s\-_—·:：]/g, '').trim()
}

/** 找台：ByName 模糊匹配（去空格/连字符），对前 3 条线路探活。 */
export async function findChannels(name: string): Promise<{ channels: FoundChannel[], totalSources: number }> {
  clearExpired()
  const query = normName(name)
  if (!query) return { channels: [], totalSources: 0 }
  const sources = await liveSources()
  const found: FoundChannel[] = []
  const scheduler = new ProbeScheduler({ concurrency: 4, retries: 0 })

  for (const source of sources) {
    if (source.enabled === false) continue
    let parsed: { channels: Channel[], epgUrl?: string }
    try { parsed = await parseSource(source) }
    catch { continue }
    for (const channel of parsed.channels) {
      if (!normName(channel.name).includes(query)) continue
      let status: FoundChannel['status'] = 'unchecked'
      for (const route of channel.routes.slice(0, 3)) {
        try {
          const probe = await scheduler.withRetry(new URL(route.url).host, () => httpProbe(route.url, { timeoutMs: 4000 }))
          if (probe.status >= 200 && probe.status < 300) { status = 'ok'; break }
        }
        catch { /* 下一线路 */ }
      }
      if (status === 'unchecked') status = 'fail'
      const handle = `c${++channelSeq}`
      channels.set(handle, {
        channel,
        sourceName: source.name,
        epgUrl: parsed.epgUrl || source.epgUrl,
        storedAt: Date.now(),
      } as StoredChannel)
      found.push({
        handle,
        name: channel.name,
        group: channel.group,
        sourceName: source.name,
        routeCount: channel.routes.length,
        status,
        handoff: { open: `zplayer://play?url=${encodeURIComponent(channel.routes[0]?.url ?? '')}` },
      })
    }
  }
  return { channels: found.slice(0, 20), totalSources: sources.length }
}

/** 节目单：按频道句柄取 EPG；when 为毫秒时间戳（缺省现在），返回前后 6 小时的节目。 */
export async function channelGuide(handle: string, when = Date.now()): Promise<{ channel: string, programs: Array<{ title: string, start: number, end: number }> } | null> {
  clearExpired()
  const stored = channels.get(handle)
  if (!stored) return null
  const epgUrl = stored.epgUrl
  if (!epgUrl) return { channel: stored.channel.name, programs: [] }
  try {
    const res = await useHttpClient().request<unknown>({ url: epgUrl, method: 'GET', timeout: 10_000 })
    const payload = typeof res.data === 'string' ? res.data : res.data as ArrayBuffer
    const programs = parseEpg(decodeEpgText(payload as any))
    const from = when - 6 * 3600_000
    const to = when + 6 * 3600_000
    return {
      channel: stored.channel.name,
      programs: programs
        .filter(p => p.end >= from && p.start <= to)
        .slice(0, 80)
        .map((p: EpgProgram) => ({ title: p.title, start: p.start, end: p.end })),
    }
  }
  catch {
    return { channel: stored.channel.name, programs: [] }
  }
}

/** 回看：只对声明了 catchup 模板的频道生效；无模板 / 找不到节目返回 null。 */
export async function catchupProgram(
  handle: string,
  programTitle: string,
  when = Date.now(),
): Promise<{ handoff: { open: string }, title: string, start: number, end: number } | null> {
  clearExpired()
  const stored = channels.get(handle)
  if (!stored?.channel.playback) return null
  const guide = await channelGuide(handle, when)
  const program = guide?.programs.find(p => normName(p.title).includes(normName(programTitle)))
  if (!program) return null
  const route = stored.channel.routes[0]?.url
  if (!route) return null
  const url = renderCatchupUrl(stored.channel.playback, program.start, program.end, route)
  if (!url) return null
  return { handoff: { open: `zplayer://play?url=${encodeURIComponent(url)}` }, title: program.title, start: program.start, end: program.end }
}
