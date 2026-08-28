// packages/shared/src/video/stores/intro-skip.ts
import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface SkipInterval {
  start: number
  end: number
}

export interface EpisodeSkipData {
  op?: SkipInterval
  ed?: SkipInterval
  /** 空区间（found:false）也记录，同集不重查（spec §4.6） */
  fetchedAt: number
}

export interface IntroSkipItem {
  /** 归一化片名含季：「进击的巨人 第二季」→ 进击的巨人|s2 */
  id: string
  /** MAL 条目 ID（取自 AniList Media.idMal；behavior-only 条目无此字段） */
  malId?: number
  /** AniSkip 集级区间，按集惰性填充 */
  episodes?: Record<number, EpisodeSkipData>
  /** behavior 显式记录（番级粗粒度，秒） */
  head?: number
  tail?: number
  updatedAt: number
}

export const useIntroSkipStore = defineStore('intro-skip', () => {
  const items = ref<IntroSkipItem[]>([])

  function getSkip(id: string): IntroSkipItem | null {
    return items.value.find(s => s.id === id) ?? null
  }

  /**
   * 写入 AniSkip 解析结果。
   * malId 保险丝：同 key 解析出不同 malId → 拒绝覆盖（跨季误折叠防护，spec §4.2）。
   * 返回是否写入成功。
   */
  function setAniskip(id: string, malId: number, episode: number, data: EpisodeSkipData): boolean {
    const existing = items.value.find(s => s.id === id)
    const now = Date.now()
    if (existing) {
      if (existing.malId != null && existing.malId !== malId) {
        console.warn(`[intro-skip] malId 保险丝触发: ${id} 已缓存 ${existing.malId}，拒绝覆盖为 ${malId}`)
        return false
      }
      existing.malId = malId
      existing.episodes = existing.episodes || {}
      existing.episodes[episode] = data
      existing.updatedAt = now
      return true
    }
    items.value.push({ id, malId, episodes: { [episode]: data }, updatedAt: now })
    return true
  }

  /**
   * behavior 显式记录：部分更新语义——只更新传入字段
   * （先学片尾再点片头不会清掉 tail，spec 决策 #9 细化）。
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

  return { items, getSkip, setAniskip, setBehavior, removeSkip, clearSkips }
}, {
  persist: true,
})
