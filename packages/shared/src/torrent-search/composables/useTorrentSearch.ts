// packages/shared/src/torrent-search/composables/useTorrentSearch.ts
// 磁力搜索编排层：多源并发搜索（单源失败不拖垮整页）、infohash 去重合并、
// 竞态守卫（HttpClient 无 AbortSignal，用模块级递增序号丢弃 stale 响应，pan 同款）、搜索历史落档。
// 与 pan 的差异：torznab caps 探测失败常见（多索引器聚合器形态多样），不做健康预拦截，
// 错误落在 per-source 状态里由 UI 区分展示。

import { ref, shallowRef } from 'vue'
import type { Ref, ShallowRef } from 'vue'
import { searchApibay, searchPansou, searchSource, TorrentSearchError, mergeSearchResults } from '../client'
import type { TorrentSearchErrorKind } from '../client'
import { BUILTIN_APIBAY_SOURCE, BUILTIN_PANSOU_SOURCE } from '../types'
import type { TorrentSearchResult, TorrentSearchSourceKind } from '../types'
import { useTorrentSearchStore } from '../stores/torrent-search'
// 内置聚合源的服务地址/令牌跟网盘搜索页同一份配置（pansou 实例全局唯一），实时取避免双写漂移
import { usePanStore } from '../../pan/stores/pan'
import { parallelWithLimit } from '../../core/concurrency'

/** 单个源的运行状态（UI 源状态条 + 失败重试） */
export interface TorrentSourceState {
  status: 'pending' | 'done' | 'error'
  /** 该源本轮回的结果数 */
  count: number
  /** error 时的展示文案 */
  message?: string
  kind?: TorrentSearchErrorKind
}

/** 参与搜索的目标源（内置聚合源或用户自建源；baseURL/apiKey 仅自建源携带） */
export interface TorrentSearchTarget {
  id: string
  name: string
  kind: TorrentSearchSourceKind
  baseURL?: string
  apiKey?: string
}

let searchSeq = 0

/** 做种数降序（未知沉底）；Array.prototype.sort 稳定，同热度保持先到先得 */
function sortBySeeders(list: TorrentSearchResult[]): TorrentSearchResult[] {
  return [...list].sort((a, b) => (b.seeders ?? -1) - (a.seeders ?? -1))
}

/** 关键词分词：拉丁词/数字串（≥2 位）+ CJK 连续串（≥2 字），供相关性计分 */
function keywordTokens(kw: string): string[] {
  return kw.toLowerCase().match(/[a-z0-9]{2,}|[\u4e00-\u9fff]{2,}/g) ?? []
}

/**
 * 关键词相关性计分：结果名（+ pansou 的来源消息标题）命中多少个关键词 token。
 * 背景：pansou 是 TG 消息全文搜索，返回的磁力常只是「消息里提到了关键词」，
 * 名字对不上；不加过滤会让这类沾边结果和正中结果混在一起。
 */
function relevanceScore(r: TorrentSearchResult, tokens: string[]): number {
  if (!tokens.length) return 1 // 无可分词（纯符号）不过滤
  const text = `${r.name} ${r.contextTitle ?? ''}`.toLowerCase()
  let hit = 0
  for (const t of tokens) {
    if (text.includes(t)) hit++
  }
  return hit
}

/** 结果与关键词是否文本相关（≥1 个 token 命中）。UI 分组/折叠边界。 */
export function isRelevantResult(r: TorrentSearchResult, kw: string): boolean {
  return relevanceScore(r, keywordTokens(kw)) >= 1
}

/**
 * 是否值得做 TMDB 增强（比展示门槛更严）：名字要命中**全部** token 才配海报——
 * 否则 "interstellar 2014" 搜索下，一条名字只含 "2014" 的无关种也会被 TMDB 模糊匹配出
 * 一张"看起来很正规"的无关海报，放大「结果与内容不匹配」的观感。
 * 例外：带 imdbId（apibay/torznab attr）且 ≥1 token 命中——精确查找不受模糊匹配误导。
 */
export function shouldEnrichResult(r: TorrentSearchResult, kw: string): boolean {
  const tokens = keywordTokens(kw)
  const score = relevanceScore(r, tokens)
  if (score >= Math.max(tokens.length, 1)) return true
  return Boolean(r.imdbId) && score >= 1
}

/**
 * 按相关性分组：related（≥1 token 命中）展示为主列表，weak（零命中）折叠。
 * related 为空时**不再全量回退为主列表**（旧行为把上游「无匹配兜底」的垃圾——实测 apibay
 * 对中文查询返回一批热门 VIP 上传——不加标记地铺成主结果，正是「搜的内容和出来的不符」
 * 的观感来源）；全部零命中 = 诚实折叠，UI 由「展开 N 条不匹配结果」开关接管。
 */
export function splitTorrentResultsByRelevance(list: TorrentSearchResult[], kw: string): {
  related: TorrentSearchResult[]
  weak: TorrentSearchResult[]
} {
  const tokens = keywordTokens(kw)
  if (!tokens.length) return { related: [...list], weak: [] }
  const related: TorrentSearchResult[] = []
  const weak: TorrentSearchResult[] = []
  for (const r of list) {
    (relevanceScore(r, tokens) >= 1 ? related : weak).push(r)
  }
  return { related, weak }
}

/** 最终排序：相关性降序 → 做种数降序（未知沉底）。 */
function sortByRelevance(list: TorrentSearchResult[], kw: string): TorrentSearchResult[] {
  const tokens = keywordTokens(kw)
  return [...list].sort((a, b) => {
    const diff = relevanceScore(b, tokens) - relevanceScore(a, tokens)
    if (diff !== 0) return diff
    return (b.seeders ?? -1) - (a.seeders ?? -1)
  })
}

