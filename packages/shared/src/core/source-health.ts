/**
 * 源健康检测内核（C13 收编）——video/live/novel/comic 四套同构健康栈的唯一骨架。
 *
 * 收编前五份实现（mobile/TV 视频、live、novel、comic）逐字同构的五层：
 *   1. runCheck 骨架（计时 → 能力级 ok/fail → 三态公式 → 组装记录）
 *   2. checkOne（in-flight 短路 + finally 复位）+ checkAllInBackground（CONCURRENCY=2 worker pool）
 *   3. 健康 store（results/isChecking + persist ['results']）
 *   4. format 纯函数五件套（isStale/dotClassFor/formatRelativeTime/summarize/pruneOrphans，1h/24h）
 *   5. 触发约定（App.vue 启动 pruneOrphans + checkAllInBackground）
 *
 * 差异全部经注入吸收：probe（各域探测逻辑/超时/空结果口径/能力间依赖）、
 * buildRecord（字段名差异 siteId|sourceId、categoryCount|channelCount|searchResultCount）、
 * fillStaleOnly（novel 特有的「只补缺失/超 1h」后台行为，显式保留为 option）。
 *
 * 红线：各域 store id（'site-health'/'tv-site-health'/'live-health'/'novel-source-health'/
 * 'comic-source-health'）与 results 记录字段名不许变——persist 数据与 novel-source-gate
 * 的门控契约（capabilities.connect/search === 'fail' + checkedAt 1h TTL）都押在上面。
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

/** 健康三态 + unknown（老记录/缺省占位；runCheck 永不产出 unknown） */
export type SourceHealthStatus = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'
export type SourceCapabilityStatus = 'ok' | 'fail'

/** 各域健康记录的公共字段。域类型以字段名不同的计数字段扩展本接口。 */
export interface SourceHealthRecordBase {
  status: SourceHealthStatus
  latencyMs?: number
  error?: string
  checkedAt: number
  capabilities?: Record<string, SourceCapabilityStatus>
}

/** 单能力探测结果（probe 私有协议，骨架负责拼「能力名: 」错误前缀） */
export interface SourceCapabilityProbe {
  ok: boolean
  /** 失败原因（不带能力名前缀） */
  error?: string
  /** 能力计数（分类数/频道数/结果数），buildRecord 决定落到域记录哪个字段 */
  count?: number
}

export interface SourceProbeOutcome {
  capabilities: Record<string, SourceCapabilityProbe>
  /** 不归属单一能力的错误（如 adapter 构造失败），排在能力错误之前 */
  errors?: string[]
}

/**
 * probe：对单个源跑全部能力。契约：自行捕获全部可预期失败（含「能力都不支持」
 * 的总体失败），不向骨架抛错——抛错视为骨架 bug，不做兜底语义。
 */
export type SourceProbeFn<TSite> = (site: TSite) => Promise<SourceProbeOutcome>

export const SOURCE_HEALTH_STALE_MS = 60 * 60 * 1000 // 1 小时（五域实测一致）
export const SOURCE_HEALTH_EXPIRED_MS = 24 * 60 * 60 * 1000 // 24 小时

/** 三态判定：全 ok=healthy / 全 fail=unhealthy / 部分=degraded。空能力集=healthy（与收编前逐字同构）。 */
export function computeSourceHealthStatus(capabilities: Record<string, SourceCapabilityStatus>): SourceHealthStatus {
  const values = Object.values(capabilities)
  const failCount = values.filter(status => status === 'fail').length
  return failCount === 0
    ? 'healthy'
    : failCount === values.length
      ? 'unhealthy'
      : 'degraded'
}

/** 记录缺失或超过 1h 视为过期（fillStaleOnly 过滤与 format::isStale 同源）。 */
export function isSourceHealthRecordStale(record?: SourceHealthRecordBase): boolean {
  if (!record) return true
  return Date.now() - record.checkedAt > SOURCE_HEALTH_STALE_MS
}

