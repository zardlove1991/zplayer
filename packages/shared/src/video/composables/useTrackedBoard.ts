/**
 * 追番看板合并视图（批次 F）——收藏/历史/跟踪三套数据的 siteId::id 归一派生层。
 *
 * 动机（研究文档方向 5）：FavoriteItem 与 TrackedItem 是两套独立数据，同一部剧可能
 * 既收藏又被跟踪（syncTracking 本就是 收藏∪历史 派生）；TopBarCalendar 已有一版视图级
 * 归并（dedupeKey），这里是通用化下沉，给将来的追番面板/移动端复用。
 * **纯派生层，不动存储**：输入三个列表，输出合并行；status 经 normalizeWatchStatus 归一。
 */
import { computed } from 'vue'
import type { FavoriteItem } from '../stores/favorite'
import type { HistoryItem } from '../stores/history'
import type { TrackedItem, UpdateEvent, WatchStatus } from '../stores/updates'
import { normalizeWatchStatus } from '../stores/updates'
import { useFavoriteStore } from '../stores/favorite'
import { useHistoryStore } from '../stores/history'
import { useUpdatesStore } from '../stores/updates'

export interface TrackedBoardRow {
  /** `siteId::id`（与 TopBarCalendar dedupeKey 同构） */
  key: string
  id: string
  siteId: string
  name: string
  pic?: string
  /** 在收藏里 */
  isFavorite: boolean
  /** 在历史里（看过至少一部分） */
  inHistory: boolean
  /** 被跟踪（有更新时间线） */
  isTracked: boolean
  status: WatchStatus
  newCount: number
  lastEpisodeCount: number
  /** 最新更新事件（无则 undefined） */
  lastEvent?: UpdateEvent
  /** 收藏 addedAt / 历史 updatedAt / 跟踪 addedAt 取最大（最近活跃） */
  lastActivityAt: number
}

/** 纯函数合并（单测直调）：收藏 ∪ 历史 ∪ 跟踪，按 siteId::id 归一。 */
export function mergeTrackedBoard(
  favorites: FavoriteItem[],
  history: HistoryItem[],
  tracked: TrackedItem[],
): TrackedBoardRow[] {
  const rows = new Map<string, TrackedBoardRow & { _activity: number[] }>()
  const touch = (key: string, init: Partial<TrackedBoardRow> & { id: string, siteId: string, name: string }) => {
    let row = rows.get(key)
    if (!row) {
      row = {
        key,
        id: init.id,
        siteId: init.siteId,
        name: init.name,
        pic: init.pic,
        isFavorite: false,
        inHistory: false,
        isTracked: false,
        status: 'watching',
        newCount: 0,
        lastEpisodeCount: 0,
        lastActivityAt: 0,
        _activity: [],
      }
      rows.set(key, row)
    }
    if (init.pic && !row.pic) row.pic = init.pic
    return row
  }

  for (const f of favorites) {
    const row = touch(`${f.siteId}::${f.id}`, f)
    row.isFavorite = true
    row._activity.push(f.addedAt)
  }
  for (const h of history) {
    const row = touch(`${h.siteId}::${h.id}`, h)
    row.inHistory = true
    row._activity.push(h.updatedAt)
  }
  for (const t of tracked) {
    const row = touch(`${t.siteId}::${t.id}`, t)
    row.isTracked = true
    row.status = normalizeWatchStatus(t.status)
    row.newCount = t.newCount
    row.lastEpisodeCount = t.lastEpisodeCount
    row.lastEvent = t.events[0]
    row._activity.push(t.addedAt, t.lastCheckedAt)
  }

  return [...rows.values()]
    .map(({ _activity, ...row }) => ({
      ...row,
      lastActivityAt: Math.max(0, ..._activity),
    }))
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

/** 组合式封装：三 store → 合并看板（响应式派生）。 */
export function useTrackedBoard() {
  const favoriteStore = useFavoriteStore()
  const historyStore = useHistoryStore()
  const updatesStore = useUpdatesStore()

  const rows = computed(() => mergeTrackedBoard(
    favoriteStore.favorites,
    historyStore.history,
    updatesStore.tracked,
  ))

  const byStatus = computed(() => {
    const map: Record<WatchStatus, TrackedBoardRow[]> = { want: [], watching: [], done: [], dropped: [] }
    for (const r of rows.value) map[r.status].push(r)
    return map
  })

  return { rows, byStatus }
}
