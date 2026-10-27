import { useSource } from './useSource'
import { filterRelevantResults, sortSearchResults } from '../utils/search-relevance'
import type { CmsVideo } from '../adapters/types'

// ─── 跨源聚合搜索（批次 B 重写：逐源死线 + 多页抓取 + 相关性过滤 + 渐进回调）───
//
// 旧实现的三个真问题（2026-10 LibreTV 对标，docs/LIBRETV-DEV-PLAN-2026-10.md 批次 B）：
// 1. Promise.race(所有源, 8s 整体超时) 超时返回全空——一个慢源拖死整页，快源已到的结果一并丢弃；
// 2. 每源只搜第 1 页限 20 条——长尾资源在源站分页里搜不到；
// 3. 无相关性过滤——源站分词/OR 模糊搜索返回一堆无关片名。
//
// 单源流程结构（对标 LibreTV api/search/route.ts 的 searchSource）：
//   第一页 → 读源站 pageCount → 并行抓 min(pageCount, 3) 页（单页失败只丢该页）
//   → 源内去重 → 相关性过滤（site.type 白名单，宁空勿错）→ 每源截断 60 条
//   整源受 perSourceTimeoutMs（默认 10s）死线约束，到点结算 {ok:false, timedOut:true}。

export interface CrossSearchHit {
  source: string
  sourceId: string
  video: CmsVideo
}

export interface SourceSearchOutcome {
  siteId: string
  siteName: string
  ok: boolean
  list: CrossSearchHit[]
  error?: string
  /** 源死线到点被掐（源可能只是慢 ≠ 失败，UI 展示要区分） */
  timedOut?: boolean
  ms: number
}

export interface CrossSourceSearchSummary {
  /** 去重排序截断后的最终条数 */
  total: number
  /** 是否因超过 MAX_TOTAL 被截断（UI 提示「仅显示前 N 条」） */
  truncated: boolean
  outcomes: SourceSearchOutcome[]
}

export interface CrossSourceSearchOpts {
  /**
   * 逐源结算回调（渐进上屏用）：每源 settle 即调一次，先到先推。
   * **只归当轮发起方**（见 crossSourceSearch 的 flight 语义注释），跟随者不会收到。
   */
  onSource?: (outcome: SourceSearchOutcome) => void
  /** 网络轮次完成后的终态汇总（截断标记 + 全部 outcome）。同样只归发起方。 */
  onSummary?: (summary: CrossSourceSearchSummary) => void
  /** 单源总死线（含所有分页），默认 10s。是网络轮次参数——跟随者共享发起方的值。 */
  perSourceTimeoutMs?: number
  /**
   * 中断信号：abort 后 crossSourceSearch 立即返回**已完成源的并集**（不是空）。
   * 只作用于发起方的等待，不会中断网络轮次本身（跟随者还在等同一轮）。
   */
  signal?: AbortSignal
  /**
   * 相关性过滤：'auto'（默认）= 仅 CMS 类源站过滤（bilibili 相关视频标题常不含关键词、
   * emby/alist 搜索本来就精确，过滤会误杀）；'off' = 全关（换源链宁滥勿缺，有打分器兜底）。
   */
  relevance?: 'auto' | 'off'
  /**
   * 每源结算后的批量回调（批次 E：桌面侧落搜索健康阶梯）。**只归当轮发起方**，
   * 在网络轮次跑完（所有源 settle，含超时/失败）后一次性交付全部 outcomes。
   * shared 默认零记录——mobile/TV 不传，行为零变化。
   */
  recordHealth?: (outcomes: SourceSearchOutcome[]) => void
  /**
   * 站点过滤（批次 E：桌面搜索前过滤「自动停用」源）。提供时参与 flight key 隔离——
   * 带过滤的轮次与不带过滤的轮次结果集不同，不能互相搭车。
   */
  siteFilter?: (site: { id: string, name: string, type: string }) => boolean
}

/** 每源条数上限（多页合并去重过滤后截断）。 */
const PER_SOURCE_LIMIT = 60
/** 每源最多抓取的页数（含第一页）：min(源站 pageCount, 3)。 */
const MAX_PAGES_PER_SOURCE = 3
/** 单源总死线默认值。 */
const DEFAULT_PER_SOURCE_TIMEOUT_MS = 10_000
/** 聚合总量上限：排序后截断（mobile z-paging 一次性渲染 60×N 源会卡）。导出供 UI 提示复用。 */
export const CROSS_SEARCH_MAX_TOTAL = 300
const MAX_TOTAL = CROSS_SEARCH_MAX_TOTAL
/** 相关性过滤白名单：仅 CMS 采集类（分词/OR 模糊搜索的重灾区）。 */
const RELEVANCE_FILTER_TYPES: ReadonlySet<string> = new Set([
  't0', 't1', 't3-appys-v2', 't4-drpys', 't4-drpyjs0', 't4-catvod',
])

