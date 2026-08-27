import { useIntroSkipStore } from '../stores/intro-skip'
import { normalizeTitle } from '../utils/title-normalize'

export interface SkipPlan {
  /** 片头跳过秒数（OP 结束点）。 */
  head: number
  /** 片尾跳过秒数（ED 起点 = 总时长 - tail）。 */
  tail: number
  /** 数据来源。 */
  source: 'behavior' | 'manual' | null
}

/**
 * 跳过片头片尾 composable（行为学习版）。
 * 给播放器用：按"本地缓存 → 无数据"两级解析跳过计划。
 * 外部数据库（AniSkip/Jikan）在中国被墙，已移除；所有跳过数据来自用户行为学习。
 */
export function useIntroSkip() {
  const store = useIntroSkipStore()

  /** 本地缓存查找（同步）。 */
  function getCached(filmName: string): SkipPlan | null {
    const id = normalizeTitle(filmName)
    if (!id) return null
    const item = store.getSkip(id)
    if (!item) return null
    return { head: item.head, tail: item.tail, source: item.source }
  }

  /**
   * 记录一次行为学习（用户手动跳过片头/片尾）。
   * @param filmName 番剧片名
   * @param head 用户拖到的位置 = OP 结束点（秒）
   * @param tail 片尾跳过秒数（秒）；纯片头跳过时不传
   */
  function recordBehavior(filmName: string, head: number, tail = 0) {
    const id = normalizeTitle(filmName)
    if (!id) return
    store.setSkip(id, Math.round(head), Math.round(tail), 'behavior')
  }

  return {
    getCached,
    recordBehavior,
    store,
  }
}
