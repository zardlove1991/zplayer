/**
 * 连载状态归一化
 *
 * 站点状态文案五花八门（连载中/连载/已完结/完本/完結/未完结/finished…），
 * UI 徽标需要二值判定（连载中=强调色 / 已完结=中性灰），不能拿原文直接比。
 * 原文始终随字段透传展示，这里只做归类。
 */

/** 连载/完结词表（适配器「状态：」兜底扫描用：值未命中词表一律不采信，挡掉「授权状态：VIP」类同形字段） */
export const NOVEL_STATUS_WORDS = /未完|已完|完本|完结|完結|终章|終章|连载|連載|更新中|断更|停更|finished|completed|ongoing/i

/** 归一化状态 */
export type NovelStatusKind = 'ongoing' | 'finished' | 'unknown'

/**
 * 站点状态原文 → ongoing / finished / unknown
 *
 * 「未完结」「未完待续」含「完」但语义是连载中，必须在完结判定之前拦下。
 */
export function normalizeNovelStatus(status?: string | null): NovelStatusKind {
  const s = (status || '').trim()
  if (!s) return 'unknown'
  if (/未完|连载|連載|更新中|ongoing/i.test(s)) return 'ongoing'
  if (/完结|完本|完結|已完|终章|終章|全文完|finished|completed/i.test(s)) return 'finished'
  return 'unknown'
}
