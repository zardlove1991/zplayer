import type { SiteHealth, SourceSearchOutcome } from '@zplayer/shared/video'
import {
  applySearchOutcome,
  createSiteHealthChecker,
  isSourceSearchDisabled,
  SOURCE_SEARCH_DISABLED_PERMANENT,
} from '@zplayer/shared/video'
import { useSiteHealthStore } from '@/stores/site-health'

/**
 * 视频源健康检测（C13 补齐：probe/骨架唯一实现在 shared/video，本文件是桌面端
 * store 绑定）。checkOneInline = 工厂 runCheck：编辑弹窗纯检测不写 store。
 *
 * 批次 E 增补：搜索健康阶梯（LibreTV 同款自动停用）也挂在同一条健康记录上。
 * - mergeRecord：能力探测产出新记录时保留 failStreak/disabledUntil 等阶梯字段；
 * - recordSearchOutcomes：跨源搜索轮次收尾时逐源落一次成败（Search.vue / 换源面板）；
 * - isDisabled / restoreSource：UI 过滤与「一键恢复」。
 * mobile/TV 不接这三件套，搜索行为零变化（shared useFilm 默认零记录）。
 */
const checker = createSiteHealthChecker(() => useSiteHealthStore(), {
  mergeRecord: (fresh, prev) => {
    if (!prev) return fresh
    const merged: SiteHealth = { ...fresh }
    if (prev.failStreak != null) merged.failStreak = prev.failStreak
    if (prev.disableLevel != null) merged.disableLevel = prev.disableLevel
    if (prev.disabledUntil != null) merged.disabledUntil = prev.disabledUntil
    if (prev.lastOutcomeAt != null) merged.lastOutcomeAt = prev.lastOutcomeAt
    return merged
  },
})

export function useSiteHealth() {
  const store = useSiteHealthStore()

  /**
   * 落一轮搜索的每源成败，返回**本次新进入自动停用**的源（调用方分级 toast 用）。
   * 停用中（被 siteFilter 滤掉）的源不会出现在 outcomes 里，天然不会重复触发。
   */
  function recordSearchOutcomes(
    outcomes: SourceSearchOutcome[],
  ): Array<{ siteId: string, siteName: string, permanent: boolean }> {
    const now = Date.now()
    const newlyDisabled: Array<{ siteId: string, siteName: string, permanent: boolean }> = []
    for (const o of outcomes) {
      const prev = store.results[o.siteId]
      const wasDisabled = isSourceSearchDisabled(prev, now)
      // applySearchOutcome 保留记录上的其它字段（status/capabilities/…）
      const next: SiteHealth = prev
        ? applySearchOutcome(prev, o.ok, now)
        : {
            siteId: o.siteId,
            status: 'unknown',
            checkedAt: 0,
            ...applySearchOutcome(undefined, o.ok, now),
          }
      store.setResult(next)
      if (!wasDisabled && isSourceSearchDisabled(next, now)) {
        newlyDisabled.push({
          siteId: o.siteId,
          siteName: o.siteName,
          permanent: next.disabledUntil === SOURCE_SEARCH_DISABLED_PERMANENT,
        })
      }
    }
    return newlyDisabled
  }

  /** 一键恢复：清掉该源的健康记录（阶梯与探测结论一并作废，等同「重新认识这个源」）。 */
  function restoreSource(siteId: string) {
    delete store.results[siteId]
  }

  return {
    runCheck: checker.runCheck,
    checkOne: checker.checkOne,
    checkAllInBackground: checker.checkAllInBackground,
    checkOneInline: checker.runCheck,
    recordSearchOutcomes,
    restoreSource,
  }
}
