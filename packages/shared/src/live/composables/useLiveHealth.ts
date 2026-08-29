import { useIptvStore } from '../stores/iptv'
import { useLiveHealthStore } from '../stores/live-health'
import type { LiveHealth, LiveHealthStatus, IptvSource } from '../types'
import { detectIptvFormat, parseM3uSource, parseTxtSource } from '../iptvParser'
import { http } from '../../core'

const CONCURRENCY = 2
const FETCH_TIMEOUT = 20_000 // 部分公网源响应慢（如 222.169.85.8 要 4-10s），放宽到 20s
const STREAM_PROBE_TIMEOUT = 8_000

/**
 * 直播源健康检测（对齐视频模块 useSiteHealth）。
 *
 * 对每个直播源测两个能力：
 * - list：拉取源列表（m3u/txt）并解析出频道 → 对应视频模块 getCategories/getVideoList
 * - stream：抽测代表性线路；m3u8 线路校验 manifest 内容，其他线路校验可达性
 */
export function useLiveHealth() {
  const iptvStore = useIptvStore()
  const healthStore = useLiveHealthStore()

  /**
   * 跑一次检测。无 store 写入版本返回纯结果。
   */
  async function runCheck(source: IptvSource): Promise<LiveHealth> {
    const t0 = Date.now()
    const capabilities: NonNullable<LiveHealth['capabilities']> = {}
    const errors: string[] = []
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
        capabilities.list = 'ok'
      }
      else {
        capabilities.list = 'fail'
        errors.push('list: 列表为空或格式无法解析')
      }

      // 能力 2: stream —— 抽测多个频道，任意一条线路可播即视为可播。
      if (channelCount > 0) {
        const samples = channels
          .flatMap(channel => channel.routes.map(route => route.url))
          .filter(url => Boolean(url))
        const indexes = Array.from(new Set([0, Math.floor(samples.length / 2), samples.length - 1]))
        const probes = indexes.flatMap((index) => {
          const url = samples[index]
          return url ? [url] : []
        })
        const results = await Promise.allSettled(probes.map(url => probeStream(url)))
        const ok = results.some(result => result.status === 'fulfilled' && result.value)
        if (ok) {
          capabilities.stream = 'ok'
        }
        else {
          capabilities.stream = 'fail'
          const messages = results
            .map(result =>
              result.status === 'rejected'
                ? result.reason instanceof Error ? result.reason.message : String(result.reason)
                : '响应无效',
            )
          errors.push('stream: ' + (messages[0] ?? '无流地址'))
        }
      }
      else {
        capabilities.stream = 'fail'
      }
    }
    catch (err) {
      // 列表都拉不下来 → 两个能力都测不了
      capabilities.list = 'fail'
      capabilities.stream = 'fail'
      errors.push('list: ' + (err as Error).message)
    }

    // 算 status：全 ok=healthy，全 fail=unhealthy，部分=degraded
    const values = Object.values(capabilities)
    const failCount = values.filter(s => s === 'fail').length
    const status: LiveHealthStatus
      = failCount === 0 ? 'healthy'
        : failCount === values.length ? 'unhealthy'
          : 'degraded'

    return {
      sourceId: source.id,
      status,
      latencyMs: Date.now() - t0,
      channelCount,
      error: errors.length > 0 ? errors.join(' | ') : undefined,
      capabilities,
      checkedAt: Date.now(),
    }
  }

  /**
   * 写入 store 的检查（用于列表点色点重检、启动后台）。
   * 同一源 in-flight 时短路返回 null；禁用源不检查。
   */
  async function checkOne(sourceId: string): Promise<LiveHealth | null> {
    if (healthStore.isSourceChecking(sourceId)) return null
    const source = iptvStore.sources.find(s => s.id === sourceId)
    if (!source || !source.enabled) return null

    healthStore.setChecking(sourceId, true)
    try {
      const result = await runCheck(source)
      healthStore.setResult(result)
      return result
    }
    finally {
      healthStore.setChecking(sourceId, false)
    }
  }

  /**
   * 启动后台检测：仅 enabled 源，concurrency=2 worker pool。
   * fire-and-forget —— 页面 onMounted 调用即可，不阻塞首屏。
   */
  async function checkAllInBackground(): Promise<void> {
    const enabled = iptvStore.enabledSources
    if (!enabled.length) return
    const queue = [...enabled]
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const source = queue.shift()!
        await checkOne(source.id)
      }
    })
    await Promise.all(workers)
  }

  return { checkOne, checkAllInBackground, runCheck }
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