// ── 搜索状态：模块级单例（非 per-call）──
// 顶栏搜索字段组件与页面共享同一份 keyword/loading/results/sourceStates
// （顶栏动态组件缝：MagnetSearchField 与 MagnetSearch.vue 各自 useTorrentSearch()，拿到同一实例）
const keyword = ref('')
const loading = ref(false)
/** 全局错误（仅「未配置源」这类打不开始的失败；单源错误走 sourceStates） */
const error = shallowRef<TorrentSearchError | null>(null)
const results = shallowRef<TorrentSearchResult[]>([])
const lastKw = ref('')
const sourceStates = ref<Record<string, TorrentSourceState>>({})

export function useTorrentSearch() {
  const store = useTorrentSearchStore()
  const panStore = usePanStore()

  async function runSource(
    source: TorrentSearchTarget,
    kw: string,
    seq: number,
  ): Promise<void> {
    sourceStates.value = { ...sourceStates.value, [source.id]: { status: 'pending', count: 0 } }
    try {
      let list: TorrentSearchResult[]
      if (source.kind === 'pansou') {
        // 内置聚合源：服务地址/令牌实时取 panStore（与网盘搜索同一实例，避免双写漂移）
        list = await searchPansou(
          { baseURL: panStore.baseURL, token: panStore.token, sourceId: source.id, sourceName: source.name },
          kw,
        )
      }
      else if (source.kind === 'apibay') {
        list = await searchApibay({ baseURL: source.baseURL, sourceId: source.id, sourceName: source.name }, kw)
      }
      else {
        list = await searchSource(
          {
            id: source.id,
            name: source.name,
            kind: source.kind,
            baseURL: source.baseURL ?? '',
            apiKey: source.apiKey,
          },
          kw,
        )
      }
      if (seq !== searchSeq) return
      results.value = mergeSearchResults(results.value, list)
      sourceStates.value = { ...sourceStates.value, [source.id]: { status: 'done', count: list.length } }
    }
    catch (err) {
      if (seq !== searchSeq) return
      const e = err instanceof TorrentSearchError
        ? err
        : new TorrentSearchError(err instanceof Error ? err.message : '搜索失败', 'network')
      sourceStates.value = {
        ...sourceStates.value,
        [source.id]: { status: 'error', count: 0, message: e.message, kind: e.kind },
      }
    }
  }

  /**
   * 多源并发搜索。结果随各源落地渐进更新（先到先显示），全部 settle 后记录搜索历史。
   */
  async function search(kwOverride?: string): Promise<void> {
    const kw = (kwOverride ?? keyword.value).trim()
    if (kwOverride !== undefined) keyword.value = kwOverride
    if (!kw) {
      clear()
      return
    }

    const targets: TorrentSearchTarget[] = store.enabledTargets
    const seq = ++searchSeq
    loading.value = true
    error.value = null
    results.value = []
    sourceStates.value = {}
    // lastKw 驱动源状态条/空态渲染，无源早退时不能留下"有搜索动作"的假象
    lastKw.value = targets.length ? kw : ''

    if (!targets.length) {
      loading.value = false
      error.value = new TorrentSearchError(
        '没有可用的搜索源，请在 设置 → 磁力搜索 添加或启用（内置源开关也在这里）',
        'config',
      )
      return
    }

    // 源级并发收敛（批次 E）：原裸 Promise.all 全并发；上限 6 防突发
    // （结果渐进更新语义不变——runSource 内部各自落 results）
    await parallelWithLimit(targets, 6, src => runSource(src, kw, seq))
    if (seq !== searchSeq) return
    loading.value = false
    // 先相关性（沾边结果沉底）再热度（做种数），settle 后统一排不闪烁
    results.value = sortByRelevance(results.value, kw)
    if (results.value.length) store.addHistory(kw)
  }

  /** 单源重试（失败源的错误条按钮；loading 期间禁用） */
  async function retrySource(sourceId: string): Promise<void> {
    if (loading.value || !lastKw.value) return
    // 同源在途守卫：重试期间 loading 仍为 false，两个失败 chip 可并发重试；
    // 后点的 ++searchSeq 会把先点的在途响应判 stale 丢弃，其 chip 永久卡在 pending
    if (sourceStates.value[sourceId]?.status === 'pending') return
    // 内置源不在自建 sources 里，按各自开关状态解析目标
    let target: TorrentSearchTarget | null = null
    if (sourceId === BUILTIN_PANSOU_SOURCE.id) {
      target = store.builtinPansouEnabled ? BUILTIN_PANSOU_SOURCE : null
    }
    else if (sourceId === BUILTIN_APIBAY_SOURCE.id) {
      target = store.builtinApibayEnabled ? BUILTIN_APIBAY_SOURCE : null
    }
    else {
      const src = store.sources.find(s => s.id === sourceId)
      target = src && src.enabled ? src : null
    }
    if (!target) return
    const seq = ++searchSeq
    await runSource(target, lastKw.value, seq)
    if (seq !== searchSeq) return
    // 重试（含内置源）同样落到相关性收尾，避免新合并结果按先到先得沉底
    results.value = sortByRelevance(results.value, lastKw.value)
  }

  function clear() {
    searchSeq++ // 使在途请求全部失效
    loading.value = false
    error.value = null
    results.value = []
    lastKw.value = ''
    sourceStates.value = {}
  }

  return {
    keyword,
    loading,
    error,
    results,
    lastKw,
    sourceStates,
    search,
    retrySource,
    clear,
  }
}
