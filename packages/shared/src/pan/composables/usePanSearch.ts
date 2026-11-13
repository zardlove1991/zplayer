// packages/shared/src/pan/composables/usePanSearch.ts
// 网盘搜索页面编排层：竞态守卫（HttpClient 无 AbortSignal，用模块级递增序号丢弃 stale 响应）、
// 健康检查缓存（按 baseURL 缓存 5 分钟，鉴权开启且未配 token 时直接拦截不发请求）、
// 链接有效性检测（单条 / 批量）、搜索历史落档。

import { ref, shallowRef } from 'vue'
import type { Ref, ShallowRef } from 'vue'
import {
  PanError, panCheckLinks, panHealth, panSearch, sniffSharePageDead, toCheckItem,
} from '../client'
import type { PanCheckItem, PanCheckResult, PanHealth, PanLink, PanLinkState, PanSearchItem } from '../types'
import { usePanStore } from '../stores/pan'

/** 健康检查缓存 TTL */
const HEALTH_TTL = 5 * 60 * 1000
/** 批量检测单次上限（防止一次 POST 打太多链接拖垮服务） */
export const PAN_CHECK_BATCH_CAP = 30
/** uncertain 链接的 summary 死亡关键词快判（pansou 源码里这些词只来自上游的失效判定） */
const DEAD_SUMMARY_RE = /取消|过期|不存在|失效|违规|删除|not found|deleted/i
/** 页面嗅探的并发与超时（只对 uncertain 链接做，避免拖垮浏览） */
const SNIFF_CONCURRENCY = 5
const SNIFF_TIMEOUT = 8000
/** 页面嗅探并发数（设置/偏好卡的展示面用，与 SNIFF_CONCURRENCY 同值） */
export const PAN_SNIFF_CONCURRENCY = SNIFF_CONCURRENCY

const healthCache = new Map<string, { health: PanHealth, at: number }>()
let searchSeq = 0

// ── 搜索状态：模块级单例（非 per-call）──
// 顶栏搜索字段组件与页面要共享同一份 keyword/loading/results 状态
// （顶栏动态组件缝：PanSearchField 与 PanSearch.vue 各自 usePanSearch()，拿到同一实例）
const keyword = ref('')
const loading = ref(false)
const error = shallowRef<PanError | null>(null)
const results = shallowRef<PanSearchItem[]>([])
const total = ref(0)
const lastKw = ref('')
const checkedStates = ref<Record<string, PanLinkState>>({})
const checkingKeys = ref<Set<string>>(new Set())
/** 最近一次搜索的客户端实测耗时（健康检查 + 请求全程；页面统计格用） */
const lastElapsedMs = ref<number | null>(null)

/** 健康检查缓存键：地址 + token（改 token 后必须重查，否则拿到旧鉴权状态） */
function healthCacheKey(baseURL: string, token: string): string {
  return `${baseURL}|${token}`
}

/** 清空健康检查缓存（设置页保存配置后调用，避免旧缓存掩盖配置变更） */
export function invalidatePanHealthCache(): void {
  healthCache.clear()
}

/** checkedStates / checkingKeys 的键：盘类型 + 链接 URL 唯一定位一条链接 */
export function panLinkKey(link: Pick<PanLink, 'url' | 'diskType'>): string {
  return `${link.diskType ?? 'others'}|${link.url}`
}

export interface PanSearchState {
  keyword: Ref<string>
  loading: Ref<boolean>
  error: ShallowRef<PanError | null>
  results: ShallowRef<PanSearchItem[]>
  total: Ref<number>
  /** 最近一次成功搜索的关键词（与输入框区分，用于盘类型本地过滤提示等） */
  lastKw: Ref<string>
  /** 链接有效性检测结果（内存态，跨会话无价值不持久化） */
  checkedStates: Ref<Record<string, PanLinkState>>
  /** 检测进行中的链接键集合（per-row loading） */
  checkingKeys: Ref<Set<string>>
}

