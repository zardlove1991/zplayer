// 渐进式搜索选优器（深 seam）：逐源竞速搜索 + 增量打分 + 候选尝试队列的唯一实现。
// 职责边界：本模块只管「搜索流 → 有序候选流」与全部时序（逐源死线 timer / firstCandidate
// 信号 / 宽限窗 / 信箱唤醒）；Port 协议广播与 resolvePlay 由 autoSelect 编排，不在此处。
// 可测性：searchOne 注入 + 全 setTimeout 计时 → 假时钟逐拍测试（progressive-search.test.ts）。
import { rankSearchHits } from '@zplayer/shared/video'
import type { Site } from '@zplayer/shared/video'
import type { ScoredCandidate, SearchHit } from '../shared/messages'

export type { ScoredCandidate, SearchHit }
export type SearchOne = (site: Site, keyword: string) => Promise<SearchHit[]>

export interface ProgressiveSearch {
  readonly candidates: readonly ScoredCandidate[]
  readonly searchOver: boolean
  readonly timedOut: boolean
  /** 累计命中的原始条数（含 0 分被过滤的），供失败文案「搜到 N 条结果」如实报数 */
  readonly hitCount: number
  /** 首批候选就绪：精确命中（满分）立即返回；非精确给宽限窗让快源一起到位再按分数开试 */
  firstViable(): Promise<void>
  /** 取下一个未尝试的最高分候选；无则 null */
  takeNext(tried: ReadonlySet<string>): ScoredCandidate | null
  /** 等新候选或全部源落定（返回后调用方应 re-check takeNext / searchOver） */
  waitForNew(): Promise<void>
  /** 选优结束（done 之后）：清死线 timer、停止增量广播 */
  destroy(): void
}

export function createProgressiveSearch(
  sites: Site[],
  keyword: string,
  opts: {
    /** 逐源死线（ms）：超时只丢该源、保留其余源已完成结果，禁止回退为全局超时全弃 */
    deadlineMs: number
    searchOne: SearchOne
    /** 非精确命中的首批宽限窗（ms），默认 700 */
    graceMs?: number
    /** 候选列表每次增长时回调（autoSelect 广播给覆盖层；destroy 后不再触发） */
    onCandidates?: (candidates: readonly ScoredCandidate[]) => void
  },
): ProgressiveSearch {
  const { deadlineMs, searchOne, graceMs = 700, onCandidates } = opts
  const timers: ReturnType<typeof setTimeout>[] = []
  let finished = false
  let searchOver = false
  let timedOut = false
  let hitCount = 0

  const candidates: ScoredCandidate[] = []
  const seenCand = new Set<string>()
  let waiters: (() => void)[] = []
  let searchOverWaiters: (() => void)[] = []
  const signal = () => { const w = waiters; waiters = []; w.forEach(f => f()) }

  // 单源结果 → rankSearchHits 打分入候选（score>0 过滤 + 批内去重）；跨批去重靠 seenCand
  function absorb(list: SearchHit[]) {
    hitCount += list.length
    const ranked = rankSearchHits(
      keyword,
      list.map(h => ({
        siteId: h.siteId,
        video: { id: h.video.id, name: h.video.name, year: h.video.year },
        hit: h,
      })),
    )
    const before = candidates.length
    for (const r of ranked) {
      const key = `${r.siteId}|${r.video.id}`
      if (seenCand.has(key)) continue
      seenCand.add(key)
      candidates.push({
        siteId: r.siteId,
        siteName: r.hit.siteName,
        videoId: r.video.id,
        videoName: r.hit.video.name,
        pic: r.hit.video.pic,
        year: r.hit.video.year,
        last: r.hit.video.last,
        score: r.score,
      })
    }
    if (candidates.length > before) {
      candidates.sort((a, b) => b.score - a.score)
      if (!finished) onCandidates?.(candidates)
      fireFirstCandidate()
      signal()
    }
  }

  // 首批候选信号：先于任何搜索创建，无丢信号窗口
  let fireFirstCandidate = () => {}
  const firstCandidate = new Promise<void>(resolve => { fireFirstCandidate = resolve })

  const searches = sites.map(s => Promise.race([
    searchOne(s, keyword)
      .then((list) => { if (!finished) absorb(list) })
      // 契约要求 searchOne 不 reject（background 实现自带 try/catch）；防御性兜底：
      // 注入实现意外 reject 时视同该源失败，不让 Promise.all 的拒绝打断选优流
      .catch(() => [] as SearchHit[]),
    new Promise<SearchHit[]>((resolve) => {
      timers.push(setTimeout(() => { timedOut = true; resolve([]) }, deadlineMs))
    }),
  ]))
  const allSettled = Promise.all(searches).then(() => {
    for (const t of timers) clearTimeout(t)
    searchOver = true
    const w = searchOverWaiters
    searchOverWaiters = []
    w.forEach(f => f())
    signal()
    fireFirstCandidate() // 全落定但零候选时也要放行 firstViable
  })

  return {
    get candidates() { return candidates },
    get searchOver() { return searchOver },
    get timedOut() { return timedOut },
    get hitCount() { return hitCount },

    async firstViable() {
      await Promise.race([firstCandidate, allSettled])
      if (candidates.length && candidates[0].score < 100 && !searchOver) {
        // 非精确命中：宽限窗让 2-3 个快源一起到位再按分数开试。
        // 竞速对象是 searchOver 信号而非裸 timer 入 timers——allSettled 清理会杀掉
        // 宽限 timer 导致 firstViable 永不 resolve（2026-10-25 假时钟测试实报）；
        // searchOver 一到立即放行（全落定后宽限目的已失）。
        // 此 timer 刻意不入 timers 清理数组：它独立于搜索死线，自然到期即 no-op。
        await Promise.race([
          new Promise<void>(r => setTimeout(r, graceMs)),
          new Promise<void>(r => searchOverWaiters.push(r)),
        ])
      }
    },

    takeNext(tried) {
      return candidates.find(c => !tried.has(`${c.siteId}|${c.videoId}`)) || null
    },

    waitForNew() {
      // 调用方在 takeNext 返回 null 后同步调用（同 tick 无丢信号窗口）
      return new Promise<void>((r) => { waiters.push(r) })
    },

    destroy() {
      finished = true
      for (const t of timers) clearTimeout(t)
      signal()
    },
  }
}
