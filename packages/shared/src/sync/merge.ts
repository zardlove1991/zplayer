// merge.ts —— 纯函数合并工具。不依赖 Pinia / Vue，可独立单元测试。

/**
 * 合并两个集合，按 key 去重，冲突时按 timestamp 取较新的（last-write-wins）。
 * 支持带嵌套 progress map 的 item：同 key 的 local/remote map 做并集合并。
 */
export interface CollectionMergeOptions<T> {
  key: (item: T) => string
  /** 取 item 的时间戳用于 LWW 冲突解决。无此函数时遇到冲突保留 local。 */
  timestamp?: (item: T) => number
  /**
   * 同 key 的 local + remote 都存在时，把两者的嵌套 map 合并到一个 item 上。
   * 参数 base 是时间戳较新的那个 item（其标量字段胜出），mergee 是另一个。
   * 返回合并了 map 的最终 item。
   */
  mergeMaps?: (base: T, mergee: T) => T
}

export function mergeCollection<T>(
  local: T[],
  remote: T[],
  opts: CollectionMergeOptions<T>,
): T[] {
  const map = new Map<string, T>()
  for (const item of local) map.set(opts.key(item), item)

  for (const r of remote) {
    const k = opts.key(r)
    const l = map.get(k)
    if (!l) {
      map.set(k, r)
      continue
    }
    // 同 key 冲突
    if (opts.mergeMaps) {
      const lt = opts.timestamp?.(l) ?? 0
      const rt = opts.timestamp?.(r) ?? 0
      // base = 时间戳较新者（标量字段胜出），mergee = 另一个（只贡献 map）
      const merged = rt > lt ? opts.mergeMaps(r, l) : opts.mergeMaps(l, r)
      map.set(k, merged)
    } else if (opts.timestamp) {
      const lt = opts.timestamp(l)
      const rt = opts.timestamp(r)
      if (rt > lt) map.set(k, r)
    }
    // 无 timestamp + 无 mergeMaps：保留 local（first-write-wins）
  }
  return [...map.values()]
}

/** 合并字符串数组（去重，保持 local 顺序优先）。 */
export function mergeStringArray(local: string[], remote: string[], maxLen?: number): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const s of [...local, ...remote]) {
    if (!seen.has(s)) {
      seen.add(s)
      result.push(s)
    }
  }
  return maxLen ? result.slice(0, maxLen) : result
}

/** 把两个 Record<K, V> 做 shallow merge（后者覆盖前者）。用于 progress map 合并。 */
export function mergeMaps<K extends string | number, V>(
  base: Record<K, V>,
  mergee: Record<K, V>,
): Record<K, V> {
  return { ...mergee, ...base }
}

/** 合并两份删除墓碑（store → key → deletedAt），同 key 取较新的删除时间。 */
export function mergeTombstones(
  local: Record<string, number> | undefined,
  remote: Record<string, number> | undefined,
): Record<string, number> {
  const out: Record<string, number> = { ...(local || {}) }
  for (const [key, ts] of Object.entries(remote || {})) {
    out[key] = Math.max(out[key] || 0, ts)
  }
  return out
}

/** 按墓碑过滤集合：item 时间戳晚于墓碑的保留（删除后重新添加/更新的数据胜出）。 */
export function filterCollectionTombstones<T>(
  items: T[],
  tombstones: Record<string, number> | undefined,
  key: (item: T) => string,
  ts: (item: T) => number,
): T[] {
  if (!tombstones) return items
  return items.filter(it => (tombstones[key(it)] || 0) <= (ts(it) || 0))
}

/** 按墓碑过滤字符串集合（音乐搜索历史），seenAt 记录每个字符串上次出现时间。 */
export function filterStringTombstones(
  items: string[],
  tombstones: Record<string, number> | undefined,
  seenAt: Record<string, number>,
): string[] {
  if (!tombstones) return items
  return items.filter(k => (tombstones[k] || 0) <= (seenAt[k] || 0))
}
