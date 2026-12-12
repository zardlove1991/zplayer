// apps/cli/src/core/collect-observations.ts
// 探测循环（CLI runProbe 与 MCP 工具共用的唯一实现）：输入合并后的源集合与选项，输出观测。
// 无 process IO——不读配置、不选供应方、不渲染、不定退出码；这些留在各自的入口。
import type { IptvSource, Site } from '@zplayer/shared/cli-kit'
import { applyStrictMobile } from '../probe/judge'
import { probeLiveSource } from '../probe/live'
import { ProbeScheduler } from '../probe/scheduler'
import { probeVideoSource } from '../probe/video'

export type ProbeDomain = 'all' | 'video' | 'live'

export interface CollectOptions {
  depth: 0 | 1 | 2 | 3
  samples: number
  channelSample: number | null
  includeDisabled: boolean
  channels: boolean
  strictMobile: boolean
  timeoutMs: number
  concurrency: number
  retries: number
}

export interface CollectResult {
  sourceObservations: any[]
  channelObservations: any[]
  cleartextCount: number
}

/** 截止后才轮到的源：如实记 skipped/deadline（不静默消失，汇总里看得见「没探到」）。 */
function deadlineSkip(domain: 'video' | 'live', depth: number, samples: number) {
  return {
    entity: 'source',
    domain,
    sourceId: 'deadline',
    name: '（截止前未开始）',
    type: domain === 'video' ? 'video' : 'live',
    status: 'skipped',
    reason: 'deadline',
    cleartext: false,
    latencyMs: 0,
    checkedAt: new Date().toISOString(),
    depth,
    samples,
    checks: {},
    error: null,
  }
}

/**
 * 先 video 后 live。scheduler.deadlineAt 是建议值：过期后尚未开始的源走 skipped/deadline，
 * 进行中的探测不被打断（硬截止见 core/deadline.ts 的 runWithDeadline）。
 * onObservation：每个源的观测一完成就回调（完成序）。硬截止打断时整体结果拿不到，
 * 调用方靠它保住已完成的部分（MCP check_subscription 分页用）；CLI 不传。
 */
export async function collectObservations(
  merged: { video: Site[], live: IptvSource[] },
  domain: ProbeDomain,
  opts: CollectOptions,
  scheduler: ProbeScheduler,
  onObservation?: (source: Site | IptvSource, obs: any) => void,
): Promise<CollectResult> {
  const sourceObs: any[] = []
  const channelObs: any[] = []
  let cleartextCount = 0

  // video 域
  const videoSites = domain === 'live'
    ? []
    : merged.video.filter(s => opts.includeDisabled || s.enabled !== false)
  // 用 mapSources 的有序返回值（输入序）而非 worker 内副作用 push（完成序）：
  // 报告宣称确定性可 diff，观测顺序必须不随完成时序漂移
  const videoResults = await scheduler.mapSources(videoSites, async (site): Promise<any> => {
    if (scheduler.isPastDeadline()) {
      const skipped = { ...deadlineSkip('video', opts.depth, opts.samples), sourceId: site.id, name: site.name, type: site.type }
      onObservation?.(site, skipped)
      return skipped
    }
    const obs = await probeVideoSource(site, {
      depth: opts.depth,
      samples: opts.samples,
      strictMobile: opts.strictMobile,
      includeDisabled: opts.includeDisabled,
      timeoutMs: opts.timeoutMs,
    }, scheduler)
    if (obs.cleartext && obs.status !== 'skipped') cleartextCount++
    onObservation?.(site, obs)
    return obs
  })
  sourceObs.push(...videoResults)

  // live 域（源级必做；频道探活受 opts.channels）
  const liveSources = domain === 'video' ? [] : merged.live
  const liveResults = await scheduler.mapSources(liveSources, async (src): Promise<any> => {
    if (scheduler.isPastDeadline()) {
      const skipped = { ...deadlineSkip('live', opts.depth, opts.samples), sourceId: src.id, name: src.name }
      onObservation?.(src, skipped)
      return skipped
    }
    const obs = await probeLiveSource(src, {
      channelSample: opts.channelSample,
      timeoutMs: opts.timeoutMs,
      probeChannels: opts.channels,
    }, scheduler)
    if (obs.cleartext && obs.status !== 'skipped') cleartextCount++
    if (opts.strictMobile) {
      const sm = applyStrictMobile({ status: obs.status, reason: obs.reason }, obs.cleartext)
      obs.status = sm.status
      obs.reason = sm.reason
    }
    channelObs.push(...obs.channels)
    obs.channels = []
    onObservation?.(src, obs)
    return obs
  })
  sourceObs.push(...liveResults)

  return { sourceObservations: sourceObs, channelObservations: channelObs, cleartextCount }
}
