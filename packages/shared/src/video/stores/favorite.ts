import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface FavoriteItem {
  id: string
  name: string
  pic?: string
  type?: string
  siteId: string
  addedAt: number
}

export const useFavoriteStore = defineStore('favorite', () => {
  const favorites = ref<FavoriteItem[]>([])

  function isFavorite(id: string, siteId: string) {
    return favorites.value.some(f => f.id === id && f.siteId === siteId)
  }

  function addFavorite(item: FavoriteItem) {
    if (!isFavorite(item.id, item.siteId)) {
      favorites.value.unshift(item)
    }
  }

  function removeFavorite(id: string, siteId: string) {
    const idx = favorites.value.findIndex(f => f.id === id && f.siteId === siteId)
    if (idx !== -1) {
      favorites.value.splice(idx, 1)
    }
  }

  function toggleFavorite(item: FavoriteItem) {
    if (isFavorite(item.id, item.siteId)) {
      removeFavorite(item.id, item.siteId)
    } else {
      addFavorite(item)
    }
  }

  function clearFavorites() {
    favorites.value = []
  }

  /** 海报自愈链回写：存在且 pic 变了才写（幂等）。不动 addedAt（sync 域 ts=addedAt，
   *  纯 pic 更新不引发 LWW 竞争）也不重排序。 */
  function updateFavoritePic(id: string, siteId: string, pic: string) {
    if (!pic) return
    const item = favorites.value.find(f => f.id === id && f.siteId === siteId)
    if (item && item.pic !== pic) {
      item.pic = pic
    }
  }

  return {
    favorites,
    isFavorite,
    addFavorite,
    removeFavorite,
    toggleFavorite,
    updateFavoritePic,
    clearFavorites,
  }
}, {
  persist: true,
})
