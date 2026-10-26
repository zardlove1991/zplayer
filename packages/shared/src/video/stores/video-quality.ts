import { defineStore } from 'pinia'
import { ref } from 'vue'
import {
  isQualityEntryFresh,
  mergeQualityEntries,
  qualityKey,
  type QualityEntry,
} from '../quality'

// 画质缓存 store（批次 C）：键 siteId:vodId（同一源不同剧画质不同）。
// **刻意不进 SYNC_DOMAINS**（sync/domains.ts 有登记注释）：画质是设备无关的流信息，
// 进 sync 只膨胀快照，没有跨设备同步价值。
export const useVideoQualityStore = defineStore('video-quality', () => {
  const entries = ref<Record<string, QualityEntry>>({})

  /** 读缓存：过期条目按不存在处理（读取路径过滤，见 isQualityEntryFresh 注释）。 */
  function get(siteId: string, vodId: string): QualityEntry | undefined {
    const entry = entries.value[qualityKey(siteId, vodId)]
    return entry && isQualityEntryFresh(entry) ? entry : undefined
  }

  /** 写入：经 mergeQualityEntries 合并（play>probe / play 取 max / 明确档位不被测不出抹掉）。 */
  function record(siteId: string, vodId: string, incoming: QualityEntry): void {
    entries.value = mergeQualityEntries(entries.value, { [qualityKey(siteId, vodId)]: incoming })
  }

  return { entries, get, record }
}, {
  persist: true,
})
