// packages/shared/src/video/intro-skip/plan.ts
// 统一区间模型：三种数据源全部转成区间，起播 seek 与播放中区间检测共用（spec §4.3）。
import type { IntroSkipItem, SkipInterval } from '../stores/intro-skip'

export type SkipPlanSource = 'aniskip' | 'behavior' | 'default' | null

export interface IntroSkipPlan {
  /** OP 区间；进入区间 → seek 到 op.end（起播点在区间内时直接起播于 op.end） */
  op?: SkipInterval
  /** ED 区间；进入区间 → 切集/暂停（对应现有 outroStartTime = ed.start） */
  ed?: SkipInterval
  source: SkipPlanSource
}

export interface SkipDefaults {
  skipHeadSeconds: number
  skipEndSeconds: number
}

/** 三级降级：aniskip 集级 > behavior 番级 > 全局默认值。 */
export function buildSkipPlan(
  item: IntroSkipItem | null,
  episode: number,
  duration: number,
  defaults: SkipDefaults,
): IntroSkipPlan {
  const finiteDuration = Number.isFinite(duration) && duration > 0 ? duration : 0

  // 1. aniskip 集级区间（空区间 fetchedAt-only 不算命中 → 降级）
  const ep = item?.episodes?.[episode]
  if (ep && (ep.op || ep.ed)) {
    return { op: ep.op, ed: ep.ed, source: 'aniskip' }
  }

  // 2. behavior 番级 → 区间转换
  if (item && ((item.head != null && item.head > 0) || (item.tail != null && item.tail > 0))) {
    const op = item.head != null && item.head > 0 ? { start: 0, end: item.head } : undefined
    const ed = item.tail != null && item.tail > 0 && finiteDuration > 0
      ? { start: Math.max(0, finiteDuration - item.tail), end: finiteDuration }
      : undefined
    if (op || ed) return { op, ed, source: 'behavior' }
  }

  // 3. 全局默认值
  if (defaults.skipHeadSeconds > 0 || defaults.skipEndSeconds > 0) {
    const op = defaults.skipHeadSeconds > 0 ? { start: 0, end: defaults.skipHeadSeconds } : undefined
    const ed = defaults.skipEndSeconds > 0 && finiteDuration > 0
      ? { start: Math.max(0, finiteDuration - defaults.skipEndSeconds), end: finiteDuration }
      : undefined
    if (op || ed) return { op, ed, source: 'default' }
  }

  return { source: null }
}
