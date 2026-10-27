import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { ChannelProbeResult } from '../channel-probe'

/**
 * 频道级探活结果 store（批次 F）。独立轻量 store（plan 允许：沿用 C13 health store
 * 形态或独立），键 = Channel.id（`{sourceId}_{group}_{name}_{index}` 生成即含源 id，
 * 跨源唯一）。探活是设备当时的网络结论——**不进 sync**（沿 video-quality 惯例）。
 *
 * 过期口径在 channel-probe.ts 的 isChannelProbeFresh（成功 30min / 失败 2min），
 * 读取方一律经它过滤，store 本身不做惰性清理。
 */
export const useChannelProbeStore = defineStore('live-channel-probe', () => {
  /** channelId → 探活结果 */
  const results = ref<Record<string, ChannelProbeResult>>({})
  /** 探活中的 channelId 集合（瞬态，不持久化） */
  const probing = ref<Set<string>>(new Set())

  function setResult(channelId: string, result: ChannelProbeResult): void {
    results.value[channelId] = result
  }

  function isProbing(channelId: string): boolean {
    return probing.value.has(channelId)
  }

  function setProbing(channelId: string, value: boolean): void {
    const next = new Set(probing.value)
    if (value) next.add(channelId)
    else next.delete(channelId)
    probing.value = next
  }

  /** 启动清理：删掉已不在频道列表里的孤儿结果（重 sync 后 id 变化的旧结论作废）。 */
  function pruneOrphans(validIds: string[]): void {
    const valid = new Set(validIds)
    for (const id of Object.keys(results.value)) {
      if (!valid.has(id)) delete results.value[id]
    }
  }

  return { results, probing, setResult, isProbing, setProbing, pruneOrphans }
}, {
  persist: {
    paths: ['results'],
  },
})
