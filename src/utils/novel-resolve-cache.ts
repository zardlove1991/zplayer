/**
 * 排行榜解析结果缓存
 *
 * 仅提供存储抽象 —— TTL 策略由调用方（composable）决定。
 * 实现：localStorage-backed，键值对序列化。
 */
import type { NovelSearchResult } from '@/adapters/novel/types'

export interface ResolveCacheEntry {
  result: NovelSearchResult | null
  cachedAt: number
}

/** 存储抽象。不含 TTL —— 调用方用 cachedAt 自己判断。 */
export interface ResolveCache {
  /** 读原始条目。undefined = 未命中。 */
  getEntry(key: string): ResolveCacheEntry | undefined
  /** 写条目（自动盖 cachedAt）。null 也合法（"搜不到"也缓存）。 */
  set(key: string, value: NovelSearchResult | null): void
  /** 清空（dev 用）。 */
  clear(): void
}

const STORAGE_KEY = '__novel_rank_resolve_cache__'

/** localStorage 实现。键策略 = 调用方构造。 */
export function localStorageResolveCache(): ResolveCache {
  function load(): Record<string, ResolveCacheEntry> {
    try {
      const raw = uni.getStorageSync(STORAGE_KEY)
      return raw ? JSON.parse(raw) : {}
    }
    catch {
      return {}
    }
  }
  function save(map: Record<string, ResolveCacheEntry>): void {
    try {
      uni.setStorageSync(STORAGE_KEY, JSON.stringify(map))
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
        uni.removeStorageSync(STORAGE_KEY)
      }
      catch {
        // ignore
      }
    },
  }
}
