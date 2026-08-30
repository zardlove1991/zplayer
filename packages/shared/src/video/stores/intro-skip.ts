// packages/shared/src/video/stores/intro-skip.ts
import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface SkipInterval {
  start: number
  end: number
}

export interface IntroSkipItem {
  /** 归一化片名含季：「进击的巨人 第二季」→ 进击的巨人|s2 */
  id: string
  /** 片头结束点（秒）：起播落在此区间内 → seek 到 head */
  head?: number
  /** 片尾开始点（秒，距结尾偏移）：进入区间 → 切集/暂停 */
  tail?: number
  updatedAt: number
}

export const useIntroSkipStore = defineStore('intro-skip', () => {
  const items = ref<IntroSkipItem[]>([])

  function getSkip(id: string): IntroSkipItem | null {
    return items.value.find(s => s.id === id) ?? null
  }

  /**
   * 显式标记（LunaTV 式：把播放器当前位置标为片头结束点/片尾开始点）。
   * 部分更新语义——只更新传入字段（先标片尾再标片头不会清掉 tail）。
   */
  function setBehavior(id: string, head?: number, tail?: number): void {
    const existing = items.value.find(s => s.id === id)
    const now = Date.now()
    if (existing) {
      if (head != null) existing.head = head
      if (tail != null) existing.tail = tail
      existing.updatedAt = now
    } else {
      items.value.push({
        id,
        ...(head != null ? { head } : {}),
        ...(tail != null ? { tail } : {}),
        updatedAt: now,
      })
    }
  }

  function removeSkip(id: string) {
    const idx = items.value.findIndex(s => s.id === id)
    if (idx !== -1) items.value.splice(idx, 1)
  }

  function clearSkips() {
    items.value = []
  }

  return { items, getSkip, setBehavior, removeSkip, clearSkips }
}, {
  persist: true,
})