// ─── 搜索健康阶梯（批次 E：LibreTV 搜索自动停用）───
//
// 与能力探测同一条健康记录、不同字段（阶梯字段全部可选，老记录缺字段 = 未记录）。
// 语义（LibreTV store.ts 同款）：
// - 连续搜索失败 ≥2 次 → 自动停用；停用时长按「第几次被停用」阶梯加重
//   30 分钟 → 24 小时 → 长期（仅手动恢复）；
// - 成功一次降一级（而非清零）——偶发抽风的源自己降回来，从未成功的死源才升顶；
// - 停用期到期后 failStreak 从 1 重计（「停用 + 恢复」打断连续性）；
// - 超过 7 天未参与搜索 → 阶梯惩罚整体作废（含长期停用，给死源重新证明自己的机会）；
// - 只做「搜索参与过滤」，不改用户勾选的 site.enabled（勾选意图保留）。
// 到期/作废都是懒实现：读写时按 now 计算，没有定时器。

/** 连续搜索失败达到该次数触发自动停用。 */
export const SOURCE_SEARCH_FAIL_THRESHOLD = 2
/** 停用时长阶梯（按第 N 次停用取值；超出阶梯 = 长期）。 */
export const SOURCE_SEARCH_DISABLE_LADDER_MS = [30 * 60 * 1000, 24 * 60 * 60 * 1000] as const
/** 长期停用哨兵（Number.MAX_SAFE_INTEGER，JSON 持久化安全；`> now` 恒真）。 */
export const SOURCE_SEARCH_DISABLED_PERMANENT = Number.MAX_SAFE_INTEGER
/** 超过该时长未参与搜索 → 阶梯惩罚整体作废。 */
export const SOURCE_SEARCH_INVALIDATE_MS = 7 * 24 * 60 * 60 * 1000

/** 搜索健康阶梯字段（挂在域健康记录上，全部可选）。 */
export interface SourceSearchHealthState {
  /** 当前连续搜索失败次数（成功后清零） */
  failStreak?: number
  /** 已被自动停用的累计次数（阶梯等级；成功一次 -1） */
  disableLevel?: number
  /** 停用到期时间戳；SOURCE_SEARCH_DISABLED_PERMANENT = 长期 */
  disabledUntil?: number
  /** 最近一次参与搜索的时间（7 天作废判据；能力探测不更新） */
  lastOutcomeAt?: number
}

/** 当前是否处于自动停用中（懒判定：到期 / 超 7 天未参与 都算已恢复）。 */
export function isSourceSearchDisabled(record?: SourceSearchHealthState, now = Date.now()): boolean {
  if (!record?.disabledUntil)
    return false
  if (record.lastOutcomeAt && now - record.lastOutcomeAt > SOURCE_SEARCH_INVALIDATE_MS)
    return false
  return record.disabledUntil > now
}

/**
 * 把一次搜索成败写进搜索健康状态，返回新记录（不 mutate 入参）。
 * 泛型保留域记录上的其它字段（status/capabilities/…原样带回）。
 */
export function applySearchOutcome<T extends SourceSearchHealthState>(
  record: T | undefined,
  ok: boolean,
  now = Date.now(),
): T {
  const next = { ...(record ?? {}) } as T

  // 7 天未参与搜索：惩罚整体作废，本次从干净状态重算
  if (next.lastOutcomeAt && now - next.lastOutcomeAt > SOURCE_SEARCH_INVALIDATE_MS) {
    delete next.failStreak
    delete next.disableLevel
    delete next.disabledUntil
  }

  if (ok) {
    next.failStreak = 0
    // 成功降一级而非清零：下一次停用时长更短，连续成功会一路回到 30 分钟档
    next.disableLevel = Math.max(0, (next.disableLevel ?? 0) - 1)
    next.disabledUntil = undefined
  }
  else {
    // 停用期到期后的失败从 1 重计：停用 + 恢复打断连续性（不然一次失败又直接升级）
    if (
      next.disabledUntil
      && next.disabledUntil !== SOURCE_SEARCH_DISABLED_PERMANENT
      && next.disabledUntil <= now
    ) {
      next.failStreak = 0
      next.disabledUntil = undefined
    }
    next.failStreak = (next.failStreak ?? 0) + 1
    if (next.failStreak >= SOURCE_SEARCH_FAIL_THRESHOLD) {
      const level = (next.disableLevel ?? 0) + 1
      next.disableLevel = level
      next.disabledUntil = level > SOURCE_SEARCH_DISABLE_LADDER_MS.length
        ? SOURCE_SEARCH_DISABLED_PERMANENT
        : now + SOURCE_SEARCH_DISABLE_LADDER_MS[level - 1]
      // 停用的源不再参与搜索 → failStreak 归零，到期后从 1 重计
      next.failStreak = 0
    }
  }

  next.lastOutcomeAt = now
  return next
}

