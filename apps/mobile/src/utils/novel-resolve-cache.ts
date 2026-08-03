/**
 * mobile 端排行榜解析缓存 —— uni storage 实现。
 * shared 的 localStorageResolveCache 在 APP-JSCore 无 localStorage，mobile 必须走 uni。
 */
import type { NovelSearchResult, ResolveCache, ResolveCacheEntry } from '@zplayer/shared/novel'

const STORAGE_KEY = '__novel_rank_resolve_cache__'

export function uniResolveCache(): ResolveCache {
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
    set(key, value: NovelSearchResult[]) {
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
