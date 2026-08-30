// packages/shared/src/video/intro-skip/useIntroSkip.ts
// 协调层：番级手动标记（LunaTV 式当前位置标记）> 全局默认值。
// AniSkip 在线解析链已移除（2026-08-30 用户决策：长番无数据覆盖，复杂度不值）。
import { useIntroSkipStore } from '../stores/intro-skip'
import { normalizeTitle } from '../utils/title-normalize'
import { buildSkipPlan, type IntroSkipPlan } from './plan'
import { usePlayerStore } from '../stores/player'

export function useIntroSkip() {
  const store = useIntroSkipStore()
  const player = usePlayerStore()

  /** 两级降级：番级手动标记 > 全局默认值。 */
  function getPlan(filmName: string, duration: number): IntroSkipPlan {
    const { id } = normalizeTitle(filmName)
    if (!id) return { source: null }
    return buildSkipPlan(store.getSkip(id), duration, {
      skipHeadSeconds: player.skipHeadSeconds,
      skipEndSeconds: player.skipEndSeconds,
    })
  }

  /** 该番是否已有手动标记（决定教学按钮是否显示）。 */
  function hasPerFilmData(filmName: string): boolean {
    const { id } = normalizeTitle(filmName)
    if (!id) return false
    const item = store.getSkip(id)
    if (!item) return false
    return (item.head != null && item.head > 0) || (item.tail != null && item.tail > 0)
  }

  /** 某一类标记（head/tail）是否已存在——粗略记录不得覆盖精确标记。 */
  function hasMark(filmName: string, kind: 'head' | 'tail'): boolean {
    const { id } = normalizeTitle(filmName)
    if (!id) return false
    const v = store.getSkip(id)?.[kind]
    return v != null && v > 0
  }

  /**
   * 显式标记：把播放器当前位置记为片头结束点（head）/ 片尾开始点（tail 传距结尾偏移）。
   * 部分更新语义——只更新传入字段，标记过精确位置的不会被粗略记录覆盖。
   */
  function recordBehavior(filmName: string, head?: number, tail?: number) {
    const { id } = normalizeTitle(filmName)
    if (!id) return
    store.setBehavior(id, head, tail)
  }

  return { getPlan, hasPerFilmData, hasMark, recordBehavior, store }
}
