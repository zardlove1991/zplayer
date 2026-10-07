import { useIptvStore } from '../stores/iptv'
import { useLiveHealthStore } from '../stores/live-health'
import type { LiveHealth, IptvSource } from '../types'
import { detectIptvFormat, parseM3uSource, parseTxtSource } from '../iptvParser'
import { http } from '../../core'
import { createSourceHealthChecker } from '../../core/source-health'
import type { SourceCapabilityProbe, SourceProbeOutcome } from '../../core/source-health'

const FETCH_TIMEOUT = 20_000 // 部分公网源响应慢（如 222.169.85.8 要 4-10s），放宽到 20s
const STREAM_PROBE_TIMEOUT = 8_000

/**
 * 直播源健康检测（C13 收编后为 core/source-health 骨架的域侧接线，probe 留在本文件）。
 *
 * 对每个直播源测两个能力：
 * - list：拉取源列表（m3u/txt）并解析出频道 → 对应视频模块 getCategories/getVideoList
 * - stream：抽测代表性线路；m3u8 线路校验 manifest 内容，其他线路校验可达性
 *
 * 判定口径（有意区别于 video/novel/comic 的「空结果也算 ok」）：解析出频道数为 0 →
 * list fail——502 错误页 body 会被当列表解析出 0 条，不判 fail 会把死源伪装成健康。
 */
async function probeLiveSource(source: IptvSource): Promise<SourceProbeOutcome> {
  const capabilities: Record<string, SourceCapabilityProbe> = {}
  let channelCount: number | undefined

  // 能力 1: list —— 拉取列表并解析出频道
  try {
    const resp = await http<string>({ url: source.url, timeout: FETCH_TIMEOUT })
    // 非 2xx 直接报 HTTP 状态。不检查的话 502 的错误页 body（如 vite /__proxy/ 的 "fetch failed"）
    // 会被当列表解析 → 报「列表为空或格式无法解析」，掩盖真实失败原因。
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      throw new Error(`HTTP ${resp.statusCode}`)
    }
    const format = detectIptvFormat(resp.data)
    const channels = format === 'm3u'
      ? parseM3uSource(resp.data, source.id).channels
      : parseTxtSource(resp.data, source.id)
    channelCount = channels.length
    if (channelCount > 0) {
      capabilities.list = { ok: true, count: channelCount }
    }
    else {
      capabilities.list = { ok: false, error: '列表为空或格式无法解析' }
      capabilities.stream = { ok: false }
    }

    // 能力 2: stream —— 抽测多个频道，任意一条线路可播即视为可播。
    if (channelCount > 0) {
      const samples = channels
        .flatMap(channel => channel.routes.map(route => route.url))
        .filter(url => Boolean(url))
      const indexes = Array.from(new Set([0, Math.floor(samples.length / 2), samples.length - 1]))
      const streamProbes = indexes.flatMap((index) => {
        const url = samples[index]
        return url ? [url] : []
      })
      const results = await Promise.allSettled(streamProbes.map(url => probeStream(url)))
      const anyOk = results.some(result => result.status === 'fulfilled' && result.value)
      if (anyOk) {
        capabilities.stream = { ok: true }
      }
      else {
        const messages = results
          .map(result =>
            result.status === 'rejected'
              ? result.reason instanceof Error ? result.reason.message : String(result.reason)
              : '响应无效',
          )
        capabilities.stream = { ok: false, error: messages[0] ?? '无流地址' }
      }
    }
  }
  catch (err) {
    // 列表都拉不下来 → 两个能力都测不了
    capabilities.list = { ok: false, error: (err as Error).message }
    capabilities.stream = { ok: false }
  }

  return { capabilities }
}

const checker = createSourceHealthChecker<IptvSource, LiveHealth>({
  useStore: () => useLiveHealthStore(),
  probe: probeLiveSource,
  buildRecord: ({ site, status, latencyMs, capabilities, probes, error, checkedAt }) => ({
    sourceId: site.id,
    status,
    latencyMs,
    channelCount: probes.list?.count,
    error,
    capabilities: capabilities as LiveHealth['capabilities'],
    checkedAt,
  }),
  findById: id => useIptvStore().sources.find(s => s.id === id),
  getId: source => source.id,
  listCandidates: () => useIptvStore().enabledSources,
  isEnabled: source => source.enabled,
})

export function useLiveHealth() {
  return {
    checkOne: checker.checkOne,
    checkAllInBackground: checker.checkAllInBackground,
    runCheck: checker.runCheck,
  }
}

async function probeStream(url: string): Promise<boolean> {
  // m3u8 地址不能只看 HTTP 200：不少错误页也会返回 200，必须校验 manifest。
  if (isPlaylistUrl(url)) {
    const resp = await http<string>({
      url,
      method: 'GET',
      headers: { Range: 'bytes=0-2047' },
      timeout: STREAM_PROBE_TIMEOUT,
    })
    if (resp.statusCode < 200 || resp.statusCode >= 300) return false
    return typeof resp.data === 'string' && resp.data.trim().startsWith('#EXTM3U')
  }

  // 非播放列表地址用 HEAD 证明可达，避免把 TS / MP4 直播流整段拉进渲染层。
  try {
    const head = await http<string>({ url, method: 'HEAD', timeout: STREAM_PROBE_TIMEOUT })
    if (head.statusCode >= 200 && head.statusCode < 300) return true
  }
  catch {
    // 部分源不支持 HEAD，继续用 Range 兜底。
  }

  const resp = await http<string>({
    url,
    method: 'GET',
    headers: { Range: 'bytes=0-2047' },
    timeout: STREAM_PROBE_TIMEOUT,
  })
  if (resp.statusCode < 200 || resp.statusCode >= 300) return false
  const body = typeof resp.data === 'string' ? resp.data.trim() : ''
  return body.startsWith('#EXTM3U') || body.length > 0
}

function isPlaylistUrl(url: string): boolean {
  try {
    return /\.m3u8?$/i.test(new URL(url).pathname)
  }
  catch {
    return /\.m3u8?($|\?)/i.test(url)
  }
}
