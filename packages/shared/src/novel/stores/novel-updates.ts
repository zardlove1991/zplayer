// packages/shared/src/novel/stores/novel-updates.ts
// 小说速递：书架连载书的章节更新日历。跟踪集 = 书架（novel-bookshelf），
// 定期 getBookDetail 对比「章节总数 / 最新章节名」生成事件，展示「书架里追的书更了什么」。
// 与 video stores/updates.ts 同构：事件上限 14 条 + 14 天留存、30 分钟节流、并发 2、
// 首检只建基线、缩水不回退、完结停检。
// 小说特有：很多源目录是服务端分页（chapters 只有第一页，章数恒定不涨），
// 「最新章节名变化」作为第二检测信号兜底——分页源新章只会体现在 latestChapter 上。
// 注意：小说详情页没有结构化更新时间戳（lastUpdateTime 是格式不一的原文），事件日期
// 一律取本机检查日，UI 不渲染「站方时间」标签（不撒谎）。

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { useNovelBookshelfStore, type BookshelfItem } from './novel-bookshelf'
import { getNovelAdapter } from '../adapters/factory'
import { normalizeNovelStatus, type NovelStatusKind } from '../utils/novel-status'

export interface NovelUpdateEvent {
  /** 'YYYY-MM-DD' 本地时区（= 本轮检查日；小说源无可靠站方时间） */
  date: string
  /** 发现时的章节总数（0 = 源没给出可用总数） */
  chapterCount: number
  /** 最新章节名原文（速递的主体：更了哪章） */
  remark?: string
}

export interface TrackedNovel {
  /** 与书架同 key：`${site}:${bookId}` */
  id: string
  site: string
  bookId: string
  title: string
  author?: string
  coverUrl?: string
  addedAt: number
  /** 上次刷新学到的章节总数（0 = 尚未拉到过基线） */
  lastChapterCount: number
  /** 上次刷新学到的最新章节名（分页源的更新检测信号） */
  lastLatestChapter?: string
  lastCheckedAt: number
  /** 归一化连载状态；finished 后停止检测与展示（unknown 继续检） */
  status: NovelStatusKind
  /** 自上次 markRead 以来的更新次数（角标用） */
  newCount: number
  /** 新事件 unshift，上限 14 条（≈14 天时间线） */
  events: NovelUpdateEvent[]
}

export const MAX_TRACKED_NOVELS = 200
export const MAX_NOVEL_EVENTS_PER_ITEM = 14
export const NOVEL_EVENT_MAX_AGE_DAYS = 14
/** 刷新节流：30 分钟内重复触发不发请求 */
export const NOVEL_REFRESH_THROTTLE_MS = 30 * 60 * 1000
/** 详情拉取并发上限（对源站友好；单点失败不阻塞整轮） */
export const NOVEL_REFRESH_CONCURRENCY = 2
/** schema 版本：结构演进时 +1 并在 ensureSchema 补迁移 */
export const NOVEL_UPDATES_SCHEMA_VERSION = 1

