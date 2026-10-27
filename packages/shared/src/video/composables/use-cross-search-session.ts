import { computed, ref } from 'vue'
import { useSiteStore } from '../stores/site'
import { useFilm } from './useFilm'
import type { CrossSearchHit, SourceSearchOutcome } from './useFilm'
import { CROSS_SEARCH_MAX_TOTAL } from './useFilm'
import { sortSearchResults } from '../utils/search-relevance'

// ─── 跨源搜索会话（N1 收编，2026-10-25）：搜索页编排的唯一实现 ───
//
// 批次 B（2026-10-23）把引擎（crossSourceSearch：逐源死线/多页/相关性/flight）建好了，但
// 「发起方一侧」的编排（代际守卫 + 渐进 merge + 失败源重试 + 截断提示）只活在 desktop
// Search.vue（~225 行），mobile/TV 各自手写换词 seq 守卫、无渐进上屏。本会话把它收编：
//
//   run(keyword)      —— 全套编排：abort 旧轮 + 新代际 token + chips 快照 + 渐进 merge + R1 保护
//   retrySource(id)   —— 单源重试（R2：换词后丢弃重试结果）
//   abort()/reset()   —— 卸载中断 / 清空（reset 连代际一起作废，清空后晚到结果不落屏）
//
// 三条从 desktop 原样迁入的不变式（原审查编号保留）：
//   B1 换词代际：旧轮的 await 返回值 / 晚到 onSource 批次 / finally 都不得覆写新搜索状态；
//   R1 重试成果保护：重试已成功、但主轮终态仍失败的源，终值整体覆盖时保留重试批次；
//   R2 重试代际：重试慢源期间用户换词，重试结果丢弃。
//
// 与引擎的分工：引擎管网络（flight/死线/过滤/排序口径），session 管状态归属（谁的结果
// 才有资格落屏）。engine 注入缝供单测换桩（生产默认 useFilm()，两个 adapter = 真缝）。

/** 依赖注入缝：测试注入桩引擎，生产默认真实 useFilm。 */
export interface CrossSearchSessionDeps {
  engine?: Pick<ReturnType<typeof useFilm>, 'crossSourceSearch' | 'retrySourceSearch'>
  /**
   * 批次 E（desktop 专属）：搜索参与过滤——自动停用源不参与轮次。传入即透传给引擎
   * crossSourceSearch（siteFilter 进 flight key，带过滤轮次与全量轮次不互相搭车）。
   * mobile/TV 不传 = 全量轮次，行为零变化。
   */
  siteFilter?: (site: { id: string, name: string, type: string }) => boolean
  /** 批次 E：轮次收尾 + 手动重试的每源成败落库（desktop 传 recordSearchOutcomes 的包装）。 */
  recordHealth?: (outcomes: SourceSearchOutcome[]) => void
  /** 批次 E：chips 快照的站点列表（desktop 传「启用 − 自动停用」后的列表；缺省 enabledSites）。 */
  listSites?: () => Array<{ id: string, name: string }>
}

/** 状态条芯片：逐源就绪状态（desktop/TV/mobile 渲染口径共用）。 */
export interface CrossSourceChip {
  siteId: string
  siteName: string
  status: 'pending' | 'ok' | 'failed'
  timedOut?: boolean
  count: number
  error?: string
  /** 会话簿记（非渲染字段）：该源当前批次来自一次成功交付（主轮或重试），R1 判据 */
  deliveredOk?: boolean
}

