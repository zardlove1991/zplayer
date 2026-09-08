/** 排行榜解析结果缓存 —— 存储抽象，TTL 由调用方决定。 */
import type { NovelSearchResult } from '../adapters/types'

export interface ResolveCacheEntry {
  /** 所有命中的可读源候选（按打分排序）；空数组 = 搜过但无命中 */
  result: NovelSearchResult[]
  cachedAt: number
}

/** 存储抽象。不含 TTL —— 调用方用 cachedAt 自己判断。 */
export interface ResolveCache {
  /** 读原始条目。undefined = 未命中。 */
  getEntry(key: string): ResolveCacheEntry | undefined
  /** 写条目（自动盖 cachedAt）。空数组也合法（"搜不到"也缓存）。 */
  set(key: string, value: NovelSearchResult[]): void
  /** 清空（dev 用）。 */
  clear(): void
}

const STORAGE_KEY = '__novel_rank_resolve_cache__'
/** FIFO 容量上限:旧实现条目永不淘汰,localStorage 单向膨胀直至写满静默失效 */
const MAX_ENTRIES = 500
/** 写回去抖:榜单一次加载写 30 条,合并为 1 次 storage 写 */
const PERSIST_DEBOUNCE_MS = 1000

/**
 * localStorage 实现(内存常驻 + 去抖批量写回,2026-09 审计 5.5):
 * 旧实现每次 get/set 都对整表 JSON.parse/stringify —— 30 条榜单 = 30 次全量解析(O(n²)),
 * 且条目永不淘汰。现在内存 map 常驻读写 O(1),变更去抖 1s 合并写回一次,超容量 FIFO 淘汰。
 * 无 localStorage（APP-JSCore / SSR）时纯内存运行，保证 import 与调用不崩。
 * mobile APP 用各端注入的 uni 缓存覆盖。
 */
export function localStorageResolveCache(): ResolveCache {
  const memory = new Map<string, ResolveCacheEntry>()
  let loaded = false
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  const hasLocalStorage = typeof localStorage !== 'undefined'

  function loadOnce(): void {
    if (loaded) return
    loaded = true
    try {
      const raw = hasLocalStorage ? localStorage.getItem(STORAGE_KEY) : null
      const map = raw ? JSON.parse(raw) as Record<string, ResolveCacheEntry> : {}
      for (const [k, v] of Object.entries(map)) {
        if (v && Array.isArray(v.result)) memory.set(k, { result: v.result, cachedAt: v.cachedAt })
      }
    }
    catch {
      // 持久化数据损坏,当空缓存
    }
  }

  function persist(): void {
    try {
      const out: Record<string, ResolveCacheEntry> = {}
      for (const [k, v] of memory) out[k] = v
      localStorage.setItem(STORAGE_KEY, JSON.stringify(out))
    }
    catch {
      // 存储已满或不可用，静默跳过(内存缓存仍在)
    }
  }

  function schedulePersist(): void {
    if (persistTimer) return
    persistTimer = setTimeout(() => {
      persistTimer = null
      persist()
    }, PERSIST_DEBOUNCE_MS)
  }

  function evictToFifoCap(): void {
    while (memory.size > MAX_ENTRIES) {
      const oldest = memory.keys().next().value
      if (oldest === undefined) break
      memory.delete(oldest)
    }
  }

  return {
    getEntry(key) {
      loadOnce()
      return memory.get(key)
    },
    set(key, value) {
      loadOnce()
      memory.delete(key)
      memory.set(key, { result: value, cachedAt: Date.now() })
      evictToFifoCap()
      schedulePersist()
    },
    clear() {
      memory.clear()
      if (persistTimer) {
        clearTimeout(persistTimer)
        persistTimer = null
      }
      try {
        if (hasLocalStorage) localStorage.removeItem(STORAGE_KEY)
      } catch {
        // ignore
      }
    },
  }
}
