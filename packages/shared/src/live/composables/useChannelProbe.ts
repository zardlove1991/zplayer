// 频道探活编排（批次 F）：批量测活进度/取消 + TTL 缓存落 store + 多线路逐条兜底。
// 探活器/传输层在 channel-probe.ts（纯函数 + HostGate + 注入 transport），
// 本文件只做 Live 页消费的响应式编排。
import { computed, ref } from 'vue'
import { parallelWithLimit } from '../../core/concurrency'
import {
  createChannelProber,
  getChannelProbeTransport,
  isChannelProbeFresh,
} from '../channel-probe'
import type { ChannelProber, ChannelProbeResult } from '../channel-probe'
import type { Channel } from '../types'
import { useChannelProbeStore } from '../stores/channel-probe'

/** 批量探活并发（整体；同 host 再被 HostGate 压到 3）。 */
const BATCH_CONCURRENCY = 6
/** 多线路频道逐条兜底的上限（防 20 线路台打 20 轮）。 */
const MAX_ROUTES_PER_CHANNEL = 3

/** transport 未注入时 UI 的可用性判断（TV/mobile 暂无探活入口）。 */
export function isChannelProbeAvailable(): boolean {
  return !!getChannelProbeTransport()
}

export function useChannelProbe() {
  const store = useChannelProbeStore()
  const batchTotal = ref(0)
  const batchDone = ref(0)
  const batchRunning = ref(false)
  let batchAbort: AbortController | null = null
  let prober: ChannelProber | null = null

  function ensureProber(): ChannelProber | null {
    if (!prober) {
      const transport = getChannelProbeTransport()
      if (!transport) return null
      prober = createChannelProber(transport)
    }
    return prober
  }

  /** 该频道当前有效结论（过期返回 undefined，UI 显示「未测」）。 */
  function probeResultOf(channelId: string): ChannelProbeResult | undefined {
    const r = store.results[channelId]
    return isChannelProbeFresh(r) ? r : undefined
  }

  /**
   * 探单个频道：多线路逐条兜底（前 3 条线路里第一条非 dead 即采用其结论）；
   * 全部 dead 才判 dead。取消（status unknown）不落库。
   * in-flight 短路（审查 #6）：chip 单测与批量测活并发时同一频道不打两轮。
   */
  async function probeOne(channel: Channel, signal?: AbortSignal): Promise<ChannelProbeResult | undefined> {
    const p = ensureProber()
    if (!p) return undefined
    if (store.isProbing(channel.id)) return undefined
    const routes = channel.routes.slice(0, MAX_ROUTES_PER_CHANNEL).map(r => r.url).filter(Boolean)
    if (!routes.length) return undefined
    store.setProbing(channel.id, true)
    try {
      let final: ChannelProbeResult | undefined
      for (const url of routes) {
        final = await p.probe(url, signal ? { signal } : undefined)
        if (final.status !== 'dead') break
      }
      if (signal?.aborted || final?.status === 'unknown') return undefined
      if (final) store.setResult(channel.id, final)
      return final
    }
    finally {
      store.setProbing(channel.id, false)
    }
  }

  const batchProgress = computed(() => ({
    done: batchDone.value,
    total: batchTotal.value,
    running: batchRunning.value,
  }))

  /**
   * 批量探活：默认跳过有新鲜结论的频道（force=true 全量重测）。
   * 取消：cancelBatch()——在途请求随 signal 中止，已出结论的保留。
   */
  async function probeMany(channels: Channel[], opts: { force?: boolean } = {}): Promise<void> {
    const p = ensureProber()
    if (!p || batchRunning.value) return
    const targets = opts.force
      ? channels.filter(c => !store.isProbing(c.id))
      : channels.filter(c => !probeResultOf(c.id) && !store.isProbing(c.id))
    if (!targets.length) return
    batchAbort?.abort()
    batchAbort = new AbortController()
    const signal = batchAbort.signal
    batchTotal.value = targets.length
    batchDone.value = 0
    batchRunning.value = true
    try {
      await parallelWithLimit(
        targets,
        BATCH_CONCURRENCY,
        async (ch) => {
          await probeOne(ch, signal)
          if (!signal.aborted) batchDone.value++
        },
        { shouldContinue: () => !signal.aborted },
      )
    }
    finally {
      if (batchAbort?.signal === signal) {
        batchRunning.value = false
        batchAbort = null
      }
    }
  }

  function cancelBatch(): void {
    batchAbort?.abort()
    batchAbort = null
    batchRunning.value = false
  }

  return {
    probeResultOf,
    probeOne,
    probeMany,
    cancelBatch,
    batchProgress,
    isProbing: store.isProbing,
  }
}