/**
 * 模块级 single-flight：同关键词并发搜索共享**同一轮网络请求**（连点/多组件同时触发只打一轮）。
 *
 * 手写而非复用 core/concurrency 的 createSingleFlight：本处 flight 语义有两条 createSingleFlight
 * 表达不了的约定（批次 B 红线）——
 * 1. **回调只归发起方**：onSource/onSummary 是发起方页面装的监听，跟随者共享的是网络轮次
 *    Promise，绝不能收到别人的回调（runRound 只认识发起方的 opts，跟随者的回调没有入口）；
 * 2. **signal/提前返回不进网络轮次**：发起方 abort 只结束自己的等待（拿已完成并集返回），
 *    网络轮次跑完全程供后来跟随者；perSourceTimeoutMs 是网络轮次固有参数跟发起方走，
 *    relevance 进 flight key（同词不同口径不打同一轮，见 crossSourceSearch 内注释）。
 *
 * 跟随者自带兜底超时（比发起方宽 1.5s）：轮次若因发起方提前返回而仍在跑，跟随者不会
 * 等到天荒地老——到点拿已完成并集快照返回。网络轮次 settle 后 Map 条目由 finally 摘除。
 */
interface InflightRound {
  promise: Promise<CrossSearchHit[]>
  /** 网络轮次可观察状态（发起方与跟随者共用的「已完成源并集」来源） */
  state: RoundState
}
const inflightRounds = new Map<string, InflightRound>()

/** 网络轮次的可观察状态：发起方提前返回时取「已完成源并集」快照用。 */
interface RoundState {
  settled: CrossSearchHit[]
  outcomes: SourceSearchOutcome[]
  finalList: CrossSearchHit[]
  truncated: boolean
  /** 轮次跑完（终值/汇总已就绪）；发起方提前返回时为 false */
  completed: boolean
}

