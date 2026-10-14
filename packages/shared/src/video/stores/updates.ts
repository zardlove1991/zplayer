// packages/shared/src/video/stores/updates.ts
// 追剧日历（Stremio Calendar 的 CMS 现实版）：跟踪集 = 收藏 ∪ 历史去重，定期拉详情
// 生成「最近更新时间线」。CMS 协议没有未来排片表，只有 vod_time（最后更新时间）——
// 所以这是「过去 14 天更新了什么」，不是「未来播出表」（设计：FEATURE-CW-CALENDAR-SOURCE-PROBE-DESIGN.md §二）。
// 注意：track/update 事件全在 store 内（走 pinia 本地持久化；**不在 SYNC_DOMAINS 云同步域**，
// 状态字段（批次 F）因此是端本地的——旧头注释的「WebDAV 同步」说法已修正）。
// 网络刷新调度 refreshUpdates 在同文件导出（涉及并发与节流，不进 store state）。

import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { FavoriteItem } from './favorite'
import { useFavoriteStore } from './favorite'
import type { HistoryItem } from './history'
import { useHistoryStore } from './history'
import { useSiteStore } from './site'
import { useSource } from '../composables/useSource'
import { parallelWithLimit } from '../../core/concurrency'

export interface UpdateEvent {
  /** 'YYYY-MM-DD' 本地时区；timeSource='local' 时取检查日 */
  date: string
  /** 发现时的总集数 */
  episodeCount: number
  /** 站方 vod_remarks 原文（如「更新至第12集」） */
  remark?: string
  /** 站方 vod_time（unix 秒） */
  updateTime?: number
  /** site=站方时间可精确到日；local=只有本机检查日（UI 渲染为「今日发现」） */
  timeSource: 'site' | 'local'
}

export interface TrackedItem {
  id: string
  siteId: string
  name: string
  pic?: string
  addedAt: number
  /** 上次刷新学到的总集数（0 = 尚未拉到过基线） */
  lastEpisodeCount: number
  lastUpdateTime?: number
  lastCheckedAt: number
  /** 自上次 markRead 以来的更新次数（角标用） */
  newCount: number
  /** 新事件 unshift，上限 14 条（≈14 天时间线） */
  events: UpdateEvent[]
  /**
   * 追番状态（批次 F，v2 schema）。**可选字段 = 快照只增不改**：旧记录/sync 未带此字段时
   * 读取侧统一归一为 'watching'（normalizeWatchStatus），写入侧 syncTracking 新建项显式落 'watching'。
   * 'dropped' 项不再刷新网络（弃番不占刷新预算）；'done' 仍刷新（续季提醒值得保留）。
   */
  status?: WatchStatus
}

/** 追番四态（批次 F；不做搁置/抛弃全集——聚合播放器无社区评分场景，见研究文档方向 5） */
export type WatchStatus = 'want' | 'watching' | 'done' | 'dropped'

export const WATCH_STATUSES: WatchStatus[] = ['want', 'watching', 'done', 'dropped']

/** 状态归一：缺省/非法持久化值 → 'watching'（防御手改 localStorage 的脏数据） */
export function normalizeWatchStatus(v: unknown): WatchStatus {
  return WATCH_STATUSES.includes(v as WatchStatus) ? v as WatchStatus : 'watching'
}

export const MAX_TRACKED = 200
export const MAX_EVENTS_PER_ITEM = 14
export const EVENT_MAX_AGE_DAYS = 14
/** 刷新节流：30 分钟内重复触发不发请求 */
export const REFRESH_THROTTLE_MS = 30 * 60 * 1000
/** 详情拉取并发上限（对源站友好；单点失败不阻塞整轮） */
export const REFRESH_CONCURRENCY = 2
/** schema 版本：结构演进时 +1 并在 ensureSchema 补迁移（信封层登记见 core/persist-migrations.ts） */
export const UPDATES_SCHEMA_VERSION = 2

const TRACK_KEY = (id: string, siteId: string) => `${siteId}::${id}`

