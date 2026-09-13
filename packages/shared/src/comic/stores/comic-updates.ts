// packages/shared/src/comic/stores/comic-updates.ts
// 漫画速递：书架连载漫画的章节更新日历。跟踪集 = 漫画书架（comic-bookshelf），
// 定期 getBookDetail 对比「分组章节数加和 / 最新章节名」生成事件。
// 与 novel stores/novel-updates.ts 完全同构（事件 14 条 + 14 天留存、30 分钟节流、
// 并发 2、首检只建基线、缩水不回退、完结停检）。
// 漫画特有：
// - 章节总数 = groups[].chapterCount 加和；规则源拿不到章数时该字段是 -1 哨兵，
//   加和必须过滤负值——全为哨兵时章数信号缺失，靠 lastChapter 变化兜底（第二信号）。
// - 状态归一复用 novel 的 normalizeNovelStatus（词表就是中文连载/完结通用词，
//   跨模块相对导入有 audio→music 先例；词表演进时两边同源，不复制防漂）。
// - 漫画详情无结构化更新时间，事件日期一律取本机检查日，UI 不渲染「站方时间」。

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { useComicBookshelfStore, type ComicBookshelfItem } from './comic-bookshelf'
import { getComicAdapter } from '../adapters/factory'
import type { ComicBook } from '../adapters/types'
import { normalizeNovelStatus, type NovelStatusKind } from '../../novel/utils/novel-status'

export interface ComicUpdateEvent {
  /** 'YYYY-MM-DD' 本地时区（= 本轮检查日；漫画源无可靠站方时间） */
  date: string
  /** 发现时的章节总数（0 = 源没给出可用总数，全部是 -1 哨兵） */
  chapterCount: number
  /** 最新章节名原文（速递的主体：更了哪话） */
  remark?: string
}

export interface TrackedComic {
  /** 与书架同 key：`${site}:${bookId}` */
  id: string
  site: string
  bookId: string
  title: string
  authors?: string[]
  coverUrl?: string
  addedAt: number
  /** 上次刷新学到的章节总数（0 = 尚未拉到过基线或源无章数） */
  lastChapterCount: number
  /** 上次刷新学到的最新章节名（章数拿不到的源的更新检测信号） */
  lastLastChapter?: string
  lastCheckedAt: number
  /** 归一化连载状态；finished 后停止检测与展示（unknown 继续检） */
  status: NovelStatusKind
  /** 自上次 markRead 以来的更新次数（角标用） */
  newCount: number
  /** 新事件 unshift，上限 14 条（≈14 天时间线） */
  events: ComicUpdateEvent[]
}

export const MAX_TRACKED_COMICS = 200
export const MAX_COMIC_EVENTS_PER_ITEM = 14
export const COMIC_EVENT_MAX_AGE_DAYS = 14
/** 刷新节流：30 分钟内重复触发不发请求 */
export const COMIC_REFRESH_THROTTLE_MS = 30 * 60 * 1000
/** 详情拉取并发上限（对源站友好；单点失败不阻塞整轮） */
export const COMIC_REFRESH_CONCURRENCY = 2
/** schema 版本：结构演进时 +1 并在 ensureSchema 补迁移 */
export const COMIC_UPDATES_SCHEMA_VERSION = 1