/** 停用文案（UI 用）；未停用返回 null。 */
export function describeSourceDisable(
  record?: SourceSearchHealthState,
  now = Date.now(),
): string | null {
  if (!isSourceSearchDisabled(record, now))
    return null
  if (record!.disabledUntil === SOURCE_SEARCH_DISABLED_PERMANENT)
    return '长期（仅手动恢复）'
  const remainMs = Math.max(0, record!.disabledUntil! - now)
  if (remainMs < 60 * 60 * 1000)
    return `${Math.max(1, Math.ceil(remainMs / (60 * 1000)))} 分钟后自动恢复`
  return `${Math.ceil(remainMs / (60 * 60 * 1000))} 小时后自动恢复`
}

/** 工厂生成的健康 store 的结构接口（checker 经它消费，不依赖具体 store id） */
export interface SourceHealthStoreApi<THealth extends SourceHealthRecordBase> {
  results: Record<string, THealth>
  isChecking: Record<string, boolean>
  setResult(record: THealth): void
  setChecking(id: string, value: boolean): void
  isCheckingId(id: string): boolean
  clearAll(): void
}

/**
 * 健康 store 工厂。persist 只落 results（isChecking 瞬态），与五份原实现逐字节同构。
 * store id 由调用方传原值——各端持久化键不变（'site-health'/'tv-site-health'/
 * 'live-health'/'novel-source-health'/'comic-source-health'）。
 */
export function createSourceHealthStore<THealth extends SourceHealthRecordBase>(
  storeId: string,
  options: { recordKey: (record: THealth) => string },
) {
  return defineStore(storeId, () => {
    const results = ref<Record<string, THealth>>({})
    // in-flight 标记，不持久化
    const isChecking = ref<Record<string, boolean>>({})

    function setResult(record: THealth): void {
      results.value[options.recordKey(record)] = record
    }

    function setChecking(id: string, value: boolean): void {
      if (value) isChecking.value[id] = true
      else delete isChecking.value[id]
    }

    function isCheckingId(id: string): boolean {
      return !!isChecking.value[id]
    }

    function clearAll(): void {
      results.value = {}
    }

    return {
      results,
      isChecking,
      setResult,
      setChecking,
      isCheckingId,
      clearAll,
    }
  }, {
    persist: {
      paths: ['results'],
    },
  })
}

export interface SourceHealthBuildArgs<TSite> {
  site: TSite
  status: SourceHealthStatus
  latencyMs: number
  /** 能力名 → 'ok' | 'fail'（域 capabilities 字段的原值） */
  capabilities: Record<string, SourceCapabilityStatus>
  /** 能力级探测明细（计数字段从这里取） */
  probes: Record<string, SourceCapabilityProbe>
  /** 已拼好「能力名: 前缀」的有序错误；extraErrors 在前、能力错误按 key 序在后 */
  errors: string[]
  /** errors.length ? errors.join(' | ') : undefined（五域同构的 error 字段口径） */
  error?: string
  checkedAt: number
}