export function usePanSearch() {
  const panStore = usePanStore()
  // 状态为模块级单例（见顶部注释）；每次调用返回同一份 refs + 同一批函数引用
  return {
    keyword,
    loading,
    error,
    results,
    total,
    lastKw,
    checkedStates,
    checkingKeys,
    lastElapsedMs,
    search,
    checkLink,
    checkAllLinks,
    invalidateHealth,
    clear,
  }

  /** 健康检查（带缓存）；失败抛 PanError。authEnabled && !token 时抛 auth 类错误。 */
  async function ensureHealth(): Promise<PanHealth> {
    const baseURL = panStore.baseURL.trim().replace(/\/+$/, '')
    if (!baseURL) throw new PanError('未配置网盘搜索服务地址', 'config')
    const key = healthCacheKey(baseURL, panStore.token.trim())
    const cached = healthCache.get(key)
    if (cached && Date.now() - cached.at < HEALTH_TTL) return cached.health

    const health = await panHealth({ baseURL, token: panStore.token })
    healthCache.set(key, { health, at: Date.now() })
    if (health.authEnabled && !panStore.token.trim()) {
      throw new PanError('服务已开启鉴权，请在设置中填写 Token', 'auth')
    }
    return health
  }

  /** 配置变更（地址 / token）后清健康缓存，避免拿到旧鉴权状态 */
  function invalidateHealth() {
    invalidatePanHealthCache()
  }

  /**
   * 执行搜索。竞态：请求前取递增序号，返回后序号不一致（期间又发起了新搜索）则丢弃。
   * 结果非空时记入搜索历史。失效自动检测默认跟随 panStore.autoCheck 偏好，
   * opts.autoCheck 显式传入时优先（页面偏好卡开关）。
   */
  async function search(kwOverride?: string, opts: { refresh?: boolean, autoCheck?: boolean } = {}): Promise<void> {
    const kw = (kwOverride ?? keyword.value).trim()
    if (kwOverride !== undefined) keyword.value = kwOverride
    if (!kw) {
      clear()
      return
    }

    const seq = ++searchSeq
    loading.value = true
    error.value = null
    const t0 = performance.now()
    try {
      await ensureHealth()
      // 健康检查也可能耗时，同样要过序号守卫
      if (seq !== searchSeq) return

      const res = await panSearch(
        { baseURL: panStore.baseURL, token: panStore.token },
        kw,
        { cloudTypes: panStore.cloudTypes, refresh: opts.refresh },
      )
      if (seq !== searchSeq) return

      results.value = res.results
      total.value = res.total
      lastKw.value = kw
      if (res.results.length) panStore.addHistory(kw)

      // 后台自动批量检测失效链接：结果先展示（不阻塞），检测落地后视图层据
      // checkedStates 过滤 bad 链接，用户无需手动逐条验证。只测 http(s) 链接
      // （磁力/ed2k 该接口测不了），上限 PAN_CHECK_BATCH_CAP，失败静默不影响浏览。
      // 页面偏好「自动检测失效」关闭时跳过（opts.autoCheck 默认 true）。
      if ((opts.autoCheck ?? panStore.autoCheck) !== false) {
        const checkable = res.results
          .flatMap(item => item.links)
          .filter(l => /^https?:\/\//i.test(l.url))
        if (checkable.length) {
          checkAllLinks(checkable.slice(0, PAN_CHECK_BATCH_CAP)).catch(() => {})
        }
      }
    }
    catch (err) {
      if (seq !== searchSeq) return
      error.value = err instanceof PanError ? err : new PanError(err instanceof Error ? err.message : '搜索失败', 'network')
      results.value = []
      total.value = 0
      lastKw.value = kw
    }
    finally {
      if (seq === searchSeq) {
        loading.value = false
        lastElapsedMs.value = performance.now() - t0
      }
    }
  }

  /**
   * uncertain 链接的二级补判：取消/过期的分享在检测接口常落 uncertain
   * （百度 need verify、123 响应解析失败等），先看 summary 死亡关键词快判，
   * 再抓分享页 HTML 嗅探死亡标记（分批小并发、渐进写状态）。判不出保持 uncertain。
   */
  async function refineUncertain(results: PanCheckResult[]): Promise<void> {
    const toSniff: PanCheckResult[] = []
    let badWrites: Record<string, PanLinkState> = {}
    for (const r of results) {
      if (r.state === 'uncertain' && r.summary && DEAD_SUMMARY_RE.test(r.summary)) {
        badWrites[panLinkKey(r)] = 'bad'
      }
      else if (r.state === 'uncertain' && /^https?:\/\//i.test(r.url)) {
        toSniff.push(r)
      }
    }
    if (Object.keys(badWrites).length) {
      checkedStates.value = { ...checkedStates.value, ...badWrites }
    }
    for (let i = 0; i < toSniff.length; i += SNIFF_CONCURRENCY) {
      const chunk = toSniff.slice(i, i + SNIFF_CONCURRENCY)
      const verdicts = await Promise.all(
        chunk.map(async r => ({ r, dead: await sniffSharePageDead(r.url, SNIFF_TIMEOUT) })),
      )
      const writes: Record<string, PanLinkState> = {}
      for (const { r, dead } of verdicts) {
        if (dead === true) writes[panLinkKey(r)] = 'bad'
      }
      if (Object.keys(writes).length) {
        checkedStates.value = { ...checkedStates.value, ...writes }
      }
    }
  }

  /** 单条链接检测（结果写入 checkedStates，按钮态由 checkingKeys 驱动） */
  async function checkLink(link: PanLink): Promise<void> {
    const key = panLinkKey(link)
    if (checkingKeys.value.has(key)) return
    checkingKeys.value = new Set(checkingKeys.value).add(key)
    let result: PanCheckResult | undefined
    try {
      const config = { baseURL: panStore.baseURL, token: panStore.token }
      ;[result] = await panCheckLinks(config, [toCheckItem(link)])
      if (result) checkedStates.value = { ...checkedStates.value, [key]: result.state }
    }
    catch (err) {
      // 单条检测失败静默：状态保持未知，不打断浏览
      console.warn('[pan] 链接检测失败:', err)
    }
    finally {
      const next = new Set(checkingKeys.value)
      next.delete(key)
      checkingKeys.value = next
    }
    // 行内 spinner 不陪跑页面嗅探：API 状态落地后即恢复按钮，嗅探后台精化
    if (result) await refineUncertain([result])
  }

  /**
   * 批量检测（默认跳过已有判定结论的链接——重复搜索/热门资源重叠时不重放检测与嗅探，
   * 避免对第三方分享页的请求放大；手动「批量检测」传 force 绕过，保留主动复验能力）。
   * 返回实际入队的条数（供 UI 提示）。
   */
  async function checkAllLinks(
    items: PanLink[],
    cap = PAN_CHECK_BATCH_CAP,
    opts: { force?: boolean } = {},
  ): Promise<number> {
    const pending = items
      .filter(l => l.url && !checkingKeys.value.has(panLinkKey(l)))
      .filter(l => opts.force || checkedStates.value[panLinkKey(l)] === undefined)
      .slice(0, cap)
    if (!pending.length) return 0

    const keys = pending.map(panLinkKey)
    checkingKeys.value = new Set([...checkingKeys.value, ...keys])
    let results: PanCheckResult[] = []
    try {
      const config = { baseURL: panStore.baseURL, token: panStore.token }
      results = await panCheckLinks(config, pending.map(toCheckItem))
      const next = { ...checkedStates.value }
      for (const r of results) next[panLinkKey(r)] = r.state
      checkedStates.value = next
    }
    catch (err) {
      console.warn('[pan] 批量检测失败:', err)
      throw err
    }
    finally {
      // API 结果落地即释放行内检测态；后续 uncertain 的页面嗅探是后台精化，不占用行内 spinner
      const next = new Set(checkingKeys.value)
      for (const k of keys) next.delete(k)
      checkingKeys.value = next
    }
    // uncertain 的二级补判（取消/过期分享常落 uncertain，不能原样推给用户）
    await refineUncertain(results)
    return pending.length
  }

  function clear() {
    searchSeq++ // 使在途请求全部失效
    loading.value = false
    error.value = null
    results.value = []
    total.value = 0
    lastKw.value = ''
    checkedStates.value = {}
  }
}