function localDate(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 从详情算章节总数：groups[].chapterCount 加和，负值（规则源 -1 哨兵 = 拿不到）按 0 计。
 * 加和为 0 视为「源无章数信号」，检测只剩 lastChapter 变化一条路（diff 层已兼容）。
 */
export function chapterCountFromComicBook(book: Pick<ComicBook, 'groups'>): number {
  return (book.groups ?? []).reduce((sum, g) => sum + Math.max(0, g.chapterCount ?? 0), 0)
}

export const useComicUpdatesStore = defineStore('comic-updates', () => {
  const tracked = ref<TrackedComic[]>([])
  const lastRefreshAt = ref(0)
  const refreshing = ref(false)
  const schemaVersion = ref(COMIC_UPDATES_SCHEMA_VERSION)

  /**
   * 读取守卫（persist hydrate 后调一次）：持久化版本高于代码 = 降级运行，
   * 旧代码读不懂新结构，弃读保底并报错（不静默错读）。
   */
  function ensureSchema(): void {
    if (schemaVersion.value > COMIC_UPDATES_SCHEMA_VERSION) {
      console.error(
        `[comic-updates] 存储版本 v${schemaVersion.value} 高于当前代码 v${COMIC_UPDATES_SCHEMA_VERSION}（降级运行），弃读跟踪数据防错读`,
      )
      tracked.value = []
      schemaVersion.value = COMIC_UPDATES_SCHEMA_VERSION
      return
    }
    schemaVersion.value = COMIC_UPDATES_SCHEMA_VERSION
  }

  /** 书架 → 同步跟踪集：新增补默认值、移除的删掉、保留项的 newCount/events/status 不动。超限按加入时间截断。 */
  function syncTracking(books: ComicBookshelfItem[], now: number = Date.now()): void {
    const existing = new Map(tracked.value.map(t => [t.id, t]))
    const next: TrackedComic[] = []
    const sorted = [...books].sort((a, b) => b.addedAt - a.addedAt)
    for (const b of sorted) {
      if (next.length >= MAX_TRACKED_COMICS) break
      const kept = existing.get(b.id)
      next.push(kept ?? {
        id: b.id,
        site: b.site,
        bookId: b.bookId,
        title: b.title,
        authors: b.authors,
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
 * - 缩水（源抽风/分组重排）不是更新：不生成事件，基线不回退（防反向误报）
 * - 更新信号 = 章节数增长 **或** 最新章节名变化（拿不到章数的源只能靠后者）
 */
export function diffComicItem(
  item: TrackedComic,
  found: { chapterCount: number, lastChapter?: string, statusKind: NovelStatusKind, checkedAt: number },
): ComicUpdateEvent | null {
  if (item.status === 'finished' || found.statusKind === 'finished') return null
  if (item.lastCheckedAt === 0) return null
  if (found.chapterCount > 0 && found.chapterCount < item.lastChapterCount) return null
  const chapterGrew = found.chapterCount > item.lastChapterCount && found.chapterCount > 0
  const lastChanged = !!found.lastChapter && found.lastChapter !== (item.lastLastChapter ?? '')
  if (!chapterGrew && !lastChanged) return null
  return {
    date: localDate(found.checkedAt),
    chapterCount: found.chapterCount,
    remark: found.lastChapter,
  }
}

/** 基线落盘：只升不降（章数）+ 记最新章节名 + 状态机（learned finished 后 refresh 短路） */
export function applyComicFound(
  item: TrackedComic,
  event: ComicUpdateEvent | null,
  found: { chapterCount: number, lastChapter?: string, statusKind: NovelStatusKind, checkedAt: number },
): void {
  if (found.chapterCount > item.lastChapterCount) item.lastChapterCount = found.chapterCount
  if (found.lastChapter) item.lastLastChapter = found.lastChapter
  if (found.statusKind !== 'unknown') item.status = found.statusKind
  item.lastCheckedAt = found.checkedAt
  if (event) {
    item.events.unshift(event)
    if (item.events.length > MAX_COMIC_EVENTS_PER_ITEM) item.events.length = MAX_COMIC_EVENTS_PER_ITEM
    // 过期事件顺手清理（index 0 豁免：刚 unshift 的元素是 reactive Proxy，按引用比对恒 false）
    const cutoff = found.checkedAt - COMIC_EVENT_MAX_AGE_DAYS * 86400_000
    item.events = item.events.filter((e, i) => i === 0 || Date.parse(`${e.date}T23:59:59`) >= cutoff)
    item.newCount++
  }
}

/**
 * 刷新执行器：30 分钟节流 + in-flight 短路 + 并发 2 worker pool，
 * 单源失败只记 lastCheckedAt 不生成事件、不阻塞其他项。
 * 已确认完结的书直接跳过（不再拉详情）。调用方（日历浮层开漫画 tab）await-none 即可。
 */
export async function refreshComicUpdates(opts: { force?: boolean, now?: number } = {}): Promise<void> {
  const store = useComicUpdatesStore()
  const shelf = useComicBookshelfStore()
  if (store.refreshing) {
    // in-flight 短路只跳过网络阶段：本地跟踪集同步照跑（刷新窗口内新加书架的书不缺席）
    store.syncTracking(shelf.books, opts.now ?? Date.now())
    return
  }
  const now = opts.now ?? Date.now()
  store.syncTracking(shelf.books, now)
  if (!opts.force && now - store.lastRefreshAt < COMIC_REFRESH_THROTTLE_MS) return

  store.refreshing = true
  try {
    const items = store.tracked.filter(t => t.status !== 'finished')
    let cursor = 0
    const worker = async () => {
      while (cursor < items.length) {
        const item = items[cursor++]
        const checkedAt = Date.now()
        try {
          // 已删源 getComicAdapter 返 undefined；无 detail 能力的源跳过（拉不到详情生成不了事件）
          const adapter = getComicAdapter(item.site)
          if (!adapter?.capabilities.detail || !adapter.getBookDetail) continue
          const detail = await adapter.getBookDetail(item.bookId)
          const found = {
            chapterCount: chapterCountFromComicBook(detail),
            lastChapter: detail.lastChapter,
            statusKind: normalizeNovelStatus(detail.status),
            checkedAt,
          }
          applyComicFound(item, diffComicItem(item, found), found)
        } catch {
          // 单点失败：只记检查时间，不生成事件，不阻塞其他项
          item.lastCheckedAt = checkedAt
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(COMIC_REFRESH_CONCURRENCY, items.length) }, worker))
    store.lastRefreshAt = opts.now ?? Date.now()
  } finally {
    store.refreshing = false
  }
}
