// 换源面板编排（批次 C）：搜索 → 并发测速 → 按速度排序 → 对测速成功的候选补探画质。
// 逻辑唯一编排在这里（AGENTS 禁令：勿回填 Player.vue），SourceSwitchModal 只做渲染。
//
// 阶段模型（对齐 LibreTV switch-source.tsx）：searching → testing → done。
// 测速只对「详情接口耗时」负责；画质只对测速 ok 的候选补探——详情都打不通的源，
// 再花 8s 探 m3u8 没有意义。关闭/换词经 AbortController 中止测速与探测在途。
import { computed, ref } from 'vue'
import {
  candidateKey,
  isSourceSearchDisabled,
  sortCandidatesBySpeed,
  useSourceSwitch,
  useVideoQualityStore,
  type CandidateMeasure,
  type QualityEntry,
  type SourceSwitchCandidate,
} from '@zplayer/shared/video'
import { parallelWithLimit } from '@zplayer/shared/core'
import { isQualityProbeAvailable, probeQualityEntry } from '../utils/quality-probe'
import { useSiteHealthStore } from '@/stores/site-health'
import { useSiteHealth } from './useSiteHealth'

export interface SourceSwitchRow {
  candidate: SourceSwitchCandidate
  measure?: CandidateMeasure
  /** 缓存里的画质条目（读取路径已过滤过期） */
  quality?: QualityEntry
  qualityProbing: boolean
}

export type SourceSwitchPhase = 'idle' | 'searching' | 'testing' | 'done'

/** 画质探测并发：面板一次 8-12 个候选，全并发会瞬时打满出口。 */
const PROBE_CONCURRENCY = 3

