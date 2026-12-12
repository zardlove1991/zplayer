// apps/cli/src/core/handles.ts
// MCP 进程内句柄表（Task 9）：search_video 把长 id 压成短句柄 t1 / t1s1，
// 后续工具（play_locally 等）只收句柄，不收原始 id。约十分钟后过期。
//
// 红线（Review Focus #2）：缓存按「片 + 源」维度；集号/位次必须按原始 playUrls 解析，
// 不能用过滤后的位次（与 useSharePoster 的 playFlag#epIndex 同款教训）。这里只存定位信息，
// 播放地址永不进表、永不进出参。

export interface HandleEntry {
  handle: string
  kind: 'title' | 'source'
  /** 片名 / 源名，回显用 */
  name: string
  /** 来源定位（source 句柄有值） */
  siteId?: string
  siteName?: string
  videoId?: string
  year?: string
}

const TTL_MS = 10 * 60 * 1000

interface Stored {
  entry: HandleEntry
  expiresAt: number
}

const table = new Map<string, Stored>()

/** 写入一批句柄（同批调用时旧的同名句柄会被覆盖，避免跨轮串台）。 */
export function putHandles(entries: HandleEntry[]): void {
  const now = Date.now()
  for (const entry of entries) {
    table.set(entry.handle, { entry, expiresAt: now + TTL_MS })
  }
  // 顺手清理过期项，防止长驻 MCP 进程里表无限增长
  if (table.size > 500) {
    for (const [key, value] of table) {
      if (value.expiresAt <= now) table.delete(key)
    }
  }
}

export function resolveHandle(handle: string): HandleEntry | undefined {
  const found = table.get(handle)
  if (!found) return undefined
  if (found.expiresAt <= Date.now()) {
    table.delete(handle)
    return undefined
  }
  return found.entry
}

export function resolveSourceHandle(handle: string): HandleEntry | undefined {
  const entry = resolveHandle(handle)
  return entry?.kind === 'source' ? entry : undefined
}

export function clearHandles(): void {
  table.clear()
}