export function useCrossSearchSession(deps: CrossSearchSessionDeps = {}) {
  const film = deps.engine ?? useFilm()
  const siteStore = useSiteStore()

  const results = ref<CrossSearchHit[]>([])
  const chips = ref<CrossSourceChip[]>([])
  const truncated = ref(false)
  const loading = ref(false)
  const retryingSiteId = ref<string | null>(null)

  // 换词/卸载时 abort 上一轮；每个轮次一个新 controller，兼作代际 token（B1/R2：
  // 旧轮返回值/晚到的 onSource 批次/晚到的重试结果都拿它校验，防止覆写新搜索状态）
  let currentAbort: AbortController | null = null
  /** 本轮查询词：渐进 merge 的排序口径用轮次词，而非输入框实时值（S2） */
  let activeQuery = ''
  /** 主轮 onSummary 的终态 outcomes（R1 判断「重试成功的源在主轮里是否失败」） */
  let lastSummaryOutcomes: SourceSearchOutcome[] = []

  function applySourceOutcome(outcome: SourceSearchOutcome) {
    // 渐进 merge：该源旧批次整体替换为新批次，再全量重排（≤300 条排序开销可忽略；
    // 与引擎终值同一排序口径，最终覆盖时不闪变）
    const kept = results.value.filter(h => h.sourceId !== outcome.siteId)
    results.value = sortSearchResults(kept.concat(outcome.list), activeQuery).slice(0, CROSS_SEARCH_MAX_TOTAL)
    const chip = chips.value.find(c => c.siteId === outcome.siteId)
    if (chip) {
      chip.status = outcome.ok ? 'ok' : 'failed'
      chip.timedOut = outcome.timedOut
      chip.count = outcome.list.length
      chip.error = outcome.error
      if (outcome.ok) chip.deliveredOk = true
    }
  }

  const readyCount = computed(() => chips.value.filter(c => c.status !== 'pending').length)
  const failedChips = computed(() => chips.value.filter(c => c.status === 'failed'))

  /**
   * 发起一轮跨源搜索（全套编排）。**永不 reject**（引擎实际不抛；异常收敛为清空结果），
   * resolve 值 = 实际落屏的终值（含 R1 保护后的），被换词作废的轮次 resolve []。
   */
  async function run(keyword: string): Promise<CrossSearchHit[]> {
    const q = keyword.trim()
    if (!q) return results.value
    // abort 上一轮并换新代际 token：旧轮的 onSource 批次停发（引擎侧 signal 门控），
    // 返回值/finally 也不再落屏（session 侧代际校验，双保险）
    currentAbort?.abort()
    const round = new AbortController()
    currentAbort = round
    activeQuery = q
    lastSummaryOutcomes = []
    results.value = []
    truncated.value = false
    const snapshot = deps.listSites ? deps.listSites() : siteStore.enabledSites
    chips.value = snapshot.map(s => ({ siteId: s.id, siteName: s.name, status: 'pending', count: 0 }))
    loading.value = true
    try {
      // 渐进回调驱动上屏；最终 await 值与渐进状态同口径（同排序同截断），覆盖不闪变。
      // onSource 闭包自带代际校验：不依赖引擎的 signal 门控（那只是省 dispatch 的优化）
      const final = await film.crossSourceSearch(q, {
        signal: round.signal,
        onSource: o => { if (currentAbort === round) applySourceOutcome(o) },
        onSummary: (s) => {
          if (currentAbort !== round) return
          truncated.value = s.truncated
          lastSummaryOutcomes = s.outcomes
        },
        ...(deps.siteFilter ? { siteFilter: deps.siteFilter } : {}),
        ...(deps.recordHealth ? { recordHealth: deps.recordHealth } : {}),
      })
      // B1：abort 同步 resolve 旧轮的 await 续体——换词后落在这里的是旧关键词快照，直接丢弃
      if (currentAbort !== round) return []
      // R1：重试已成功、但主轮终态仍失败的源，终值里是空批——保留重试成果不被整体覆盖
      const keepSites = new Set(
        chips.value
          .filter(c => c.deliveredOk && !lastSummaryOutcomes.find(o => o.siteId === c.siteId)?.ok)
          .map(c => c.siteId),
      )
      let applied: CrossSearchHit[]
      if (keepSites.size) {
        const kept = results.value.filter(h => keepSites.has(h.sourceId))
        const rest = final.filter(h => !keepSites.has(h.sourceId))
        applied = sortSearchResults(rest.concat(kept), q).slice(0, CROSS_SEARCH_MAX_TOTAL)
      }
      else {
        applied = final
      }
      results.value = applied
      return applied
    }
    catch {
      if (currentAbort !== round) return []
      results.value = []
      return []
    }
    finally {
      if (currentAbort === round) loading.value = false
    }
  }

  /** 单源重搜（状态条「失败源可点重试」）：不走 flight，R2 换词丢弃。 */
  async function retrySource(siteId: string): Promise<void> {
    const q = activeQuery
    if (!q || retryingSiteId.value) return
    retryingSiteId.value = siteId
    const round = currentAbort // 代际：重试慢源期间用户换词则丢弃结果（R2）
    const chip = chips.value.find(c => c.siteId === siteId)
    if (chip) chip.status = 'pending'
    try {
      const outcome = await film.retrySourceSearch(siteId, q)
      if (outcome && currentAbort === round) {
        applySourceOutcome(outcome)
        // 批次 E（审查 #3）：手动重试也是一次真实搜索成败——成功要清 failStreak，
        // 否则「重试明明成功、下次失败仍按连败升级」跟阶梯目标矛盾
        deps.recordHealth?.([outcome])
      }
    }
    finally {
      retryingSiteId.value = null
    }
  }

  /** 中断当前轮（组件卸载）：连代际一起作废——晚到的批次/续体/在途重试全部丢弃（session 自守卫，不依赖引擎 signal 门控）。loading 一并复位（run 时总会重置，无重入风险）。 */
  function abort(): void {
    currentAbort?.abort()
    currentAbort = null
    loading.value = false
  }

  /** 清空会话（输入框清空等）：连代际一起作废——清空后晚到结果不回填（修复旧「清空后被迟到轮回填」）。 */
  function reset(): void {
    currentAbort?.abort()
    currentAbort = null
    activeQuery = ''
    lastSummaryOutcomes = []
    results.value = []
    chips.value = []
    truncated.value = false
    loading.value = false
    retryingSiteId.value = null
  }

  return {
    results,
    chips,
    truncated,
    loading,
    retryingSiteId,
    readyCount,
    failedChips,
    run,
    retrySource,
    abort,
    reset,
  }
}

export type CrossSearchSession = ReturnType<typeof useCrossSearchSession>