export interface SourceHealthCheckerConfig<TSite, THealth extends SourceHealthRecordBase> {
  /** 健康 store（各域以原 store id 由 createSourceHealthStore 生成） */
  useStore: () => SourceHealthStoreApi<THealth>
  probe: SourceProbeFn<TSite>
  /** 组装域记录：id 字段名/siteName 有无/计数字段名差异在此吸收 */
  buildRecord: (args: SourceHealthBuildArgs<TSite>) => THealth
  /** id → 源对象（video/live 查 store 列表，novel/comic 查 adapter 注册表） */
  findById: (id: string) => TSite | undefined
  getId: (site: TSite) => string
  /** 候选源（video/live：enabled 列表；novel/comic：全部 adapter） */
  listCandidates: () => TSite[]
  /** 禁用源守卫（video/live 有 enabled 概念；novel/comic 省略） */
  isEnabled?: (site: TSite) => boolean
  /** 后台全量只补缺失/超 1h 的记录（novel 特有行为，显式保留；默认 false 全量重测） */
  fillStaleOnly?: boolean
  /**
   * 写入 store 前与旧记录合并（批次 E）：桌面视频域用它保留搜索阶梯字段——
   * 能力探测产出的是全新记录，直接覆盖会把 failStreak/disabledUntil 抹掉。
   * 缺省 = 整体覆盖（其余域行为零变化）。
   */
  mergeRecord?: (fresh: THealth, prev: THealth | undefined) => THealth
}

/**
 * 源健康检测器工厂：runCheck / checkOne / checkAllInBackground 三件套的唯一骨架。
 * 返回普通函数集（checker 内部不持有组件态，跨调用共享 store 单例）。
 */
export function createSourceHealthChecker<TSite, THealth extends SourceHealthRecordBase>(
  config: SourceHealthCheckerConfig<TSite, THealth>,
) {
  const CONCURRENCY = 2

  /** 跑一次检测，返回纯结果（不写 store）。编辑弹窗预览/测试锁都经此。 */
  async function runCheck(site: TSite): Promise<THealth> {
    const t0 = Date.now()
    const outcome = await config.probe(site)

    const capabilities: Record<string, SourceCapabilityStatus> = {}
    for (const [name, probe] of Object.entries(outcome.capabilities))
      capabilities[name] = probe.ok ? 'ok' : 'fail'

    const errors = [...(outcome.errors ?? [])]
    for (const [name, probe] of Object.entries(outcome.capabilities)) {
      if (!probe.ok && probe.error) errors.push(`${name}: ${probe.error}`)
    }

    const status = computeSourceHealthStatus(capabilities)
    const latencyMs = Date.now() - t0
    return config.buildRecord({
      site,
      status,
      latencyMs,
      capabilities,
      probes: outcome.capabilities,
      errors,
      error: errors.length > 0 ? errors.join(' | ') : undefined,
      checkedAt: Date.now(),
    })
  }

  /** 写入 store 的检查。同一源 in-flight 时短路返回 null；禁用源不检查（isEnabled 配置时）。 */
  async function checkOne(id: string): Promise<THealth | null> {
    const store = config.useStore()
    if (store.isCheckingId(id)) return null
    const site = config.findById(id)
    if (!site) return null
    if (config.isEnabled && !config.isEnabled(site)) return null

    store.setChecking(id, true)
    try {
      const result = await runCheck(site)
      const prev = store.results[id]
      store.setResult(config.mergeRecord ? config.mergeRecord(result, prev) : result)
      return result
    }
    finally {
      store.setChecking(id, false)
    }
  }

  /**
   * 启动后台检测：CONCURRENCY=2 worker pool，fire-and-forget。
   * fillStaleOnly=true 时只补缺失/超 1h 的记录（novel 原行为）。
   * opts.fillStaleOnly 覆盖 config 默认——聚合插件导入后补检新源用
   * （video/live 平时全量重测，补检场景只测缺失/过期，不打全量）。
   */
  async function checkAllInBackground(opts?: { fillStaleOnly?: boolean }): Promise<void> {
    const store = config.useStore()
    const candidates = config.listCandidates()
    if (!candidates.length) return
    const fillStaleOnly = opts?.fillStaleOnly ?? config.fillStaleOnly ?? false
    const queue = fillStaleOnly
      ? candidates.filter(site => isSourceHealthRecordStale(store.results[config.getId(site)]))
      : [...candidates]
    if (!queue.length) return
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const site = queue.shift()!
        // 防御 probe 契约违约：单源异常不阻塞其余源（正常 probe 不抛错；
        // checkOne 的 reject 仅可能来自 probe 违约）
        await checkOne(config.getId(site)).catch(() => {})
      }
    })
    await Promise.all(workers)
  }

  return { runCheck, checkOne, checkAllInBackground }
}