function localDate(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 从详情算章节总数：totalChapters 与 chapters.length 取大。
 * 分页源 chapters 只有第一页（页大小固定，新章加在末页）→ 章数靠站点「共 N 章」
 * 的 totalChapters 增长；全量源没有 totalChapters → chapters.length 即真数。
 * 取 max 让两种形态（以及 totalChapters 缺失/滞后的脏数据）都取到更可靠的一边。
 */
export function chapterCountFromBook(book: { totalChapters?: number, chapters?: unknown[] }): number {
  return Math.max(book.totalChapters ?? 0, book.chapters?.length ?? 0)
}

export const useNovelUpdatesStore = defineStore('novel-updates', () => {
  const tracked = ref<TrackedNovel[]>([])
  const lastRefreshAt = ref(0)
  const refreshing = ref(false)
  const schemaVersion = ref(NOVEL_UPDATES_SCHEMA_VERSION)

  /**
   * 读取守卫（persist hydrate 后调一次）：持久化版本高于代码 = 降级运行，
   * 旧代码读不懂新结构，弃读保底并报错（不静默错读）。
   */
  function ensureSchema(): void {
    if (schemaVersion.value > NOVEL_UPDATES_SCHEMA_VERSION) {
      console.error(
        `[novel-updates] 存储版本 v${schemaVersion.value} 高于当前代码 v${NOVEL_UPDATES_SCHEMA_VERSION}（降级运行），弃读跟踪数据防错读`,
      )
      tracked.value = []
      schemaVersion.value = NOVEL_UPDATES_SCHEMA_VERSION
      return
    }
    schemaVersion.value = NOVEL_UPDATES_SCHEMA_VERSION
  }

  /** 书架 → 同步跟踪集：新增补默认值、移除的删掉、保留项的 newCount/events/status 不动。超限按加入时间截断。 */
  function syncTracking(books: BookshelfItem[], now: number = Date.now()): void {
    const existing = new Map(tracked.value.map(t => [t.id, t]))
    const next: TrackedNovel[] = []
    const sorted = [...books].sort((a, b) => b.addedAt - a.addedAt)
    for (const b of sorted) {
      if (next.length >= MAX_TRACKED_NOVELS) break
      const kept = existing.get(b.id)
      next.push(kept ?? {
        id: b.id,
        site: b.site,
        bookId: b.bookId,
        title: b.title,
        author: b.author,
        coverUrl: b.coverUrl,
        addedAt: b.addedAt || now,
        lastChapterCount: 0,
        lastCheckedAt: 0,
        status: 'unknown',
        newCount: 0,
        events: [],
      })
    }
    tracked.value = next
  }

  function markRead(id: string): void {
    const t = tracked.value.find(x => x.id === id)
    if (t) t.newCount = 0
  }

  function markAllRead(): void {
    for (const t of tracked.value) t.newCount = 0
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
  }
}, {
  // refreshing 是运行时标志，不持久化
  persist: {
    paths: ['tracked', 'lastRefreshAt', 'schemaVersion'],
  },
})

/**
 * 纯函数：对比详情与基线，产出事件（或 null）。
 * - 首检只建基线（全量报「新」会把角标瞬间刷爆）
 * - 已完结的书不生成事件（applyFound 会把 status 落成 finished，之后刷新也会跳过）
 * - 缩水（源抽风/目录重排）不是更新：不生成事件，基线不回退（防反向误报）
 * - 更新信号 = 章节数增长 **或** 最新章节名变化（分页源章数恒定，只能靠后者）
 */
export function diffNovelItem(
  item: TrackedNovel,
  found: { chapterCount: number, latestChapter?: string, statusKind: NovelStatusKind, checkedAt: number },
): NovelUpdateEvent | null {
  if (item.status === 'finished' || found.statusKind === 'finished') return null
  if (item.lastCheckedAt === 0) return null
  if (found.chapterCount > 0 && found.chapterCount < item.lastChapterCount) return null
  const chapterGrew = found.chapterCount > item.lastChapterCount && found.chapterCount > 0
  const latestChanged = !!found.latestChapter && found.latestChapter !== (item.lastLatestChapter ?? '')
  if (!chapterGrew && !latestChanged) return null
  return {
    date: localDate(found.checkedAt),
    chapterCount: found.chapterCount,
    remark: found.latestChapter,
  }
}

/** 基线落盘：只升不降（章数）+ 记最新章节名 + 状态机（learned finished 后 refresh 短路） */
export function applyNovelFound(
  item: TrackedNovel,
  event: NovelUpdateEvent | null,
  found: { chapterCount: number, latestChapter?: string, statusKind: NovelStatusKind, checkedAt: number },
): void {
  if (found.chapterCount > item.lastChapterCount) item.lastChapterCount = found.chapterCount
  if (found.latestChapter) item.lastLatestChapter = found.latestChapter
  if (found.statusKind !== 'unknown') item.status = found.statusKind
  item.lastCheckedAt = found.checkedAt
  if (event) {
    item.events.unshift(event)
    if (item.events.length > MAX_NOVEL_EVENTS_PER_ITEM) item.events.length = MAX_NOVEL_EVENTS_PER_ITEM
    // 过期事件顺手清理（index 0 豁免：刚 unshift 的元素是 reactive Proxy，按引用比对恒 false）
    const cutoff = found.checkedAt - NOVEL_EVENT_MAX_AGE_DAYS * 86400_000
    item.events = item.events.filter((e, i) => i === 0 || Date.parse(`${e.date}T23:59:59`) >= cutoff)
    item.newCount++
  }
}

/**
 * 刷新执行器：30 分钟节流 + in-flight 短路 + 并发 2 worker pool，
 * 单源失败只记 lastCheckedAt 不生成事件、不阻塞其他项。
 * 已确认完结的书直接跳过（不再拉详情）。调用方（日历浮层开小说 tab）await-none 即可。
 */
export async function refreshNovelUpdates(opts: { force?: boolean, now?: number } = {}): Promise<void> {
  const store = useNovelUpdatesStore()
  const shelf = useNovelBookshelfStore()
  if (store.refreshing) {
    // in-flight 短路只跳过网络阶段：本地跟踪集同步照跑（刷新窗口内新加书架的书不缺席）
    store.syncTracking(shelf.books, opts.now ?? Date.now())
    return
  }
  const now = opts.now ?? Date.now()
  store.syncTracking(shelf.books, now)
  if (!opts.force && now - store.lastRefreshAt < NOVEL_REFRESH_THROTTLE_MS) return

  store.refreshing = true
  try {
    const items = store.tracked.filter(t => t.status !== 'finished')
    let cursor = 0
    const worker = async () => {
      while (cursor < items.length) {
        const item = items[cursor++]
        const checkedAt = Date.now()
        try {
          // 已删源 getNovelAdapter 返 undefined；无 detail 能力的源跳过（拉不到详情生成不了事件）
          const adapter = getNovelAdapter(item.site)
          if (!adapter?.capabilities.detail || !adapter.getBookDetail) continue
          const detail = await adapter.getBookDetail(item.bookId)
          const found = {
            chapterCount: chapterCountFromBook(detail),
            latestChapter: detail.latestChapter,
            statusKind: normalizeNovelStatus(detail.status),
            checkedAt,
          }
          applyNovelFound(item, diffNovelItem(item, found), found)
        } catch {
          // 单点失败：只记检查时间，不生成事件，不阻塞其他项
          item.lastCheckedAt = checkedAt
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(NOVEL_REFRESH_CONCURRENCY, items.length) }, worker))
    store.lastRefreshAt = opts.now ?? Date.now()
  } finally {
    store.refreshing = false
  }
}
