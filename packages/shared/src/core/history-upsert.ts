// history-upsert —— 阅读历史 upsert 共享骨架（C15 收编）。
// novel-history / comic-history 的 upsert 同构（按 id 移到最前 + chapterProgressMap 并集 + cap），
// 曾各自漂移：comic 有元数据防御合并、novel 有当前章补 0 占位——骨架把两件事都参数化，
// 两边调用各取所需，新增阅读类历史 store 直接复用，勿再手写同构 upsert。
//
// 防御合并的由来（comic 原注释）：调用方可能只传部分字段（如 mobile reader 无封面/目录序号），
// 直接 spread 会让 undefined / 0 覆盖已有值，导致跨端历史封面、最新章节信息丢失。

export type FallbackMode = 'truthy' | 'notNull'

export interface HistoryUpsertOptions<T> {
  /** 历史上限（超出 FIFO 淘汰） */
  cap: number
  /**
   * 已存在条目的元数据防御合并表：key → 模式。
   * 'truthy'：incoming 为 falsy（undefined/0/''）时保留 existing；
   * 'notNull'：incoming 为 null/undefined 时保留 existing。
   */
  fallback?: Record<string, FallbackMode>
  /** 提交前加工（novel：为当前章补 0 进度占位）；对新增与合并两个分支都生效 */
  finalize?: (entry: T) => T
}

export function upsertHistoryItem<T extends { id: string, updatedAt: number, chapterProgressMap: Record<string, any> }>(
  list: T[],
  item: T & { chapterProgressMap?: T['chapterProgressMap'] },
  opts: HistoryUpsertOptions<T>,
): void {
  const normalized = { ...item, chapterProgressMap: item.chapterProgressMap || {} } as T
  const idx = list.findIndex(h => h.id === normalized.id)

  if (idx === -1) {
    // 新增条目也必须盖章：调用方入参类型 Omit 了 updatedAt，不盖会让新书历史
    // updatedAt=undefined（时间分组落「更早」+ when 显示 NaN，2026-11-21 合并页挂载测试抓到）
    const stamped = { ...normalized, updatedAt: Date.now() }
    list.unshift(opts.finalize ? opts.finalize(stamped) : stamped)
  }
  else {
    const existing = list[idx]
    // 合并章节进度 map：incoming 的同名章覆盖 existing
    const mergedMap = { ...existing.chapterProgressMap, ...normalized.chapterProgressMap }
    // 移到最前
    list.splice(idx, 1)
    const entry: T = { ...existing, ...normalized, chapterProgressMap: mergedMap, updatedAt: Date.now() }
    if (opts.fallback) {
      for (const [key, mode] of Object.entries(opts.fallback)) {
        const incoming = (entry as any)[key]
        const base = (existing as any)[key]
        const missing = mode === 'truthy' ? !incoming : incoming == null
        if (missing) (entry as any)[key] = base
      }
    }
    list.unshift(opts.finalize ? opts.finalize(entry) : entry)
  }

  if (list.length > opts.cap) list.splice(opts.cap)
}