export interface SourceHealthFormatConfig<THealth extends SourceHealthRecordBase> {
  /**
   * healthy 摘要的计数后缀（含「 · 」分隔符；返回空串=无计数段，live 用）。
   * 收编前五域的 degraded/unhealthy 文案逐字同构，仅 healthy 计数段不同。
   */
  healthySuffix?: (record: THealth) => string
}

/** format 纯函数五件套工厂（isStale/dotClassFor/formatRelativeTime/summarize/pruneOrphans）。 */
export function createSourceHealthFormat<THealth extends SourceHealthRecordBase>(
  config: SourceHealthFormatConfig<THealth> = {},
) {
  /** 是否过期。空记录视为过期（与 stale 同义）。 */
  function isStale(id: string, results: Record<string, THealth>): boolean {
    return isSourceHealthRecordStale(results[id])
  }

  /** 色点 class 映射。stale 一律降级为 unknown（灰）。 */
  function dotClassFor(
    id: string,
    results: Record<string, THealth>,
  ): 'dot-healthy' | 'dot-degraded' | 'dot-unhealthy' | 'dot-unknown' {
    const r = results[id]
    if (!r) return 'dot-unknown'
    if (Date.now() - r.checkedAt > SOURCE_HEALTH_STALE_MS) return 'dot-unknown'
    if (r.status === 'healthy') return 'dot-healthy'
    if (r.status === 'degraded') return 'dot-degraded'
    return 'dot-unhealthy'
  }

  /** 相对时间文案。`> 24h` 返回「过期」（用于 stale 弹层提示）。 */
  function formatRelativeTime(checkedAt: number): string {
    const delta = Date.now() - checkedAt
    if (delta < 60 * 1000) return '刚刚'
    if (delta < SOURCE_HEALTH_STALE_MS) return `${Math.floor(delta / (60 * 1000))} 分钟前`
    if (delta < SOURCE_HEALTH_EXPIRED_MS) return `${Math.floor(delta / SOURCE_HEALTH_STALE_MS)} 小时前`
    return '过期'
  }

  /** 行内摘要：healthy 带延迟+计数后缀；degraded 带失败能力名；unhealthy 带错误。 */
  function summarize(record: THealth): string {
    if (record.status === 'healthy') {
      return `健康 (${record.latencyMs ?? 0}ms${config.healthySuffix?.(record) ?? ''})`
    }
    if (record.status === 'degraded') {
      const fails = record.capabilities
        ? Object.entries(record.capabilities).filter(([, s]) => s === 'fail').map(([k]) => k)
        : []
      return `部分异常 (${fails.join('/') || '未知'})`
    }
    if (record.status === 'unhealthy') {
      return `失败: ${record.error ?? '未知错误'}`
    }
    return ''
  }

  /** 启动时清理孤儿：返回新字典，不 mutate 入参。 */
  function pruneOrphans(results: Record<string, THealth>, validIds: string[]): Record<string, THealth> {
    const valid = new Set(validIds)
    const out: Record<string, THealth> = {}
    for (const id of Object.keys(results)) {
      if (valid.has(id)) out[id] = results[id]
    }
    return out
  }

  return { isStale, dotClassFor, formatRelativeTime, summarize, pruneOrphans }
}
