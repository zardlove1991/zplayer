import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

/** 收藏/最近观看的频道引用：URL 是主身份键，name/group 是 re-sync 后 URL 轮换时的回退匹配面。 */
export interface LiveChannelRef {
  url: string
  name: string
  group: string
  iptvSourceId: string
}

export interface LiveFavoriteItem extends LiveChannelRef {
  addedAt: number
}

export interface LiveRecentItem extends LiveChannelRef {
  watchedAt: number
}

/** 收藏上限（防 m3u 全量误点爆快照）。 */
export const LIVE_FAVORITE_CAP = 500
/** 最近观看上限（LibreTV 同款 20，按 url 去重）。 */
export const LIVE_RECENT_CAP = 20

/**
 * 收藏匹配索引（批次 F 审查 #7）：URL 主键 + 软回退键（iptvSourceId|name|group）两个 Set。
 * 逐频道行判断收藏态时用索引 O(1) 命中——1500 频道 × 500 收藏的双线性扫描在 TV 上会卡。
 */
export interface FavoriteIndex {
  urls: Set<string>
  softKeys: Set<string>
}

export function buildFavoriteIndex(favorites: LiveFavoriteItem[]): FavoriteIndex {
  const urls = new Set<string>()
  const softKeys = new Set<string>()
  for (const f of favorites) {
    urls.add(f.url)
    softKeys.add(`${f.iptvSourceId}|${f.name}|${f.group}`)
  }
  return { urls, softKeys }
}

export function matchesFavoriteIndex(
  index: FavoriteIndex,
  ch: { routes: Array<{ url: string }>, name: string, group: string, iptvSourceId: string },
): boolean {
  const url = ch.routes[0]?.url
  if (url && index.urls.has(url)) return true
  return index.softKeys.has(`${ch.iptvSourceId}|${ch.name}|${ch.group}`)
}

/**
 * 频道收藏 + 最近观看 store（批次 F）。
 * - 收藏按 URL 为主键（plan 决策），URL 轮换源（带签名 token 的 m3u）在重 sync 后
 *   靠 name+group+iptvSourceId 回退匹配保住收藏标记；
 * - 最近观看设备本地（不进 sync——「最近在哪台设备看的」跨设备无意义）；
 * - 收藏进 SYNC_DOMAINS（domains.ts 'live-favorite' 描述符，collection 域）。
 */
export const useLiveFavoriteStore = defineStore('live-favorite', () => {
  const favorites = ref<LiveFavoriteItem[]>([])
  const recents = ref<LiveRecentItem[]>([])

  const favoriteCount = computed(() => favorites.value.length)

  /** 回退匹配键：URL 轮换后的同台频道（名称/分组跨 sync 稳定）。 */
  function softKey(ref: Pick<LiveChannelRef, 'name' | 'group' | 'iptvSourceId'>): string {
    return `${ref.iptvSourceId}|${ref.name}|${ref.group}`
  }

  function findFavorite(ch: { routes: Array<{ url: string }>, name: string, group: string, iptvSourceId: string }): LiveFavoriteItem | undefined {
    const url = ch.routes[0]?.url
    if (url) {
      const byUrl = favorites.value.find(f => f.url === url)
      if (byUrl) return byUrl
    }
    const key = softKey(ch)
    return favorites.value.find(f => softKey(f) === key)
  }

  function isFavorite(ch: { routes: Array<{ url: string }>, name: string, group: string, iptvSourceId: string }): boolean {
    return !!findFavorite(ch)
  }

  /** 返回 true = 收藏中，false = 已取消。 */
  function toggleFavorite(ref: LiveChannelRef): boolean {
    const existing = findFavorite({ routes: [{ url: ref.url }], name: ref.name, group: ref.group, iptvSourceId: ref.iptvSourceId })
    if (existing) {
      favorites.value = favorites.value.filter(f => f !== existing)
      return false
    }
    favorites.value = [{ ...ref, addedAt: Date.now() }, ...favorites.value].slice(0, LIVE_FAVORITE_CAP)
    return true
  }

  /** 最近观看：URL 去重、置顶、截 20。 */
  function pushRecent(ref: LiveChannelRef): void {
    const item: LiveRecentItem = { ...ref, watchedAt: Date.now() }
    recents.value = [item, ...recents.value.filter(r => r.url !== ref.url)].slice(0, LIVE_RECENT_CAP)
  }

  function clearRecents(): void {
    recents.value = []
  }

  return { favorites, recents, favoriteCount, findFavorite, isFavorite, toggleFavorite, pushRecent, clearRecents }
}, {
  persist: true,
})