export function useSourceSwitchPanel(opts: () => {
  filmName: string
  year?: string
  currentSiteId: string
}) {
  const { searchAlternatives, measureCandidates } = useSourceSwitch()
  const qualityStore = useVideoQualityStore()
  const healthStore = useSiteHealthStore()
  const { recordSearchOutcomes } = useSiteHealth()

  const keyword = ref(opts().filmName)
  const phase = ref<SourceSwitchPhase>('idle')
  const error = ref('')
  const rows = ref<SourceSwitchRow[]>([])
  /** 正在单独重测的候选 key（测速失败源给一次重试机会） */
  const retestingKey = ref('')
  let roundAbort: AbortController | null = null
  /** retest / retryQuality 的局部 controller：dispose / 重搜时一并中止（审查 R1）。 */
  const extraAborts = new Set<AbortController>()

  const loading = computed(() => phase.value === 'searching' || phase.value === 'testing')

  function refreshRowQuality(row: SourceSwitchRow) {
    row.quality = qualityStore.get(row.candidate.siteId, row.candidate.video.id)
  }

  /**
   * 对目标行补探画质：已有**长结论**（成功档位/「未知」30 天 TTL）的不白探；
   * 失败结论（2 分钟 TTL）允许重探——「未测到」多半是瞬时原因，重测/面板重开值得再试。
   */
  async function probeQuality(rowsToProbe: SourceSwitchRow[], signal: AbortSignal) {
    if (!isQualityProbeAvailable()) return
    await parallelWithLimit(
      rowsToProbe.filter((r) => {
        const cached = qualityStore.get(r.candidate.siteId, r.candidate.video.id)
        return !cached || !!cached.error
      }),
      PROBE_CONCURRENCY,
      async (row) => {
        if (signal.aborted) return
        row.qualityProbing = true
        try {
          const entry = await probeQualityEntry(row.measure?.playUrl, signal)
          if (signal.aborted) return
          qualityStore.record(row.candidate.siteId, row.candidate.video.id, entry)
        }
        finally {
          row.qualityProbing = false
        }
        refreshRowQuality(row)
      },
    )
  }

  /** 搜索 + 测速 + 补探一条龙（面板打开与关键词重搜共用）。 */
  async function run() {
    const kw = keyword.value.trim()
    if (!kw || loading.value) return
    roundAbort?.abort()
    roundAbort = new AbortController()
    // 重搜也中止在途的单源重测/画质重试（审查 R1：结果会写孤儿 row 白占网络）
    for (const c of extraAborts) c.abort()
    extraAborts.clear()
    const signal = roundAbort.signal
    error.value = ''
    phase.value = 'searching'
    rows.value = []
    try {
      const candidates = await searchAlternatives({
        title: kw,
        year: opts().year,
        excludeSiteId: opts().currentSiteId,
        // 批次 E：换源链与搜索页共用健康阶梯——搜索前跳过自动停用源、轮次收尾落成败
        siteFilter: site => !isSourceSearchDisabled(healthStore.results[site.id]),
        recordHealth: outcomes => { recordSearchOutcomes(outcomes) },
      })
      if (signal.aborted) return
      if (!candidates.length) {
        phase.value = 'done'
        return
      }
      rows.value = candidates.map(c => ({ candidate: c, qualityProbing: false }))
      phase.value = 'testing'
      const measures = await measureCandidates(candidates, { signal })
      if (signal.aborted) return
      rows.value = sortCandidatesBySpeed(candidates, measures).map(c => {
        const row: SourceSwitchRow = { candidate: c, qualityProbing: false, measure: measures.get(candidateKey(c)) }
        refreshRowQuality(row)
        return row
      })
      phase.value = 'done'
      // 测速完成的候选补探画质（只探 ok 的——失败源探了也到不了播放地址）
      await probeQuality(rows.value.filter(r => r.measure?.ok), signal)
    }
    catch {
      if (!signal.aborted) error.value = '搜索失败，请稍后重试'
      phase.value = 'done'
    }
  }

  /** 单源重测（测速失败源可点）：重测详情耗时并顺带补探画质。 */
  async function retest(row: SourceSwitchRow) {
    if (loading.value || retestingKey.value) return
    const key = candidateKey(row.candidate)
    retestingKey.value = key
    const controller = new AbortController()
    extraAborts.add(controller)
    try {
      const measures = await measureCandidates([row.candidate], { signal: controller.signal })
      const m = measures.get(key)
      if (m) row.measure = m
      if (m?.ok) await probeQuality([row], controller.signal)
    }
    finally {
      extraAborts.delete(controller)
      if (retestingKey.value === key) retestingKey.value = ''
    }
  }

  /** 徽标失败态重试：只重探画质（测速结论不动）。走主轮 signal，关面板即中止。 */
  async function retryQuality(row: SourceSwitchRow) {
    if (row.qualityProbing || loading.value) return
    if (!isQualityProbeAvailable()) return
    // 无可探地址（测速失败/未测）不写「未知」占位——30 天长结论会把该源饿死在
    // 后续批量重探之外（probeQuality 只挑 !cached || cached.error 的行）
    if (!row.measure?.playUrl) return
    // signal 先快照：await 窗口里 dispose 会把 roundAbort 置 null，事后再取就漏检了
    const signal = roundAbort?.signal
    row.qualityProbing = true
    try {
      const entry = await probeQualityEntry(row.measure.playUrl, signal)
      // 中止的不落库（对齐 probeQuality）：「已中止」不是探测结论，别覆盖既有结论
      if (signal?.aborted) return
      qualityStore.record(row.candidate.siteId, row.candidate.video.id, entry)
    }
    finally {
      row.qualityProbing = false
    }
    refreshRowQuality(row)
  }

  /** 关闭面板：中止在途测速/探测（否则 N 个源继续占网络）。 */
  function dispose() {
    roundAbort?.abort()
    roundAbort = null
    // retest/retryQuality 的局部 controller 一并中止（审查 R1：dispose 契约不能只管主轮）
    for (const c of extraAborts) c.abort()
    extraAborts.clear()
  }

  return {
    keyword,
    phase,
    loading,
    error,
    rows,
    retestingKey,
    run,
    retest,
    retryQuality,
    dispose,
  }
}
