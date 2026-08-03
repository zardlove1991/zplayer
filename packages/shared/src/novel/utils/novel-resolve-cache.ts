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

/**
 * localStorage 实现。无 localStorage（APP-JSCore / SSR）时降级为内存 map，
 * 保证 import 与调用不崩。mobile APP 用各端注入的 uni 缓存覆盖。
 */
export function localStorageResolveCache(): ResolveCache {
  const memory = new Map<string, string>()
  const hasLocalStorage = typeof localStorage !== 'undefined'

  function load(): Record<string, ResolveCacheEntry> {
    try {
      const raw = hasLocalStorage ? localStorage.getItem(STORAGE_KEY) : memory.get(STORAGE_KEY)
      return raw ? JSON.parse(raw) : {}
    }
    catch {
      return {}
    }
  }
  function save(map: Record<string, ResolveCacheEntry>): void {
    try {
      const raw = JSON.stringify(map)
      if (hasLocalStorage) localStorage.setItem(STORAGE_KEY, raw)
      else memory.set(STORAGE_KEY, raw)
    }
    catch {
      // 存储已满或不可用，静默跳过
    }
  }
  return {
    getEntry(key) {
      return load()[key]
    },
    set(key, value) {
      const map = load()
      map[key] = { result: value, cachedAt: Date.now() }
      save(map)
    },
    clear() {
      try {
        if (hasLocalStorage) localStorage.removeItem(STORAGE_KEY)
        else memory.delete(STORAGE_KEY)
      }
      catch {
        // ignore
      }
    },
  }
}