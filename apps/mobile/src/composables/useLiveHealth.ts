import { useIptvStore } from '@/stores/iptv'
import { useLiveHealthStore } from '@/stores/live-health'
import type { LiveHealth, LiveHealthStatus } from '@/types/live-health'
import type { IptvSource } from '@zplayer/shared/live'
import { detectIptvFormat, parseM3uSource, parseTxtSource } from '@zplayer/shared/live'
import { http } from '@/api/http'

const CONCURRENCY = 2
const FETCH_TIMEOUT = 20_000 // 部分公网源响应慢（如 222.169.85.8 要 4-10s），放宽到 20s

/**
 * 直播源健康检测（对齐视频模块 apps/mobile/src/composables/useSiteHealth.ts）。
 *
 * 对每个直播源测两个能力：
 * - list：拉取源列表（m3u/txt）并解析出频道 → 对应视频模块 getCategories/getVideoList
 * - stream：抽测第一个频道的流地址 master m3u8 可达 → 直播真正能播的判据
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

      // 能力 2: stream —— 抽测第一个频道的流地址
      if (channelCount > 0) {
        try {
          const firstUrl = channels[0].routes[0]?.url
          if (!firstUrl) throw new Error('无流地址')
          const streamResp = await http<string>({ url: firstUrl, timeout: FETCH_TIMEOUT })
          const body = String(streamResp.data ?? '').trim()
          const ok = streamResp.statusCode === 200 && (body.includes('#EXTM3U') || body.length > 0)
          if (ok) {
            capabilities.stream = 'ok'
          }
          else {
            throw new Error('HTTP ' + streamResp.statusCode + '，响应为空')
          }
        }
        catch (err) {
          capabilities.stream = 'fail'
          errors.push('stream: ' + (err as Error).message)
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