function localDate(seconds: number): string {
  const d = new Date(seconds * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export const useUpdatesStore = defineStore('video-updates', () => {
  const tracked = ref<TrackedItem[]>([])
  const lastRefreshAt = ref(0)
  const refreshing = ref(false)
  const schemaVersion = ref(UPDATES_SCHEMA_VERSION)

  /**
   * 读取守卫（persist hydrate 后调一次）：
   * - 持久化版本高于代码 = 降级运行，旧代码读不懂新结构，弃读保底并报错（不静默错读）；
   * - 低于代码（v1→v2）：补 status 默认 'watching'——只增不改，其余字段原样保留。
   */
  function ensureSchema(): void {
    if (schemaVersion.value > UPDATES_SCHEMA_VERSION) {
      console.error(
        `[updates] 存储版本 v${schemaVersion.value} 高于当前代码 v${UPDATES_SCHEMA_VERSION}（降级运行），弃读跟踪数据防错读`,
      )
      tracked.value = []
      schemaVersion.value = UPDATES_SCHEMA_VERSION
      return
    }
    if (schemaVersion.value < UPDATES_SCHEMA_VERSION) {
      for (const t of tracked.value) t.status = normalizeWatchStatus(t.status)
    }
    schemaVersion.value = UPDATES_SCHEMA_VERSION
  }

  /**
   * 收藏 ∪ 历史按 (siteId, id) 去重 → 同步跟踪集：
   * 新增补默认值、消失的移除、保留项的 newCount/events 不动。
   * 超过 MAX_TRACKED 按最近活跃（addedAt / history.updatedAt 取大）截断。
   */
  function syncTracking(favorites: FavoriteItem[], history: HistoryItem[], now: number = Date.now()): void {
    const activity = new Map<string, { id: string, siteId: string, name: string, pic?: string, at: number }>()
    for (const f of favorites) {
      const key = TRACK_KEY(f.id, f.siteId)
      const prev = activity.get(key)
      if (!prev || f.addedAt > prev.at) activity.set(key, { id: f.id, siteId: f.siteId, name: f.name, pic: f.pic, at: f.addedAt })
    }
    for (const h of history) {
      const key = TRACK_KEY(h.id, h.siteId)
      const prev = activity.get(key)
      if (!prev || h.updatedAt > prev.at) activity.set(key, { id: h.id, siteId: h.siteId, name: h.name, pic: h.pic, at: h.updatedAt })
    }

    const existing = new Map(tracked.value.map(t => [TRACK_KEY(t.id, t.siteId), t]))
    const next: TrackedItem[] = []
    const sorted = [...activity.values()].sort((a, b) => b.at - a.at)
    for (const a of sorted) {
      if (next.length >= MAX_TRACKED) break
      const kept = existing.get(TRACK_KEY(a.id, a.siteId))
      next.push(kept ?? {
        id: a.id,
        siteId: a.siteId,
        name: a.name,
        pic: a.pic,
        addedAt: now,
        lastEpisodeCount: 0,
        lastCheckedAt: 0,
        newCount: 0,
        events: [],
        status: 'watching',
      })
    }
    tracked.value = next
  }

  function markRead(id: string, siteId: string): void {
    const t = tracked.value.find(x => x.id === id && x.siteId === siteId)
    if (t) t.newCount = 0
  }

  function markAllRead(): void {
    for (const t of tracked.value) t.newCount = 0
  }

  /** 设置追番状态（批次 F）。弃番项 refreshUpdates 不再拉详情（事件与基线保留，切回即在）。 */
  function setStatus(id: string, siteId: string, status: WatchStatus): void {
    const t = tracked.value.find(x => x.id === id && x.siteId === siteId)
    if (t) t.status = status
  }

  /** 状态轮换（UI 单击循环用）：want → watching → done → dropped → want */
  function cycleStatus(id: string, siteId: string): void {
    const t = tracked.value.find(x => x.id === id && x.siteId === siteId)
    if (!t) return
    const cur = normalizeWatchStatus(t.status)
    t.status = WATCH_STATUSES[(WATCH_STATUSES.indexOf(cur) + 1) % WATCH_STATUSES.length]
  }

  return {
    tracked,
    lastRefreshAt,
    refreshing,
    schemaVersion,
    ensureSchema,
    syncTracking,
    markRead,
    markAllRead,
    setStatus,
    cycleStatus,
  }
}, {
  // refreshing 是运行时标志，不持久化
  persist: {
    paths: ['tracked', 'lastRefreshAt', 'schemaVersion'],
  },
})

/**
 * 从播放列表算集数：取全部线路的最大值（部分源只同步部分线路，只数首条线路会漏检），
 * 但只数「集数形」分段（第N集/话/期、纯数字）——电影/综艺源常见「正片线路 + 预告/花絮线路」
 * 的异构组合，花絮条数往往多于正片，直接 max 会把基线永久抬高、静默漏掉真实更新。
 * 全部线路都没有集数形分段时回退整条 length 的 max（与旧「首线路 length」行为兼容）。
 */
export function episodeCountFromPlayUrls(playUrls: string[][] | undefined): number {
  if (!playUrls?.length) return 0
  let max = 0
  let fallback = 0
  let matched = false
  for (const route of playUrls) {
    if (!Array.isArray(route)) continue
    if (route.length > fallback) fallback = route.length
    const epLike = route.filter(seg => /^第?\d+(集|话|期)?$/.test(String(seg ?? '').split('$')[0].trim())).length
    if (epLike > 0) {
      matched = true
      if (epLike > max) max = epLike
    }
  }
  return matched ? max : fallback
}

/** 单条刷新对比逻辑（纯函数，单测直调）：返回应生成的事件；null = 无更新。 */
export function diffTrackedItem(
  item: TrackedItem,
  found: { episodeCount: number, updateTime?: number, remark?: string, checkedAt: number },
): UpdateEvent | null {
  // 首次检查只建基线：全量报「新」会把角标瞬间刷爆，违背提醒语义
  if (item.lastCheckedAt === 0) return null
  // 集数缩水（源删集/线路换序）不是更新：不生成事件（否则 updateTime 变新时会出
  // 「共 N 集（变少）」的负向事件），基线也不回退（applyFound 只升不降），
  // 否则源恢复集数时会反向误报
  if (found.episodeCount < item.lastEpisodeCount) return null
  // 只认集数增长。纯「updateTime 变新但集数没涨」多为采集站批量重刮的噪音
  // （没更新的剧 vod_time 也被整站刷新），不再单独生成事件；
  // lastUpdateTime 基线仍由 applyFound 上抛，真实更新（集数增长）下一轮照常检出
  const episodeGrew = found.episodeCount > item.lastEpisodeCount && found.episodeCount > 0
  if (!episodeGrew) return null
  return {
    date: localDate(found.updateTime ?? found.checkedAt / 1000),
    episodeCount: found.episodeCount,
    remark: found.remark,
    updateTime: found.updateTime,
    timeSource: found.updateTime !== undefined ? 'site' : 'local',
  }
}

function applyFound(item: TrackedItem, event: UpdateEvent | null, found: { episodeCount: number, updateTime?: number, checkedAt: number }): void {
  // 基线只升不降：缩水是暂态（线路换序/源临时删集），回退后源恢复即反向误报
  if (found.episodeCount > item.lastEpisodeCount) item.lastEpisodeCount = found.episodeCount
  if (found.updateTime !== undefined) item.lastUpdateTime = found.updateTime
  item.lastCheckedAt = found.checkedAt
  if (event) {
    item.events.unshift(event)
    if (item.events.length > MAX_EVENTS_PER_ITEM) item.events.length = MAX_EVENTS_PER_ITEM
    // 过期事件顺手清理（>14 天的时间线没有展示价值）。
    // 注意：event 刚被 unshift 进 reactive 数组，读出来的元素是其 Proxy 包装，
    // `e === event` 恒 false —— 必须按 index 0（永远最新）豁免，不能按引用比对。
    const cutoff = found.checkedAt - EVENT_MAX_AGE_DAYS * 86400_000
    item.events = item.events.filter((e, i) => i === 0 || Date.parse(`${e.date}T23:59:59`) >= cutoff)
    item.newCount++
  }
}

/**
 * 刷新执行器：30 分钟节流 + in-flight 短路 + 并发 2 worker pool，
 * 单源失败只记 lastCheckedAt 不生成事件、不阻塞其他项。
 * 本函数不改 UI 状态；三端入口（收藏页 onShow / 日历页 onShow）直接 await-none 调用。
 */
export async function refreshUpdates(opts: { force?: boolean, now?: number } = {}): Promise<void> {
  const store = useUpdatesStore()
  const favoriteStore = useFavoriteStore()
  const historyStore = useHistoryStore()
  if (store.refreshing) {
    // in-flight 短路只跳过网络阶段：本地跟踪集同步照跑（否则刷新窗口内新收藏的剧
    // 要等本轮结束才进日历，窗口可达数分钟）
    store.syncTracking(favoriteStore.favorites, historyStore.history, opts.now ?? Date.now())
    return
  }
  const now = opts.now ?? Date.now()
  store.syncTracking(favoriteStore.favorites, historyStore.history, now)
  if (!opts.force && now - store.lastRefreshAt < REFRESH_THROTTLE_MS) return

  const { getAdapter } = useSource()
  const siteStore = useSiteStore()
  const siteById = new Map(siteStore.sites.map(s => [s.id, s]))
  if (store.tracked.length === 0) {
    store.lastRefreshAt = now
    return
  }

  store.refreshing = true
  try {
    // 弃番（dropped）不再拉详情：不占刷新预算；事件与基线保留，切回 watching 即恢复。
    // done 仍刷新——续季/合集更新值得提醒。跟踪集本身不动（syncTracking 已跑）。
    const items = [...store.tracked].filter(t => normalizeWatchStatus(t.status) !== 'dropped')
    if (items.length === 0) {
      store.lastRefreshAt = now
      return
    }
    // 并发收敛（批次 F 顺手）：refreshUpdates 的手写游标池是批次 E 清单外的同款形态，
    // 逐项语义与 comic-updates 相同（单点失败只记 lastCheckedAt 不生成事件不阻塞）
    await parallelWithLimit(items, REFRESH_CONCURRENCY, async (item) => {
      const checkedAt = Date.now()
      try {
        // 已删源 getAdapter 返 null；禁用源按设计跳过（不拉详情不生成事件）
        const site = siteById.get(item.siteId)
        if (!site?.enabled) return
        const adapter = getAdapter(item.siteId)
        if (!adapter?.capabilities.detail || !adapter.getVideoDetail) return
        const detail = await adapter.getVideoDetail(item.id)
        const episodeCount = episodeCountFromPlayUrls(detail.playUrls)
        const found = {
          episodeCount,
          updateTime: detail.updateTime,
          remark: detail.last,
          checkedAt,
        }
        applyFound(item, diffTrackedItem(item, found), found)
      }
      catch {
        // 单点失败：只记检查时间，不生成事件，不阻塞其他项
        item.lastCheckedAt = checkedAt
      }
    })
    store.lastRefreshAt = opts.now ?? Date.now()
  } finally {
    store.refreshing = false
  }
}