export function useFilm() {
  const { currentAdapter, sites, getAdapter } = useSource()

  // Step 2 守卫统一收口：capabilities 声明 + 方法存在双检查，不支持则降级（空/null）而非抛错。
  // 走 useFilm 的调用方（desktop Player/Search 主路径、缓存按钮、petBridge）自动获得降级。

  async function getCategories() {
    const a = currentAdapter.value
    if (!a?.capabilities.categories || !a.getCategories) return []
    return a.getCategories()
  }

  async function getVideoList(tid: string, page: number, filters?: Record<string, any>) {
    const a = currentAdapter.value
    if (!a?.capabilities.list || !a.getVideoList) return null
    return a.getVideoList(tid, page, filters)
  }

  async function getVideoDetail(id: string) {
    const a = currentAdapter.value
    if (!a?.capabilities.detail || !a.getVideoDetail) return null
    return a.getVideoDetail(id)
  }

  async function search(keyword: string, page: number) {
    const a = currentAdapter.value
    if (!a?.capabilities.search || !a.search) return null
    return a.search(keyword, page)
  }

  async function getPlayUrl(playFlag: string, playUrl: string) {
    const a = currentAdapter.value
    if (!a?.capabilities.playUrl || !a.getPlayUrl) return []
    return a.getPlayUrl(playFlag, playUrl)
  }

  /**
   * 单源搜索：死线 race + 多页 + 源内去重 + 相关性过滤 + 每源截断。
   * 全路径不抛（catch 收敛为 {ok:false} outcome），死线到点被掐的源标 timedOut。
   */
  async function searchOneSite(
    site: { id: string, name: string, type: string },
    kw: string,
    perSourceTimeoutMs: number,
    relevanceMode: 'auto' | 'off',
  ): Promise<SourceSearchOutcome> {
    const start = Date.now()
    const finish = (o: Omit<SourceSearchOutcome, 'ms'>): SourceSearchOutcome => ({ ...o, ms: Date.now() - start })

    const adapter = getAdapter(site.id)
    if (!adapter?.capabilities.search || !adapter.search) {
      return finish({ siteId: site.id, siteName: site.name, ok: false, list: [], error: '该源不支持搜索' })
    }
    const doSearch = adapter.search.bind(adapter)

    // 已到手页的累积（去重/过滤前的 raw）：死线触发时保留已完成页的结果而非整源连坐丢弃
    // （审查 S1——首页 9.5s 才回的源，不该把首页已到手的有效结果一并丢掉）
    const collected: CmsVideo[] = []
    const finalize = (videos: CmsVideo[]): CrossSearchHit[] => {
      const seen = new Set<string>()
      const deduped = videos.filter((v) => {
        const key = String(v?.id ?? '')
        if (!key || seen.has(key)) return false
        seen.add(key)
        return true
      })
      const filtered = relevanceMode === 'off' || !RELEVANCE_FILTER_TYPES.has(site.type)
        ? deduped
        : filterRelevantResults(deduped, kw)
      return filtered.slice(0, PER_SOURCE_LIMIT).map(v => ({ source: site.name, sourceId: site.id, video: v }))
    }

    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        (async (): Promise<SourceSearchOutcome> => {
          const first = await doSearch(kw, 1)
          const firstList = Array.isArray(first?.list) ? first.list : []
          collected.push(...firstList)
          // 源站真实总页数与上限取小；pageCount 缺失/0/NaN 视为 1 页（t3-alist 未就绪返回 0 实测在案）
          const rawPageCount = Number(first?.pageCount)
          const pageCount = Number.isFinite(rawPageCount) && rawPageCount > 1
            ? Math.min(Math.floor(rawPageCount), MAX_PAGES_PER_SOURCE)
            : 1
          if (pageCount > 1) {
            const extraPages = await Promise.all(
              Array.from({ length: pageCount - 1 }, (_, i) => i + 2).map(async (pg) => {
                try {
                  const res = await doSearch(kw, pg)
                  const list = Array.isArray(res?.list) ? res.list : []
                  collected.push(...list) // 每页到手即累积（死线兜底取已完成页）
                  return list
                }
                catch {
                  return [] // 单页失败只丢该页，不废整源
                }
              }),
            )
            collected.length = 0
            collected.push(...firstList.concat(...extraPages))
          }
          return finish({
            siteId: site.id,
            siteName: site.name,
            ok: true,
            list: finalize(collected),
          })
        })(),
        new Promise<SourceSearchOutcome>((resolve) => {
          deadlineTimer = setTimeout(() => {
            resolve(finish({
              siteId: site.id,
              siteName: site.name,
              ok: false,
              // 部分结果照常交付：ok=false 表示「轮次未完整完成」（UI 仍标超时可重试），
              // list 给多少是多少——mobile/TV 直接吃并集，desktop merge 该源批次
              list: finalize(collected),
              error: `搜索超时（>${Math.round(perSourceTimeoutMs / 1000)}s）`,
              timedOut: true,
            }))
          }, perSourceTimeoutMs)
        }),
      ])
    }
    catch (e: any) {
      return finish({ siteId: site.id, siteName: site.name, ok: false, list: finalize(collected), error: e?.message || '请求失败' })
    }
    finally {
      if (deadlineTimer) clearTimeout(deadlineTimer)
    }
  }

  /** 网络轮次：并发所有源、逐源结算即推回调（先到先推）、终值 = 排序 + 截断后的并集。 */
  async function runRound(kw: string, opts: CrossSourceSearchOpts | undefined, state: RoundState): Promise<CrossSearchHit[]> {
    const perSourceTimeoutMs = opts?.perSourceTimeoutMs ?? DEFAULT_PER_SOURCE_TIMEOUT_MS
    const relevanceMode = opts?.relevance ?? 'auto'
    const siteList = opts?.siteFilter ? sites.value.filter(s => opts.siteFilter!(s)) : [...sites.value]
    const dispatch = (o: SourceSearchOutcome) => {
      if (opts?.signal?.aborted) return
      opts?.onSource?.(o)
    }

    await Promise.all(siteList.map(async (site) => {
      const outcome = await searchOneSite(site, kw, perSourceTimeoutMs, relevanceMode)
      state.settled.push(...outcome.list)
      state.outcomes.push(outcome)
      dispatch(outcome)
    }))
    // 批次 E：搜索健康回调（只归发起方——runRound 只拿发起方 opts）。放在轮次收尾，
    // 保证超时/失败源的 outcome 也在内；页面已卸载也照常落库（健康是全局记录）。
    opts?.recordHealth?.([...state.outcomes])
    const sorted = sortSearchResults(state.settled, kw)
    state.finalList = sorted.slice(0, MAX_TOTAL)
    state.truncated = sorted.length > MAX_TOTAL
    state.completed = true
    return state.finalList
  }

  /**
   * 跨源聚合搜索：并发查所有启用站，逐源死线（不再一慢全空），返回所有已完成源的并集。
   * 供 desktop / mobile / TV 搜索页与换源链（searchAlternatives）共用。
   *
   * 签名兼容：不传 opts 的旧调用方（mobile/TV）行为变化 = 不再一慢全空（修 bug 性质），
   * 拿到的是「所有已完成源的并集」（默认死线 10s 内正常完成的源都在）。
   */
  async function crossSourceSearch(keyword: string, opts?: CrossSourceSearchOpts): Promise<CrossSearchHit[]> {
    const kw = keyword.trim()
    if (!kw) return []

    // flight key 并入 relevance（审查 R3）：换源链（off）与搜索页（auto）同词并发时口径不同，
    // 不区分会互相搭车——搜索页搭上 off 轮看到无关片名 / 换源链搭上 auto 轮被「宁空勿错」滤掉候选。
    // 批次 E：带 siteFilter 的轮次（桌面过滤自动停用源）同样不与全量轮共享——结果集不同。
    const relevanceMode = opts?.relevance ?? 'auto'
    const flightKey = `${kw}::${relevanceMode}${opts?.siteFilter ? '::filtered' : ''}`
    let entry = inflightRounds.get(flightKey)
    const isOriginator = !entry
    if (!entry) {
      const state: RoundState = { settled: [], outcomes: [], finalList: [], truncated: false, completed: false }
      const promise = runRound(kw, opts, state).finally(() => inflightRounds.delete(flightKey))
      entry = { promise, state }
      inflightRounds.set(flightKey, entry)
    }
    const { promise: roundP, state } = entry

    // 发起方/跟随者都在自己的等待上加保险：signal abort / 兜底超时触发时返回「已完成源并集」快照。
    // 兜底 = max(8s, 源死线 + 1.5s)：逐源死线正常时它永不触发（源死线先把慢源掐了），
    // 只防「轮次永不 settle」的代码级挂死（含跟随者搭上发起方 abort 后仍在跑的轮次）；
    // 跟随者比发起方再宽 1.5s，尽量让网络轮次自然完成拿终值。8s 是旧整体超时的语义下限。
    const perSource = opts?.perSourceTimeoutMs ?? DEFAULT_PER_SOURCE_TIMEOUT_MS
    const overallMs = Math.max(8000, perSource + 1500) + (isOriginator ? 0 : 1500)
    const snapshot = (): CrossSearchHit[] => sortSearchResults(state.settled, kw).slice(0, MAX_TOTAL)

    const result = await new Promise<CrossSearchHit[]>((resolve) => {
      let done = false
      const onAbort = () => finish(snapshot())
      const overallTimer = setTimeout(() => finish(snapshot()), overallMs)
      function finish(val: CrossSearchHit[]) {
        if (done) return
        done = true
        clearTimeout(overallTimer)
        opts?.signal?.removeEventListener('abort', onAbort)
        resolve(val)
      }
      opts?.signal?.addEventListener('abort', onAbort)
      roundP.then(list => finish([...list])).catch(() => finish(snapshot()))
    })

    // 终态汇总（发起方专属）：提前返回（abort/兜底超时）时轮次未完，不给 onSummary
    if (opts?.onSummary && isOriginator && state.completed) {
      opts.onSummary({ total: state.finalList.length, truncated: state.truncated, outcomes: [...state.outcomes] })
    }
    return result
  }

  /**
   * 单源重搜（状态条「失败源可点重试」用）：不走 flight（重试是新轮次），过滤口径与主轮一致。
   * 站点不存在返回 null。
   */
  async function retrySourceSearch(siteId: string, keyword: string, perSourceTimeoutMs = DEFAULT_PER_SOURCE_TIMEOUT_MS): Promise<SourceSearchOutcome | null> {
    const site = sites.value.find(s => s.id === siteId)
    const kw = keyword.trim()
    if (!site || !kw) return null
    return searchOneSite(site, kw, perSourceTimeoutMs, 'auto')
  }

  return {
    getCategories,
    getVideoList,
    getVideoDetail,
    search,
    getPlayUrl,
    crossSourceSearch,
    retrySourceSearch,
  }
}
