import { defineStore } from 'pinia'
import { ref } from 'vue'

/** 跳过数据来源：behavior=用户行为学习，manual=手动设置。外部数据库（AniSkip）已移除（中国被墙）。 */
export type IntroSkipSource = 'behavior' | 'manual'

export interface IntroSkipItem {
  /** 查找 key：归一化片名。 */
  id: string
  /** OP 结束秒数（片头跳过点）。 */
  head: number
  /** ED 起点 = 总时长 - tail（片尾跳过秒数）。 */
  tail: number
  source: IntroSkipSource
  updatedAt: number
}

export const useIntroSkipStore = defineStore('intro-skip', () => {
  const items = ref<IntroSkipItem[]>([])

  function getSkip(id: string): IntroSkipItem | null {
    return items.value.find(s => s.id === id) ?? null
  }

  function setSkip(id: string, head: number, tail: number, source: IntroSkipSource) {
    const existing = items.value.find(s => s.id === id)
    const now = Date.now()
    if (existing) {
      existing.head = head
      existing.tail = tail
      existing.source = source
      existing.updatedAt = now
    } else {
      items.value.push({ id, head, tail, source, updatedAt: now })
    }
  }

  function removeSkip(id: string) {
    const idx = items.value.findIndex(s => s.id === id)
    if (idx !== -1) items.value.splice(idx, 1)
  }

  function clearSkips() {
    items.value = []
  }

  return {
    items,
    getSkip,
    setSkip,
    removeSkip,
    clearSkips,
  }
}, {
  persist: true,
})
